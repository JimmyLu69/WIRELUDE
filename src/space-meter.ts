// A causal fourfold interpolator. Three intermediate phases plus the actual
// samples are checked. Its window spans eight samples on each side.
export function peakEstimator() {
  const taps = new Float64Array(3 * 16)
  for (let j = 0; j < 3; j++) {
    let sum = 0
    for (let k = 0; k < 16; k++) {
      const x = k - 7 - (j + 1) * 0.25
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / 8) + 0.08 * Math.cos((Math.PI * x) / 4)
      const h = (w * Math.sin(Math.PI * x)) / (Math.PI * x)
      sum += h
      taps[j * 16 + k] = h
    }
    for (let k = 0; k < 16; k++) taps[j * 16 + k] /= sum
  }
  const a = new Float32Array(32),
    b = new Float32Array(32)
  let head = 0
  return (left: number, right: number) => {
    a[head] = a[head + 16] = left
    b[head] = b[head + 16] = right
    head = (head + 1) & 15
    let peak = Math.max(Math.abs(a[head + 7]), Math.abs(b[head + 7]))
    for (let j = 0; j < 48; j += 16) {
      let l = 0,
        r = 0
      for (let i = 0; i < 16; i++) {
        const v = taps[j + i]
        l += a[head + i] * v
        r += b[head + i] * v
      }
      peak = Math.max(peak, Math.abs(l), Math.abs(r))
    }
    return peak
  }
}

// K weighting, 400 ms blocks at 100 ms intervals and two-stage gating.
// Keep block energy sums in 0.1 LU bins so memory is bounded on a live bus.
export function loudnessMeter(rate: number, estimate: (left: number, right: number) => number) {
  function kFilter() {
    const f = Math.tan((Math.PI * 1681.974450955533) / rate)
    const v = 10 ** (3.999843853973347 / 20)
    const d = f / 0.7071752369554196
    const den = 1 + d + f * f
    const a0 = (v + d * v ** 0.4996667741545416 + f * f) / den
    const a1 = (2 * (f * f - v)) / den
    const a2 = (v - d * v ** 0.4996667741545416 + f * f) / den
    const b1 = (2 * (f * f - 1)) / den,
      b2 = (1 - d + f * f) / den
    const h = Math.tan((Math.PI * 38.13547087602444) / rate)
    const c = h / 0.5003270373238773
    const r1 = (2 * (h * h - 1)) / (1 + c + h * h),
      r2 = (1 - c + h * h) / (1 + c + h * h)
    let a = 0,
      b = 0,
      u = 0,
      w = 0
    return (x: number) => {
      const y = a0 * x + a
      a = b + a1 * x - b1 * y
      b = a2 * x - b2 * y
      const z = y + u
      u = w - 2 * y - r1 * z
      w = y - r2 * z
      return z * z
    }
  }
  const left = kFilter(),
    right = kFilter()
  const counts = new Float64Array(1001),
    sums = new Float64Array(1001)
  const history = new Float64Array(4)
  const stride = Math.round(rate / 10)
  const lu = (v: number) => (v > 0 ? -0.691 + 10 * Math.log10(v) : -Infinity)
  let sum = 0,
    frames = 0,
    buckets = 0,
    total = 0,
    num = 0
  let sample = 0,
    peak = 0,
    momentary = -Infinity,
    integrated = -Infinity
  const read = () => ({
    momentary,
    integrated,
    samplePeak: 20 * Math.log10(sample),
    truePeak: 20 * Math.log10(peak),
  })
  return {
    push(l: number, r: number) {
      sum += left(l) + right(r)
      sample = Math.max(sample, Math.abs(l), Math.abs(r))
      peak = Math.max(peak, sample, estimate(l, r))
      if (++frames < stride) return false
      frames = 0
      history[buckets % 4] = sum
      sum = 0
      if (++buckets < 4) return true
      const energy = (history[0] + history[1] + history[2] + history[3]) / (4 * stride)
      momentary = lu(energy)
      if (momentary > -70) {
        const idx = Math.min(1000, Math.floor((momentary + 70) * 10))
        counts[idx]++
        sums[idx] += energy
        total += energy
        num++
        const minimum = Math.max(0, Math.round((lu(total / num) + 60) * 10))
        let active = 0,
          n = 0
        for (let i = minimum; i <= 1000; i++) {
          active += sums[i]
          n += counts[i]
        }
        if (n) integrated = lu(active / n)
      }
      return true
    },
    finish() {
      for (let i = 0; i < 8; i++) peak = Math.max(peak, estimate(0, 0))
      return read()
    },
    read,
  }
}

export function measureMaster(buffer: AudioBuffer) {
  const meter = loudnessMeter(buffer.sampleRate, peakEstimator())
  const l = buffer.getChannelData(0)
  const r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : undefined
  for (let i = 0; i < l.length; i++) meter.push(l[i], r?.[i] ?? 0)
  return meter.finish()
}
export type MasterReadout = ReturnType<typeof measureMaster> & { reduction: number; latency: number }
const live = new Map<string, { owner: AudioWorkletNode; reading?: MasterReadout }>()
export function readMaster(id: string) {
  return live.get(id)?.reading
}
export function attachMaster(ctx: BaseAudioContext, id: string, kernel: AudioWorkletNode) {
  if (!('resume' in ctx) || 'startRendering' in ctx) return
  const entry: { owner: AudioWorkletNode; reading?: MasterReadout } = { owner: kernel }
  live.set(id, entry)
  kernel.port.onmessage = ({ data }) => {
    entry.reading = data
  }
  return () => {
    if (live.get(id) === entry) live.delete(id)
    kernel.port.onmessage = null
  }
}

// Share the exact detector and loudness implementation with offline analysis.
export const meterWorklet = `
const makeSpacePeak=(${peakEstimator.toString()})
const makeSpaceMeter=(${loudnessMeter.toString()})
`

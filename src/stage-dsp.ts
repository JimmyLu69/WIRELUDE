import type { Clocked } from './stage-clock.ts'
export const stageKinds = [
  'deEss',
  'bandComp',
  'grainDelay',
  'djFilter',
  'modalBody',
  'studioDrive',
  'adaptiveNotch',
]
// Pure factory, also embedded in the worklet. Keep all state outside the block loop.
export function makeStage(sr: number, p: Clocked) {
  const k = p.kind,
    mix = p.amount
  if (k === 'adaptiveNotch') {
    // Nine parallel constant-skirt bandpass detectors. Stereo-linked attenuation
    // follows peaks above both the threshold and their local spectral neighbours.
    const centre = p.frequency ?? 1200,
      q = Math.max(2, p.q ?? 6)
    const bands = Array.from({ length: 9 }, (_, j) => {
      const hz = centre * 2 ** ((j - 4) / 2)
      const w = (2 * Math.PI * Math.min(sr * 0.45, hz)) / sr
      const a = Math.sin(w) / (2 * q)
      return {
        enabled: hz < sr * 0.46,
        b: a / (1 + a),
        c: (2 * Math.cos(w)) / (1 + a),
        d: (1 - a) / (1 + a),
        yl: 0,
        zl: 0,
        yr: 0,
        zr: 0,
        energy: 0,
        cut: 0,
      }
    })
    const floor = 10 ** ((p.threshold ?? -38) / 10)
    const fast = 1 - Math.exp(-1000 / (sr * (p.attack ?? 8))),
      slow = 1 - Math.exp(-1000 / (sr * (p.release ?? 120)))
    const depth = Math.min(0.9, p.depth ?? 0.72)
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0
    return (
      l: Float32Array,
      r: Float32Array,
      n: number,
      _keyL?: Float32Array,
      _keyR?: Float32Array,
      _offset?: number,
    ) => {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < bands.length; j++) {
          const z = bands[j]
          if (!z.enabled) continue
          const a = z.b * (l[i] - x2) + z.c * z.yl - z.d * z.zl,
            b = z.b * (r[i] - y2) + z.c * z.yr - z.d * z.zr
          z.zl = z.yl
          z.yl = a
          z.zr = z.yr
          z.yr = b
          const power = Math.max(a * a, b * b)
          z.energy += (power - z.energy) * (power > z.energy ? fast : slow)
        }
        x2 = x1
        x1 = l[i]
        y2 = y1
        y1 = r[i]
        let dl = 0,
          dr = 0
        for (let j = 0; j < bands.length; j++) {
          const z = bands[j]
          const ref = Math.max(floor, ((bands[j - 1]?.energy ?? 0) + (bands[j + 1]?.energy ?? 0)) * 0.85)
          const target = z.energy > ref ? depth * (1 - ref / z.energy) : 0
          z.cut += (target - z.cut) * (target > z.cut ? fast : slow)
          dl += z.yl * z.cut
          dr += z.yr * z.cut
        }
        l[i] -= mix * dl
        r[i] -= mix * dr
      }
    }
  }
  const low = new Float64Array(2),
    high = new Float64Array(2),
    env = new Float64Array(3)
  const lanes = new Float64Array(6),
    det = new Float64Array(6),
    kLow = new Float64Array(2),
    kHigh = new Float64Array(2)
  const qInv = 1 / (p.q ?? 0.8),
    g = Math.tan((Math.PI * cutoffForDJ()) / sr)
  function cutoffForDJ() {
    return Math.min(sr * 0.45, p.frequency ?? 1200)
  }
  const norm = 1 / (1 + g * (g + qInv))
  const cutoff = Math.min(sr * 0.45, p.frequency ?? (k === 'deEss' ? 5100 : k === 'modalBody' ? 220 : 1200))
  const a = 1 - Math.exp((-2 * Math.PI * (k === 'bandComp' ? 155 : cutoff)) / sr),
    b = 1 - Math.exp((-2 * Math.PI * 3400) / sr)
  const attack = 1 - Math.exp(-1000 / ((p.attack ?? (k === 'deEss' ? 0.32 : 8)) * sr)),
    release = 1 - Math.exp(-1000 / ((p.release ?? 85) * sr))
  const threshold = 10 ** ((p.threshold ?? (k === 'deEss' ? -24 : -22)) / 20),
    power = 1 - 1 / (p.ratio ?? 3)
  const drive = 10 ** ((p.gain ?? 9) / 20)
  const width = p.width ?? 0.34
  const period = Math.max(128, Math.round((p.at ?? 0.235) * sr))
  const grain = Math.max(64, 2 * Math.round((0.036 * sr) / (p.density ?? 1)))
  const maxDelay = Math.ceil(Math.min(8 * sr, Math.max(period, ...(p.periods ?? []).map((x) => x * sr))))
  const ringSize = k === 'grainDelay' ? maxDelay + grain * 6 + 4 : 1
  const line = [new Float32Array(ringSize), new Float32Array(ringSize)]
  const ratios =
    p.body === 'plate'
      ? [1, 1.59, 2.14, 2.3, 2.65, 3.16]
      : p.body === 'tube'
        ? [1, 3, 5, 7, 9, 11]
        : [1, 2.008, 3.02, 4.19, 5.54, 7.7]
  const modes = ratios.filter((v) => v * cutoff < sr * 0.48)
  const pitch = p.grainPitch === undefined ? width : 1 - 2 ** (p.grainPitch / 12)
  let cursor = 0,
    prevTime = -1,
    seed = 9013,
    drift1 = 0,
    drift2 = 0
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648
  const read = (x: Float32Array, k: number) => {
    const at = (k + ringSize * 8) % ringSize,
      j = Math.floor(at)
    return x[j] + (x[(j + 1) % ringSize] - x[j]) * (at - j)
  }
  const radius = Math.exp(-6.91 / (sr * (p.decay ?? 0.85)))
  const resonances = modes.map((v) => 2 * radius * Math.cos((2 * Math.PI * cutoff * v) / sr))
  const z1 = new Float64Array(12),
    z2 = new Float64Array(12)
  // 4x drive. Low-pass the saturated waveform before decimation. Delay dry by
  // the same 16 sub-samples as the FIR centre.
  const coeff = new Float64Array(33)
  let sum = 0
  for (let j = 0; j < 33; j++) {
    const x = j - 16
    coeff[j] =
      (x === 0 ? 0.22 : Math.sin(Math.PI * 0.22 * x) / (Math.PI * x)) *
      (0.42 - 0.5 * Math.cos((Math.PI * j) / 16) + 0.08 * Math.cos((Math.PI * j) / 8))
    sum += coeff[j]
  }
  const fir = [new Float64Array(64), new Float64Array(64)],
    dry = [new Float64Array(8), new Float64Array(8)]
  let frame = 0
  const bias = p.cabinet === 'bright' ? 0.24 : p.cabinet === 'closed' ? -0.13 : 0.06
  const dc = Math.tanh(bias)
  return (
    l: Float32Array,
    r: Float32Array,
    n: number,
    keyL?: Float32Array,
    keyR?: Float32Array,
    offset = frame / sr,
  ) => {
    for (let i = 0; i < n; i++, frame++) {
      let move = p.sweep ?? ((p.gain ?? -1) > 0 ? 1 : -1)
      let delay = period
      if (k === 'grainDelay' || k === 'djFilter') {
        let time = offset + i / sr
        if (p.duration) time = ((time % p.duration) + p.duration) % p.duration
        if (p.periods && p.duration) {
          const at = (time / p.duration) * (p.periods.length - 1),
            j = Math.floor(at)
          delay = (p.periods[j] + ((p.periods[j + 1] ?? p.periods[j]) - p.periods[j]) * (at - j)) * sr
        }
        if (p.movement?.length) {
          if (time < prevTime) cursor = 0
          while (cursor + 1 < p.movement.length && p.movement[cursor + 1].time <= time) cursor++
          const a = p.movement[cursor],
            b = p.movement[cursor + 1]
          move = b
            ? a.value +
              (b.value - a.value) * Math.max(0, (time - a.time) / Math.max(0.00001, b.time - a.time))
            : a.value
          prevTime = time
        }
      }
      for (let ch = 0; ch < 2; ch++) {
        const out = ch ? r : l,
          x = out[i]
        let wet = x
        if (k === 'djFilter') {
          const band = norm * (low[ch] + g * (x - high[ch]))
          const lp = high[ch] + g * band
          low[ch] = 2 * band - low[ch]
          high[ch] = 2 * lp - high[ch]
          const hp = x - qInv * band - lp
          wet = x + Math.abs(move) * ((move > 0 ? hp : lp) - x)
        } else if (k === 'bandComp' || k === 'deEss') {
          low[ch] += a * (x - low[ch])
          const top = x - low[ch]
          if (k === 'bandComp') {
            high[ch] += b * (x - high[ch])
            lanes[3 * ch] = low[ch]
            lanes[3 * ch + 1] = high[ch] - low[ch]
            lanes[3 * ch + 2] = x - high[ch]
            const key = (ch ? keyR : keyL)?.[i] ?? x
            kLow[ch] += a * (key - kLow[ch])
            kHigh[ch] += b * (key - kHigh[ch])
            det[3 * ch] = kLow[ch]
            det[3 * ch + 1] = kHigh[ch] - kLow[ch]
            det[3 * ch + 2] = key - kHigh[ch]
            continue
          }
          {
            const s = Math.abs(top)
            env[ch] += (s - env[ch]) * (s > env[ch] ? attack : release)
            wet = x - top * Math.max(0, Math.min(0.92, 1 - threshold / (env[ch] + 1e-7)))
          }
        } else if (k === 'modalBody') {
          wet = 0
          const exc =
            p.exciter === 'strike'
              ? x - low[ch]
              : p.exciter === 'bow'
                ? Math.tanh(2.8 * (x + 0.08 * z1[ch * 6] * (1 - radius)))
                : p.exciter === 'air'
                  ? x * (0.8 + 0.42 * random())
                  : x
          low[ch] = x
          for (let j = 0; j < modes.length; j++) {
            const q = ch * 6 + j
            const y = exc + resonances[j] * z1[q] - radius * radius * z2[q]
            wet += ((y - z2[q]) * (1 - radius) * 1.8) / modes[j]
            z2[q] = z1[q]
            z1[q] = y
          }
          wet = Math.tanh(wet)
        } else if (k === 'grainDelay') {
          const head = frame % ringSize,
            phase = frame % grain
          if (!ch && phase === 0) drift1 = random() * (p.scatter ?? 0) * grain
          if (!ch && phase === grain / 2) drift2 = random() * (p.scatter ?? 0) * grain
          const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * phase) / grain)
          const tri = 1 - Math.abs((2 * phase) / grain - 1)
          const w = hann + (tri - hann) * (p.shape ?? 0)
          const speed = p.movement?.length ? 1 - 2 ** move : pitch
          const pos =
            head - Math.min(maxDelay, Math.max(delay, grain * (Math.max(0, -speed) + (p.scatter ?? 0)) + 2))
          const v1 = read(line[ch], pos - phase * speed - drift1)
          const v2 = read(line[ch], pos - ((phase + grain / 2) % grain) * speed - drift2)
          wet = w * v1 + (1 - w) * v2
          if (!p.freeze || frame < ringSize) line[ch][head] = x + Math.tanh(wet) * (p.depth ?? 0.35) * 0.92
        } else if (k === 'studioDrive') {
          const bank = fir[ch],
            head = (frame * 4) & 63
          dry[ch][frame & 7] = x
          for (let j = 0; j < 4; j++) {
            const s = low[ch] + (x - low[ch]) * (j + 1) * 0.25
            bank[head + j] = Math.tanh(s * drive + bias) - dc
          }
          low[ch] = x
          wet = 0
          for (let q = 0; q < 33; q++) wet += coeff[q] * bank[(head + 3 - q) & 63]
          wet /= sum * Math.max(1, Math.sqrt(drive))
          out[i] = dry[ch][(frame - 4) & 7] * (1 - mix) + wet * mix
          continue
        }
        out[i] = x + (wet - x) * mix
      }
      if (k === 'bandComp') {
        let left = 0,
          right = 0
        for (let j = 0; j < 3; j++) {
          const peak = Math.max(Math.abs(det[j]), Math.abs(det[3 + j]))
          env[j] += (peak - env[j]) * (peak > env[j] ? attack : release)
          const g = Math.min(1, (threshold / (env[j] + 1e-9)) ** power)
          left += g * lanes[j]
          right += g * lanes[3 + j]
        }
        l[i] += (left - l[i]) * mix
        r[i] += (right - r[i]) * mix
      }
    }
  }
}

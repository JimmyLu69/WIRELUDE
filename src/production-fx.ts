import { makeStage, stageKinds } from './stage-dsp.ts'
import { renderInsert, kernelKinds } from './kernel.ts'
import { multiband, reflections, rejectHum } from './mastering.ts'
import { processRack } from './studio-dsp.ts'
import type { Processor } from './production.ts'

export function stereo(length: number, rate = 48000) {
  return new AudioBuffer({ length: Math.max(1, length), numberOfChannels: 2, sampleRate: rate })
}
const tau = 2 * Math.PI
const pow = (db: number) => 10 ** (db / 20)
const N = 2048,
  H = N / 4
const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((i * tau) / N))

function fft(x: Float64Array, y: Float64Array, inverse = false) {
  for (let i = 1, j = 0; i < N; i++) {
    let b = N >> 1
    while (j & b) {
      j ^= b
      b >>= 1
    }
    j ^= b
    if (i < j) {
      const a = x[i],
        c = y[i]
      x[i] = x[j]
      x[j] = a
      y[i] = y[j]
      y[j] = c
    }
  }
  for (let size = 2; size <= N; size *= 2) {
    const angle = ((inverse ? 1 : -1) * tau) / size,
      cos = Math.cos(angle),
      sin = Math.sin(angle)
    for (let start = 0; start < N; start += size) {
      let a = 1,
        b = 0
      for (let j = start; j < start + size / 2; j++) {
        const k = j + size / 2,
          c = a * x[k] - b * y[k],
          d = b * x[k] + a * y[k]
        x[k] = x[j] - c
        y[k] = y[j] - d
        x[j] += c
        y[j] += d
        const old = a
        a = cos * a - sin * b
        b = sin * old + cos * b
      }
    }
  }
}

// Design a real symmetric FIR by sampling the frequency response, then
// convolve via FFT overlap-add and remove the 512-frame linear-phase delay.
function linearEq(input: Float32Array, rate: number, p: Processor) {
  const delay = N / 4,
    block = N / 2,
    target = p.frequency ?? 1000,
    q = p.q ?? 1
  const h = Float64Array.from({ length: N }, (_, i) => {
    const f = Math.max(1, (Math.min(i, N - i) * rate) / N)
    return pow((p.gain ?? -3) * Math.exp(-2 * (q * Math.log2(f / target)) ** 2))
  })
  const im = new Float64Array(N)
  fft(h, im, true)
  const re = new Float64Array(N)
  for (let i = -delay; i <= delay; i++)
    re[i + delay] = (h[(N + i) % N] * (0.5 + 0.5 * Math.cos((Math.PI * i) / delay))) / N
  im.fill(0)
  fft(re, im)
  const x = new Float64Array(N),
    y = x.slice(),
    out = new Float32Array(input.length)
  for (let base = 0; base < input.length; base += block) {
    x.fill(0)
    y.fill(0)
    x.set(input.subarray(base, base + block))
    fft(x, y)
    for (let i = 0; i < N; i++) {
      const r = x[i]
      x[i] = r * re[i] - y[i] * im[i]
      y[i] = r * im[i] + y[i] * re[i]
    }
    fft(x, y, true)
    for (let i = Math.max(0, delay - base); i < Math.min(N, input.length + delay - base); i++)
      out[base + i - delay] += x[i] / N
  }
  for (let i = 0; i < input.length; i++) input[i] += p.amount * (out[i] - input[i])
}

// Hann analysis + synthesis at 75% overlap. Both sides of every bin are
// changed together. A held spectrum advances by one hop between frames.
function spectral(input: Float32Array, rate: number, p: Processor) {
  const x = new Float64Array(N),
    y = x.slice(),
    out = new Float32Array(input.length),
    amp = new Float64Array(N / 2 + 1)
  const gains = Float64Array.from(amp, (_, k) => {
    const f = Math.max(1, (k * rate) / N)
    if (p.kind === 'graphicEq') {
      const bands = p.bands ?? [0, 0, p.gain ?? -3, 0, 0, 0, 0, 0]
      const pos = Math.min(7, Math.max(0, Math.log2(f / 63))),
        lo = Math.floor(pos)
      return pow(bands[lo] + (pos - lo) * ((bands[lo + 1] ?? 0) - bands[lo]))
    }
    return pow((p.gain ?? -3) * Math.exp(-2 * ((p.q ?? 1) * Math.log2(f / (p.frequency ?? 1000))) ** 2))
  })
  const level = (pow(p.threshold ?? (p.kind === 'denoise' ? -52 : -24)) * N) / 4
  const envelopes = new Float64Array(amp.length)
  const smooth = new Float64Array(amp.length + 1)
  let frozen = false
  for (let i = H - N; i < input.length; i += H) {
    if (!frozen) {
      for (let j = 0; j < N; j++) x[j] = (input[i + j] ?? 0) * win[j]
      y.fill(0)
      fft(x, y)
      if (p.kind === 'freeze' && i + N / 2 >= (p.at ?? 0.1) * rate) frozen = true
    }
    if (p.kind === 'formant' || p.kind === 'breathControl' || p.kind === 'spectralRepair') {
      smooth[0] = 0
      for (let k = 0; k < amp.length; k++) {
        amp[k] = Math.hypot(x[k], y[k])
        smooth[k + 1] = smooth[k] + amp[k]
      }
    }
    const envelope = (k: number) => {
      const a = Math.max(0, Math.floor(k - 5)),
        b = Math.min(amp.length, Math.ceil(k + 6))
      return (smooth[b] - smooth[a]) / Math.max(1, b - a)
    }
    const seconds = (i + N / 2) / rate
    const high = smooth[amp.length] - smooth[Math.min(amp.length, Math.floor((3500 * N) / rate))]
    const breath =
      Math.min(0.93, Math.max(0.01, (high / (smooth[amp.length] + 1e-6)) ** 1.6 * 2.5)) *
      (1 / (1 + smooth[amp.length] / (8 + level * 32)))
    if (p.kind === 'resonance') for (let k = 0; k <= N / 2; k++) amp[k] = Math.hypot(x[k], y[k])
    for (let k = 1; k < N / 2; k++) {
      let g = 1
      if (p.kind === 'graphicEq') g = gains[k]
      if (p.kind === 'formant') {
        const pos = Math.min(N / 2, k * 2 ** (-(p.shift ?? 3) / 12))
        g = Math.min(3, Math.max(0.25, (0.00001 + envelope(pos)) / (0.00001 + envelope(k))))
      }
      if (p.kind === 'breathControl') {
        const f = (k * rate) / N
        const mask = Math.min(1, f / Math.max(500, p.frequency ?? 2900))
        g = 1 - breath * (0.3 + 0.7 * mask)
      }
      if (p.kind === 'spectralRepair') {
        const hz = (k * rate) / N,
          lo = p.frequency ?? 60,
          hi = p.high ?? Math.min(20000, Math.max(2000, lo * 2))
        const start = p.at ?? 0,
          end = p.end ?? input.length / rate
        if (hz >= lo && hz <= hi && seconds >= start && seconds < end) {
          const t = (hz - lo) / Math.max(1, hi - lo)
          const floor =
            (1 - t) * envelope(Math.max(0, (lo * N) / rate - 7)) +
            t * envelope(Math.min(N / 2, (hi * N) / rate + 7))
          g = Math.max(0.035, Math.min(1, floor / (amp[k] + 1e-8)))
        }
      }
      if (p.kind === 'denoise') {
        const power = Math.hypot(x[k], y[k])
        envelopes[k] += (power - envelopes[k]) * (power > envelopes[k] ? 0.9 : 0.24)
        const ratio = envelopes[k] / level
        g = Math.max(0.08, 1 - 1 / (1 + ratio * ratio))
      }
      if (p.kind === 'resonance') {
        let sum = 0
        for (let j = 2; j <= 7; j++) sum += (amp[k - j] ?? 0) + (amp[k + j] ?? 0)
        g = Math.max(0.15, Math.min(1, (0.01 + sum / 4) / (amp[k] + 1e-9)))
      }
      x[k] *= g
      y[k] *= g
      x[N - k] = x[k]
      y[N - k] = -y[k]
    }
    const a = frozen ? x.slice() : x,
      b = frozen ? y.slice() : y
    fft(a, b, true)
    for (let j = Math.max(0, -i); j < Math.min(N, input.length - i); j++)
      out[i + j] += (win[j] * a[j]) / (1.5 * N)
    if (frozen)
      for (let k = 1; k < N / 2; k++) {
        const a = x[k],
          b = y[k]
        switch (k % 4) {
          case 1:
            x[k] = -b
            y[k] = a
            break
          case 2:
            x[k] = -a
            y[k] = -b
            break
          case 3:
            x[k] = b
            y[k] = -a
        }
      }
  }
  for (let i = 0; i < input.length; i++) input[i] += p.amount * (out[i] - input[i])
}

export function alignPhase(reference: Float32Array, target: Float32Array, rate: number) {
  const max = Math.round(rate * 0.05)
  let at = 0,
    peak = 0
  for (let i = 0; i < reference.length; i++)
    if (Math.abs(reference[i]) > peak) {
      peak = Math.abs(reference[i])
      at = i
    }
  let best = 0,
    frames = 0
  const lo = Math.max(0, at - 1024),
    hi = Math.min(reference.length, at + 3072)
  for (let lag = -max; lag <= max; lag++) {
    let a = 0,
      b = 0,
      c = 0
    for (let i = Math.max(lo, -lag); i < Math.min(hi, target.length - lag); i++) {
      const l = reference[i],
        r = target[i + lag]
      a += l * l
      b += r * r
      c += l * r
    }
    const score = c / Math.sqrt(a * b + 1e-16)
    if (
      Math.abs(score) > Math.abs(best) + 1e-7 ||
      (Math.abs(score) === Math.abs(best) && Math.abs(lag) < Math.abs(frames))
    ) {
      best = score
      frames = lag
    }
  }
  return { delay: (-frames * 1000) / rate, invert: best < 0, correlation: Math.abs(best) }
}
export function processEffect(buf: AudioBuffer, p: Processor, key?: AudioBuffer) {
  if (!p.amount || p.bypass) return
  if (stageKinds.includes(p.kind))
    return makeStage(buf.sampleRate, p)(
      buf.getChannelData(0),
      buf.getChannelData(1),
      buf.length,
      key?.getChannelData(0),
      key?.getChannelData(1),
    )
  if (kernelKinds.includes(p.kind)) return renderInsert(buf, p, key)
  const rate = buf.sampleRate,
    L = buf.getChannelData(0),
    R = buf.getChannelData(1),
    mix = p.amount
  const kL = key?.getChannelData(0)
  if (p.kind === 'multiband') return multiband(buf, p)
  if (p.kind === 'earlyRoom') {
    reflections(buf, p)
    processRack(buf, { ...p, kind: 'chamber', amount: p.amount * 0.4 })
    return
  }
  if (p.kind === 'deHum') {
    rejectHum(L, rate, p)
    rejectHum(R, rate, p)
    return
  }
  if (p.kind === 'matchEq') {
    const bands = p.bands ?? [0, 1, 2, -1, 0, 1, -1, -2]
    spectral(L, rate, { ...p, kind: 'graphicEq', bands })
    spectral(R, rate, { ...p, kind: 'graphicEq', bands })
    return
  }
  if (p.kind === 'linearEq') {
    linearEq(L, rate, p)
    linearEq(R, rate, p)
    return
  }
  if (processRack(buf, p)) return
  if (p.kind === 'phase') {
    const corr = kL ? alignPhase(kL, L, rate) : undefined
    const d = Math.round(((p.delay ?? corr?.delay ?? 0) * rate) / 1000),
      sign = (p.invert ?? corr?.invert) ? -1 : 1
    for (const row of [L, R]) {
      const dry = row.slice()
      for (let i = 0; i < row.length; i++) row[i] += mix * (sign * (dry[i - d] ?? 0) - row[i])
    }
    return
  }
  if (
    ['formant', 'spectralRepair', 'breathControl', 'graphicEq', 'denoise', 'resonance', 'freeze'].includes(
      p.kind,
    )
  ) {
    spectral(L, rate, p)
    spectral(R, rate, p)
    return
  }
  if (p.kind !== 'reverb') throw Error('Unsupported processor ' + p.kind)
  const ring = [0.0297, 0.0371, 0.0411, 0.0437].map((delay) => new Float32Array(Math.round(rate * delay)))
  let slow = 0
  for (let i = 0; i < L.length; i++) {
    const dry = (L[i] + R[i]) * 0.5
    slow += (Math.max(Math.abs(L[i]), Math.abs(R[i])) - slow) * 0.0006
    for (let j = 0; j < ring.length; j++) {
      const line = ring[j],
        k = i % line.length,
        delayed = line[k]
      line[k] = dry + delayed * (0.78 - Math.min(0.32, slow * 0.75))
      const channels = j % 2 ? R : L
      channels[i] += (mix * delayed * 0.33) / (1 + slow * 8)
    }
  }
}
export function inspectSignal(id: string, buffer: AudioBuffer, ms = 0) {
  const jumps: { frame: number; channel: number; delta: number }[] = []
  let first = -1,
    peak = 0,
    invalid = 0,
    clipped = 0
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const row = buffer.getChannelData(ch)
    for (let i = 0; i < row.length; i++) {
      const a = Math.abs(row[i])
      if (i > 0 && jumps.length < 12 && Math.abs(row[i] - row[i - 1]) > 0.55)
        jumps.push({ frame: i, channel: ch, delta: row[i] - row[i - 1] })
      if (!Number.isFinite(a)) invalid++
      else {
        peak = Math.max(peak, a)
        if (a >= 1) clipped++
        else continue
      }
      if (first < 0 || i < first) first = i
    }
  }
  return {
    id,
    peak,
    invalid,
    clipped,
    jumps,
    firstSeconds: first < 0 ? null : first / buffer.sampleRate,
    renderMs: Math.round(ms * 100) / 100,
  }
}
export type Diagnostic = ReturnType<typeof inspectSignal>

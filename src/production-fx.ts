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

// Hann analysis + synthesis at 75% overlap. Both sides of every bin are
// changed together. A held spectrum advances by one hop between frames.
function spectral(input: Float32Array, rate: number, p: Processor) {
  const x = new Float64Array(N),
    y = x.slice(),
    out = new Float32Array(input.length),
    amp = new Float64Array(N / 2 + 1)
  const gains = Float64Array.from(amp, (_, k) =>
    pow((p.gain ?? -3) * Math.exp(-2 * Math.log2(Math.max(1, (k * rate) / N) / (p.frequency ?? 1000)) ** 2)),
  )
  let frozen = false
  for (let i = H - N; i < input.length; i += H) {
    if (!frozen) {
      for (let j = 0; j < N; j++) x[j] = (input[i + j] ?? 0) * win[j]
      y.fill(0)
      fft(x, y)
      if (p.kind === 'freeze' && i + N / 2 >= (p.at ?? 0.1) * rate) frozen = true
    }
    if (p.kind === 'resonance') for (let k = 0; k <= N / 2; k++) amp[k] = Math.hypot(x[k], y[k])
    for (let k = 1; k < N / 2; k++) {
      let g = 1
      if (p.kind === 'equalizer') g = gains[k]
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
  const rate = buf.sampleRate,
    L = buf.getChannelData(0),
    R = buf.getChannelData(1),
    mix = p.amount
  const kL = key?.getChannelData(0),
    kR = key?.getChannelData(1)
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
  if (p.kind === 'equalizer' || p.kind === 'resonance' || p.kind === 'freeze') {
    spectral(L, rate, p)
    spectral(R, rate, p)
    return
  }
  let fast = 0,
    slow = 0,
    env = p.kind === 'master' || p.kind === 'compressor' ? 1 : 0
  const drive = pow(p.gain ?? 6),
    fc = p.frequency ?? 130
  const lp = (f: number) => 1 - Math.exp((-tau * f) / rate)
  const a = lp(fc * 0.65),
    b = lp(fc * 1.45),
    mic = p.mic ?? 0.35,
    cab = lp((p.cabinet === 'closed' ? 2750 : p.cabinet === 'bright' ? 6800 : 4200) * (1.35 - mic))
  const state = [
    { low: 0, high: 0, cone: 0, mid: 0 },
    { low: 0, high: 0, cone: 0, mid: 0 },
  ]
  const ring =
    p.kind === 'reverb'
      ? [0.0297, 0.0371, 0.0411, 0.0437].map((delay) => new Float32Array(Math.round(rate * delay)))
      : []
  const threshold = pow(p.kind === 'master' ? -10 : (p.gain ?? -15))
  const ch = [L, R]
  for (let i = 0; i < L.length; i++) {
    const peak = Math.max(Math.abs(kL?.[i] ?? L[i]), Math.abs(kR?.[i] ?? R[i]))
    fast += (peak - fast) * (peak > fast ? 0.08 : 0.002)
    slow += (peak - slow) * 0.0006
    const need =
      p.kind === 'compressor' || p.kind === 'master'
        ? Math.min(1, (threshold / (fast + 1e-8)) ** 0.7)
        : Math.min(1, fast * 6)
    env += (need - env) * (need > env ? 0.002 : 0.016)
    let revL = 0,
      revR = 0
    if (ring.length) {
      const dry = (L[i] + R[i]) * 0.5
      for (let j = 0; j < ring.length; j++) {
        const line = ring[j],
          k = i % line.length
        const delayed = line[k]
        line[k] = dry + delayed * (0.78 - Math.min(0.32, slow * 0.75))
        if (j % 2) revR += delayed
        else revL += delayed
      }
    }
    for (let j = 0; j < 2; j++) {
      const row = ch[j],
        x = row[i],
        s = state[j]
      let y = x
      if (p.kind === 'sidechain') {
        s.low += a * (x - s.low)
        s.high += b * (x - s.high)
        y = x - (s.high - s.low) * env * 1.85
      } else if (p.kind === 'saturation') {
        const g = 1 + drive * (0.35 + Math.min(1, fast * 3))
        y = Math.tanh(g * x) / Math.sqrt(g)
      } else if (p.kind === 'transient') {
        const boost = Math.max(-1, Math.min(1, (fast - slow) / (slow + 0.015)))
        y = x * (1 + (drive - 1) * boost)
      } else if (p.kind === 'amp') {
        s.low += a * (x - s.low)
        const tube = Math.tanh((x - s.low * 0.6) * drive * 2 + 0.08) - Math.tanh(0.08)
        s.cone += cab * (tube - s.cone)
        s.mid += b * (s.cone - s.mid)
        y = (0.88 - 0.32 * mic) * s.cone + (0.06 + 0.24 * mic) * s.mid
      } else if (p.kind === 'reverb') {
        y = x + ((j ? revR : revL) * 0.33) / (1 + slow * 8)
      } else if (p.kind === 'compressor' || p.kind === 'master') {
        y = x * env * (p.kind === 'master' ? pow(p.gain ?? 1) : 1)
      }
      row[i] = x + (y - x) * mix
    }
  }
}
export function inspectSignal(id: string, buffer: AudioBuffer, ms = 0) {
  let first = -1,
    peak = 0,
    invalid = 0,
    clipped = 0
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const row = buffer.getChannelData(ch)
    for (let i = 0; i < row.length; i++) {
      const a = Math.abs(row[i])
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
    firstSeconds: first < 0 ? null : first / buffer.sampleRate,
    renderMs: Math.round(ms * 100) / 100,
  }
}
export type Diagnostic = ReturnType<typeof inspectSignal>

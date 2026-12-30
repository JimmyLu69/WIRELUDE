import type { PatchNode } from './patchTypes.ts'

// Evaluate the analog prototype at the bilinear-warped frequency. This also
// accounts for phase cancellation in the low-pass / dry crossfade.
export function referenceFilterDb(node: PatchNode, hz: number, sampleRate: number) {
  const p = node.params
  const warp = (f: number) => Math.tan(Math.PI * Math.min(f / sampleRate, 0.499999))
  const w = warp(hz)
  if (node.kind === 'basicEq') {
    let db = 0
    for (let i = 0; i < 8; ++i) {
      const gain = p['band' + (i + 1)] ?? 0
      const center = 40 * 2.2 ** i
      const ratio = w / warp(center)
      const re = 1 - ratio ** 2,
        im = ratio / 0.1
      const v = 10 ** (Math.abs(gain) / 20)
      db += Math.sign(gain) * 20 * Math.log10(Math.hypot(re, im * v) / Math.hypot(re, im))
    }
    return db
  }
  const butter = node.kind === 'butterworth'
  const cutoff = butter ? p.cutoff : p.frequency
  const dry = p.type === 0 ? Math.max(0, Math.min(1, (cutoff - 3000) / 1000)) : 0
  const center = butter ? Math.min(0.45 * sampleRate, Math.max(0.01 * sampleRate, cutoff)) : cutoff
  const x = w / warp(center)
  const x2 = x * x
  let nr = 1,
    ni = 0,
    dr = 1 - x2,
    di = x / p.q
  if (butter) {
    const z = x / (1 + 6 * p.q)
    di = dr * (0.765367 + 1.847759) * z
    dr = dr * dr - 0.765367 * 1.847759 * z * z
    nr = 0.5 * (p.type === 1 ? x2 * x2 : 1)
  } else {
    const v = 10 ** (Math.abs(p.gain) / 20)
    switch (p.type) {
      case 1:
        nr = -x2
        break
      case 2:
        nr = 0
        ni = di
        break
      case 3:
        nr = dr
        break
      case 4:
        nr = dr
        ni = di * v
        break
      case 5:
        nr = v - x2
        ni = di * Math.sqrt(v)
        break
      case 6:
        nr = 1 - x2 * v
        ni = di * Math.sqrt(v)
        break
      case 7:
        nr = dr
        ni = -di
        break
    }
    if (p.gain < 0 && p.type >= 4 && p.type <= 6) {
      ;[nr, ni, dr, di] = [dr, di, nr, ni]
    }
  }
  const top = Math.hypot((1 - dry) * nr + dry * dr, (1 - dry) * ni + dry * di)
  return 20 * Math.log10(Math.max(1e-8, top / Math.hypot(dr, di)))
}

export const filterWorklet = String.raw`
const filterAt = (values, index) => values.length === 1 ? values[0] : values[index]

// Express each numerator and denominator in the same three basis functions:
// (1+z^-1)^2, 1-z^-2 and (1-z^-1)^2. Cut and boost exchange polynomials.
class FilterSection {
  constructor() {
    this.state = new Float64Array(4)
  }
  set(type, hz, q, gain) {
    if (this.hz === hz && this.q === q && this.gain === gain && this.type === type) return
    this.hz = hz
    this.q = q
    this.gain = gain
    this.type = type
    const k = Math.tan(Math.PI * Math.min(hz / sr, 0.499999))
    const a = k * k, b = k / q
    let u = 0, v = 0, w = 0
    if (type === 0) u = a
    if (type === 1) w = 1
    if (type === 2) v = b
    if (type >= 3) {
      u = a
      w = 1
      const boost = Math.pow(10, Math.abs(gain) / 20)
      if (type === 4) v = b * boost
      if (type === 5 || type === 6) {
        v = b * Math.sqrt(boost)
        if (type === 5) u *= boost
        else w *= boost
      }
      if (type === 7) v = -b
    }
    const inverse = gain < 0 && type >= 4 && type <= 6
    const norm = 1 / (inverse ? u + v + w : a + b + 1)
    this.a0 = (inverse ? a + b + 1 : u + v + w) * norm
    this.a1 = 2 * (inverse ? a - 1 : u - w) * norm
    this.a2 = (inverse ? a - b + 1 : u - v + w) * norm
    this.b1 = 2 * (inverse ? u - w : a - 1) * norm
    this.b2 = (inverse ? u - v + w : a - b + 1) * norm
  }
  sample(input, ch) {
    const z = this.state
    const value = this.a0 * input + z[ch]
    if (!Number.isFinite(value) || Math.abs(value) > 1e9) {
      z[ch] = z[ch + 2] = 0
      return 0
    }
    z[ch] = this.a1 * input + z[ch + 2] - this.b1 * value
    z[ch + 2] = this.a2 * input - this.b2 * value
    return value
  }
}

class FilterKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.bank = Array.from({length: this.kind === 'basicEq' ? 8 : 2}, () => new FilterSection())
    this.bands = Array.from({length: 8}, (_, i) => ({
      key: 'band' + (i + 1),
      hz: Math.fround(40 * Math.fround(Math.pow(Math.fround(2.2), i))),
    }))
  }
  render(l, r, L, R, p, values) {
    if (this.kind === 'basicEq') {
      for (let b = 0; b < 8; ++b) {
        const section = this.bank[b], band = this.bands[b]
        section.set(4, band.hz, Math.fround(0.1), p[band.key] || 0)
        for (let i = 0; i < L.length; i++) {
          L[i] = section.sample(b ? L[i] : l[i], 0)
          R[i] = section.sample(b ? R[i] : r[i], 1)
        }
      }
      return
    }
    const butter = this.kind === 'butterworth'
    const a = this.bank[0], b = this.bank[1]
    for (let i = 0; i < L.length; ++i) {
      const q = filterAt(values.q, i)
      const f = filterAt(butter ? values.cutoff : values.frequency, i)
      const dry = p.type === 0 ? clamp((f - 3000) / 1000, 0, 1) : 0
      let x, y
      if (butter) {
        // Resonance reduces both pole-pair damping factors. The reference
        // attenuates its passband by 6 dB before the dry fade.
        const hz = clamp(f, sr * 0.01, sr * 0.45)
        const resonance = 1 + 6 * q
        a.set(p.type, hz, resonance / 0.765367, 0)
        b.set(p.type, hz, resonance / 1.847759, 0)
        x = b.sample(a.sample(0.5 * l[i], 0), 0)
        y = b.sample(a.sample(0.5 * r[i], 1), 1)
      } else {
        a.set(p.type, f, q, filterAt(values.gain, i))
        x = a.sample(l[i], 0)
        y = a.sample(r[i], 1)
      }
      L[i] = Math.fround(x) * (1 - dry) + l[i] * dry
      R[i] = Math.fround(y) * (1 - dry) + r[i] * dry
    }
  }
}

// Write complete quanta before looking backwards from the end of the block.
// The first repeat is centered, while the pan law weights only the signal
// returned to the shared history. Later taps therefore echo earlier taps.
class TapDelayKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.l = new Float32Array(Math.round(5 * sr))
    this.r = new Float32Array(this.l.length)
    this.pos = 0
    this.taps = [1, 2, 3, 4].map(n => ({
      t: 'time' + n, g: 'gain' + n, p: 'pan' + n, f: 'feedback' + n,
    }))
  }
  render(l, r, L, R, p, values) {
    const a = this.l, b = this.r, n = a.length
    const start = this.pos
    this.pos = (start + L.length) % n
    for (let i = 0; i < L.length; ++i) {
      const j = (start + i) % n
      a[j] = l[i]
      b[j] = r[i]
    }
    for (const tap of this.taps) {
      tap.time = values[tap.t]
      tap.gain = values[tap.g]
      tap.pan = values[tap.p]
      tap.feedback = values[tap.f]
    }
    const f = Math.fround
    for (let i = 0; i < L.length; ++i) {
      const dry = filterAt(values.dry, i), mix = filterAt(values.mix, i)
      let x = f(dry * l[i]), y = f(dry * r[i])
      const j = (start + i) % n
      for (let t = 0; t < 4; ++t) {
        const tap = this.taps[t]
        const gain = filterAt(tap.gain, i)
        if (!gain) continue
        const ms = f(filterAt(tap.time, i) * 1000)
        const frames = Math.max(L.length, f(ms * sr / 1000))
        const ago = clamp(frames - i, 0.1, n - 2)
        const d = Math.floor(ago), frac = ago - d
        const u = (this.pos - d + n) % n
        const v = u === 0 ? n - 1 : u - 1
        const left = f(gain * f(f(a[u] * (1 - frac)) + f(a[v] * frac)))
        const right = f(gain * f(f(b[u] * (1 - frac)) + f(b[v] * frac)))
        x = f(x + left)
        y = f(y + right)
        const balance = filterAt(tap.pan, i), feed = filterAt(tap.feedback, i)
        a[j] += f(f(left * feed) * f(1 - balance))
        b[j] += f(f(right * feed) * f(1 + balance))
      }
      // Several hot taps can sum to a loop gain above one. Keep normal
      // returns linear and bound only overdriven feedback in the buffer.
      if (Math.abs(a[j]) > 2) a[j] = Math.sign(a[j]) * (2 + Math.tanh(Math.abs(a[j]) - 2))
      if (Math.abs(b[j]) > 2) b[j] = Math.sign(b[j]) * (2 + Math.tanh(Math.abs(b[j]) - 2))
      L[i] = l[i] * (1 - mix) + x * mix
      R[i] = r[i] * (1 - mix) + y * mix
    }
  }
}
`

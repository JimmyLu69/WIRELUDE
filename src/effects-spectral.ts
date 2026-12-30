// AudioWorklet source. Reuse the vocoder's FFT and window tables.
export const spectralWorklet = String.raw`
class SpectralFilter extends Spectrum {
  frame(p) {
    const { ar, ai, pos, win } = this
    ai.fill(0)
    for (let j = 0; j < 1024; j++) ar[j] = this.a[(pos + j) & 1023] * win[j]
    this.fft(ar, ai, -1)
    const angle = (p.phase * Math.PI) / 180
    const c = Math.cos(angle),
      s = Math.sin(angle)
    const gate = p.floor <= -99.99 ? 0 : 326 * Math.pow(10, p.floor / 20)
    for (let j = 0; j <= 512; j++) {
      const x = ar[j],
        y = ai[j]
      const tilt = clamp(p.tilt * Math.log2(Math.max(20, (j * sr) / 1024) / p.pivot), -60, 18)
      const gain = p.level * Math.pow(10, tilt / 20)
      const pass = gate ? clamp(Math.sqrt(x * x + y * y) / gate - 0.5, 0, 1) : 1
      // Mix before synthesis: both paths have the same group delay.
      const g = gain * pass * p.mix,
        dry = p.aligned ? 0 : 1 - p.mix
      ar[j] = x * dry + g * (c * x - s * y)
      ai[j] = y * dry + g * (s * x + c * y)
      if (j === 0 || j === 512) ai[j] = 0
      else {
        ar[1024 - j] = ar[j]
        ai[1024 - j] = -ai[j]
      }
    }
    this.fft(ar, ai, 1)
    for (let j = 0; j < 1024; j++) this.out[(pos + j) & 1023] += (ar[j] * win[j]) / 2048
  }
  filter(input, p) {
    const k = this.pos,
      y = this.out[k]
    this.out[k] = 0
    this.a[k] = input * p.preamp
    this.pos = (k + 1) & 1023
    if (!(this.pos & 255)) this.frame(p)
    return y + (p.aligned ? input * p.preamp * (1 - p.mix) : 0)
  }
}

class SpectralKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.left = new SpectralFilter()
    this.right = new SpectralFilter()
  }
  render(l, r, L, R, p) {
    for (let i = 0; i < L.length; i++) {
      L[i] = this.left.filter(l[i], p)
      R[i] = this.right.filter(r[i], p)
    }
  }
}

// Detect strong local maxima, estimate sub-bin frequency from inter-frame phase,
// then assign each peak to its nearest continuing sinusoidal voice.
class AdditiveKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.fft = new Spectrum()
    this.phase = new Float32Array(513)
    this.mag = new Float32Array(513)
    this.previous = new Float32Array(513)
    this.hop = 0
    this.peaks = new Uint16Array(32)
    this.osc = Array.from({ length: 32 }, () => ({
      frequency: 0,
      target: 0,
      phase: 0,
      gain: 0,
      amp: 0,
    }))
  }
  // An inverse transform is a sum of 512 sinusoidal components. Keep the
  // measured complex amplitudes and rotate remapped bins by the accumulated
  // hop phase before adding consecutive Hann-windowed frames.
  renderBins(p) {
    const { ar, ai, br, bi, pos, out } = this.fft
    const bins = Math.round(p.bins),
      factor = Math.pow(2, p.shift / 12)
    const gate = 256 * Math.pow(10, p.threshold / 20)
    br.fill(0)
    bi.fill(0)
    for (let k = 1; k <= bins; k++) {
      const j = Math.round(k * factor)
      if (!j || j > 512 || ar[k] * ar[k] + ai[k] * ai[k] < gate * gate) continue
      const phase = tau * (p.phase / 360 + ((j - k) * this.hop) / 4)
      const c = Math.cos(phase),
        s = Math.sin(phase)
      br[j] += c * ar[k] - s * ai[k]
      bi[j] += s * ar[k] + c * ai[k]
      br[1024 - j] = br[j]
      bi[1024 - j] = -bi[j]
    }
    bi[512] = 0
    this.fft.fft(br, bi, 1)
    for (let i = 0; i < 1024; i++) out[(pos + i) & 1023] += br[i] / 2048
    this.hop = (this.hop + 1) % 4
  }
  analyse(p) {
    const { ar, ai, pos, a, win } = this.fft
    ai.fill(0)
    for (let i = 0; i < 1024; i++) ar[i] = a[(pos + i) & 1023] * win[i] * win[i]
    this.fft.fft(ar, ai, -1)
    if (p.method) return this.renderBins(p)
    const mag = this.mag,
      peaks = this.peaks
    const cutoff = Math.pow(10, p.threshold / 20),
      limit = Math.round(p.partials)
    let count = 0
    for (let k = 0; k < 513; k++) mag[k] = Math.sqrt(ar[k] * ar[k] + ai[k] * ai[k]) / 256
    for (let k = 1; k < 512; k++) {
      if (mag[k] < cutoff || mag[k] <= mag[k - 1] || mag[k] < mag[k + 1]) continue
      if (count === limit && mag[k] <= mag[peaks[count - 1]]) continue
      let i = Math.min(count, limit - 1)
      while (i > 0 && mag[k] > mag[peaks[i - 1]]) {
        peaks[i] = peaks[i - 1]
        i--
      }
      peaks[i] = k
      count = Math.min(limit, count + 1)
    }
    for (const v of this.osc) v.gain = 0
    const factor = Math.pow(2, p.shift / 12)
    for (let i = 0; i < count; i++) {
      const k = peaks[i]
      const angle = Math.atan2(ai[k], ar[k])
      const advance = angle - this.phase[k] - (tau * k) / 4
      const shift = ((wrap(advance + Math.PI, tau) - Math.PI) * 4) / tau
      const m = Math.log(mag[k])
      const lo = Math.log(Math.max(mag[k - 1], 1e-12)),
        hi = Math.log(Math.max(mag[k + 1], 1e-12))
      const interp = clamp((lo - hi) / (2 * (lo + hi - 2 * m)), -0.5, 0.5)
      const dx = this.previous[k] > cutoff && Math.abs(shift - interp) < 0.55 ? shift : interp
      const f = ((k + dx) * factor) / 1024
      if (f >= 0.485 || f < 18 / sr) continue
      let next = null,
        weak = null,
        distance = (1.8 * factor) / 1024
      for (const v of this.osc) {
        if (v.gain) continue
        const d = Math.abs(f - v.target)
        if (v.amp > 1e-5 && d < distance) {
          next = v
          distance = d
        }
        if (!weak || v.amp < weak.amp) weak = v
      }
      const v = next || weak
      if (!v) continue
      if (!next && v.amp < 1e-5) {
        v.frequency = f
        v.phase = angle / tau
      }
      v.target = f
      v.gain = Math.exp(m - 0.25 * (lo - hi) * interp)
    }
    for (let i = 0; i < 513; i++) this.phase[i] = Math.atan2(ai[i], ar[i])
    this.previous.set(mag)
  }
  render(l, r, L, R, p) {
    const t = this.fft,
      glide = 1 - Math.exp(-1 / (sr * p.glide))
    const attack = 1 - Math.exp(-1 / (sr * 0.005)),
      release = 1 - Math.exp(-4 / (sr * p.release))
    for (let i = 0; i < L.length; i++) {
      let sum = t.out[t.pos]
      t.out[t.pos] = 0
      t.a[t.pos] = (l[i] + r[i]) * 0.5 * p.preamp
      t.pos = (t.pos + 1) & 1023
      if (!(t.pos & 255)) this.analyse(p)
      for (let j = 0; !p.method && j < this.osc.length; j++) {
        const v = this.osc[j]
        if (!v.gain && v.amp < 1e-6) continue
        v.amp += (v.gain - v.amp) * (v.gain > v.amp ? attack : release)
        v.frequency += (v.target - v.frequency) * glide
        v.phase += v.frequency
        if (v.phase >= 1) v.phase--
        sum += v.amp * Math.cos(tau * (v.phase + p.phase / 360))
      }
      const wet = sum * p.level * p.mix
      L[i] = l[i] * (1 - p.mix) + wet
      R[i] = r[i] * (1 - p.mix) + wet
    }
  }
}
`

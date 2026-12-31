export const timeWorklet = String.raw`
// Topology-preserving state variable filters. The two fourth-order crossover
// outputs sum to a second-order all-pass. Match that phase on the unsplit low path.
class Crossover {
  constructor() {
    this.a = this.b = this.c = this.d = 0
    this.low = this.high = 0
  }
  split(x, g) {
    const c = 1 / (1 + g * (Math.SQRT2 + g))
    const band = (this.a + g * (x - this.b)) * c,
      low = this.b + g * band
    this.a = 2 * band - this.a
    this.b = 2 * low - this.b
    const pass = x - 2 * Math.SQRT2 * band
    const b2 = (this.c + g * (low - this.d)) * c
    this.low = this.d + g * b2
    this.c = 2 * b2 - this.c
    this.d = 2 * this.low - this.d
    this.high = pass - this.low
  }
  allpass(x, g) {
    const band = (this.a + g * (x - this.b)) / (1 + g * (Math.SQRT2 + g)),
      low = this.b + g * band
    this.a = 2 * band - this.a
    this.b = 2 * low - this.b
    return x - 2 * Math.SQRT2 * band
  }
}
class BandSet {
  constructor(n) {
    this.splitters = Array.from({ length: n - 1 }, () => new Crossover())
    this.align = Array.from({ length: n - 1 }, (_, i) =>
      Array.from({ length: n - 2 - i }, () => new Crossover()),
    )
    this.x = new Float64Array(n)
  }
  split(x, cuts) {
    for (let i = 0; i < cuts.length; i++) {
      const band = this.splitters[i]
      band.split(x, cuts[i])
      x = band.high
      let y = band.low
      for (let j = i + 1; j < cuts.length; j++) y = this.align[i][j - i - 1].allpass(y, cuts[j])
      this.x[i] = y
    }
    this.x[cuts.length] = x
  }
}
class DynamicsKernel extends SignalKernel {
  constructor(options) {
    super(options)
    const n = Math.round(this.p.bands)
    this.left = new BandSet(n)
    this.right = new BandSet(n)
    this.cuts = new Float64Array(n - 1)
    this.envelopes = Array.from({ length: n }, (_, i) =>
      n === 1 ? 'mid' : i === 0 ? 'low' : i === n - 1 ? 'high' : 'mid',
    ).map((name) => ({
      threshold: name + 'Threshold',
      trim: name + 'Gain',
      peak: 0,
      gain: 1,
      limit: 1,
      makeup: 1,
    }))
  }
  render(l, r, L, R, p) {
    const count = this.cuts.length
    for (let i = 0; i < count; i++) {
      const f = p.lowCut * Math.pow(p.highCut / p.lowCut, count === 1 ? 0.5 : i / (count - 1))
      this.cuts[i] = Math.tan(Math.PI * Math.min(f / sr, 0.46))
    }
    const attack = 1 - Math.exp(-1 / (sr * p.attack)),
      release = 1 - Math.exp(-1 / (sr * p.release))
    const decay = Math.exp(-1 / (sr * p.ring)),
      power = 1 - 1 / p.ratio
    for (const band of this.envelopes) {
      band.limit = Math.min(p.ceiling, Math.pow(10, p[band.threshold] / 20))
      band.makeup = Math.pow(10, p[band.trim] / 20)
    }
    for (let i = 0; i < L.length; i++) {
      this.left.split(l[i], this.cuts)
      this.right.split(r[i], this.cuts)
      let x = 0,
        y = 0
      for (let b = 0; b <= count; b++) {
        const left = this.left.x[b],
          right = this.right.x[b],
          band = this.envelopes[b]
        band.peak = Math.max(Math.abs(left), Math.abs(right), band.peak * decay)
        const target = band.peak > band.limit ? Math.pow(band.limit / band.peak, power) : 1
        band.gain += (target - band.gain) * (target < band.gain ? attack : release)
        const gain = 1 + p.mix * (band.gain * band.makeup - 1)
        x += left * gain
        y += right * gain
      }
      L[i] = x
      R[i] = y
    }
  }
}

// Dual moving taps with complementary fades. One head masks the other
// as it crosses the circular buffer boundary at half or quarter speed.
class SlowLayersKernel extends SignalKernel {
  constructor(options) {
    super(options)
    const { beatsPerBar, start, offsetSeconds } = options.processorOptions
    this.size = Math.min(
      4700000,
      Math.round((sr * 60 * (this.p.method ? this.p.bars * beatsPerBar : this.p.beats)) / this.bpm),
    )
    this.clock = frameTracker(sr, options.processorOptions.createdAtFrame)
    this.start = Math.round(start * sr)
    this.elapsed = Math.round(offsetSeconds * sr)
    this.volume = this.p.level
    this.l = new Float32Array(this.size + 4)
    this.r = new Float32Array(this.size + 4)
    this.index = 0
    this.half = this.quarter = 0
    this.clearing = false
  }
  layer(a, k, u, v) {
    const n = this.size
    const m = 0.5 - 0.5 * Math.cos(tau * u),
      q = 0.5 - 0.5 * Math.cos(tau * v)
    return (
      this.p.half * (m * read(a, k - n * u) + (1 - m) * read(a, k - n * ((u + 0.5) % 1))) +
      this.p.quarter * (q * read(a, k - n * v) + (1 - q) * read(a, k - n * ((v + 0.5) % 1)))
    )
  }
  render(l, r, L, R, p) {
    const clear = p.clear >= 0.5
    if (clear && !this.clearing) {
      this.l.fill(0)
      this.r.fill(0)
      this.index = this.half = this.quarter = 0
      this.elapsed = 0
    }
    this.clearing = clear
    const frame = this.clock.observe(currentFrame, L.length)
    for (let i = 0; i < L.length; i++) {
      if (frame + i < this.start) continue
      this.volume += (p.level - this.volume) * Math.min(1, 180 / sr)
      if (p.method) {
        const k = this.elapsed % this.size
        if (!clear) {
          this.l[k] = clamp(this.l[k] * p.retain + p.feed * l[i], -1, 1)
          this.r[k] = clamp(this.r[k] * p.retain + p.feed * r[i], -1, 1)
        }
        const x = this.stack(this.l, p) + (1 - p.feed) * l[i]
        const y = this.stack(this.r, p) + (1 - p.feed) * r[i]
        L[i] = l[i] * (1 - p.mix) + this.volume * x * p.mix
        R[i] = r[i] * (1 - p.mix) + this.volume * y * p.mix
        this.elapsed++
        continue
      }
      const k = this.index
      const x = this.layer(this.l, k - 2, this.half, this.quarter)
      const y = this.layer(this.r, k - 2, this.half, this.quarter)
      if (!clear) {
        this.l[k] = Math.tanh(l[i] * p.feed + x * p.retain * 0.5)
        this.r[k] = Math.tanh(r[i] * p.feed + y * p.retain * 0.5)
      }
      this.half = (this.half + 0.5 / this.size) % 1
      this.quarter = (this.quarter + 0.75 / this.size) % 1
      this.index = (k + 1) % this.l.length
      L[i] = l[i] + (x * this.volume - l[i]) * p.mix
      R[i] = r[i] + (y * this.volume - r[i]) * p.mix
    }
  }
  stack(a, p) {
    const t = this.elapsed,
      n = this.size
    return (
      p.normal * a[t % n] +
      p.half * read(a, t / 2, n) +
      p.quarter * read(a, t / 4, n) +
      p.eighth * read(a, t / 8, n)
    )
  }
}
`

// Original delay lengths, coefficient mapping and stereo decorrelation. No
// sampled impulse response or copied reverb source is embedded in the graph.
export const roomWorklet = String.raw`
class RoomPath {
  constructor(side) {
    const delay = (ms, i) => ({
      a: new Float32Array(Math.round((ms + side * (0.31 + 0.091 * i)) * 0.001 * sr)),
      k: 0,
      memory: 0,
      feedback: 0,
    })
    this.combs = [23.7, 25.9, 27.8, 30.1, 31.9, 34.6, 37.3, 40.2].map(delay)
    this.diffuse = [8.93, 6.71, 4.13, 1.83].map(delay)
    this.tone = 0
  }
  set(seconds) {
    for (const line of this.combs) line.feedback = Math.pow(0.001, line.a.length / (sr * seconds))
  }
  sample(input, damp, tone) {
    let x = 0
    for (let i = 0; i < this.combs.length; i++) {
      const d = this.combs[i],
        delayed = d.a[d.k]
      d.memory += (1 - damp) * (delayed - d.memory)
      d.a[d.k] = input + d.memory * d.feedback
      d.k = (d.k + 1) % d.a.length
      x += delayed * 0.13
    }
    for (let i = 0; i < this.diffuse.length; i++) {
      const d = this.diffuse[i],
        delayed = d.a[d.k]
      const y = delayed - x * 0.58
      d.a[d.k] = x + 0.58 * y
      d.k = (d.k + 1) % d.a.length
      x = y
    }
    this.tone += tone * (x - this.tone)
    return this.tone
  }
}
class RoomKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.a = new RoomPath(0)
    this.b = new RoomPath(1)
    this.pre = new Float32Array(Math.ceil(sr * 0.3) + 2)
    this.k = 0
  }
  render(l, r, L, R, p) {
    const seconds = p.decay * Math.pow(2, 3 * (p.room - 0.5))
    this.a.set(seconds)
    this.b.set(seconds)
    const damping = Math.pow(p.damp, 0.65) * 0.965
    const tone = 1 - Math.exp((-tau * p.tone) / sr)
    for (let i = 0; i < L.length; i++) {
      this.pre[this.k] = (l[i] + r[i]) * 0.5
      const input = read(this.pre, this.k - p.predelay * sr)
      this.k = (this.k + 1) % this.pre.length
      const x = this.a.sample(input, damping, tone),
        y = this.b.sample(input, damping, tone)
      const mid = (x + y) * 0.5,
        side = (x - y) * p.width * 0.5
      L[i] = l[i] * (1 - p.mix) * p.dry + (mid + side) * p.mix * p.wet
      R[i] = r[i] * (1 - p.mix) * p.dry + (mid - side) * p.mix * p.wet
    }
  }
}
`

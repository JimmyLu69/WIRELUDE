// Relative pitch only. The DVS path measures quarter turns of the stereo
// vector. It does not read or depend on any record's absolute position code.
export const vinylWorklet = String.raw`
class Platter {
  constructor() {
    this.biasL = this.biasR = 0
    this.highL = this.highR = false
    this.dc = 1 / (1 + 0.001 * sampleRate)
    this.lastAxis = this.direction = this.run = this.hold = 0
    this.spacing = this.age = 0
    this.error = this.hz = 0
  }
  observe(left, right) {
    // Keep the line input in signed PCM units with 16 fractional bits for
    // the local baselines. Saturate positive full scale instead of wrapping.
    const a = Math.trunc(Math.max(-32768, Math.min(32767, left * 32768))) * 65536
    const b = Math.trunc(Math.max(-32768, Math.min(32767, right * 32768))) * 65536
    const threshold = 128 * 65536
    const l = this.highL ? a >= this.biasL - threshold : a > this.biasL + threshold
    const r = this.highR ? b >= this.biasR - threshold : b > this.biasR + threshold
    this.biasL = Math.trunc(this.biasL + (a - this.biasL) * this.dc)
    this.biasR = Math.trunc(this.biasR + (b - this.biasR) * this.dc)
    const mask = Number(l !== this.highL) + 2 * Number(r !== this.highR)
    this.highL = l
    this.highR = r

    // Right leads left at forward speed. Sign comes from winding order,
    // so channel gain imbalance and amplitude-coded cycles do not scale CV.
    let turn = 0
    if (this.hold > 0) this.hold--
    this.age++
    if (mask) {
      turn = (mask === 1) === (l === r) ? 1 : -1
      const regular = this.spacing <= this.age * 4 && this.age <= this.spacing * 4
      if (mask === 3) this.run = 0
      else if (this.direction === turn && mask !== this.lastAxis && regular) this.run++
      else this.run = 1
      this.spacing = this.age
      this.age = 0
      this.lastAxis = mask
      this.direction = turn
      // Require two ordered rotations before accepting a stereo source.
      // Bridge short dropouts and the ambiguous instant during a reversal.
      if (this.run >= 8) this.hold = Math.round(sampleRate * 0.02)
    }
    if (!this.hold && !mask && this.run >= 8) this.run = 0

    // Second-order velocity observer in Hz. Accumulate the signed difference
    // between measured and predicted rotation with a damped position error.
    const residual = this.error + turn * sampleRate * 0.25 - this.hz
    this.error = residual * (511 / 512)
    this.hz += residual / 131072
  }
}

class SpeedReader extends AudioWorkletProcessor {
  constructor({ processorOptions: p }) {
    super()
    this.dvs = p.deck >= 3
    this.learn = p.deck === 1 || p.deck === 3
    this.reference = p.reference * (this.dvs && p.polarity ? -1 : 1)
    this.smooth = 1 - Math.exp(-1 / (sampleRate * p.time))
    this.phase = this.speed = this.frames = 0
    this.left = this.right = this.steady = 0
    this.signal = false
    this.platter = new Platter()
    this.test = null
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.done = true
      else if (this.dvs && (data === null || (Number.isFinite(data) && Math.abs(data) <= 4000))) {
        if ((data === null) !== (this.test === null)) {
          this.platter = new Platter()
          this.steady = this.phase = 0
        }
        this.test = data
        this.steady = 0
      }
    }
  }
  process(inputs, outputs) {
    if (this.done) return false
    const [l, r] = inputs[0], out = outputs[0][0]
    const tau = 2 * Math.PI
    for (let i = 0; i < out.length; i++) {
      let a = l?.[i] || 0, b = r?.[i] || 0
      if (this.test !== null) {
        // Deliberately internal: no audio output and no saved test source.
        a = this.test ? 0.28 * Math.sin(this.phase) : 0
        b = this.test ? 0.28 * Math.cos(this.phase) : 0
        this.phase = (this.phase + tau * this.test / sampleRate) % tau
      }
      this.left = Math.max(this.left, Math.abs(a))
      this.right = Math.max(this.right, Math.abs(b))
      if (this.dvs) {
        const tracker = this.platter
        tracker.observe(a, b)
        this.signal = tracker.hold > 0 && Math.abs(tracker.hz) > 1
        this.speed = this.signal ? tracker.hz : 0
        if (this.learn && this.signal) this.reference = this.speed
        out[i] = this.learn ? 1 : this.signal ? this.speed / this.reference : 0.0001
      } else {
        // Existing phase modes use the opposite channel convention.
        const active = a * a + b * b > 0.00001
        const phase = Math.atan2(b, a)
        const d = phase - this.phase
        const hz = active && this.signal ? Math.atan2(Math.sin(d), Math.cos(d)) * sampleRate / tau : 0
        this.phase = phase
        this.signal = active
        this.speed += this.smooth * (hz - this.speed)
        if (this.learn && Math.abs(this.speed) > 80) this.reference = Math.abs(this.speed)
        out[i] = Math.abs(this.speed) < 1 ? 0.0001 : Math.max(-8, Math.min(8, this.speed / this.reference))
      }
      this.steady = this.signal ? this.steady + 1 : 0
    }
    if ((this.frames += out.length) >= sampleRate / 12) {
      this.frames = 0
      const settled = Math.abs(this.speed - this.previousSpeed) < Math.max(0.2, 0.002 * Math.abs(this.speed))
      this.previousSpeed = this.speed
      this.port.postMessage({
        reference: this.reference, speed: this.speed, ratio: out[out.length - 1],
        signal: this.signal, ready: this.steady > sampleRate * 0.1 && (!this.dvs || settled),
        left: this.left, right: this.right, test: this.test,
      })
      this.left = this.right = 0
    }
    return true
  }
}
registerProcessor('wirelude-vinyl', SpeedReader)
`

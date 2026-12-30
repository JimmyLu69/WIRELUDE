// The DSP classes run in the embedded AudioWorklet scope.
export const pitchWorklet = String.raw`
class SignalKernel extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { initial, kind, bpm } = options.processorOptions
    this.p = initial
    this.keys = Object.keys(initial)
    this.kind = kind
    this.bpm = bpm
    this.done = false
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.done = true
    }
  }
  process(inputs, outputs, values) {
    if (this.done) return false
    for (const key of this.keys) this.p[key] = values[key][0]
    const input = inputs[0],
      output = outputs[0]
    // Empty output channels start at zero. Continue rendering releases and tails.
    this.render(
      input[0] || output[0],
      input[1] || input[0] || output[1],
      output[0],
      output[1],
      this.p,
      values,
    )
    return true
  }
}

// Monophonic difference-function tracker. Compare equal-length windows on a
// decimated signal, locate the first deep valley and refine the lag by parabola.
class PeriodTracker {
  constructor() {
    this.stride = Math.max(1, Math.round(sr / 9600))
    this.rate = sr / this.stride
    this.longest = Math.ceil(this.rate / 60)
    this.shortest = Math.max(2, Math.floor(this.rate / 1100))
    this.hop = Math.ceil(this.rate * 0.008)
    this.length = this.longest * 2 + 2
    this.history = new Float32Array(this.length * 2)
    this.delta = new Float32Array(this.longest + 2)
    this.dc = this.low = this.sum = this.count = this.index = this.samples = 0
    this.hz = 0
    this.pole = 1 - Math.exp((-tau * this.rate * 0.24) / sr)
  }
  push(x) {
    this.dc += (x - this.dc) * (140 / sr)
    this.low += (x - this.dc - this.low) * this.pole
    this.sum += this.low
    if (++this.count !== this.stride) return false
    const n = this.length
    this.history[this.index] = this.history[this.index + n] = this.sum / this.stride
    this.index = (this.index + 1) % n
    this.sum = this.count = 0
    if (++this.samples < n) return false
    this.samples -= this.hop
    this.hz = this.detect()
    return true
  }
  detect() {
    const d = this.delta,
      h = this.history,
      n = this.longest
    const start = this.index + this.length - n
    let energy = 0
    for (let j = start; j < start + n; j++) energy += h[j] * h[j]
    if (energy < n * 0.00000004) return 0
    let acc = 0,
      earlier = 0,
      previous = 0
    d[0] = 1
    for (let lag = 1; lag <= n + 1; lag++) {
      let sum = 0
      for (let j = start; j < start + n; j++) {
        const diff = h[j] - h[j - lag]
        sum += diff * diff
      }
      acc += sum
      d[lag] = (sum * lag) / Math.max(acc, 1e-15)
      const k = lag - 1
      // Normalization helps find the first valid period but biases small
      // fractional lags. Interpolate the unnormalized local minimum instead.
      if (k >= this.shortest && d[k] <= 0.16 && previous < earlier && previous <= sum) {
        const slope = (earlier - sum) / (2 * (earlier + sum - 2 * previous))
        const hz = this.rate / (k + clamp(slope, -0.5, 0.5))
        return hz >= 60 && hz < 1100 ? hz : 0
      }
      earlier = previous
      previous = sum
    }
    return 0
  }
}
const scales = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  [0, 2, 4, 5, 7, 9, 11],
  [0, 2, 3, 5, 7, 8, 10],
  [0, 2, 4, 7, 9],
  [0, 3, 5, 7, 10],
]
function correction(hz, p) {
  const note = 69 + 12 * Math.log2(hz / p.tuning)
  const held = Math.round(p.note)
  const allowed =
    held >= 0
      ? [held]
      : p.scale === 5
        ? scales[0].filter((i) => p['tone' + i] >= 0.5)
        : scales[Math.round(p.scale)]
  if (!allowed.length) return 1
  const root = held >= 0 || p.scale === 5 ? 0 : p.root
  let diff = 12,
    closest = 0
  for (let i = 0; i < allowed.length; i++) {
    const distance = wrap(root + allowed[i] - note + 6, 12) - 6
    if (Math.abs(distance) < Math.abs(diff)) {
      diff = distance
      closest = i
    }
  }
  const step = (i) => allowed[wrap(i, allowed.length)] + 12 * Math.floor(i / allowed.length)
  const move = step(closest + p.degrees + p.warp) - step(closest) - step(p.warp) + step(0)
  return Math.pow(2, (diff * p.amount + p.shift + move) / 12)
}

// Transfer a slowly varying spectral envelope from the unshifted input.
// No external model, impulse response or recorded vocal is involved.
class FormantFilter extends Spectrum {
  constructor() {
    super()
    this.inputEnergy = new Float64Array(514)
    this.shiftedEnergy = new Float64Array(514)
    this.curve = new Float32Array(513).fill(1)
  }
  frame(warp) {
    const { ar, ai, br, bi, win, pos, inputEnergy: a, shiftedEnergy: b } = this
    ai.fill(0)
    bi.fill(0)
    for (let i = 0; i < 1024; i++) {
      ar[i] = this.a[(pos + i) & 1023] * win[i]
      br[i] = this.b[(pos + i) & 1023] * win[i]
    }
    this.fft(ar, ai, -1)
    this.fft(br, bi, -1)
    for (let i = 0; i <= 512; i++) {
      a[i + 1] = a[i] + ar[i] * ar[i] + ai[i] * ai[i]
      b[i + 1] = b[i] + br[i] * br[i] + bi[i] * bi[i]
    }
    const scale = Math.pow(2, -warp / 12)
    for (let i = 1; i < 512; i++) {
      const width = Math.max(5, Math.round(i * 0.085))
      const j = Math.min(512, Math.round(i * scale))
      const ref = a[Math.min(513, j + width + 1)] - a[Math.max(0, j - width)]
      const wet = b[Math.min(513, i + width + 1)] - b[Math.max(0, i - width)]
      const target = clamp(Math.sqrt((ref + 0.02) / (wet + 0.02)), 0.28, 3.6)
      this.curve[i] += 0.38 * (target - this.curve[i])
      br[i] *= this.curve[i]
      bi[i] *= this.curve[i]
      br[1024 - i] = br[i]
      bi[1024 - i] = -bi[i]
    }
    this.fft(br, bi, 1)
    for (let i = 0; i < 1024; i++) this.out[(pos + i) & 1023] += (br[i] * win[i]) / 2048
  }
  shape(original, wet, warp) {
    const k = this.pos,
      val = this.out[k]
    this.out[k] = 0
    this.a[k] = original
    this.b[k] = wet
    this.pos = (k + 1) & 1023
    if (!(this.pos & 255)) this.frame(warp)
    return val
  }
}

// A packed complex transform holds two independent real channels. The same
// phase rotation is used on both, even for hard-panned or anti-phase sources.
// All transpositions accumulate into one stereo spectrum before synthesis.
class StereoShift extends Spectrum {
  constructor(latency = 0) {
    // Keep ~42 ms of history as sample rate increases. A fixed 1024-sample
    // frame at 96 kHz merges neighboring tones of a middle-register triad.
    // Monitoring trades low-register separation for one quarter of the
    // frame delay. Keep all four overlaps and the stereo phase relationship.
    const full = sr > 64000 ? 4096 : sr > 32000 ? 2048 : 1024
    const n = latency === 1 ? full / 4 : full
    super(n)
    this.n = n
    this.rightOut = new Float32Array(n)
    this.lastR = new Float32Array(n)
    this.lastI = new Float32Array(n)
    this.energy = new Float32Array(n / 2 + 1)
    this.peaks = new Uint16Array(n / 2 + 1)
    this.seen = false
    this.fade = 1 / Math.round(.006 * sr)
    this.warmup = 0
    for (let k = 0; k < n; k++) this.win[k] *= this.win[k]
  }
  voice() {
    return { phase: new Float64Array(this.n / 2 + 1), amp: 0, ratio: 1 }
  }
  transpose(l, r, voices, ratio, dryL=l, dryR=r) {
    // Exact unison has no latency. When automation leaves it, continue
    // passing the input until the overlap buffer holds a complete frame.
    // On the return trip, keep the last ratio alive until the fade ends.
    const shifted = Math.abs(ratio - 1) >= 1e-6
    if (this.blend === undefined) this.blend = shifted ? 1 : 0
    if (shifted) {
      if (!this.blend && !this.warmup) this.warmup = this.n
      voices[0].ratio = ratio
      if (this.warmup) this.warmup--
      if (!this.warmup) this.blend = Math.min(1, this.blend + this.fade)
    } else {
      this.warmup = 0
      this.blend = Math.max(0, this.blend - this.fade)
      if (!this.blend) voices[0].ratio = 1
    }
    this.step(l, r, voices)
    if (this.blend < 1) {
      const w = this.blend * this.blend * (3 - 2 * this.blend)
      this.left = dryL + (this.left - dryL) * w
      this.right = dryR + (this.right - dryR) * w
    }
  }
  step(l, r, voices) {
    const i = this.pos
    this.a[i] = l
    this.b[i] = r
    this.left = this.out[i]
    this.right = this.rightOut[i]
    this.out[i] = this.rightOut[i] = 0
    this.pos = (i + 1) & (this.n - 1)
    if (!(this.pos & (this.n / 4 - 1))) this.shift(voices)
  }
  shift(voices) {
    let active = false
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v]
      voice.shifted = voice.amp >= 1e-5 && Math.abs(voice.ratio - 1) >= 1e-6
      if (voice.shifted) active = true
    }
    if (!active) {
      this.seen = false
      return
    }
    const { ar, ai, br, bi, lastR, lastI, win, pos, energy, peaks, n } = this
    const mask = n - 1, half = n / 2
    let power = 0, strongest = 0
    for (let j = 0; j < n; j++) {
      const i = (j + pos) & mask
      ar[j] = this.a[i] * win[j]
      ai[j] = this.b[i] * win[j]
      const square = ar[j] * ar[j] + ai[j] * ai[j]
      strongest = Math.max(strongest, square)
      power += square
    }
    if (power < 1e-15) {
      this.seen = false
      return
    }
    // An isolated impulse has no pitch. A flat spectrum can otherwise
    // collapse to a spurious Nyquist peak, then vanish on an upward shift.
    // Preserve the attack on the same clock and through the same overlap.
    if (strongest > power * .72) {
      let squaredGain = 0
      for (const voice of voices) if (voice.shifted) squaredGain += voice.amp * voice.amp
      const gain = Math.sqrt(squaredGain) / 1.5
      for (let j = 0; j < n; j++) {
        const i = (pos + j) & mask
        this.out[i] += ar[j] * win[j] * gain
        this.rightOut[i] += ai[j] * win[j] * gain
      }
      this.seen = false
      return
    }
    this.fft(ar, ai, -1)
    br.fill(0)
    bi.fill(0)
    for (let j = 0; j <= half; j++) {
      const k = (n - j) & mask
      energy[j] = ar[j]*ar[j] + ai[j]*ai[j] + ar[k]*ar[k] + ai[k]*ai[k]
    }
    let count = 0
    const floor = power * 1e-10
    for (let j = 1; j < half; j++)
      if (energy[j] > floor && energy[j] >= energy[j-1] && energy[j] > energy[j+1])
        peaks[count++] = j
    if (!count) peaks[count++] = energy[0] > energy[half] ? 1 : half - 1

    let lo = 0
    for (let p = 0; p < count; p++) {
      const k = peaks[p], m = n - k
      // Use the trough between successive partials as their boundary. All
      // bins of a partial move together so the attack retains phase coherence.
      let hi = half
      if (p + 1 < count) {
        hi = k + 1
        while (hi < peaks[p+1] && energy[hi+1] < energy[hi]) hi++
      }
      const re = ar[k]*lastR[k]+ai[k]*lastI[k]+ar[m]*lastR[m]+ai[m]*lastI[m]
      const im = ai[k]*lastR[k]-ar[k]*lastI[k]-ai[m]*lastR[m]+ar[m]*lastI[m]
      const slope = Math.atan2(im,re) * 4 / tau
      const f = this.seen ? slope + 4 * Math.round((k - slope) / 4) : k
      for (let v = 0; v < voices.length; v++) {
        const voice = voices[v]
        if (!voice.shifted) continue
        const delta = (voice.ratio - 1) * f
        const move = Math.round(delta)
        // Track phase at the centre of the window, not at its left edge.
        // Store it across each region so a migrating peak inherits its phase.
        const angle = (voice.phase[k] + delta * (tau / 4)) % tau
        voice.phase.fill(angle, lo, hi)
        if (f + delta >= half) continue
        const error = delta - move
        // Compensate for the response of the two Hann windows between bins.
        const gain = voice.amp * (move & 1 ? -1 : 1) * (1 + 0.41 * error * error)
        const c = gain * Math.cos(angle), s = gain * Math.sin(angle)
        const end = Math.min(hi, half - move)
        for (let j = lo; j < end; j++) {
          const target = (j + move) & mask, mirror = (n - target) & mask
          const q = (n - j) & mask
          const a = j === 0 ? c * .5 : c, b = j === 0 ? s * .5 : s
          br[target] += a * ar[j] - b * ai[j]
          bi[target] += a * ai[j] + b * ar[j]
          br[mirror] += a * ar[q] + b * ai[q]
          bi[mirror] += a * ai[q] - b * ar[q]
        }
      }
      lo = hi
    }
    lastR.set(ar)
    lastI.set(ai)
    this.seen = true
    this.fft(br, bi, 1)
    // Four-way overlap gives a constant summed squared-window gain of 1.5.
    const scale = 1 / (1.5 * n)
    for (let j = 0; j < n; j++) {
      const i = (j + pos) & mask
      this.out[i] += br[j] * win[j] * scale
      this.rightOut[i] += bi[j] * win[j] * scale
    }
  }
}

// Two read heads per voice. Follow one detected waveform period to avoid
// beating between heads. Unpitched harmony uses fixed overlapping windows.
class PitchKernel extends SignalKernel {
  constructor(options) {
    super(options)
    this.harmony = this.kind === 'pitchChorus'
    if (this.harmony && this.p.engine === 0) this.shifter = new StereoShift(this.p.latency)
    this.align = this.shifter && options.processorOptions.alignedGraph
    this.tracker = new PeriodTracker()
    this.vibrato = 0
    if (this.p.formant) {
      this.formantL = new FormantFilter()
      this.formantR = new FormantFilter()
    }
    this.span = this.targetSpan = sr * 0.021
    this.pos = 0
    this.a = new Float32Array(Math.ceil(sr * 0.055) + 8)
    this.b = new Float32Array(this.a.length)
    this.classic = this.harmony && !this.p.polyphony
    this.voices = Array.from({ length: this.classic ? 5 : this.harmony ? 8 : 1 }, (_, i) => ({
      ...this.shifter?.voice(),
      amp: 0,
      gain: 0,
      remain: 0,
      delay: 0,
      ratio: 1,
      target: 1,
      note: 'pitch' + i,
      volume: 'velocity' + i,
    }))
    this.norm = 1
    this.voicing = 1 - Math.exp(-1 / (sr * 0.004))
    this.track = 1 - Math.exp(-1 / (sr * 0.012))
  }
  render(l, r, L, R, p, values) {
    const voices = this.voices,
      harmony = this.harmony
    const attack = harmony ? 1 - Math.exp(-1 / (sr * p.attack)) : this.voicing
    const release = harmony ? 1 - Math.exp(-4 / (sr * p.release)) : this.voicing
    const smooth = harmony ? 1 : 1 - Math.exp(-1 / (sr * p.smooth))
    let active = 0
    if (harmony) {
      for (const v of voices) {
        const target = values[v.volume][0]
        if (this.classic && target !== v.gain)
          v.remain = Math.max(1, Math.round(sr * (target ? p.attack : p.release)))
        v.gain = target
        if (v.gain > 0) {
          active++
          v.target = Math.pow(2, clamp(values[v.note][0] - p.reference, -24, 24) / 12)
        }
      }
    }
    const norm = this.classic ? p.level : (harmony ? p.level : 1) / Math.sqrt(Math.max(1, active))
    for (let i = 0; i < L.length; i++) {
      const x = l[i],
        y = r[i],
        k = this.pos
      this.a[k] = x
      this.b[k] = y
      if (!this.shifter && this.tracker.push((x + y) * 0.5)) {
        const hz = this.tracker.hz
        if (hz) this.targetSpan = sr / hz
        else if (harmony) this.targetSpan = sr * 0.021
        if (!harmony) {
          const v = voices[0]
          v.gain = hz ? 1 : 0
          if (hz) v.target = correction(hz, p)
        }
      }
      this.norm += (norm - this.norm) * this.voicing
      this.span += (this.targetSpan - this.span) * this.track
      let modulation = 1
      if (!harmony && p.lfoDepth) {
        this.vibrato = wrap(this.vibrato + p.lfoRate / sr, 1)
        const v = this.vibrato
        const ramp = v < p.symmetry ? v / p.symmetry : (1 - v) / (1 - p.symmetry)
        const wave =
          p.lfoShape === 2
            ? v < p.symmetry
              ? 1
              : -1
            : p.lfoShape === 1
              ? 2 * ramp - 1
              : -Math.cos(Math.PI * ramp)
        const semitones = p.lfoDepth * wave
        modulation = Math.pow(2, (p.quantized ? Math.round(semitones) : semitones) / 12)
      }
      const dryL=this.align?this.shifter.a[this.shifter.pos]:x
      const dryR=this.align?this.shifter.b[this.shifter.pos]:y
      let left = 0,
        right = 0
      for (let j = 0; j < voices.length; j++) {
        const v = voices[j]
        if (this.classic) {
          if (v.remain > 0) v.amp += (v.gain - v.amp) / v.remain--
        } else {
          v.amp += (v.gain - v.amp) * (v.gain > v.amp ? attack : release)
        }
        if (v.amp < 0.00001) continue
        v.ratio += (v.target - v.ratio) * smooth
        if (harmony && v.ratio === 1) {
          left += dryL * v.amp
          right += dryR * v.amp
          continue
        }
        if (this.shifter) continue
        const delay = (v.delay = wrap(v.delay + 1 - v.ratio * modulation, this.span))
        const wt = 0.5 - 0.5 * Math.cos((Math.PI * delay) / this.span)
        const u = k - delay - 2,
          w = u - this.span
        left += (read(this.a, u) * wt + read(this.a, w) * (1 - wt)) * v.amp
        right += (read(this.b, u) * wt + read(this.b, w) * (1 - wt)) * v.amp
      }
      if (this.shifter) {
        this.shifter.step(x, y, voices)
        left += this.shifter.left
        right += this.shifter.right
      }
      const dry = harmony ? (p.pass === 2 ? 1 : p.pass === 1 ? 0 : 1 - p.mix) : 1 - p.mix * voices[0].amp
      L[i] = dryL * dry + left * p.mix * this.norm
      R[i] = dryR * dry + right * p.mix * this.norm
      if (this.formantL) {
        L[i] = this.formantL.shape(x, L[i], p.formantWarp)
        R[i] = this.formantR.shape(y, R[i], p.formantWarp)
      }
      this.pos = (k + 1) % this.a.length
    }
  }
}
`

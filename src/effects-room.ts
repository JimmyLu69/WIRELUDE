// Room reverb keeps its original time-based tuning. The optional Freeverb
// mode instead uses the fixed sample counts of Bespoke Synth 1.3.0.
export const roomWorklet = String.raw`
class RoomRamp {
  constructor(seconds = 0.008) {
    this.frames = Math.max(1, Math.round(sr * seconds))
    this.left = 0
  }
  set(target) {
    if (target === this.target) return
    if (this.target === undefined) this.value = target
    else {
      this.left = this.frames
      this.delta = (target - this.value) / this.frames
    }
    this.target = target
  }
  next() {
    if (this.left) this.value = --this.left ? this.value + this.delta : this.target
    return this.value
  }
}

class RoomPath {
  constructor(side) {
    const delay = (ms, i) => ({
      a: new Float32Array(Math.round((ms + side * (0.31 + 0.091 * i)) * 0.001 * sr)),
      k: 0,
      memory: 0,
      feedback: new RoomRamp(),
    })
    this.combs = [23.7, 25.9, 27.8, 30.1, 31.9, 34.6, 37.3, 40.2].map(delay)
    this.diffuse = [8.93, 6.71, 4.13, 1.83].map(delay)
    this.tone = 0
  }
  set(seconds) {
    for (const line of this.combs) line.feedback.set(Math.pow(0.001, line.a.length / (sr * seconds)))
  }
  sample(input, damp, tone, hold) {
    let x = 0
    for (let i = 0; i < this.combs.length; i++) {
      const d = this.combs[i],
        delayed = d.a[d.k]
      d.memory += (1 - damp) * (delayed - d.memory)
      const fb = d.feedback.next()
      d.a[d.k] = input + d.memory * (fb + hold * (1 - fb))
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

// Fixed delays are intentional even at 96 kHz. All twelve lines in one bank
// share a contiguous float store, with independent movable read/write heads.
// Use float32 between products and sums to match the native feedback loop.
const roomFloat = Math.fround
const roomPercent = x => roomFloat(roomFloat(x * 100) * roomFloat(0.01))
class FixedRoomBank {
  constructor(offset) {
    const lengths = [1116,1188,1277,1356,1422,1491,1557,1617,556,441,341,225]
    this.edge = new Int32Array(13)
    for (let i = 0; i < 12; ++i) this.edge[i+1] = this.edge[i] + lengths[i] + offset
    this.cursor = this.edge.slice(0, 12)
    this.delay = new Float32Array(this.edge[12])
    this.low = new Float32Array(8)
    this.tone = 0
  }
  sample(drive, feedback, damp, tone) {
    const a = this.delay, pos = this.cursor, e = this.edge, state = this.low
    const open = roomFloat(1 - damp)
    let sum = 0
    for (let i = 0; i < 12; ++i) {
      const j = pos[i], tap = a[j]
      pos[i] = j + 1 === e[i+1] ? e[i] : j + 1
      if (i < 8) {
        state[i] = roomFloat(tap * open) + roomFloat(state[i] * damp)
        a[j] = drive + roomFloat(state[i] * feedback)
        sum = roomFloat(sum + tap)
      } else {
        // The reference diffusion stages have a direct gain of -1.
        a[j] = sum + tap * 0.5
        sum = roomFloat(tap - sum)
      }
    }
    this.tone = tone === 1 ? sum : this.tone + tone * (sum - this.tone)
    return this.tone
  }
}

// Crossfade two stationary taps when changing pre-delay. Moving a single tap
// would pitch-bend the whole tail. Coalesce further changes during the fade.
class RoomPreDelay {
  constructor() {
    this.a = new Float32Array(Math.ceil(sr * 0.3) + 2)
    this.k = this.left = 0
    this.length = Math.round(0.012 * sr)
  }
  set(samples) {
    if (this.from === undefined) this.from = samples
    if (this.from !== samples && !this.left) {
      this.to = samples
      this.left = this.length
    }
  }
  sample(x) {
    this.a[this.k] = x
    let v = read(this.a, this.k - this.from)
    if (this.left) {
      v += (read(this.a, this.k - this.to) - v) * (1 - --this.left / this.length)
      if (!this.left) this.from = this.to
    }
    this.k = (this.k + 1) % this.a.length
    return v
  }
}

class RoomKernel extends SignalKernel {
  constructor(options) {
    super(options)
    for (const key of ['mode','highpass','freeze']) if (!(key in this.p)) this.keys.push(key)
    this.a = new RoomPath(0)
    this.b = new RoomPath(1)
    this.fixedL = new FixedRoomBank(0)
    this.fixedR = new FixedRoomBank(23)
    this.pre = new RoomPreDelay()
    this.mode = new RoomRamp(0.025)
    this.freeze = new RoomRamp()
    this.width = new RoomRamp()
    this.wet = new RoomRamp()
    this.dry = new RoomRamp()
    this.mix = new RoomRamp()
    this.damp = new RoomRamp()
    this.legacyDamp = new RoomRamp()
    this.fixedFeedback = new RoomRamp()
    this.fixedTone = new RoomRamp()
    this.legacyTone = new RoomRamp()
    this.hp = new RoomRamp()
    this.hpMix = new RoomRamp()
    this.dcL = this.dcR = 0
  }
  render(l, r, L, R, p) {
    const seconds = p.decay * Math.pow(2, 3 * (p.room - 0.5))
    this.a.set(seconds)
    this.b.set(seconds)
    const tone = 1 - Math.exp((-tau * p.tone) / sr)
    this.legacyTone.set(tone)
    this.fixedTone.set(p.tone >= 19999.5 ? 1 : tone)
    // At the original Tail default the native room knob is the feedback
    // coefficient itself. Changing Tail scales the decay time from there.
    this.fixedFeedback.set(Math.pow(p.room, 1.75 / p.decay))
    this.mode.set(p.mode >= 0.5 ? 1 : 0)
    this.freeze.set(p.freeze >= 0.5 ? 1 : 0)
    this.damp.set(p.damp)
    this.legacyDamp.set(Math.pow(p.damp, 0.65) * 0.965)
    this.width.set(p.width)
    this.wet.set(p.wet)
    this.dry.set(p.dry)
    this.mix.set(p.mix)
    this.hp.set(1 - Math.exp(-tau * Math.max(10, p.highpass) / sr))
    this.hpMix.set(Math.min(p.highpass * 0.1, 1))
    this.pre.set(p.predelay * sr)
    for (let i = 0; i < L.length; i++) {
      const hold = this.freeze.next(), live = 1 - hold, mode = this.mode.next()
      const input = this.pre.sample(hold === 1 ? 0 : (l[i] + r[i]) * 0.5) * live
      const damp = this.damp.next(), width = this.width.next()
      const mix = this.mix.next(), wet = this.wet.next(), dry = this.dry.next()
      // Keep both tails warm. Switching models, even while frozen, never
      // resets the room or has to wait for the first reflection to arrive.
      const damping = this.legacyDamp.next() * live, toneA = this.legacyTone.next()
      const x = this.a.sample(input, damping, toneA, hold)
      const y = this.b.sample(input, damping, toneA, hold)
      const mid = (x + y) * 0.5, side = (x - y) * width * 0.5
      const drive = roomFloat(input * 2 * roomFloat(0.015))
      const feedback = roomFloat(this.fixedFeedback.next() * live + hold)
      const loss = roomFloat(roomPercent(damp) * roomFloat(0.4) * live)
      const toneB = this.fixedTone.next()
      const u = this.fixedL.sample(drive, feedback, loss, toneB)
      const v = this.fixedR.sample(drive, feedback, loss, toneB)
      const w = roomPercent(width)
      const direct = roomFloat(wet * roomFloat(0.5 + w * 0.5))
      const cross = roomFloat(wet * roomFloat(0.5 - w * 0.5))
      const fixedL = roomFloat(roomFloat(u * direct) + roomFloat(v * cross))
      const fixedR = roomFloat(roomFloat(v * direct) + roomFloat(u * cross))
      const wetL = (mid + side) * mix * wet * (1 - mode) + fixedL * mode * mix
      const wetR = (mid - side) * mix * wet * (1 - mode) + fixedR * mode * mix
      const hp = this.hp.next(), cut = this.hpMix.next()
      this.dcL += hp * (wetL - this.dcL)
      this.dcR += hp * (wetR - this.dcR)
      // Freeverb's wet/dry trims are independent. In that mode Mix blends
      // the complete processor output with the bypass signal.
      const gain = 1 - mix + mix * dry
      L[i] = wetL - this.dcL * cut + l[i] * (1 - mix) * dry * (1 - mode) + roomFloat(l[i] * gain) * mode
      R[i] = wetR - this.dcR * cut + r[i] * (1 - mix) * dry * (1 - mode) + roomFloat(r[i] * gain) * mode
    }
  }
}
`

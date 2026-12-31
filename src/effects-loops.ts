// Runs in one AudioWorkletGlobalScope. The graph key isolates simultaneous
// renders of the same module IDs. No sample data is written without a user save.
export const loopWorklet = String.raw`
const loopSpaces = new Map()
registerProcessor('wirelude-rewrite-send', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name:'level', defaultValue:1}]
  }
  constructor(options) {
    super()
    this.clock = frameTracker(sr, options.processorOptions.createdAtFrame)
    this.id = options.processorOptions.id
    this.graph = options.processorOptions.graph
    this.port.onmessage = () => { this.done = true }
  }
  process(inputs, outputs, values) {
    if (this.done) return false
    const event = loopSpaces.get(this.graph)?.sends?.get(this.id)
    const out = outputs[0][0], levels = values.level
    const frame = this.clock.observe(currentFrame, out.length)
    for (let i = 0; i < out.length; i++) {
      const base = levels.length === 1 ? levels[0] : levels[i]
      if (this.last !== base) this.target = undefined
      this.last = base
      if (event && event !== this.event && frame + i >= event.frame) {
        this.event = event
        this.target = event.value
        this.value = this.value ?? base
        this.remaining = Math.round(sr * 0.005)
      }
      if (this.target === undefined) this.value = base
      else if (this.remaining > 0) this.value += (this.target - this.value) / this.remaining--
      out[i] = this.value
    }
    return true
  }
})
function emptyLoop(n) {
  n = clamp(Math.round(n), 64, Math.min(4700000, sr * 96))
  return { l: new Float32Array(n), r: new Float32Array(n), n, pos: 0, count: 0 }
}
function duplicateLoop(x) {
  return { ...x, l: x.l.slice(), r: x.r.slice() }
}
function resizeTake(cur, n) {
  const next = emptyLoop(n)
  const ratio = cur.n / next.n
  for (let i = 0; i < next.n; i++) {
    next.l[i] = read(cur.l, i * ratio)
    next.r[i] = read(cur.r, i * ratio)
  }
  next.pos = cur.pos / ratio
  next.count = next.n
  return next
}
function loadLoop(data, n, offset) {
  if (!data) return emptyLoop(n)
  const out = emptyLoop((data.left.length * sr) / data.rate)
  for (let i = 0; i < out.n; i++) {
    out.l[i] = read(data.left, (i * data.rate) / sr)
    out.r[i] = read(data.right, (i * data.rate) / sr)
  }
  out.count = out.n
  out.pos = wrap(offset, out.n)
  return out
}
class LoopKernel extends SignalKernel {
  constructor(options) {
    super(options)
    const { seeds, id, graph, targets, start, offsetSeconds, beatsPerBar } = options.processorOptions
    this.clock = frameTracker(sr, options.processorOptions.createdAtFrame)
    this.graph = graph
    if (!loopSpaces.has(graph)) loopSpaces.set(graph, new Map())
    this.space = loopSpaces.get(graph)
    this.id = id
    this.space.set(id, this)
    this.targets = targets
    this.routes = options.processorOptions.routes
    this.targetIndex = 0
    this.start = Math.round(sr * start)
    this.elapsed = Math.round(sr * offsetSeconds)
    this.beat = (60 * sr) / this.bpm
    this.bar = this.beat * beatsPerBar
    this.size = Math.round(this.beat * this.p.beats)
    this.bank = this.kind === 'loopStorer'
    this.recorder = this.kind === 'looperRecorder'
    this.rewrite = this.kind === 'looperRewriter'
    this.loop = this.kind === 'looper'
    this.slot = this.p.slot || 0
    this.slots = Array.from({ length: this.bank ? 16 : 1 }, (_, i) =>
      seeds[i] || i === this.slot ? loadLoop(seeds[i], this.size, this.elapsed) : undefined,
    )
    this.current = this.slots[this.slot]
    this.mode = this.p.mode || 0
    this.fade = 1
    this.retention = 1
    this.side = false
    this.triggered = false
    this.free = null
    this.lastSlot = this.slot
    if (this.recorder || this.rewrite) this.history = emptyLoop(this.bar * 8)
    if (this.loop) {
      this.pitchLine = emptyLoop(sr * 0.055 + 8)
      this.phase = 0
    }
    this.port.onmessage = ({ data: m }) => {
      if (m === 'stop') {
        if (this.space.get(id) === this) this.space.delete(id)
        if (!this.space.size) loopSpaces.delete(this.graph)
        this.done = true
        return
      }
      try {
        const result = this.command(m)
        if (result) this.port.postMessage({ token: m.token, ...result })
      } catch (e) {
        this.port.postMessage({ token: m.token, error: e.message })
      }
    }
  }
  find(id) {
    const target = this.space.get(id)
    if (!target || !target.loop || target === this) throw Error('Select another active Loop capture.')
    return target
  }
  install(next) {
    this.previous = this.current
    this.current = this.slots[this.slot] = next
    this.retention = 1
  }
  capture(n) {
    const h = this.history
    if (!h || !h.count) throw Error('No input history yet.')
    if (n > h.n) throw Error('The requested take exceeds the recording memory.')
    const out = emptyLoop(n)
    for (let ch of ['l', 'r']) {
      const start = wrap(h.pos - out.n, h.n)
      const first = Math.min(h.n - start, out.n)
      out[ch].set(h[ch].subarray(start, start + first))
      if (first < out.n) out[ch].set(h[ch].subarray(0, out.n - first), first)
    }
    out.count = out.n
    return out
  }
  switchSends(m, selected, frame) {
    if (!this.rewrite || !selected.length) return
    const sends = {}
    if (!this.space.sends) this.space.sends = new Map()
    for (const route of m.routes || this.routes) {
      if (route.targets && !route.targets.some(id => selected.includes(id))) continue
      const value = m.before ? route.before : route.after
      sends[route.id] = value
      this.space.sends.set(route.id, { value, frame })
    }
    return sends
  }
  send(m, frame = Math.max(currentFrame, this.nextFrame ?? 0)) {
    const ids = m.targets || this.targets
    const selected = ids.length
      ? m.all || this.p.all >= 0.5
        ? ids
        : [ids[this.targetIndex % ids.length]]
      : []
    const receivers = selected.map((id) => this.find(id))
    const frames = m.frames || Math.round((m.bars || this.p.bars || 1) * this.bar)
    if (m.match && receivers.length) {
      const takes = receivers.map((dest) => this.capture(dest.current.n))
      receivers.forEach((dest, i) => dest.install(takes[i]))
      if (this.p.advance >= 0.5) this.targetIndex = (this.targetIndex + 1) % ids.length
      return { message: 'Rewritten at existing length → ' + selected.join(', '), sends: this.switchSends(m, selected, frame) }
    }
    const take = this.capture(frames)
    if (receivers.length) {
      for (const dest of receivers) dest.install(duplicateLoop(take))
      if (this.p.advance >= 0.5) this.targetIndex = (this.targetIndex + 1) % ids.length
    } else this.install(take)
    return {
      message: 'Captured ' + (take.n / sr).toFixed(2) + ' s → ' + (selected.join(', ') || this.id),
      frames: take.n,
      seconds: take.n / sr,
      sends: this.switchSends(m, selected, frame),
    }
  }
  command(m) {
    const cur = this.current
    const ix = m.slot ?? this.slot
    const target = m.target || this.targets[0]
    if (m.action === 'snapshot') {
      const take = this.slots[ix]
      if (!take || !take.count) return { message: 'Empty slot' }
      const audio = { left: take.l.slice(0, take.count), right: take.r.slice(0, take.count), rate: sr }
      return { message: 'Loop ready', slot: ix, audio }
    }
    if (m.action === 'monitor') {
      return { message: m.before ? 'Monitoring before rewrite.' : 'Monitoring after rewrite.',
        sends: this.switchSends(m, m.targets || this.targets, Math.max(currentFrame, this.nextFrame ?? 0)) }
    }
    if (m.action === 'commit' || m.action === 'match') {
      m.match = m.action === 'match'
      const at = this.due(this.elapsed)
      if (at === this.elapsed) return this.send(m)
      for (const id of m.targets || this.targets) this.find(id)
      if (this.request?.wait) throw Error('A rewrite is already queued.')
      this.request = m
      this.commitAt = at
      if (m.wait) return null
      return {
        message: 'Capture queued on the next ' + (Math.round(this.p.quantize) === 2 ? 'bar.' : 'beat.'),
      }
    }
    if (m.action === 'begin') {
      this.free = this.elapsed
      return { message: 'Recording until Finish take.' }
    }
    if (m.action === 'cancel') {
      this.free = null
      return { message: 'Take cancelled.' }
    }
    if (m.action === 'finish') {
      if (this.free === null) throw Error('Start a take first.')
      const frames = this.elapsed - this.free
      if (frames < 64) throw Error('The take is too short.')
      const result = this.send({ ...m, frames })
      this.free = null
      return result
    }
    if (m.action === 'fit') {
      const list = m.targets?.length ? m.targets.map((id) => this.find(id)) : [this]
      for (const dest of list) dest.install(resizeTake(dest.current, m.frames || this.size))
    } else if (m.action === 'store') {
      const src = this.find(target).current
      if (!src.count) throw Error('Target has no recording.')
      if (ix === this.slot) this.install(duplicateLoop(src))
      else this.slots[ix] = duplicateLoop(src)
    } else if (m.action === 'recall') {
      const take = this.slots[ix]
      if (!take?.count) throw Error('Slot is empty.')
      this.find(target).install(duplicateLoop(take))
    } else if (m.action === 'undo') {
      if (!this.previous) throw Error('No previous loop.')
      this.install(this.previous)
    } else if (m.action === 'clear' || m.action === 'capture') {
      const next = emptyLoop(this.size)
      if (m.action === 'clear') next.count = next.n
      this.install(next)
      if (this.history && m.action === 'clear') {
        this.history.l.fill(0)
        this.history.r.fill(0)
        this.history.count = this.history.pos = 0
      }
    } else if (m.action === 'next') {
      this.nextCapture = true
    } else if (m.action === 'bake' || m.action === 'shift' || m.action === 'extend') {
      const n = m.action === 'extend' ? cur.n * 2 : cur.n
      if (n > Math.min(sr * 96, 4700000)) throw Error('Loop too long to extend.')
      const next = emptyLoop(n)
      const gain = m.action === 'bake' ? this.p.level * this.retention : 1
      const shift = m.action === 'shift' ? this.p.offset * cur.n : 0
      for (let i = 0; i < n; i++) {
        next.l[i] = read(cur.l, i + shift) * gain
        next.r[i] = read(cur.r, i + shift) * gain
      }
      next.count = n
      next.pos = cur.pos
      this.install(next)
    } else if (m.action === 'copy' || m.action === 'swap' || m.action === 'merge') {
      const dest = this.find(target)
      if (m.action === 'merge') {
        const sum = duplicateLoop(dest.current)
        for (let i = 0; i < sum.n; i++) {
          sum.l[i] = clamp(sum.l[i] + cur.l[i % cur.n], -1, 1)
          sum.r[i] = clamp(sum.r[i] + cur.r[i % cur.n], -1, 1)
        }
        sum.count = sum.n
        dest.install(sum)
      } else {
        const saved = dest.current
        dest.install(duplicateLoop(cur))
        if (m.action === 'swap') this.install(duplicateLoop(saved))
      }
    } else throw Error('Unknown loop action')
    return { message: 'Loop updated.' }
  }
  select(ix) {
    if (ix === this.slot) return
    if (!this.slots[ix]) this.slots[ix] = emptyLoop(this.size)
    const target = this.space.get(this.targets[0])
    if (target?.loop) {
      this.slots[this.slot] = duplicateLoop(target.current)
      if (this.p.rewrite > 0.5) this.slots[ix] = duplicateLoop(target.current)
      else target.install(duplicateLoop(this.slots[ix]))
    }
    this.old = this.current
    this.current = this.slots[ix]
    this.slot = ix
    this.previous = undefined
    this.fade = 0
  }
  due(frame) {
    const interval =
      Math.round(this.p.quantize) === 2 ? this.bar : Math.round(this.p.quantize) === 1 ? this.beat : 0
    if (!interval) return frame
    return Math.round(Math.ceil(frame / interval) * interval)
  }
  process(inputs, outputs, values) {
    if (this.done) return false
    for (const key of this.keys) this.p[key] = values[key][0]
    const input = inputs[0],
      output = outputs[0],
      p = this.p
    const frame = this.clock.observe(currentFrame, output[0].length)
    this.nextFrame = frame + output[0].length
    const l = input[0],
      r = input[1] || l,
      side = inputs[1]
    const key = side && side[0],
      keyR = side && (side[1] || key)
    if (this.bank) {
      const requested = Math.round(p.slot)
      // Smooth knob changes can pass through several intervening integer
      // values. Never overwrite a linked slot while just passing through.
      const stable =
        p.slot === requested ||
        (Math.abs(p.slot - requested) < 0.04 && Math.abs(p.slot - this.lastValue) < 0.02)
      this.lastValue = p.slot
      if (stable && requested !== this.lastSlot) {
        this.lastSlot = requested
        this.changeAt = this.due(this.elapsed)
      }
    }
    if (this.history) {
      if (p.commit >= 0.5 && !this.triggered) this.commitAt = this.due(this.elapsed)
      this.triggered = p.commit >= 0.5
    }
    if (Math.abs(p.mode - Math.round(p.mode)) < 0.04) this.mode = Math.round(p.mode)
    const speed = p.rate ?? 1
    const shift = p.pitch ? Math.pow(2, p.pitch / 12) : 1
    for (let i = 0; i < output[0].length; i++) {
      if (frame + i < this.start) continue
      if (this.elapsed >= this.changeAt) {
        this.select(this.lastSlot)
        this.changeAt = undefined
      }
      if (this.elapsed >= this.commitAt) {
        try {
          const result = this.send(this.request || {}, frame + i)
          if (this.request?.wait) this.port.postMessage({ token: this.request.token, ...result })
        } catch (e) {
          this.port.postMessage({ token: this.request?.token, error: e.message })
        }
        this.request = undefined
        this.commitAt = undefined
      }
      if (this.nextCapture && this.current.pos < 1) {
        this.install(emptyLoop(this.size))
        this.nextCapture = false
      }
      const a = l ? l[i] : 0,
        b = r ? r[i] : 0,
        sa = key ? key[i] : 0,
        sb = keyR ? keyR[i] : 0
      if (sa || sb) this.side = true
      const h = this.history
      if (h) {
        h.l[h.pos] = this.rewrite && this.side ? sa : a
        h.r[h.pos] = this.rewrite && this.side ? sb : b
        h.pos = (h.pos + 1) % h.n
        if (h.count < h.n) h.count++
      }
      const cur = this.current,
        n = cur.n,
        k = Math.floor(cur.pos)
      let x = 0,
        y = 0
      if (this.bank && this.mode === 3) {
        cur.count = cur.pos = 0
      } else if (cur.count < n) {
        x = cur.l[cur.count] = a
        y = cur.r[cur.count] = b
        cur.count++
        cur.pos = cur.count % n
      } else {
        if (this.recorder && this.mode === 0) {
          cur.l[k] = Math.tanh(cur.l[k] * p.decay + a * p.amount)
          cur.r[k] = Math.tanh(cur.r[k] * p.decay + b * p.amount)
        }
        if (this.rewrite && this.side && this.mode === 0) {
          cur.l[k] += (sa - cur.l[k]) * p.amount
          cur.r[k] += (sb - cur.r[k]) * p.amount
        }
        if ((this.loop || this.bank) && this.mode === 1) {
          cur.l[k] = clamp(cur.l[k] + p.amount * a, -1, 1)
          cur.r[k] = clamp(cur.r[k] + p.amount * b, -1, 1)
        }
        if ((this.loop || this.bank) && this.mode === 2) {
          cur.l[k] = a
          cur.r[k] = b
        }
        const pos = wrap(cur.pos + (p.offset || 0) * n, n)
        const fade = Math.min(1, Math.min(pos, n - pos) / 48)
        x = read(cur.l, pos) * fade
        y = read(cur.r, pos) * fade
        if (this.loop) {
          if (p.fold > 0) {
            const span = n / Math.max(1, Math.round(p.slices)),
              local = pos % span
            const bounce = pos - local + Math.min(span - 0.001, 2 * Math.min(local, span - local))
            x += (read(cur.l, bounce) - x) * p.fold
            y += (read(cur.r, bounce) - y) * p.fold
          }
          if (p.wheel > 0) {
            const span = Math.min(n, this.beat)
            x += (read(cur.l, p.left * n + (pos % span)) - x) * p.wheel
            y += (read(cur.r, p.right * n + (pos % span)) - y) * p.wheel
          }
          const line = this.pitchLine
          line.l[line.pos] = x
          line.r[line.pos] = y
          if (shift !== 1) {
            const span = sr * 0.05
            this.phase = wrap(this.phase + (1 - shift) / span, 1)
            const m = 0.5 - 0.5 * Math.cos(tau * this.phase)
            const u = line.pos - 2 - this.phase * span,
              v = line.pos - 2 - ((this.phase + 0.5) % 1) * span
            x = m * read(line.l, u) + (1 - m) * read(line.l, v)
            y = m * read(line.r, u) + (1 - m) * read(line.r, v)
          }
          line.pos = (line.pos + 1) % line.n
        }
        if (this.recorder && this.mode === 1) {
          x = cur.l[k] = a
          y = cur.r[k] = b
        }
        if (this.rewrite && this.mode === 2) {
          x = a
          y = b
        }
        cur.pos = wrap(cur.pos + speed, n)
        if (this.loop && (speed >= 0 ? cur.pos < speed : cur.pos >= n + speed)) this.retention *= p.decay
      }
      if (this.bank && this.fade < 1) {
        const old = this.old,
          j = Math.floor((old.pos + this.fade * sr * 0.005) % old.n)
        const v = j < old.count ? old.l[j] : 0,
          w = j < old.count ? old.r[j] : 0
        x = v + (x - v) * this.fade
        y = w + (y - w) * this.fade
        this.fade += 1 / (sr * 0.005)
      }
      const level = this.loop ? (p.mute > 0.5 ? 0 : p.level * this.retention) : 1
      const dry = this.loop ? p.pass : 1
      output[0][i] = a * (1 - p.mix) * dry + x * level * p.mix
      output[1][i] = b * (1 - p.mix) * dry + y * level * p.mix
      this.elapsed++
    }
    return true
  }
}
`

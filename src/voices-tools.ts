import { liveSource, gestureCurve, motionPath, flushPath } from './types.ts'
import type { ParamSpec, Unit } from './patchTypes'
import type { Note } from './types'
import { expressionAt, midiOrigin, matchesOrigin, onFlush, type MotionMemory } from './performanceRuntime.ts'

export const control = (
  label: string,
  initial: number,
  min = 0,
  max = 1,
  step = 0.01,
  unit?: string,
): ParamSpec => ({ label, initial, min, max, step, ...(unit ? { unit } : {}) })
export const choice = (label: string, options: string[], initial = 0): ParamSpec => ({
  ...control(label, initial, 0, options.length - 1, 1),
  options,
})
export const level = control('Level', 0.32)
export const detune = control('Fine', 0, -100, 100, 1, 'ct')
export const attack = control('Attack', 0.008, 0.001, 2, 0.001, 's')
export const release = control('Release', 0.18, 0.005, 4, 0.005, 's')
export const decay = control('Decay', 0.24, 0.01, 2, 0.01, 's')
export const wave = choice('Wave', ['Sine', 'Triangle', 'Saw', 'Square'])
export const waves: OscillatorType[] = ['sine', 'triangle', 'sawtooth', 'square']
export const tau = 2 * Math.PI
export const hz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12)
export const clip = (v: number, min = -1, max = 1) => Math.min(max, Math.max(min, v))
export function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x80000000 - 1
  }
}
export function gain(ctx: BaseAudioContext, value = 1) {
  const g = ctx.createGain()
  g.gain.value = value
  return g
}
export function shape(ctx: BaseAudioContext, f: (x: number) => number, size = 1025) {
  const node = ctx.createWaveShaper()
  node.curve = Float32Array.from({ length: size }, (_, i) => f((i * 2) / (size - 1) - 1))
  return node
}
export function oscillator(ctx: BaseAudioContext, frequency: number, type: OscillatorType = 'sine') {
  const osc = ctx.createOscillator()
  osc.type = type
  osc.frequency.value = frequency
  return osc
}
export function mono(ctx: BaseAudioContext, seconds: number, value: (t: number, i: number) => number) {
  const buf = ctx.createBuffer(1, Math.max(1, Math.round(seconds * ctx.sampleRate)), ctx.sampleRate)
  const samples = buf.getChannelData(0)
  for (let i = 0; i < samples.length; i++) samples[i] = value(i / ctx.sampleRate, i)
  return buf
}

// Track lifetime explicitly. In live mode a synth can stay patched for hours while
// individual notes end, and global detune inputs must not retain their old voices.
export function bank(ctx: BaseAudioContext, level: number, param = 'level') {
  const output = gain(ctx, level)
  const params: Record<string, AudioParam> = { [param]: output.gain }
  const active = new Set<AudioScheduledSourceNode>()
  const held = new Set<NonNullable<Unit['expression']>>()
  const animating = new Set<() => void>()
  const unregister = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  let livePressure = 0,
    liveWheel = 0,
    liveBend = 0
  let liveSources: AudioScheduledSourceNode[] | undefined
  let liveGates: GainNode[] | undefined
  let liveReleases: ((at: number) => number)[] | undefined
  function onRelease(handler: (at: number) => number) {
    liveReleases?.push(handler)
    return !!liveReleases
  }
  let disposed = false
  function play(
    source: AudioScheduledSourceNode,
    time = ctx.currentTime,
    end?: number,
    offset?: number,
    done?: () => void,
  ) {
    if (disposed) return
    active.add(source)
    liveSources?.push(source)
    source.onended = () => {
      active.delete(source)
      source.disconnect()
      done?.()
    }
    if (offset === undefined) source.start(time)
    else (source as AudioBufferSourceNode).start(time, offset)
    if (end !== undefined) source.stop(end)
  }
  function dc(value: number, key?: string) {
    const signal = ctx.createConstantSource()
    signal.offset.value = value
    if (key) params[key] = signal.offset
    play(signal)
    return signal
  }
  function gesture(t: number, duration: number, dest: AudioNode, note?: Note, controls = false) {
    const shaper = ctx.createBiquadFilter()
    shaper.type = 'highshelf'
    shaper.frequency.value = 1200
    let pressure = note?.pressure ?? livePressure
    let wheel = note?.wheel ?? liveWheel
    // Per-note signals for instruments which respond to wheel and pressure
    // inside the voice, before the shared output gain and pan.
    const control = (value: number) => {
      if (!controls) return
      const signal = ctx.createConstantSource()
      signal.offset.value = value
      play(signal, t, t + duration)
      return signal
    }
    const pressureCV = control(pressure),
      wheelCV = control(wheel)
    function updateCV(p: number, w: number, now: number) {
      pressureCV?.offset.setTargetAtTime(p, now, 0.005)
      wheelCV?.offset.setTargetAtTime(w, now, 0.005)
    }
    const input = gain(ctx, 1 + 0.24 * pressure)
    shaper.gain.value = pressure * 5 + wheel * 8
    const heldGate = gain(ctx)
    liveGates?.push(heldGate)
    input.connect(heldGate).connect(shaper)
    if (note?.pan) {
      const pan = ctx.createStereoPanner()
      pan.pan.value = clip(note.pan)
      shaper.connect(pan).connect(dest)
    } else shaper.connect(dest)

    // One cents signal fans out to every oscillator or grain of this note.
    const cents = ctx.createConstantSource()
    const base = 100 * (note?.bend ?? liveBend)
    const glide = (note?.bendTime ?? 0) / 1000
    if (note?.[gestureCurve]?.length && !note[motionPath]) {
      const first = note[gestureCurve][0]
      const origin = base - 100 * first.bend
      for (const [index, x] of note[gestureCurve].entries()) {
        const at = t + (index ? x.at : 0)
        const schedule = (param: AudioParam, value: number) => {
          if (!index) param.setValueAtTime(value, at)
          else param.linearRampToValueAtTime(value, at)
        }
        schedule(cents.offset, origin + 100 * x.bend)
        schedule(input.gain, 1 + 0.24 * x.pressure)
        schedule(shaper.gain, x.pressure * 5 + (x.tone - 0.6) * 12)
        if (pressureCV) schedule(pressureCV.offset, x.pressure)
      }
    } else if (!note?.[motionPath] && glide > 0 && note?.bendStart) {
      cents.offset.setValueAtTime(base + 100 * note.bendStart, t)
      cents.offset.linearRampToValueAtTime(base, t + glide)
    } else cents.offset.value = base
    if (note?.vibrato) {
      const vib = oscillator(ctx, note.vibratoRate ?? 5.5)
      vib.connect(gain(ctx, note.vibrato * 100)).connect(cents.offset)
      play(vib, t, t + duration)
    }
    const offline = 'startRendering' in ctx
    let previous = t
    const memory: MotionMemory = new Map()
    const changes = note?.[liveSource]?.changes ?? {}
    function animate() {
      if (!note?.[motionPath] || ctx.currentTime < t || ctx.currentTime > t + duration) return
      const now = ctx.currentTime
      const v = expressionAt(note, now - t, changes, memory, Math.max(0, now - previous), true)
      previous = now
      cents.offset.setTargetAtTime(100 * v.bend, now, 0.005)
      updateCV(v.pressure, v.wheel, now)
      input.gain.setTargetAtTime(1 + 0.24 * v.pressure, now, 0.005)
      shaper.gain.setTargetAtTime(v.pressure * 5 + v.wheel * 8, now, 0.005)
    }
    if (note?.[motionPath]) {
      if (offline) {
        const size = Math.max(2, Math.min(4096, Math.ceil(duration * 90) + 1))
        const pitch = new Float32Array(size),
          gain = new Float32Array(size),
          shelf = new Float32Array(size)
        const force = controls ? new Float32Array(size) : undefined,
          mod = controls ? new Float32Array(size) : undefined
        const dt = duration / (size - 1)
        for (let i = 0; i < size; i++) {
          const v = expressionAt(note, i * dt, changes, memory, dt)
          if (force && mod) {
            force[i] = v.pressure
            mod[i] = v.wheel
          }
          pitch[i] = 100 * v.bend
          gain[i] = 1 + 0.24 * v.pressure
          shelf[i] = v.pressure * 5 + v.wheel * 8
        }
        if (force && mod) {
          pressureCV!.offset.setValueCurveAtTime(force, t, duration)
          wheelCV!.offset.setValueCurveAtTime(mod, t, duration)
        }
        cents.offset.setValueCurveAtTime(pitch, t, duration)
        input.gain.setValueCurveAtTime(gain, t, duration)
        shaper.gain.setValueCurveAtTime(shelf, t, duration)
      } else {
        animating.add(animate)
        animate()
        timer ??= setInterval(() => {
          for (const f of animating) f()
        }, 12)
      }
    }
    const off =
      offline || !note?.[flushPath]?.length
        ? undefined
        : onFlush(note, () => {
            if (ctx.currentTime >= t) heldGate.gain.setTargetAtTime(0, ctx.currentTime, 0.004)
          })
    if (off) unregister.add(off)
    const update: NonNullable<Unit['expression']> = (p, w, bend) => {
      if (!matchesOrigin(note)) return
      if (note?.[motionPath]) {
        if (p !== undefined) changes.pressure = p
        if (w !== undefined) changes.wheel = w
        if (bend !== undefined) changes.bend = bend
        animate()
        return
      }
      const now = ctx.currentTime
      if (p !== undefined || w !== undefined) {
        pressure = p ?? pressure
        wheel = w ?? wheel
        updateCV(pressure, wheel, now)
        input.gain.setTargetAtTime(1 + 0.24 * pressure, now, 0.005)
        shaper.gain.setTargetAtTime(5 * pressure + 8 * wheel, now, 0.005)
      }
      if (bend !== undefined) {
        cents.offset.cancelAndHoldAtTime(now)
        cents.offset.setTargetAtTime(bend * 100, now, 0.005)
      }
    }
    held.add(update)
    play(cents, t, t + duration, undefined, () => {
      if (offline && 'length' in ctx && Number(ctx.length) > ctx.sampleRate * 10) shaper.disconnect()
      held.delete(update)
      animating.delete(animate)
      if (!animating.size) {
        clearInterval(timer)
        timer = undefined
      }
      if (off) {
        off()
        unregister.delete(off)
      }
    })
    return { input, cents, pressure: pressureCV, wheel: wheelCV }
  }
  function expression(pressure?: number, wheel?: number, bend?: number) {
    if (!midiOrigin()) {
      if (pressure !== undefined) livePressure = pressure
      if (wheel !== undefined) liveWheel = wheel
      if (bend !== undefined) liveBend = bend
    }
    for (const update of held) update(pressure, wheel, bend)
  }
  function dispose() {
    disposed = true
    for (const source of active) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    active.clear()
    clearInterval(timer)
    animating.clear()
    for (const release of unregister) release()
    unregister.clear()
    held.clear()
    output.disconnect()
  }
  function unit(trigger?: Unit['trigger']): Unit {
    if (!trigger) return { output, params, dispose }
    return {
      output,
      params,
      dispose,
      expression,
      perform(note) {
        const sources: AudioScheduledSourceNode[] = []
        const gates: GainNode[] = []
        const tails: ((at: number) => number)[] = []
        liveReleases = tails
        liveSources = sources
        liveGates = gates
        try {
          trigger(ctx.currentTime, 60, note.pitch, note.velocity, note)
        } finally {
          liveReleases = undefined
          liveSources = undefined
          liveGates = undefined
        }
        let released = false
        return () => {
          if (disposed || released) return
          released = true
          const now = ctx.currentTime
          const tail = tails.length ? Math.max(...tails.map((fn) => fn(now))) : 0.16
          if (!tails.length) for (const g of gates) g.gain.setTargetAtTime(0, now, 0.025)
          for (const voice of sources) if (active.has(voice)) voice.stop(now + tail)
        }
      },
      trigger(time, duration, pitch, velocity, note) {
        if (disposed || velocity <= 0 || ![time, duration, pitch, velocity].every(Number.isFinite)) return
        trigger(
          Math.max(ctx.currentTime, time),
          clip(duration, 0.002, 120),
          clip(pitch, 0, 127),
          clip(velocity, 0, 1),
          note,
        )
      },
    }
  }
  return { output, params, play, dc, unit, gesture, onRelease }
}

export function gate(
  ctx: BaseAudioContext,
  start: number,
  length: number,
  peak: number,
  rise: number,
  tail: number,
  fall = 0.08,
  sustain = 1,
) {
  const amp = gain(ctx, 0)
  const attack = Math.min(rise, length)
  const top = (peak * attack) / Math.max(rise, 0.0001)
  const decay = Math.min(Math.max(0, length - attack), fall)
  const held = top * (1 - ((1 - sustain) * decay) / fall)
  const stop = start + length
  amp.gain.setValueAtTime(0, start)
  amp.gain.linearRampToValueAtTime(top, start + attack)
  if (decay > 0) amp.gain.linearRampToValueAtTime(held, Math.min(stop, start + attack + decay))
  amp.gain.setValueAtTime(held, stop)
  amp.gain.linearRampToValueAtTime(held * 0.12, stop + tail * 0.55)
  amp.gain.linearRampToValueAtTime(0, stop + tail)
  return amp
}

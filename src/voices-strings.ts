import { frameTrackerSource } from './output-safety.ts'
import type { PatchNode, ParamSpec, Unit } from './patchTypes.ts'
import type { Note } from './types.ts'
import {
  bank,
  choice,
  clip,
  control,
  detune,
  gain,
  gate,
  hz,
  level,
  mono,
  oscillator,
  random,
  release,
  shape,
} from './voices-tools.ts'

export const stringParams: Record<string, ParamSpec> = {
  engine: choice('Engine', ['Tuned delay', 'Legacy']),
  source: choice('Excitation', [
    'White noise',
    'Sine',
    'Mixed',
    'Sawtooth',
    'Audio burst',
    'Audio resonator',
    'Plucked string',
  ]),
  brightness: control('Brightness', 0.67),
  ring: control('Ring', 1.6, 0.1, 5, 0.05, 's'),
  release,
  detune,
  position: control('Pluck position', 0.22, 0.04, 0.96, 0.01),
  feedback: control('String feedback', 0.9999, 0.5, 0.9999, 0.0001),
  invert: choice('Invert feedback', ['Off', 'On']),
  exciterHz: control('Exciter frequency', 220, 10, 1000, 1, 'Hz'),
  exciterAttack: control('Exciter attack', 0.6, 0.01, 40, 0.01, 'ms'),
  exciterDecay: control('Exciter decay', 6, 0.01, 40, 0.01, 'ms'),
  velocityLevel: control('Velocity to level', 1),
  velocityAttack: control('Velocity to attack', 0, -1, 1, 0.01),
  pitchTone: control('Pitch to brightness', 0, -2, 2, 0.01),
}
const defaults = Object.fromEntries(
  Object.entries({ level, ...stringParams }).map(([k, v]) => [k, v.initial]),
)

// The worklet and the synchronous OfflineAudioContext path execute the same
// self-contained waveguide. No external definitions are needed in the audio thread.
function stringKernel(
  sr: number,
  p: Record<string, number>,
  pitchHz: number,
  velocity: number,
  pressure: number,
) {
  const tau = Math.PI * 2
  const inverted = !!p.invert
  const fraction = inverted ? 0.5 : 1
  const line = new Float32Array(Math.ceil(sr / 4) + 8)
  const source = p.source
  const attack = Math.max(1, sr * p.exciterAttack * 0.001 * 2 ** ((1 - velocity) * p.velocityAttack * 3))
  const decay = Math.max(1, sr * p.exciterDecay * 0.001)
  const excitationLength = attack + decay
  const sineInc = p.exciterHz / sr
  const mix = 0.16 + 0.68 * Math.min(1, Math.max(0, (Math.log2(pitchHz / 110) + 1) / 5))
  const seed = Math.round(pitchHz * 100) + 541
  let randomState = seed
  let position = 0,
    count = 0,
    cycle = 0,
    excitation = 0
  let delayedInput = 0,
    interpolated = 0,
    low = 0,
    mean = 0
  let previousCents = NaN,
    frequency = pitchHz,
    brightness = 0,
    length = 0,
    pass = 0,
    pole = 0,
    gain = 0
  let cutoff = 0,
    blocked = 0,
    norm = 0
  const loudness = 1 - (1 - velocity) * p.velocityLevel
  const sustain = Math.sqrt(p.feedback / 0.9999)
  // Match noise energy in a fixed audio band across render rates.
  const noiseScale = Math.sqrt(sr / 24000) * 1.28
  return (input: number, cents: number, color: number) => {
    if (cents !== previousCents || color !== brightness) {
      frequency = Math.min(sr * 0.375, Math.max(4, pitchHz * 2 ** (cents / 1200)))
      const old = length
      previousCents = cents
      brightness = color
      const omega = (tau * frequency) / sr
      const period = (sr * fraction) / frequency
      const tone = Math.min(1, Math.max(0, color + (p.pitchTone * Math.log2(frequency / 220)) / 8))
      // Spend part of the specified decay on a dispersive one-pole damper.
      // Solve its exact magnitude at the fundamental. The rest is broadband
      // attenuation. This keeps the pitch and ring time independent of rate.
      const loss = (6.907755279 * fraction) / (frequency * p.ring * (1 + 0.35 * pressure))
      const filtered = loss * (0.004 + 0.74 * (1 - tone) ** 3)
      const u = (1 - Math.cos(omega)) / Math.expm1(2 * filtered)
      pole = 1 / (1 + u + Math.sqrt(u * (u + 2)))
      gain = (inverted ? -1 : 1) * sustain * Math.exp(filtered - loss)
      const phase = Math.atan2(pole * Math.sin(omega), 1 - pole * Math.cos(omega))
      // A negative reflection uses half the path, keeping the same played
      // pitch while rejecting even modes. A unity-gain all-pass preserves
      // high notes that would die rapidly with linear interpolation.
      const path = period - phase / omega
      length = Math.max(1, Math.floor(path - 0.22))
      const ratio = Math.tan(((path - length) * omega) / 2) / Math.tan(omega / 2)
      pass = (1 - ratio) / (1 + ratio)
      if (old !== length && count) {
        delayedInput = line[(position - length - 1 + line.length) % line.length]
        interpolated = line[(position - length - 2 + line.length) % line.length]
      }
      cutoff = 1 - Math.exp((-tau * Math.min(sr * 0.42, frequency * 1.5 + 240 + 12500 * tone ** 2)) / sr)
      blocked = 1 - Math.exp((-tau * Math.min(20, frequency * 0.16)) / sr)
      const cycles = Math.max(1, excitationLength / period)
      norm = (source === 0 ? 0.85 : 0.72) / (source === 0 ? Math.sqrt(cycles) : cycles ** 0.8)
    }

    const raw = line[(position - length + line.length) % line.length]
    interpolated = delayedInput + pass * (raw - interpolated)
    delayedInput = raw
    low += (1 - pole) * (interpolated - low)
    const reflection = low * gain
    let force = 0
    if (source === 6) {
      // Initial triangular string displacement, one traversal long. Moving
      // the pluck changes the harmonic nulls rather than a post-filter gain.
      if (cycle < 1)
        force = (cycle < p.position ? cycle / p.position : (1 - cycle) / (1 - p.position)) * 1.1 - 0.55
    } else if (source === 5) {
      // Continuous input excites a resonator. The dry signal is not passed through.
      force = Math.max(-1, Math.min(1, input)) * 0.16
    } else if (count < excitationLength) {
      const envelope = count < attack ? count / attack : (excitationLength - count) / decay
      const oscillatorPhase = count * sineInc
      const phase = oscillatorPhase - Math.floor(oscillatorPhase)
      const sine = Math.cos(tau * phase)
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0
      const noise = (randomState / 2147483648 - 1) * noiseScale
      if (source === 0) force = noise
      if (source === 1) force = sine
      if (source === 2) force = (1 - mix) * sine + mix * noise
      if (source === 3) {
        // Smooth the saw edge over the adjacent samples.
        force = 2 * phase - 1
        if (phase < sineInc) force += (1 - phase / sineInc) ** 2
        if (phase > 1 - sineInc) force -= (1 - (1 - phase) / sineInc) ** 2
      }
      if (source === 4) force = Math.min(1, Math.max(-1, input))
      force *= envelope * norm
    }
    excitation += cutoff * (force - excitation)
    // Bound the internal state on sustained resonant input, independently
    // of downstream output level. Keep normal decaying vibrations linear.
    const next = reflection + excitation
    line[position] = Math.abs(next) <= 1 ? next : Math.sign(next) * (2 - 1 / Math.abs(next))
    if (++position >= line.length) position = 0
    count++
    cycle += frequency / (sr * fraction)
    const value = source === 5 ? reflection : next
    mean += blocked * (value - mean)
    return (value - mean) * loudness
  }
}

const registered = new WeakSet<BaseAudioContext>()
const pending = new WeakMap<BaseAudioContext, Promise<void>>()
const processorName = 'wirelude-string-v1'
export function prepareStrings(ctx: BaseAudioContext) {
  if (!ctx.audioWorklet || registered.has(ctx)) return Promise.resolve()
  const task = pending.get(ctx)
  if (task) return task
  const source = `
    ${frameTrackerSource}
    const makeString = (${stringKernel.toString()});
    registerProcessor("${processorName}", class extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [{name:'cents', defaultValue:0}, {name:'brightness', defaultValue:0.67}]
      }
      constructor({processorOptions: opts}) {
        super()
        this.clock = frameTracker(sampleRate, opts.createdAtFrame)
        this.opts = opts
        this.start = Math.round(opts.start * sampleRate)
        this.end = Math.ceil(opts.end * sampleRate)
        this.port.onmessage = () => { this.end = -1 }
      }
      process(inputs,outputs,params) {
        const out = outputs[0][0]
        const frame = this.clock.observe(currentFrame, out.length)
        if (frame >= this.end) return false
        if (this.start >= frame + out.length) return true
        if (!this.step) {
          const {p,frequency,velocity,pressure} = this.opts
          this.step = makeString(sampleRate,p,frequency,velocity,pressure)
        }
        const data = inputs[0]?.[0], cents = params.cents, color = params.brightness
        const end = Math.min(this.end - frame,out.length)
        for (let i = Math.max(0,this.start - frame); i < end; i++)
          out[i] = this.step(data ? data[i] : 0,cents.length===1?cents[0]:cents[i],color.length===1?color[0]:color[i])
        return frame + out.length < this.end
      }
    })`
  const file = location.protocol === 'file:'
  const url = file
    ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
    : URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  const registration = ctx.audioWorklet
    .addModule(url)
    .then(() => {
      registered.add(ctx)
    })
    .finally(() => {
      if (!file) URL.revokeObjectURL(url)
      pending.delete(ctx)
    })
  pending.set(ctx, registration)
  return registration
}

// Keep the original WIRELUDE noise seed, MIDI rounding, one-shot duration and
// filter arithmetic for saved sessions. The waveguide below uses none of this
// cache and does not introduce a limiter or a different envelope into old takes.
function legacyString(ctx: BaseAudioContext, p: PatchNode['params']): Unit {
  const controls = bank(ctx, p.level)
  const fine = controls.dc(p.detune, 'detune')
  const color = controls.dc(p.brightness, 'brightness')
  const tone = ctx.createBiquadFilter()
  tone.type = 'highshelf'
  tone.frequency.value = 1500
  // Zero dB at the saved setting. New modulation cables can still move tone.
  tone.gain.value = -12 * Math.fround(p.brightness)
  color.connect(gain(ctx, 12)).connect(tone.gain)
  tone.connect(controls.output)
  const cache = new Map<number, AudioBuffer>()
  function sample(pitch: number) {
    const rand = random(541 + pitch)
    const f = Math.min(ctx.sampleRate / 4, hz(pitch))
    const smoothing = 0.48 - p.brightness * 0.43
    const period = ctx.sampleRate / f - smoothing
    const delay = Math.floor(period)
    const fraction = period - delay
    const line = new Float32Array(delay + 2)
    const loss = Math.exp(-5 / (f * p.ring))
    let previous = 0
    let dc = 0
    return mono(ctx, p.ring, (t, i) => {
      const pos = i % line.length
      const delayed =
        line[(pos + 2) % line.length] * (1 - fraction) + line[(pos + 1) % line.length] * fraction
      const value = i < delay ? rand() : loss * ((1 - smoothing) * delayed + smoothing * previous)
      previous = delayed
      line[pos] = value
      dc += 0.003 * (value - dc)
      return (value - dc) * Math.min(1, (p.ring - t) * 100)
    })
  }
  return controls.unit((time, duration, pitch, velocity, note) => {
    const key = Math.round(pitch)
    if (!cache.has(key)) {
      if (cache.size >= 24) cache.delete(cache.keys().next().value!)
      cache.set(key, sample(key))
    }
    const src = ctx.createBufferSource()
    src.buffer = cache.get(key)!
    fine.connect(src.detune)
    const voice = controls.gesture(time, duration + p.release, tone, note)
    voice.cents.connect(src.detune)
    src.connect(gate(ctx, time, duration, velocity, 0.001, p.release)).connect(voice.input)
    controls.play(src, time, time + duration + p.release, undefined, () => fine.disconnect(src.detune))
  })
}

export function createString(ctx: BaseAudioContext, node: PatchNode): Unit {
  const p = { ...defaults, ...node.params }
  if ((node.params.engine ?? 1) === 1) return legacyString(ctx, p)
  const controls = bank(ctx, p.level)
  const fine = controls.dc(p.detune, 'detune')
  const color = controls.dc(p.brightness, 'brightness')
  const input = gain(ctx)
  input.channelCount = 1
  input.channelCountMode = 'explicit'
  const sources = new Set<() => void>()
  const external = p.source === 4 || p.source === 5
  const continuous = p.source === 5
  let disposed = false
  const cache = new Map<string, AudioBuffer>()

  // Direct calls to createVoice can precede graph preparation. Use the same
  // tuned loop as a sample or as the impulse response of an input resonator.
  function render(pitch: number, velocity: number, pressure: number) {
    const key = external ? 'ir:' + pitch : [pitch, velocity, pressure].join(':')
    if (!cache.has(key)) {
      const sr = ctx.sampleRate
      const n = Math.ceil(sr * (p.ring * 1.35 + 0.13))
      const buffer = ctx.createBuffer(1, n, sr)
      const data = buffer.getChannelData(0)
      const next = stringKernel(
        sr,
        external ? { ...p, source: 5 } : p,
        hz(pitch),
        external ? 1 : velocity,
        external ? 0 : pressure,
      )
      for (let i = 0; i < n; i++)
        data[i] = next(i === 0 ? 1 : 0, 0, p.brightness) * Math.min(1, (n - i) / (sr * 0.012))
      while (cache.size >= Math.max(1, Math.floor(2400000 / n))) cache.delete(cache.keys().next().value!)
      cache.set(key, buffer)
    }
    return cache.get(key)!
  }
  function sound(time: number, length: number | undefined, pitch: number, velocity: number, note?: Note) {
    const pressure = clip(note?.pressure ?? 0, 0, 1)
    const natural = continuous ? 31536000 : p.ring * (1 + 0.35 * pressure) + 0.12
    const duration = Math.min(natural, (length ?? natural) + p.release)
    const end = time + duration
    const vibrato =
      length === undefined && note?.vibrato ? oscillator(ctx, note.vibratoRate ?? 5.5) : undefined
    const g = controls.gesture(time, duration, controls.output, vibrato ? { ...note!, vibrato: 0 } : note)
    if (vibrato && note?.vibrato) {
      vibrato.connect(gain(ctx, note.vibrato * 100)).connect(g.cents.offset)
      controls.play(vibrato, time, end)
    }
    const envelope = length !== undefined ? gate(ctx, time, length, 1, 0.0004, p.release) : gain(ctx)
    envelope.connect(g.input)
    const disconnect: (() => void)[] = []
    const stop = () => {
      if (!sources.delete(stop)) return
      for (const fn of disconnect) fn()
      envelope.disconnect()
    }
    sources.add(stop)
    const timer = ctx.createConstantSource()
    controls.play(timer, time, end, undefined, stop)
    if (registered.has(ctx)) {
      const string = new AudioWorkletNode(ctx, processorName, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        parameterData: { brightness: 0 },
        processorOptions: {
          p,
          frequency: hz(pitch),
          velocity,
          pressure,
          start: time,
          end,
          createdAtFrame: Math.round(ctx.currentTime * ctx.sampleRate),
        },
      })
      const cents = string.parameters.get('cents')!
      const brightness = string.parameters.get('brightness')!
      fine.connect(cents)
      g.cents.connect(cents)
      color.connect(brightness)
      if (external) input.connect(string)
      string.connect(envelope)
      disconnect.push(() => {
        string.port.postMessage('stop')
        string.port.close()
        fine.disconnect(cents)
        color.disconnect(brightness)
        if (external) input.disconnect(string)
        string.disconnect()
      })
    } else {
      const buffer = render(pitch, velocity, pressure)
      const filter = ctx.createBiquadFilter()
      filter.type = 'highshelf'
      filter.frequency.value = 1500
      filter.gain.value = -12 * p.brightness
      const amplitude = gain(ctx, 12)
      color.connect(amplitude).connect(filter.gain)
      filter.connect(envelope)
      disconnect.push(() => color.disconnect(amplitude))
      if (external) {
        const conv = ctx.createConvolver()
        conv.normalize = false
        conv.buffer = buffer
        const burst = gain(ctx, 0)
        const level = 1 - p.velocityLevel * (1 - velocity)
        if (continuous) burst.gain.setValueAtTime(level, time)
        else {
          const peak = time + 0.001 * p.exciterAttack * 2 ** ((1 - velocity) * p.velocityAttack * 3)
          burst.gain.setValueAtTime(0, time)
          burst.gain.linearRampToValueAtTime(level * 4, peak)
          burst.gain.linearRampToValueAtTime(0, peak + 0.001 * p.exciterDecay)
        }
        input.connect(burst).connect(conv).connect(filter)
        disconnect.push(() => input.disconnect(burst))
      } else {
        const src = ctx.createBufferSource()
        src.buffer = buffer
        fine.connect(src.detune)
        g.cents.connect(src.detune)
        src.connect(filter)
        controls.play(src, time, end)
        disconnect.push(() => fine.disconnect(src.detune))
      }
    }
    let released = false
    return () => {
      if (released || disposed || !sources.has(stop)) return
      released = true
      const now = ctx.currentTime
      envelope.gain.cancelScheduledValues(now)
      envelope.gain.setValueAtTime(1, now)
      envelope.gain.linearRampToValueAtTime(0.12, now + p.release * 0.55)
      envelope.gain.linearRampToValueAtTime(0, now + p.release)
      timer.stop(Math.min(end, now + p.release))
      g.cents.stop(Math.min(end, now + p.release))
      vibrato?.stop(Math.min(end, now + p.release))
    }
  }
  // Limit only after summing the voices. Preserve headroom at quiet levels.
  const output = shape(ctx, (x) => 0.97 * Math.tanh((x * 4) / 0.97), 4097)
  controls.output.connect(gain(ctx, 0.25)).connect(output)
  const core = controls.unit((...args) => {
    sound(...args)
  })
  return {
    ...core,
    output,
    input,
    perform(note) {
      if (disposed || !Number.isFinite(note.pitch) || !(note.velocity > 0)) return () => {}
      return sound(ctx.currentTime, undefined, clip(note.pitch, 0, 127), clip(note.velocity, 0, 1), note)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const stop of sources) stop()
      core.dispose?.()
      output.disconnect()
      input.disconnect()
      cache.clear()
    },
  }
}

import type { ModuleSpec, PatchNode, Unit } from './patchTypes'
import {
  attack,
  bank,
  choice,
  control,
  decay,
  detune,
  gain,
  gate,
  hz,
  level,
  mono,
  oscillator,
  random,
  release,
  tau,
  wave,
  waves,
} from './voices-tools'
import { sampleVoices, sampleSources, sampleUnit } from './voices-samples'
import { modSpecs, modUnit } from './voices-cv'
import { fmParams, fmTargets, createFm } from './voices-fm.ts'
export { modSpecs }
export { sampleKinds } from './voices-samples'

const cutoff = control('Cutoff', 3700, 60, 18000, 1, 'Hz')
const resonance = control('Resonance', 1, 0.1, 8, 0.1, 'Q')
const sustain = control('Sustain', 0.68)
const envelope = { attack, decay, sustain, release }
const pitched = ['level', 'detune', 'cutoff']
const synth = (
  name: string,
  description: string,
  params: ModuleSpec['params'],
  modulatable = pitched,
): ModuleSpec => ({
  name,
  group: 'Synths',
  description,
  params: { level, ...params },
  modulatable,
  inputs: ['events'],
})

export const voiceSpecs: Record<string, ModuleSpec> = {
  oscillator: synth(
    'Oscillator',
    'Polyphonic dual oscillator with a detuned companion and low-pass filter.',
    {
      wave: { ...wave, initial: 1 },
      detune,
      spread: control('Spread', 8, 0, 60, 1, 'ct'),
      cutoff,
      resonance,
      ...envelope,
    },
    [...pitched, 'resonance'],
  ),
  fmSynth: synth(
    'FM Synth',
    'Classic keeps the two-operator sound. Switch routing for separate A, B and C envelopes. Pitch envelopes bend B and C in cents.',
    {
      detune,
      cutoff,
      ...envelope,
      ...fmParams,
    },
    [...pitched, ...fmTargets],
  ),
  karplusStrong: synth(
    'Karplus Strong',
    'Noise-excited string with fractional delay and progressively damped harmonics.',
    {
      brightness: control('Brightness', 0.67),
      ring: control('Ring', 1.6, 0.1, 5, 0.05, 's'),
      release,
      detune,
    },
    ['level', 'detune'],
  ),
  drumSynth: synth(
    'Drum Synth',
    'Synthesized kick, snare, clap, hats, toms and metallic percussion on MIDI drum lanes.',
    {
      tune: control('Tune', 0, -12, 12, 0.1, 'st'),
      decay,
      noise: control('Noise', 0.6),
      bend: control('Bend', 0.52),
      cutoff: { ...cutoff, initial: 14500 },
    },
    ['level', 'cutoff'],
  ),
  additive: synth(
    'Additive',
    'Blend the fundamental, octave, fifth and high partials with adjustable stretch.',
    {
      detune,
      octave: control('Octave', 0.4),
      fifth: control('Fifth', 0.28),
      air: control('Air', 0.15),
      stretch: control('Stretch', 0, 0, 0.05, 0.001),
      cutoff,
      ...envelope,
    },
  ),
  ...sampleVoices,
}

export const sourceSpecs: Record<string, ModuleSpec> = {
  signalGenerator: {
    name: 'Signal Generator',
    group: 'Sources',
    description:
      'Continuous waveform with audio-rate frequency control. Incoming notes retune the oscillator.',
    inputs: ['events'],
    params: {
      level: { ...level, initial: 0.13 },
      frequency: control('Frequency', 220, 0.1, 16000, 0.1, 'Hz'),
      wave,
      detune,
    },
    modulatable: ['level', 'frequency', 'detune'],
  },
  noise: {
    name: 'Noise',
    group: 'Sources',
    description: 'Repeatable white, pink or brown noise routed through a low-pass filter.',
    params: {
      level: { ...level, initial: 0.18 },
      color: choice('Color', ['White', 'Pink', 'Brown']),
      cutoff,
    },
    modulatable: ['level', 'cutoff'],
  },
  metronome: {
    name: 'Metronome',
    group: 'Sources',
    description: 'Tempo-locked click with a separate downbeat accent.',
    params: {
      level,
      beats: control('Beats', 4, 1, 12, 1),
      accent: control('Accent', 0.5),
      tone: control('Tone', 980, 180, 2400, 10, 'Hz'),
    },
    modulatable: ['level'],
  },
  ...sampleSources,
}

function string(ctx: BaseAudioContext, pitch: number, brightness: number, ring: number) {
  const rand = random(541 + pitch)
  const f = Math.min(ctx.sampleRate / 4, hz(pitch))
  const smoothing = 0.48 - brightness * 0.43
  const period = ctx.sampleRate / f - smoothing
  const delay = Math.floor(period)
  const fraction = period - delay
  const line = new Float32Array(delay + 2)
  const loss = Math.exp(-5 / (f * ring))
  let previous = 0
  let dc = 0
  return mono(ctx, ring, (t, i) => {
    const pos = i % line.length
    const delayed = line[(pos + 2) % line.length] * (1 - fraction) + line[(pos + 1) % line.length] * fraction
    const value = i < delay ? rand() : loss * ((1 - smoothing) * delayed + smoothing * previous)
    previous = delayed
    line[pos] = value
    dc += 0.003 * (value - dc)
    return (value - dc) * Math.min(1, (ring - t) * 100)
  })
}

function drum(ctx: BaseAudioContext, pitch: number, p: PatchNode['params']) {
  const kick = pitch === 35 || pitch === 36
  const snare = pitch === 38 || pitch === 40
  const hat = [42, 44, 46, 49, 51].includes(pitch)
  const clap = pitch === 39
  const bell = pitch === 56 || pitch === 37
  const dur = p.decay * (hat ? (pitch < 46 ? 0.42 : 1.8) : kick ? 1.8 : 1)
  const rand = random(883 + pitch)
  const tune = 2 ** (p.tune / 12)
  const base = (kick ? 48 : snare ? 181 : bell ? 527 : hz(pitch) * 1.35) * tune
  let low = 0
  return mono(ctx, dur, (t) => {
    const env = Math.min(1, 1500 * t) * Math.exp((-6 * t) / dur) * Math.min(1, (dur - t) * 900)
    const phase = base * t + p.bend * (kick ? 6 : 1.7) * (1 - Math.exp(-t * 85))
    const tone = Math.sin(tau * phase)
    const white = rand()
    low += 0.54 * (white - low)
    const bright = white - low
    if (kick) return env * (0.88 * Math.tanh(1.6 * tone) + white * p.noise * 0.33 * Math.exp(-300 * t))
    if (snare) return env * (0.5 * tone + p.noise * (white - 0.3 * low))
    if (clap) return env * (0.25 + p.noise) * bright * (t < 0.045 ? 1 + 0.65 * Math.cos(tau * 70 * t) : 1)
    if (bell) return env * (0.46 * tone + 0.32 * Math.sin(tau * phase * 1.49))
    if (hat) {
      const metal = [3380, 4113, 5923, 7221].reduce((s, f) => s + Math.sin(tau * t * f * tune), 0)
      return env * (0.052 * metal + p.noise * bright)
    }
    return env * (0.78 * tone + p.noise * 0.32 * white * Math.exp(-220 * t))
  })
}

function noise(ctx: BaseAudioContext, color: number) {
  const rand = random(787)
  let a = 0,
    b = 0,
    c = 0
  return mono(ctx, 3, () => {
    const x = rand()
    if (color === 0) return x
    if (color === 2) return (a = 0.995 * a + 0.06 * x)
    a = 0.997 * a + 0.038 * x
    b = 0.96 * b + 0.14 * x
    c = 0.65 * c + 0.32 * x
    return 0.62 * (a + b + c + 0.24 * x)
  })
}

export function createVoice(
  ctx: BaseAudioContext,
  node: PatchNode,
  buffer?: AudioBuffer,
  bpm = 120,
  start = ctx.currentTime,
  offset = 0,
  beats = 4,
  samplesById?: Map<string, AudioBuffer>,
): Unit | undefined {
  const { kind, params: p } = node
  const elapsed = (offset * 15) / bpm
  if (Object.hasOwn(modSpecs, kind)) return modUnit(ctx, node, bpm, start, elapsed, beats)
  if (Object.hasOwn(sampleVoices, kind) || Object.hasOwn(sampleSources, kind))
    return sampleUnit(ctx, node, buffer, bpm, start, elapsed, beats, samplesById)
  if (!Object.hasOwn(voiceSpecs, kind) && !Object.hasOwn(sourceSpecs, kind)) return undefined
  const { output, params, play, dc, unit, gesture } = bank(ctx, p.level)
  let bus: AudioNode = output
  if (p.cutoff !== undefined) {
    const filter = ctx.createBiquadFilter()
    filter.frequency.value = p.cutoff
    filter.Q.value = p.resonance ?? 0
    filter.connect(output)
    params.cutoff = filter.frequency
    if (p.resonance !== undefined) params.resonance = filter.Q
    bus = filter
  }
  if (kind === 'signalGenerator') {
    const osc = oscillator(ctx, p.frequency, waves[p.wave])
    osc.detune.value = p.detune
    params.frequency = osc.frequency
    params.detune = osc.detune
    osc.connect(bus)
    play(osc, start)
    return unit((time, _duration, pitch) => osc.frequency.setValueAtTime(hz(pitch), time))
  }
  if (kind === 'noise' || kind === 'metronome') {
    const src = ctx.createBufferSource()
    const beat = 60 / bpm
    src.buffer =
      kind === 'noise'
        ? noise(ctx, p.color)
        : mono(ctx, p.beats * beat, (t) => {
            const phase = t % beat
            if (phase > 0.065) return 0
            const first = t < beat
            return (
              Math.sin(tau * p.tone * (first ? 1.5 : 1) * phase) *
              Math.exp(-115 * phase) *
              (first ? 1 : 1 - p.accent)
            )
          })
    src.loop = true
    src.connect(bus)
    play(src, start, undefined, elapsed % src.buffer.duration)
    return unit()
  }
  const fine = p.detune === undefined ? undefined : dc(p.detune, 'detune')
  if (kind === 'fmSynth') return createFm(ctx, p, bus, fine!, { dc, play, gesture, unit })
  const cache = new Map<number, AudioBuffer>()
  return unit((time, duration, pitch, velocity, note) => {
    if (kind === 'drumSynth' || kind === 'karplusStrong') {
      const key = Math.round(pitch)
      const pluck = kind === 'karplusStrong'
      const src = ctx.createBufferSource()
      if (!cache.has(key)) {
        if (cache.size >= 24) cache.delete(cache.keys().next().value!)
        cache.set(key, pluck ? string(ctx, key, p.brightness, p.ring) : drum(ctx, key, p))
      }
      src.buffer = cache.get(key)!
      fine?.connect(src.detune)
      const voice = gesture(time, pluck ? duration + p.release : src.buffer.duration, bus, note)
      voice.cents.connect(src.detune)
      src
        .connect(pluck ? gate(ctx, time, duration, velocity, 0.001, p.release) : gain(ctx, velocity))
        .connect(voice.input)
      play(src, time, pluck ? time + duration + p.release : undefined, undefined, () =>
        fine?.disconnect(src.detune),
      )
      return
    }
    const amp = gate(ctx, time, duration, velocity, p.attack, p.release, p.decay, p.sustain)
    const voice = gesture(time, duration + p.release, bus, note)
    amp.connect(voice.input)
    const fundamental = hz(pitch)
    const end = time + duration + p.release
    function partial(ratio: number, weight: number, type: OscillatorType = 'sine', cents = 0) {
      const src = oscillator(ctx, fundamental * ratio, type)
      src.detune.value = cents
      fine!.connect(src.detune)
      voice.cents.connect(src.detune)
      src.connect(gain(ctx, weight)).connect(amp)
      play(src, time, end, undefined, () => fine!.disconnect(src.detune))
      return src
    }
    if (kind === 'additive') {
      const weights = [1, p.octave, p.fifth, p.air, p.air / 2, p.air / 3]
      const scale = Math.hypot(...weights)
      weights.forEach((amount, i) => {
        const ratio = (i + 1) * (1 + p.stretch * i)
        if (amount && ratio * fundamental < ctx.sampleRate / 2) partial(ratio, amount / scale)
      })
    } else {
      partial(1, 0.51, waves[p.wave], -p.spread / 2)
      partial(1, 0.49, waves[p.wave], p.spread / 2)
    }
  })
}

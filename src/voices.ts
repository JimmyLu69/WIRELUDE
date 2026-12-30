import { createAcoustic, acousticSpec } from './voices-acoustic.ts'
import { instrumentBankSpec, createInstrumentBank } from './voices-regions.ts'
export { prepareAcoustic } from './voices-acoustic.ts'
import { analogParams, createAnalog } from './voices-analog'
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
import { createDrums, drumParams } from './voices-drums.ts'
import { modSpecs, modUnit } from './voices-cv'
import { fmParams, fmTargets, createFm } from './voices-fm.ts'
import { createString, stringParams } from './voices-strings.ts'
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
    'Shape up to eight voices with pulse width, sync, stereo spread and a separate filter envelope.',
    {
      wave: choice('Wave', ['Sine', 'Triangle', 'Saw', 'Square', 'Reverse saw', 'Noise'], 1),
      ...analogParams,
      detune,
      spread: control('Spread', 8, -60, 60, 0.1, 'ct'),
      cutoff,
      resonance: { ...resonance, max: 20, step: 0.001 },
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
  karplusStrong: {
    ...synth(
      'Karplus Strong',
      'Tuned string with seven exciters. Connect audio for a short burst or a continuously driven resonator.',
      stringParams,
      ['level', 'detune', 'brightness'],
    ),
    inputs: ['events', 'audio'],
  },
  drumSynth: synth(
    'Drum Synth',
    'Synthesized kick, snare, clap, hats, toms and metallic percussion on MIDI drum lanes.',
    {
      tune: control('Tune', 0, -12, 12, 0.1, 'st'),
      decay,
      noise: control('Noise', 0.6),
      bend: control('Bend', 0.52),
      cutoff: { ...cutoff, initial: 14500 },
      ...drumParams,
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
  acoustic: acousticSpec,
  instrumentBank: instrumentBankSpec,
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
  if (kind === 'acoustic') return createAcoustic(ctx, p)
  if (kind === 'instrumentBank') return createInstrumentBank(ctx, node, samplesById, buffer)
  if (kind === 'drumSynth') return createDrums(ctx, node)
  if (kind === 'karplusStrong') return createString(ctx, node)
  if (Object.hasOwn(modSpecs, kind)) return modUnit(ctx, node, bpm, start, elapsed, beats)
  if (Object.hasOwn(sampleVoices, kind) || Object.hasOwn(sampleSources, kind))
    return sampleUnit(ctx, node, buffer, bpm, start, elapsed, beats, samplesById)
  if (!Object.hasOwn(voiceSpecs, kind) && !Object.hasOwn(sourceSpecs, kind)) return undefined
  const helpers = bank(ctx, p.level)
  if (kind === 'oscillator' && (p.unison || p.wave > 3))
    return createAnalog(ctx, { ...p, unison: p.unison || 1 }, helpers)
  const { output, params, play, dc, unit, gesture } = helpers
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
  return unit((time, duration, pitch, velocity, note) => {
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

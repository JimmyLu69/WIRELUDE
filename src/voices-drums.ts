import type { ParamSpec, PatchNode, Unit } from './patchTypes.ts'
import type { Track } from './types.ts'
import { bank, choice, clip, control, gain, hz, mono, random, shape, tau } from './voices-tools.ts'

export const drumTaps = ['Kick', 'Snare', 'Closed hat', 'Open hat', 'Clap', 'Low tom', 'High tom', 'Bell']
export const drumNotes = [36, 38, 42, 46, 39, 41, 48, 56]
export const drumKits = ['Legacy', 'Studio', 'Sub', 'Tight', 'Broken']
const aliases = [
  [35, 36],
  [38, 40],
  [42, 44],
  [46, 49, 51, 52, 55, 57, 59],
  [39],
  [41, 43, 45],
  [47, 48, 50],
  [37, 53, 54, 56],
]
export function drumIndex(key: number) {
  if (key < 8) return key
  const pad = aliases.findIndex((list) => list.includes(key))
  return pad === -1 ? 5 + Number(key >= 47) : pad
}

// One-shot tone, noise, pitch and filter contours. The four time pairs are
// independent. The base patch remains editable after changing kits.
const ms = (label: string) => control(label, 1, 0, label === 'Attack' ? 500 : 2000, 0.1, 'ms')
export const padSpec = {
  Wave: choice('Wave', ['Sine', 'Triangle', 'Saw', 'Square']),
  Tone: control('Tone', 1),
  Noise: control('Noise', 1),
  Start: control('Start', 180, 0, 1600, 1, 'Hz'),
  End: control('End', 50, 0, 1600, 1, 'Hz'),
  ToneAttack: ms('Attack'),
  ToneDecay: ms('Decay'),
  NoiseAttack: ms('Attack'),
  NoiseDecay: ms('Decay'),
  PitchAttack: ms('Attack'),
  PitchDecay: ms('Decay'),
  FilterAttack: ms('Attack'),
  FilterDecay: ms('Decay'),
  CutStart: control('Start', 10000, 10, 10000, 1, 'Hz'),
  CutEnd: control('End', 10, 10, 10000, 1, 'Hz'),
  Q: control('Resonance', 0.707, 0.1, 20, 0.001),
  Drive: control('Drive', 0),
  Pan: control('Pan', 0.5),
}
type Setting = keyof typeof padSpec
type Pad = Record<Setting, number>
type Params = PatchNode['params']
export const drumParams: Record<string, ParamSpec> = {
  kit: choice('Drum kit', drumKits, 1),
  oversampling: choice('Oversampling', ['1×', '2×', '4×', '8×'], 1),
  stereo: choice('Width', ['Mono', 'Stereo'], 1),
  choke: choice('Hat choke', ['Off', 'On'], 1),
  seed: control('Seed', 1463, 0, 65535, 1),
}
// -1 inherits a preset setting. All other values are absolute, including 0.
for (let index = 0; index < drumTaps.length; index++)
  for (const [field, param] of Object.entries(padSpec)) {
    const { options: _, ...range } = param
    drumParams['d' + index + field] = { ...range, min: -1, initial: -1 }
  }

function sound(
  Wave: number,
  Tone: number,
  Noise: number,
  Start: number,
  End: number,
  ToneDecay: number,
  NoiseDecay: number,
  PitchDecay: number,
  CutStart: number,
  CutEnd: number,
  FilterDecay: number,
  Drive: number,
  Pan = 0.5,
): Pad {
  return {
    Wave,
    Tone,
    Noise,
    Start,
    End,
    ToneDecay,
    NoiseDecay,
    PitchDecay,
    CutStart,
    CutEnd,
    FilterDecay,
    Drive,
    Pan,
    ToneAttack: 0.6,
    NoiseAttack: 0.3,
    PitchAttack: 0,
    FilterAttack: 0,
    Q: 0.707,
  }
}

const studio: Pad[] = [
  sound(0, 0.94, 0.5, 208, 49, 435, 19, 72, 8600, 1450, 72, 0.32),
  sound(0, 0.65, 0.92, 312, 181, 153, 320, 36, 9600, 3550, 244, 0.13),
  sound(3, 0.41, 0.76, 830, 810, 76, 112, 25, 10000, 6000, 100, 0.08, 0.63),
  sound(3, 0.44, 0.76, 820, 790, 396, 640, 50, 10000, 6100, 275, 0.06, 0.37),
  sound(1, 0.22, 0.95, 610, 368, 96, 375, 48, 8470, 1750, 260, 0.21),
  sound(0, 0.86, 0.41, 168, 102, 383, 58, 90, 5660, 1020, 112, 0.08, 0.39),
  sound(0, 0.81, 0.44, 252, 148, 302, 44, 73, 6220, 1860, 97, 0.1, 0.62),
  sound(3, 0.69, 0.21, 558, 530, 307, 65, 32, 8550, 1660, 277, 0.1, 0.56),
]
const kits: Partial<Pad>[][] = [
  [],
  [],
  [
    { Start: 154, End: 42, PitchDecay: 104, ToneDecay: 820, Noise: 0.34, Drive: 0.48 },
    { End: 157, Tone: 0.73, Noise: 0.88, NoiseDecay: 401, CutStart: 7900 },
    { Tone: 0.32, NoiseDecay: 140 },
    { Tone: 0.39, NoiseDecay: 855 },
    { CutStart: 6800, NoiseDecay: 472 },
    { End: 72, ToneDecay: 590 },
    { End: 111, ToneDecay: 418 },
    { Wave: 1, End: 385, ToneDecay: 525 },
  ],
  [
    { Start: 395, End: 61, PitchDecay: 43, ToneDecay: 243, Noise: 0.61 },
    { Wave: 1, End: 228, NoiseDecay: 166, ToneDecay: 89, CutStart: 10000 },
    { ToneDecay: 41, NoiseDecay: 68 },
    { ToneDecay: 145, NoiseDecay: 290 },
    { NoiseDecay: 195 },
    { End: 124, ToneDecay: 240 },
    { End: 180, ToneDecay: 177 },
    { Wave: 2, End: 618, ToneDecay: 127 },
  ],
  [
    { Wave: 1, Start: 327, End: 53, PitchDecay: 114, Drive: 0.9, CutStart: 3250, Q: 1.35 },
    { Wave: 2, End: 133, CutStart: 5100, CutEnd: 970, Q: 1.7, Drive: 0.62 },
    { Wave: 2, End: 598, CutStart: 8880, Q: 1.6 },
    { Wave: 2, End: 689, CutStart: 9290, Q: 1.7 },
    { CutStart: 3600, Q: 1.85, Drive: 0.68 },
    { Wave: 3, End: 86, Drive: 0.57 },
    { Wave: 1, End: 243, Drive: 0.72 },
    { Start: 260, End: 765, PitchDecay: 164, Drive: 0.51 },
  ],
]

export function drumSettings(p: Params, index: number): Pad {
  const values = { ...studio[index], ...kits[p.kit]?.[index] }
  for (const key of Object.keys(padSpec) as Setting[]) {
    const control = p['d' + index + key]
    if (control >= 0) values[key] = clip(control, padSpec[key].min, padSpec[key].max)
  }
  return values
}

export function drumContour(time: number, attack: number, decay: number, slope: number) {
  if (time < attack) return time / attack
  if (time >= attack + decay) return 0
  const u = 1 - (time - attack) / decay
  return slope === 1 ? u : slope === 2 ? u * u : u * u * u * u
}

// Band-limit discontinuous oscillators before any nonlinear processing.
function edge(phase: number, width: number) {
  if (phase < width) return -((phase / width - 1) ** 2)
  if (phase > 1 - width) return ((phase - 1) / width + 1) ** 2
  return 0
}
function waveAt(type: number, phase: number, step: number) {
  if (type === 0) return Math.sin(phase * tau)
  if (type === 1) return 1 - 4 * Math.abs(phase - 0.5)
  const correction = edge(phase, step)
  if (type === 2) return 2 * phase - 1 - correction
  return (phase < 0.5 ? 1 : -1) + correction - edge((phase + 0.5) % 1, step)
}
export function drumHit(
  ctx: BaseAudioContext,
  index: number,
  velocity: number,
  p: Params,
  s = drumSettings(p, index),
) {
  const oversample = 1 << (p.oversampling ?? 1)
  const rate = ctx.sampleRate * oversample
  const clock = (0.2 + 0.8 * velocity) * (p.decay / 0.24)
  const life = Math.max(s.ToneAttack + s.ToneDecay, s.NoiseAttack + s.NoiseDecay)
  const seconds = Math.min(5, (life * clock) / 1000) + 0.004
  const out = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate)
  const data = out.getChannelData(0)
  const rand = random(Math.imul(index + 1, 178163) + p.seed)
  const tuning = 2 ** (p.tune / 12)
  const noiseGain = s.Noise ** 2 * (p.noise / 0.6) * Math.sqrt(oversample)
  const height = ((s.Start - s.End) * p.bend) / 0.52
  const high = index === 2 || index === 3
  const wire = index === 1 || index === 4
  const damp = 1 / s.Q
  const dcPole = 1 - Math.exp((-tau * (high ? 5430 : wire ? 980 : 56)) / rate)
  const hp = 1 - Math.exp((-tau * 14) / rate)
  let low = 0,
    dc = 0,
    phase = 0,
    state1 = 0,
    state2 = 0
  const drive = s.Drive * 3
  const stride = 1000 / (clock * rate)
  // A short signed-square noise envelope supplies the skin/wire transient.
  // Keep the seeded excitation separate from note order and output sample rate.
  for (let i = 0; i < data.length; i++) {
    let sum = 0
    for (let n = 0; n < oversample; n++) {
      const time = (i * oversample + n) * stride
      const pitch = (s.End + height * drumContour(time, s.PitchAttack, s.PitchDecay, 4)) * tuning
      const delta = clip(pitch / rate, 0, 0.45)
      const osc = waveAt(s.Wave, phase % 1, delta)
      let body = osc
      if (high) {
        // The inharmonic partials form a metallic attack rather than a pitched chord.
        body = 0.16 * osc
        for (const k of [4.123, 5.71, 7.02, 8.733, 10.183, 12.463])
          if (delta * k < 0.475) body += 0.23 * waveAt(s.Wave, (phase * k) % 1, delta * k)
      } else if (index === 7) body = 0.62 * osc + 0.38 * waveAt(s.Wave, (phase * 1.486) % 1, delta * 1.486)
      else if (index === 1) body = 0.76 * osc + 0.24 * Math.sin(phase * 1.68 * tau)
      phase += delta
      const white = rand()
      low += (white - low) * dcPole
      let noise = (white - low) * drumContour(time, s.NoiseAttack, s.NoiseDecay, 1) * velocity
      if (index === 4) noise *= time < 39 ? 0.42 + 0.77 * Math.exp(-(time % 13) * 0.32) : 0.74
      const tone = body * s.Tone ** 2 * drumContour(time, s.ToneAttack, s.ToneDecay, 2) * velocity
      let sample = tone + noise * Math.abs(noise) * noiseGain
      if (s.CutStart < 10000) {
        // Topology-preserving state variable low-pass, stable for moving cutoffs.
        const cutoff =
          s.CutEnd + (s.CutStart - s.CutEnd) * drumContour(time, s.FilterAttack, s.FilterDecay, 2)
        const g = Math.tan(Math.PI * Math.min(cutoff / rate, 0.46))
        const band = (state1 + g * (sample - state2)) / (1 + g * (g + damp))
        sample = state2 + g * band
        state1 = 2 * band - state1
        state2 = 2 * sample - state2
      }
      dc += hp * (sample - dc)
      const clean = sample - dc
      sum += drive ? Math.tanh(clean * (1 + drive)) / (1 + 0.27 * drive) : clean
    }
    const fade = Math.min(1, (data.length - i - 1) / (0.004 * ctx.sampleRate))
    data[i] = clip(sum / oversample, -0.94, 0.94) * fade
  }
  return out
}

// Preserve the original kit for pre-upgrade projects.
function legacyDrum(ctx: BaseAudioContext, pitch: number, p: PatchNode['params']) {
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

// Same engine and four kit families in the arrangement. Track attack and
// release keep their musical roles, with no extra filter before the mixer.
export function trackDrum(ctx: BaseAudioContext, track: Track, pitch: number, velocity: number) {
  const p: Params = {
    kit: track.drumKit!,
    seed: 1463,
    oversampling: 1,
    decay: 0.24,
    tune: 0,
    bend: 0.52,
    noise: 0.6,
  }
  const index = drumIndex(pitch)
  const s = drumSettings(p, index)
  const duration = track.release / 0.18
  s.ToneDecay *= duration
  s.NoiseDecay *= duration
  s.ToneAttack = s.NoiseAttack = track.attack * 1000
  if (index < 2) s.Wave = ['sine', 'triangle', 'sawtooth', 'square'].indexOf(track.wave)
  return drumHit(ctx, index, velocity, p, s)
}

// Smoothly close a ringing pad when it is struck again, without scheduling a
// stop on a source that may already be playing its release.
export function drumChoke() {
  const gates = new Map<number, { time: number; level: AudioParam }>()
  return (index: number, time: number, level: AudioParam, hats = true) => {
    const lane = hats && index === 3 ? 2 : index
    const prev = gates.get(lane)
    if (prev && prev.time <= time) prev.level.setTargetAtTime(0, time, 0.002)
    gates.set(lane, { time, level })
  }
}

export function createDrums(ctx: BaseAudioContext, n: PatchNode): Unit {
  const p = n.params
  const { output, unit, gesture, play, dc } = bank(ctx, 1)
  const volume = dc(p.level, 'level')
  const cutoff = dc(p.cutoff, 'cutoff')
  const taps: Record<string, AudioNode> = {}
  const mix = p.kit
    ? shape(
        ctx,
        (x) => {
          const a = Math.abs(x)
          return a < 0.74 ? x : Math.sign(x) * (0.74 + 0.23 * Math.tanh((a - 0.74) / 0.23))
        },
        4097,
      )
    : output
  if (mix !== output) mix.connect(output)
  const channels = drumTaps.map((name) => {
    const filter = ctx.createBiquadFilter()
    filter.frequency.value = 0
    filter.Q.value = 0
    cutoff.connect(filter.frequency)
    const tap = gain(ctx, 0)
    volume.connect(tap.gain)
    filter.connect(tap).connect(mix)
    taps[name] = tap
    return filter
  })
  const choke = drumChoke()
  const cache = new Map<number, AudioBuffer>()
  const drums = unit((time, _duration, pitch, velocity, note) => {
    const key = Math.round(pitch)
    const index = drumIndex(key)
    const s = drumSettings(p, index)
    const strength = Math.max(1, Math.round(velocity * 127))
    const id = p.kit ? index * 128 + strength : key
    const src = ctx.createBufferSource()
    if (!cache.has(id)) {
      if (cache.size >= 48) cache.delete(cache.keys().next().value!)
      cache.set(id, p.kit ? drumHit(ctx, index, strength / 127, p, s) : legacyDrum(ctx, key, p))
    }
    src.buffer = cache.get(id)!
    const voice = gesture(time, src.buffer.duration, channels[index], note)
    voice.cents.connect(src.detune)
    const gate = gain(ctx, p.kit ? (127 * velocity) / strength : velocity)
    src.connect(gate)
    if (p.kit) choke(index, time, gate.gain, !!p.choke)
    if (p.kit && p.stereo && s.Pan !== 0.5) {
      const pan = ctx.createStereoPanner()
      pan.pan.value = s.Pan * 2 - 1
      gate.connect(pan).connect(voice.input)
    } else gate.connect(voice.input)
    play(src, time)
  })
  return {
    ...drums,
    taps,
    dispose() {
      drums.dispose?.()
      for (const tap of Object.values(taps)) tap.disconnect()
      cache.clear()
    },
  }
}

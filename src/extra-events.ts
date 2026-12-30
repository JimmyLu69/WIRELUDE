import type { ModuleSpec, Patch, PatchNode, Unit } from './patchTypes.ts'
import type { Note } from './types.ts'
import {
  LIMIT,
  amount,
  clamp,
  define,
  gate,
  mod,
  note,
  option,
  randomParams,
  value,
  velocity,
  words,
} from './events-kit.ts'

// Degrees within a diatonic scale, not chromatic pitch names. Each line is a section.
const scales = [
  [0, 2, 4, 5, 7, 9, 11],
  [0, 2, 3, 5, 7, 8, 10],
  [0, 2, 3, 5, 7, 9, 10],
  [0, 2, 4, 5, 7, 9, 10],
]
const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII']
export function progression(text: string, section: number) {
  const row = text.split(/\r?\n/)[section] ?? ''
  return words(row).map((t) => {
    const match = /^([1-7]|[ivIV]+)(?:\/([0-3]))?(?:\*([1-8]))?$/.exec(t)
    const degree = !match ? -1 : /^\d/.test(match[1]) ? +match[1] - 1 : roman.indexOf(match[1].toUpperCase())
    return { degree, inversion: Number(match?.[2] ?? 0), beats: Number(match?.[3] ?? 1) }
  })
}
const sequencer = define('Theory')
export const extraEvents = {
  chaosEngine: sequencer(
    'Chord progression',
    'One section per line. Use degrees 1–7 or I–VII, a dot for rest, /1 for first inversion and *2 to hold two slots. Mutation changes degrees within the scale.',
    {
      root: value('Root MIDI', 24, 84, 48),
      scale: option('Scale', ['Major', 'Minor', 'Dorian', 'Mixolydian']),
      section: option('Section', ['A', 'B', 'C', 'D']),
      progression: option('Progress', ['Cycle', 'Hold chord']),
      position: value('Chord number', 1, 128, 1),
      voices: option('Voicing', ['Triad', 'Seventh']),
      spacing: value('Slot', 1, 64, 8, 0.25, 'steps'),
      inversion: value('Invert', 0, 3, 0),
      chaos: amount('Mutation', 0),
      gate,
      velocity,
      ...randomParams,
    },
    ({ p, steps, rand, text }) => {
      const order = progression(text, p.section)
      if (!order.length) return []
      const events: Note[] = []
      const scale = scales[p.scale]
      const voices = p.voices + 3
      let step = 0
      for (let i = 0; step < steps && events.length < LIMIT && i < LIMIT; i++) {
        const cell = order[p.progression ? (p.position - 1) % order.length : i % order.length]
        const span = cell.beats * p.spacing
        if (cell.degree >= 0) {
          const degree = rand() < p.chaos ? (cell.degree + 1 + Math.floor(rand() * 6)) % 7 : cell.degree
          const inversion = mod(cell.inversion + p.inversion, voices)
          for (let v = 0; v < voices; v++) {
            const index = degree + v * 2
            const pitch = p.root + scale[index % 7] + 12 * (Math.floor(index / 7) + (v < inversion ? 1 : 0))
            events.push(note(step, pitch, span * p.gate, p.velocity))
          }
        }
        step += span
      }
      return events
    },
    [],
    'I\nII\nIII\nIV',
  ),
}

const level = value('Level', 0, 1, 0.5, 0.01)
const group = value('Link group', 1, 16, 1)
const mute = option('Mute', ['Hear', 'Mute'])
const loop = option('Playback', ['Once', 'Loop'])
const speed = value('Speed', 0.25, 4, 1, 0.01, '×')
const source = (
  name: string,
  description: string,
  params: ModuleSpec['params'],
  events = false,
): ModuleSpec => ({
  name,
  description,
  params,
  group: events ? 'Synths' : 'Sources',
  inputs: events ? ['events'] : [],
  modulatable: ['level'],
})
export const extraSampleKinds = ['producer', 'controllingSong', 'followingSong', 'audioClipLauncher']
export const extraAudioSpecs: Record<string, ModuleSpec> = {
  audioClipLauncher: source(
    'Audio clip launcher',
    'Select one loop to hear at a time. Each row keeps its own level and number of bars. Playback stays aligned with the transport.',
    {
      level,
      slot: option('Active clip', ['Stop', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], 1),
    },
  ),
  producer: source(
    'Bar editor',
    'Trim a recording and divide it into bars. Toggle bars below to omit them. Fit adjusts speed and pitch together. In Keys mode C4 triggers the first retained bar.',
    {
      level,
      mode: option('Trigger', ['Transport', 'Keys']),
      start: value('In', 0, 0.999, 0, 0.001),
      length: value('Span', 0.001, 1, 1, 0.001),
      bars: value('Source bars', 1, 32, 4),
      fit: option('Timing', ['Original', 'Fit to tempo'], 1),
      speed,
      loop: { ...loop, initial: 1 },
    },
    true,
  ),
  controllingSong: source(
    'Stem leader',
    'Assign matching stems to the same group. Playback position, rate and group gain come from the first active leader. In and span refer to source bars.',
    {
      group,
      level,
      mute,
      groupLevel: value('Group gain', 0, 1, 1, 0.01),
      scene: option('Stem set', ['File', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']),
      beatOffset: value('Beat offset', -10, 10, 0, 0.125, 'beats'),
      play: option('Group play', ['Pause', 'Play'], 1),
      sourceBpm: value('Source BPM', 30, 300, 120, 0.1),
      from: value('Start bar', 1, 512, 1),
      bars: value('Bars', 1, 64, 4),
      speed,
      loop,
    },
  ),
  followingSong: source(
    'Stem follower',
    'Follows a stem leader in this group. Use recordings with a common starting point. The local mute and trim affect only this return.',
    {
      group,
      level,
      mute,
      trim: value('File offset', 0, 500, 0, 1, 'ms'),
    },
  ),
  razor: source(
    'Harmonic bank',
    'Additive oscillator with three resonant peaks. Peak positions are harmonic numbers. Shape the first sixteen harmonics below.',
    {
      level,
      partials: value('Partials', 1, 320, 48),
      rolloff: value('Rolloff', 0.2, 3, 1.3, 0.01),
      even: value('Even partials', -1, 1, 0.65, 0.01),
      peak1: value('Peak 1', 1, 320, 3),
      gain1: value('Boost 1', 0, 12, 1, 0.1),
      width1: value('Width 1', 0.1, 16, 0.6, 0.1),
      peak2: value('Peak 2', 1, 320, 7),
      gain2: value('Boost 2', 0, 12, 0.7, 0.1),
      width2: value('Width 2', 0.1, 16, 1.3, 0.1),
      peak3: value('Peak 3', 1, 320, 14),
      gain3: value('Boost 3', 0, 12, 0.3, 0.1),
      width3: value('Width 3', 0.1, 16, 2.1, 0.1),
      attack: value('Attack', 0.001, 2, 0.01, 0.001, 's'),
      decay: value('Decay', 0.001, 3, 0.2, 0.001, 's'),
      sustain: amount('Sustain', 0.5),
      release: value('Release', 0.005, 4, 0.24, 0.005, 's'),
    },
    true,
  ),
}

export function manualPartials(text = '') {
  const parts = words(text)
  return Array.from({ length: 16 }, (_, i) => (Number.isFinite(+parts[i]) ? clamp(+parts[i], 0, 1) : 1))
}
export function partialDetunes(text = '') {
  const parts = words(text)
  return Array.from({ length: 16 }, (_, i) =>
    Number.isFinite(+parts[i + 16]) ? clamp(+parts[i + 16], -100, 100) : 0,
  )
}

export function coefficients(node: PatchNode) {
  const p = node.params
  const manual = manualPartials(node.text)
  const imag = new Float32Array(Math.round(p.partials) + 1)
  let sum = 0
  for (let k = 1; k < imag.length; k++) {
    let color = 1
    for (let band = 1; band <= 3; band++) {
      const distance = (k - p['peak' + band]) / p['width' + band]
      color += p['gain' + band] * Math.exp(-0.5 * distance * distance)
    }
    imag[k] = (color * (k % 2 ? 1 : p.even) * (manual[k - 1] ?? 1)) / Math.pow(k, p.rolloff)
    sum += Math.abs(imag[k])
  }
  // A fixed normalization leaves a deliberately muted fundamental silent.
  if (sum > 0) for (let k = 1; k < imag.length; k++) imag[k] /= sum
  return imag
}

export function activeBars(node: PatchNode) {
  const disabled = new Set(words(node.text ?? '').map(Number))
  return Array.from({ length: Math.round(node.params.bars) }, (_, i) => i + 1).filter((i) => !disabled.has(i))
}
export const quarterNotes = (patch: Patch) => ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4)
export function leaderFor(node: PatchNode, patch: Patch) {
  return patch.nodes.find(
    (n) => n.kind === 'controllingSong' && !n.bypass && n.params.group === node.params.group,
  )
}
export function stemFile(node: PatchNode, patch: Patch) {
  const set = leaderFor(node, patch)?.params.scene ?? 0
  return set ? node.pads?.[set - 1] : node.sample
}
export function stemPlan(node: PatchNode, patch: Patch, bpm: number, offset: number) {
  const leader = leaderFor(node, patch)
  if (!leader?.params.play || node.params.mute) return
  const p = leader.params
  const bar = (quarterNotes(patch) * 60) / p.sourceBpm
  const seconds = p.bars * bar
  const speed = (bpm / p.sourceBpm) * p.speed
  const elapsed = ((offset * 15) / bpm) * speed
  if (!p.loop && elapsed >= seconds) return
  const phase = p.loop ? mod(elapsed, seconds) : elapsed
  const start = (p.from - 1) * bar + (node.params.trim ?? 0) / 1000 + ((p.beatOffset ?? 0) * 60) / p.sourceBpm
  return { start, seconds, speed, phase, loop: !!p.loop, gain: p.groupLevel }
}

export function editPlan(node: PatchNode, patch: Patch, duration: number, bpm: number) {
  const p = node.params
  const start = p.start * duration
  const span = Math.min(1 - p.start, p.length) * duration
  const sourceBar = span / p.bars
  const tempo = (60 * quarterNotes(patch)) / sourceBar
  return { start, span, sourceBar, tempo, rate: p.speed * (p.fit ? bpm / tempo : 1), bars: activeBars(node) }
}
export function retainedAudio(ctx: BaseAudioContext, sample: AudioBuffer, plan: ReturnType<typeof editPlan>) {
  const frames = Math.round(sample.sampleRate * plan.sourceBar)
  if (!plan.bars.length || frames < 1) throw Error('Select at least one full audio frame.')
  const channels = Math.min(2, sample.numberOfChannels)
  if (frames * plan.bars.length * Math.max(1, channels) > 16 * 1024 * 1024)
    throw Error('Choose a shorter region. Edited bars exceed 64 MiB.')
  const edited = ctx.createBuffer(channels, frames * plan.bars.length, sample.sampleRate)
  for (let c = 0; c < channels; c++) {
    const target = edited.getChannelData(c),
      data = sample.getChannelData(c)
    plan.bars.forEach((bar, i) => {
      const pos = Math.round((plan.start + (bar - 1) * plan.sourceBar) * sample.sampleRate)
      target.set(data.subarray(pos, pos + frames), i * frames)
    })
  }
  return edited
}

type Source = AudioBufferSourceNode | OscillatorNode
export function createExtraAudio(
  ctx: BaseAudioContext,
  node: PatchNode,
  sample: AudioBuffer | undefined,
  bpm: number,
  start: number,
  offset: number,
  patch: Patch,
  byId?: Map<string, AudioBuffer>,
): Unit | undefined {
  if (!Object.hasOwn(extraAudioSpecs, node.kind)) return
  const p = node.params
  const output = ctx.createGain()
  output.gain.value = p.level
  const playing = new Set<Source>()
  const remember = (src: Source, done?: () => void) => {
    playing.add(src)
    src.onended = () => {
      playing.delete(src)
      src.disconnect()
      done?.()
    }
  }
  const unit: Unit = {
    output,
    params: { level: output.gain },
    dispose() {
      for (const src of playing) {
        src.onended = null
        src.stop()
        src.disconnect()
      }
      playing.clear()
      output.disconnect()
    },
  }

  if (node.kind === 'razor') {
    const partials = coefficients(node)
    const tuning = partialDetunes(node.text)
    const shifted = tuning.flatMap((cents, i) => {
      const harmonic = i + 1,
        weight = partials[harmonic]
      if (!cents || !weight) return []
      partials[harmonic] = 0
      return [{ ratio: harmonic * Math.pow(2, cents / 1200), weight }]
    })
    const wave = ctx.createPeriodicWave(new Float32Array(partials.length), partials, {
      disableNormalization: true,
    })
    const held = new Map<OscillatorNode, number>()
    function play(time: number, length: number, pitch: number, velocity: number, n?: Note) {
      const src = ctx.createOscillator(),
        amp = ctx.createGain(),
        pan = ctx.createStereoPanner()
      const base = n?.bend ?? 0
      src.setPeriodicWave(wave)
      src.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12)
      src.detune.setValueAtTime(100 * (n?.bendStart ?? base), time)
      src.detune.linearRampToValueAtTime(100 * base, time + (n?.bendTime ?? 0) / 1000)
      const group = [src]
      for (const { ratio, weight } of shifted) {
        const frequency = src.frequency.value * ratio
        if (frequency >= ctx.sampleRate / 2) continue
        const tone = ctx.createOscillator(),
          mix = ctx.createGain()
        tone.frequency.value = frequency
        tone.detune.setValueAtTime(100 * (n?.bendStart ?? base), time)
        tone.detune.linearRampToValueAtTime(100 * base, time + (n?.bendTime ?? 0) / 1000)
        mix.gain.value = weight
        tone.connect(mix).connect(amp)
        remember(tone, () => {
          mix.disconnect()
          held.delete(tone)
        })
        tone.start(time)
        group.push(tone)
      }
      pan.pan.value = n?.pan ?? 0
      src.connect(amp).connect(pan).connect(output)
      const a = amp.gain
      a.setValueAtTime(0, time)
      a.linearRampToValueAtTime(velocity, time + p.attack)
      a.linearRampToValueAtTime(velocity * p.sustain, time + p.attack + p.decay)
      let released = false
      function release(at: number) {
        if (released) return
        released = true
        group.forEach((voice) => held.delete(voice))
        a.cancelAndHoldAtTime(at)
        a.linearRampToValueAtTime(0, at + p.release)
        group.forEach((voice) => voice.stop(at + p.release + 0.002))
      }
      remember(src, () => {
        amp.disconnect()
        pan.disconnect()
        held.delete(src)
      })
      src.start(time)
      if (Number.isFinite(length)) release(time + length)
      else group.forEach((voice) => held.set(voice, base))
      return () => release(ctx.currentTime)
    }
    unit.trigger = play
    unit.perform = (n) => play(ctx.currentTime, Infinity, n.pitch, n.velocity, n)
    unit.expression = (_pressure, _wheel, bend) => {
      if (bend === undefined) return
      for (const src of held.keys()) {
        src.detune.cancelAndHoldAtTime(ctx.currentTime)
        src.detune.setTargetAtTime(100 * bend, ctx.currentTime, 0.008)
      }
    }
    return unit
  }
  if (node.kind === 'audioClipLauncher') {
    const clip = node.clips?.find((c) => c.lane === p.slot - 1)
    const file = clip ? byId?.get(clip.sample) : undefined
    if (clip && file) {
      const duration = (clip.length * 15) / bpm
      const length = file.duration * Math.min(1 - clip.offset, clip.portion)
      const ratio = length / duration
      playClip(
        file,
        start,
        file.duration * clip.offset,
        length,
        ratio,
        true,
        clip.level,
        ((offset * 15) / bpm) * ratio,
      )
    }
    return unit
  }
  if (node.kind === 'controllingSong' || node.kind === 'followingSong') {
    const scene = leaderFor(node, patch)?.params.scene
    if (scene) sample = byId?.get(node.pads?.[scene - 1] ?? '')
  }
  if (!sample?.length) return unit

  function playClip(
    buffer: AudioBuffer,
    at: number,
    position: number,
    span: number,
    rate: number,
    loop: boolean,
    gain: number,
    phase = 0,
    gate = Infinity,
  ) {
    if (!gain || span <= 0 || rate <= 0) return
    const from = Math.max(position, 0)
    const end = Math.min(position + span, buffer.duration)
    if (end <= from) return
    // Short stems do not get their own loop period. End in silence instead of drifting.
    const repeats = loop && position >= 0 && position + span <= buffer.duration + 1e-7
    let cursor = position + (repeats ? mod(phase, span) : phase)
    const delay = Math.max(0, -cursor) / rate
    cursor = Math.max(0, cursor)
    if (cursor >= end || delay >= gate) return
    const src = ctx.createBufferSource()
    const volume = ctx.createGain()
    src.buffer = buffer
    src.loop = repeats
    src.loopStart = from
    src.loopEnd = end
    src.playbackRate.value = rate
    volume.gain.value = gain
    src.connect(volume).connect(output)
    remember(src, () => volume.disconnect())
    const stop = Math.min(gate, repeats ? Infinity : delay + (end - cursor) / rate)
    src.start(at + delay, cursor)
    if (Number.isFinite(stop)) {
      const fade = Math.min(0.004, (stop - delay) * 0.3)
      volume.gain.setValueAtTime(gain, at + stop - fade)
      volume.gain.linearRampToValueAtTime(0, at + stop)
      src.stop(at + stop)
    }
  }
  if (node.kind === 'producer') {
    const plan = editPlan(node, patch, sample.duration, bpm)
    if (!plan.bars.length) return unit
    if (p.mode) {
      const clip = sample
      unit.trigger = (time, duration, pitch, velocity) => {
        const bar = plan.bars[mod(Math.round(pitch) - 60, plan.bars.length)]
        playClip(
          clip,
          time,
          plan.start + (bar - 1) * plan.sourceBar,
          plan.sourceBar,
          plan.rate,
          !!p.loop,
          velocity,
          0,
          duration,
        )
      }
    } else {
      // Reuse the original buffer for contiguous regions. Only edited loops need a compact copy.
      const contiguous = plan.bars.at(-1)! - plan.bars[0] + 1 === plan.bars.length
      if (contiguous) {
        playClip(
          sample,
          start,
          plan.start + (plan.bars[0] - 1) * plan.sourceBar,
          plan.sourceBar * plan.bars.length,
          plan.rate,
          !!p.loop,
          1,
          ((offset * 15) / bpm) * plan.rate,
        )
      } else {
        const edited = retainedAudio(ctx, sample, plan)
        const ratio = (edited.duration / (plan.sourceBar * plan.bars.length)) * plan.rate
        playClip(edited, start, 0, edited.duration, ratio, !!p.loop, 1, ((offset * 15) / bpm) * ratio)
      }
    }
  } else {
    const plan = stemPlan(node, patch, bpm, offset)
    if (plan) playClip(sample, start, plan.start, plan.seconds, plan.speed, plan.loop, plan.gain, plan.phase)
  }
  return unit
}

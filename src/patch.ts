import { z } from 'zod'
import { modes, harmonicNode, overridden } from './harmony.ts'
import { taps, streamId, eventsAtTap } from './taps.ts'
import { formulaError } from './formula.ts'
import { commandTimeline, watchedEdges } from './commands.ts'
export { taps } from './taps.ts'
import type { ModuleSpec, ParamSpec, Patch, PatchNode, Cable } from './patchTypes.ts'
import type { Note, Project } from './types.ts'
import { pluginSpec } from './plugin.ts'
import { extraAudioSpecs } from './extra-events.ts'
import { controllerSpecs, controllerOutlet } from './controllers.ts'
import { sliceSpecs } from './slices.ts'
import { misc } from './sections.ts'
import { hardwareSpecs } from './hardware.ts'
import { effectSpecs } from './effects.ts'
import { eventSpecs, processEvents, eventTextExamples } from './events.ts'
import { voiceSpecs, modSpecs, sourceSpecs } from './voices.ts'
import { instrumentSchema, pedalSchema, holdPedals } from './voices-regions.ts'

const slider = (
  label: string,
  min = 0,
  max = 1,
  initial = 1,
  step = 0.01,
  options?: string[],
): ParamSpec => ({ label, min, max, initial, step, options })
const gain = slider('Level', 0, 1.5)
const audio = ['audio'] as 'audio'[]
const view = (name: string, description: string): ModuleSpec => ({
  name,
  description,
  group: 'Monitors',
  inputs: audio,
  params: {},
})
const ports: Record<string, ModuleSpec> = {
  plugin: pluginSpec,
  trackIn: {
    name: 'Track input',
    group: 'Routing',
    description: 'Audio from the arrangement after the mixer and track devices.',
    inputs: [],
    params: { track: slider('Track', 0, 3, 0, 1, ['Drums', 'Bass', 'Lead', 'Pad']), gain },
    modulatable: ['gain'],
  },
  input: {
    name: 'Audio input',
    group: 'Routing',
    description: 'Live microphone or interface. Enable input manually in the inspector. Use headphones.',
    inputs: [],
    params: { gain: { ...gain, initial: 0.25 } },
    modulatable: ['gain'],
  },
  output: {
    name: 'Output',
    group: 'Routing',
    description:
      'Choose the main stereo mix, a physical channel, or two adjacent outputs. Use Limit to clip the output before summing.',
    inputs: audio,
    params: {
      gain,
      channel: slider('First channel', 0, 32, 0, 1, [
        'Master',
        ...Array.from({ length: 32 }, (_, i) => String(i + 1)),
      ]),
      stereo: slider('Width', 0, 1, 1, 1, ['Mono', 'Stereo pair']),
      limit: slider('Limit · 0 off', 0, 1, 0),
    },
    modulatable: ['gain'],
  },
  bus: {
    name: 'Mix bus',
    group: 'Routing',
    description:
      'Combine any number of sources. Connect the output to multiple destinations for parallel sends.',
    inputs: audio,
    params: { gain },
    modulatable: ['gain'],
  },
  crossfade: {
    name: 'Audio router',
    group: 'Routing',
    description: 'Crossfade the main and side input. Set blend to 0 or 1 to switch.',
    inputs: ['audio', 'side'],
    params: { blend: slider('Blend', 0, 1, 0.5) },
  },
  waveformViewer: view('Oscilloscope', 'Live, time-domain scope with audio pass-through.'),
  spectrum: view('Spectrum', 'Real-time FFT, from low to high frequencies.'),
  lissajous: view(
    'Stereo scope',
    'Left/right Lissajous trace. A rising diagonal indicates similar channels.',
  ),
  audioMeter: {
    ...view(
      'Audio meter',
      'Peak and RMS levels. Connect to audio for pass-through or to a control input for smoothed RMS.',
    ),
    params: { smooth: slider('RMS window (s)', 0.001, 1, 0.04, 0.001) },
  },
  sampleCapturer: view(
    'Sample recorder',
    'Record this signal to a local file or route the take to a new sample player.',
  ),
  midiOutput: {
    name: 'MIDI output',
    group: 'Routing',
    description:
      'Send incoming notes to a hardware or virtual MIDI device. Enable MIDI and select an output first.',
    inputs: ['events'],
    params: { channel: slider('Channel', 1, 16, 1, 1) },
  },
  liveKeys: {
    name: 'MIDI controller',
    group: 'Performance',
    description:
      'Play or record notes with your computer keyboard, on-screen keys or a MIDI input. Recorded events loop with the transport.',
    inputs: [],
    params: { transpose: slider('Transpose', -48, 48, 0, 1) },
  },
  label: {
    name: 'Label',
    group: 'Utilities',
    description: 'Add a comment to this part of the patch.',
    inputs: [],
    params: {},
  },
}
export const specs: Record<string, ModuleSpec> = Object.assign(
  Object.create(null),
  eventSpecs,
  modSpecs,
  sourceSpecs,
  voiceSpecs,
  effectSpecs,
  hardwareSpecs,
  ports,
  misc,
  sliceSpecs,
  extraAudioSpecs,
  controllerSpecs,
)
export type Signal = 'events' | 'audio' | 'control'
export function outlet(kind: string): Signal | undefined {
  if (Object.hasOwn(controllerSpecs, kind)) return controllerOutlet(kind)
  if (['valueStream', 'selector', 'groupControl'].includes(kind)) return 'control'
  if (['timerDisplay', 'comment'].includes(kind)) return
  if (Object.hasOwn(hardwareSpecs, kind) || ['output', 'midiOutput', 'label'].includes(kind)) return
  if (Object.hasOwn(eventSpecs, kind) || kind === 'liveKeys') return 'events'
  if (Object.hasOwn(modSpecs, kind)) return 'control'
  return 'audio'
}
export function inputs(kind: string): string[] {
  const spec = specs[kind]
  if (['audioToPulse', 'noteSinger'].includes(kind)) return ['audio']
  const base =
    spec.inputs ??
    (Object.hasOwn(eventSpecs, kind) || Object.hasOwn(voiceSpecs, kind)
      ? ['events']
      : Object.hasOwn(effectSpecs, kind)
        ? ['audio']
        : [])
  const extra = kind === 'sampler' ? ['audio'] : kind === 'samplePlayer' ? ['events', 'audio'] : []
  return [...new Set([...base, ...extra, ...(spec.modulatable ?? []).map((p) => '@' + p)])]
}
export function inlet(kind: string, port: string): Signal {
  if (port.startsWith('@') || port === 'control') return 'control'
  if (port === 'events' || (port === 'side' && outlet(kind) === 'events')) return 'events'
  if (port === 'side' && specs[kind].inputs?.includes('control') && !specs[kind].inputs?.includes('audio'))
    return 'control'
  return 'audio'
}
export function accepts(kind: string, port: string, signal: Signal | undefined) {
  return inlet(kind, port) === signal || (signal === 'events' && port.startsWith('@'))
}
export function cableSignal(fromKind: string, toKind: string, port: string) {
  if (fromKind === 'audioMeter' && inlet(toKind, port) === 'control') return 'control'
  return outlet(fromKind)
}
export function makeNode(
  kind: string,
  id: string,
  x: number,
  y: number,
  values: Record<string, number> = {},
): PatchNode {
  const spec = specs[kind]
  if (!spec) throw Error('Unknown module ' + kind)
  const node: PatchNode = {
    id,
    kind,
    x,
    y,
    params: { ...Object.fromEntries(Object.entries(spec.params).map(([k, v]) => [k, v.initial])), ...values },
  }
  if (eventTextExamples[kind]) node.text = eventTextExamples[kind]
  if (kind === 'label' || kind === 'comment') node.text = 'Double-click to edit'
  return node
}
export function directPatch(): Patch {
  const tracks = ['Drums', 'Bass', 'Lead', 'Pad']
  return {
    nodes: [
      ...tracks.map((name, i) => ({
        ...makeNode('trackIn', 'track' + i, 32, 24 + 142 * i, { track: i }),
        name,
      })),
      makeNode('bus', 'mix', 302, 238),
      makeNode('spectrum', 'fft', 560, 238),
      makeNode('output', 'master', 814, 238),
    ],
    cables: [
      ...tracks.map((_, i) => ({ from: 'track' + i, to: 'mix', port: 'audio' })),
      { from: 'mix', to: 'fft', port: 'audio' },
      { from: 'fft', to: 'master', port: 'audio' },
    ],
  }
}
export function synthPatch(): Patch {
  return {
    nodes: [
      makeNode('trackNotes', 'notes', 30, 50, { track: 2 }),
      makeNode('oscillator', 'voice', 295, 50),
      makeNode('lfo', 'motion', 30, 264),
      makeNode('freeverb', 'room', 560, 50),
      makeNode('output', 'master', 820, 50),
      makeNode('waveformViewer', 'scope', 560, 264),
      makeNode('liveKeys', 'keys', 295, 270),
    ],
    cables: [
      { from: 'notes', to: 'voice', port: 'events' },
      { from: 'keys', to: 'voice', port: 'events' },
      { from: 'voice', to: 'room', port: 'audio' },
      { from: 'room', to: 'master', port: 'audio' },
      { from: 'motion', to: 'voice', port: '@cutoff', amount: 700 },
      { from: 'room', to: 'scope', port: 'audio' },
    ],
  }
}
// This patch uses the current lead lane and playable grid, never stored music.
export function harmonyPatch(): Patch {
  const event = (from: string, to: string) => ({ from, to, port: 'events' })
  const audio = (from: string, to: string) => ({ from, to, port: 'audio' })
  return {
    harmony: { root: 6, mode: 'Minor' },
    nodes: [
      makeNode('trackNotes', 'melody', 28, 30, { track: 2 }),
      makeNode('gridKeyboard', 'keys', 28, 234, { layout: 2, root: 48 }),
      makeNode('scaleDetect', 'detect', 282, 234),
      makeNode('scale', 'snap', 282, 30),
      makeNode('diatonicChord', 'stack', 536, 30, { balance: 0.48 }),
      makeNode('chordDisplayer', 'chords', 536, 234),
      makeNode('razor', 'harmonics', 790, 30, { level: 0.14, harshnessCut: 3600, peakHz1: 1120 }),
      makeNode('freeverb', 'room', 790, 234, { mix: 0.18 }),
      makeNode('spectrum', 'spectrum', 1044, 30),
      makeNode('output', 'master', 1044, 234),
    ],
    cables: [
      event('melody', 'snap'),
      event('keys', 'detect'),
      event('detect', 'snap'),
      event('snap', 'stack'),
      event('stack', 'chords'),
      event('stack', 'harmonics'),
      audio('harmonics', 'room'),
      audio('room', 'master'),
      audio('room', 'spectrum'),
    ],
  }
}
export function bandPatch(): Patch {
  const source = (id: string, i: number, y: number) => makeNode('trackNotes', id, 32, y, { track: i })
  const link = (from: string, to: string, port = 'audio', amount?: number): Cable => ({
    from,
    to,
    port,
    ...(amount == null ? {} : { amount }),
  })
  return {
    nodes: [
      source('pattern', 0, 22),
      makeNode('drumSynth', 'kit', 290, 22, { level: 0.64 }),
      source('line', 1, 194),
      makeNode('oscillator', 'sub', 290, 194, { wave: 2, level: 0.35, cutoff: 630, release: 0.12 }),
      source('melody', 2, 398),
      makeNode('fmSynth', 'fm', 290, 398, { level: 0.17, index: 1.7, cutoff: 4200 }),
      makeNode('trackIn', 'pad', 290, 720, { track: 3, gain: 0.78 }),
      makeNode('lfo', 'motion', 32, 592, { rate: 0.25, depth: 0.65 }),
      makeNode('delay', 'echo', 556, 398, { sync: 5, mix: 0.26 }),
      makeNode('freeverb', 'space', 556, 720, { mix: 0.41 }),
      makeNode('bus', 'mix', 818, 204, { gain: 0.92 }),
      makeNode('spectrum', 'fft', 818, 428),
      makeNode('output', 'master', 1076, 204),
      makeNode('waveformViewer', 'time', 1076, 428),
    ],
    cables: [
      link('pattern', 'kit', 'events'),
      link('line', 'sub', 'events'),
      link('melody', 'fm', 'events'),
      link('motion', 'fm', '@index', 1.4),
      link('kit', 'mix'),
      link('sub', 'mix'),
      link('fm', 'echo'),
      link('pad', 'space'),
      link('echo', 'mix'),
      link('space', 'mix'),
      link('mix', 'master'),
      link('mix', 'fft'),
      link('mix', 'time'),
    ],
  }
}
export function stepsFor(p?: Patch) {
  return ((p?.bars ?? 8) * (p?.beats ?? 4) * 16) / (p?.beatUnit ?? 4)
}
export function sequence(patch: Patch): PatchNode[] {
  const lookup = new Map(patch.nodes.map((n) => [n.id, n]))
  const result: PatchNode[] = [],
    done = new Set<string>(),
    path = new Set<string>()
  const visit = (id: string) => {
    if (done.has(id)) return
    if (path.has(id)) throw Error('Circular cable. Use the feedback or delay module instead.')
    path.add(id)
    for (const c of patch.cables)
      if (c.to === id && !(c.tap === 'Return' && lookup.get(c.from)?.kind === 'feedback')) visit(c.from)
    result.push(lookup.get(id)!)
    done.add(id)
    path.delete(id)
  }
  for (const n of patch.nodes) visit(n.id)
  return result
}
export const nodeId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/)
  .refine((v) => !Object.hasOwn(Object.prototype, v), 'Reserved name')
export const paramMap = z.record(nodeId, z.number().finite())
const finite = z.number().finite()
export const expressions = {
  pan: z.number().min(-1).max(1).optional(),
  pressure: z.number().min(0).max(1).optional(),
  wheel: z.number().min(0).max(1).optional(),
  bend: z.number().min(-96).max(96).optional(),
  bendStart: z.number().min(-96).max(96).optional(),
  bendTime: z.number().min(0).max(60000).optional(),
  vibrato: z.number().min(0).max(24).optional(),
  vibratoRate: z.number().min(0).max(100).optional(),
  voice: z.number().int().min(0).max(15).optional(),
}
export const noteSchema = z
  .object({
    ...expressions,
    step: finite.min(0).max(6144),
    pitch: finite.min(0).max(127),
    length: finite.positive().max(6144),
    velocity: finite.min(0).max(1),
  })
  .strict()
const sampleId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const clipSchema = z
  .object({
    sample: sampleId,
    step: finite.min(0).max(6144),
    length: finite.min(0.125).max(6144),
    level: finite.min(0).max(2),
    offset: finite.min(0).max(0.999),
    portion: finite.min(0.001).max(1),
    reverse: z.boolean().optional(),
    lane: finite.int().min(0).max(7),
  })
  .strict()
export const commandSchema = z
  .object({
    target: nodeId,
    key: z.union([nodeId, z.literal('$enabled')]),
    step: finite.min(0).max(6144),
    value: finite,
  })
  .strict()
const songSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(96)
      .regex(/^[^\x00-\x1f\x7f]+$/),
    tempo: z
      .array(z.tuple([finite.min(0).max(65536), finite.min(30).max(300)]))
      .min(1)
      .max(4096)
      .refine(
        (points) => points.every(([beat], i) => (i === 0 ? beat === 0 : beat > points[i - 1][0])),
        'Tempo positions must increase from beat zero',
      ),
    beatOffset: finite.min(-10).max(10),
    beats: finite.int().min(1).max(12).optional(),
    beatUnit: finite
      .int()
      .refine((unit) => [2, 4, 8, 16].includes(unit), 'Unsupported meter')
      .optional(),
    bars: finite.int().min(1).max(64).optional(),
    harmony: z
      .object({
        root: finite.int().min(0).max(11),
        mode: z.string().refine((mode) => modes.some((m) => m === mode), 'Unknown scale'),
      })
      .strict()
      .optional(),
  })
  .strict()
const nodeSchema = z
  .object({
    id: nodeId,
    kind: nodeId,
    x: finite.min(-100000).max(100000),
    y: finite.min(-100000).max(100000),
    params: paramMap,
    pattern: z.array(noteSchema).max(4096).optional(),
    stages: z
      .array(
        z
          .object({
            pitch: finite.int().min(0).max(127),
            count: finite.int().min(0).max(8),
            gate: z.enum(['once', 'repeat', 'hold', 'rest']),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    rings: z
      .array(
        z
          .object({
            pitch: finite.int().min(0).max(127),
            phase: finite.min(-1).max(1),
            values: z.array(finite.min(0).max(1)).min(1).max(64),
          })
          .strict(),
      )
      .max(4)
      .optional(),
    slots: z.array(z.array(noteSchema).max(4096)).max(4).optional(),
    muted: z.array(finite.int().min(0).max(127)).max(128).optional(),
    targets: z
      .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}(\/[a-zA-Z][a-zA-Z0-9_-]{0,31})?$/))
      .max(128)
      .optional(),
    cues: z.array(commandSchema).max(512).optional(),
    scenes: z
      .array(
        z
          .object({
            name: z.string().max(64),
            values: z.array(commandSchema).max(4096),
            duration: finite.min(0.125).max(6144).optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    watch: z.object({ target: nodeId, key: nodeId, normalized: z.boolean().optional() }).strict().optional(),
    curve: z
      .array(z.object({ x: finite.min(0).max(1), y: finite.min(-1).max(1) }).strict())
      .max(512)
      .optional(),
    text: z.string().max(24576).optional(),
    bypass: z.boolean().optional(),
    localScale: z.boolean().optional(),
    name: z.string().min(1).max(64).optional(),
    sample: sampleId.optional(),
    songs: z.record(z.string().regex(/^[0-8]$/), songSchema).optional(),
    pads: z.record(z.string().regex(/^(?:[0-9]|[1-5][0-9]|6[0-3])$/), sampleId).optional(),
    bank: instrumentSchema.optional(),
    pedals: pedalSchema.optional(),
    clips: z.array(clipSchema).max(64).optional(),
    cc14: z.record(nodeId, finite.int().min(0).max(31)).optional(),
    cc: z.record(nodeId, finite.int().min(0).max(127)).optional(),
    automation: z
      .record(nodeId, z.array(z.object({ step: finite.min(0).max(6144), value: finite }).strict()).max(512))
      .optional(),
  })
  .strict()
const cableSchema = z
  .object({
    from: nodeId,
    tap: z.string().min(1).max(32).optional(),
    to: nodeId,
    port: z.string().min(1).max(64),
    amount: finite.min(-100000).max(100000).optional(),
  })
  .strict()
export const harmonySchema = z.object({ root: finite.int().min(0).max(11), mode: z.enum(modes) }).strict()
export const patchSchema = z
  .object({
    nodes: z.array(nodeSchema).max(128),
    cables: z.array(cableSchema).max(384),
    bars: finite.int().min(1).max(64).optional(),
    beats: finite.int().min(1).max(12).optional(),
    swing: finite.min(0).max(0.9).optional(),
    beatUnit: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]).optional(),
    swingInterval: z.union([z.literal(1), z.literal(2), z.literal(4)]).optional(),
    tuning: finite.min(400).max(480).optional(),
    harmony: harmonySchema.optional(),
    transpose: finite.int().min(-48).max(48).optional(),
  })
  .strict()
  .superRefine((patch, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    const nodes = new Map<string, PatchNode>()
    for (const n of patch.nodes) {
      if (n.kind !== 'samplePlayer' && (n.text?.length ?? 0) > 8192)
        return fail('Module text exceeds 8192 characters')
      if (nodes.has(n.id)) return fail('Duplicate module ' + n.id)
      const spec = specs[n.kind]
      if (!spec) return fail('Unknown module ' + n.kind)
      if (n.songs && n.kind !== 'controllingSong') return fail('A playlist requires a Stem leader')
      if (n.kind === 'controllingSong' && n.params.speed > 0 && n.params.speed < 0.01)
        return fail('Use zero to pause or a speed of at least 0.01×')
      if (n.bank && n.kind !== 'instrumentBank') return fail('Unexpected sample map')
      if (n.pedals && !['acoustic', 'instrumentBank'].includes(n.kind)) return fail('Unexpected pedal lane')
      if (
        n.pads &&
        !['drumPlayer', 'samplerGrid', 'loopStorer', 'controllingSong', 'followingSong'].includes(n.kind)
      )
        return fail('Pad map requires Drum Player, Sampler Grid or Loop Bank')
      if (n.pads && n.kind === 'loopStorer' && Object.keys(n.pads).some((k) => Number(k) > 15))
        return fail('Loop Bank has sixteen slots')
      if (
        n.pads &&
        ['controllingSong', 'followingSong'].includes(n.kind) &&
        Object.keys(n.pads).some((k) => Number(k) > 7)
      )
        return fail('Eight playlist slots available')
      if (n.clips && !['sampleCanvas', 'beats', 'audioClipLauncher'].includes(n.kind))
        return fail('Clips require Sample Canvas, Beats or Audio Clip Launcher')
      nodes.set(n.id, n)
      for (const key of Object.keys({ ...n.params, ...n.automation, ...n.cc, ...n.cc14 })) {
        if (!Object.hasOwn(spec.params, key)) return fail('No control ' + n.kind + '.' + key)
        const { min, max, options, step } = spec.params[key]
        const valid = (v: number) => v >= min && v <= max && (!(options || step === 1) || Number.isInteger(v))
        if (key in n.params && !valid(n.params[key]))
          return fail(n.kind + '.' + key + ' expects ' + min + '–' + max)
        if (
          n.automation?.[key] &&
          (!spec.modulatable?.includes(key) || n.automation[key].some((p) => !valid(p.value)))
        )
          return fail('Invalid automation for ' + key)
      }
      // Imported 0.4 and older sessions retain their original synthesis paths.
      if (n.kind === 'drumSynth') n.params.kit ??= 0
      if (n.kind === 'oscillator') n.params.unison ??= 0
      if (n.kind === 'karplusStrong' || n.kind === 'pitchShift' || n.kind === 'pitchChorus')
        n.params.engine ??= 1
      for (const [k, specParam] of Object.entries(spec.params)) n.params[k] ??= specParam.initial
      const error = formulaError(n)
      if (error) return fail(error)
    }
    for (const n of patch.nodes) {
      if (n.kind === 'output' && n.params.channel + n.params.stereo > 32)
        return fail('Choose a stereo pair starting on channel 31 or lower')
      if (n.watch) {
        const t = nodes.get(n.watch.target)
        if (n.kind !== 'boundsToPulse' || (t && !Object.hasOwn(t.params, n.watch.key)))
          return fail('Invalid slider for bounds detection')
      }
      if (n.targets?.length) {
        if (!['noteToggle', 'selector', 'songBuilder', 'groupControl'].includes(n.kind))
          return fail('This module cannot switch targets')
        for (const name of n.targets) {
          const [id, key] = name.split('/')
          const t = nodes.get(id)
          if (!t || !key) continue
          const control = specs[t.kind].params[key]
          if (!control || control.min !== 0 || control.max !== 1)
            return fail('Switch target must accept 0 and 1')
        }
      }
      if (n.cues?.length && !['eventCanvas', 'script'].includes(n.kind))
        return fail('Only scripts and event canvases schedule control changes')
      if (n.scenes?.length && n.kind !== 'songBuilder') return fail('Scenes require Song builder')
      for (const c of [...(n.cues ?? []), ...(n.scenes?.flatMap((s) => s.values) ?? [])]) {
        const target = nodes.get(c.target)
        if (!target) continue // dormant references can occur in partial prefabs
        const spec = specs[target.kind].params[c.key]
        if (
          c.key === '$enabled'
            ? ![0, 1].includes(c.value)
            : !Object.hasOwn(specs[target.kind].params, c.key) ||
              c.value < spec.min ||
              c.value > spec.max ||
              ((spec.step === 1 || spec.options) && !Number.isInteger(c.value))
        )
          return fail('Invalid scene control ' + c.target + '.' + c.key)
      }
    }
    const seen = new Set<string>()
    for (const c of patch.cables) {
      const a = nodes.get(c.from),
        b = nodes.get(c.to)
      if (!a || !b) return fail('Missing endpoint ' + c.from + ' → ' + c.to)
      if (c.tap && !taps(a.kind).includes(c.tap)) return fail('Unknown output on ' + a.id + ' · ' + c.tap)
      if (c.tap === 'Return' && a.kind === 'feedback' && inlet(b.kind, c.port) !== 'audio')
        return fail('Return requires an audio input')
      const key = [streamId(c), b.id, c.port].join(':')
      if (seen.has(key)) return fail('Already connected')
      seen.add(key)
      if (!inputs(b.kind).includes(c.port) || !accepts(b.kind, c.port, cableSignal(a.kind, b.kind, c.port)))
        return fail('Incompatible ports · ' + key)
    }
    try {
      sequence(patch)
    } catch (e) {
      return fail((e as Error).message)
    }
  })
export function noteStream(
  project: Project,
  cycle = 0,
  live?: { id: string; note: Note; scriptOutput?: number },
  pass?: Map<string, Note[]>,
): Map<string, Note[]> {
  const patch = project.patch!
  const steps = stepsFor(patch)
  const streams = new Map<string, Note[]>()
  const temporal = !live && patch.nodes.some((n) => n.targets?.length || n.cues?.length || n.scenes?.length)
  const commands = temporal && pass ? commandTimeline(patch, steps, pass) : undefined
  let total = 0
  for (const raw of sequence(patch)) {
    const n = harmonicNode(raw, patch)
    const collect = (port: string) =>
      patch.cables
        .filter((c) => c.to === n.id && c.port === port)
        .flatMap((c) => streams.get(streamId(c)) ?? [])
        .slice(0, 4096)
        .sort((a, b) => a.step - b.step)
    const input = collect('events')
    if (outlet(n.kind) !== 'events') {
      if (
        !n.bypass &&
        live?.id === n.id &&
        [
          'samplerGrid',
          'drumPlayer',
          'ramper',
          'sampler',
          'samplePlayer',
          'beatBloks',
          'sampleFinder',
          'dataProvider',
        ].includes(n.kind)
      )
        streams.set(n.id, [live.note])
      else if (!n.bypass && input.length)
        streams.set(n.id, !live && n.pedals?.length ? holdPedals(input, n.pedals, steps) : input)
      continue
    }
    const side = collect('side')
    if (live && n.id !== live.id && !input.length && !side.length) continue
    if (live && !n.bypass && n.kind === 'script' && live.id !== n.id) {
      streams.set(n.id + ':notes', input)
      streams.set(n.id + ':pulses', side)
      continue
    }
    if (live && ['noteLooper', 'playSequencer'].includes(n.kind)) {
      streams.set(n.id, live.id === n.id ? [live.note] : input)
      continue
    }
    const context = {
      steps,
      bpm: project.bpm,
      tracks: project.tracks,
      cycle,
      side,
      connected: patch.cables.some((c) => c.to === n.id && c.port === 'events'),
      sideConnected: patch.cables.some((c) => c.to === n.id && c.port === 'side'),
    }
    const watched = n.watch?.normalized && patch.nodes.find((t) => t.id === n.watch?.target)
    const bounds =
      n.kind === 'boundsToPulse'
        ? live?.id === n.id
          ? [live.note]
          : [
              ...processEvents(n, input, context),
              ...watchedEdges(n, patch, watched ? specs[watched.kind].params[n.watch!.key] : undefined),
            ]
        : undefined
    for (const cable of patch.cables) {
      if (cable.from !== n.id || !cable.tap || streams.has(streamId(cable))) continue
      if (live?.id === n.id && n.kind === 'script') {
        streams.set(streamId(cable), !n.bypass && Number(cable.tap) === live.scriptOutput ? [live.note] : [])
        continue
      }
      const part = n.bypass
        ? input
        : bounds
          ? bounds.filter((n) => n.pitch === (cable.tap === 'Max' ? 61 : 60))
          : eventsAtTap(n, cable.tap, input, context)
      total += part.length
      if (total > 65536) throw Error('Too many events in this patch. Reduce the repeats or the loop length.')
      streams.set(streamId(cable), part)
    }
    let events = n.bypass
      ? input
      : bounds
        ? bounds
        : n.kind === 'comboGrid'
          ? live
            ? [live.note]
            : (n.pattern ?? [])
          : live &&
              live.id === n.id &&
              [
                'push2Control',
                'grid',
                'dotSequencer',
                'audioToPulse',
                'noteSinger',
                'pulseButton',
                'noteCreator',
                'script',
                'gridKeyboard',
                'noteStrummer',
              ].includes(n.kind)
            ? [live.note]
            : n.kind === 'liveKeys'
              ? (live ? [live.note] : (n.pattern ?? [])).map((x) => ({
                  ...x,
                  pitch: x.pitch + n.params.transpose,
                }))
              : processEvents(n, input, context)
    if (live?.id === n.id && n.kind === 'script' && live.scriptOutput) events = []
    const lane = commands?.get(n.id)
    if (lane?.length) {
      const state = { ...n, params: { ...n.params } }
      let from = 0
      const merged: Note[] = []
      function until(end: number) {
        if (end <= from) return
        const series =
          from === 0 && !lane?.some((e) => e.step === 0)
            ? events
            : state.bypass
              ? []
              : state.kind === 'liveKeys'
                ? events
                : processEvents(state, input, context)
        for (const e of series) if (e.step >= from && e.step < end) merged.push(e)
        from = end
      }
      for (const c of lane) {
        until(c.step)
        if (c.key === '$enabled') state.bypass = !c.value
        else if (raw === n || !overridden(n.kind, c.key)) state.params[c.key] = c.value
      }
      until(steps)
      events = merged
    }
    const valid = events
      .filter(
        (e) =>
          e.step >= 0 &&
          e.step < steps &&
          e.pitch >= 0 &&
          e.pitch <= 127 &&
          e.velocity > 0 &&
          Number.isFinite(e.length) &&
          e.length > 0,
      )
      .slice(0, 4096)
    total += valid.length
    if (total > 65536) throw Error('Too many events in this patch. Reduce the repeats or the loop length.')
    streams.set(n.id, valid)
  }
  return temporal && !pass ? noteStream(project, cycle, undefined, streams) : streams
}
export function wire(p: Patch, c: Cable) {
  const next = { ...p, cables: [...p.cables, c] }
  const result = patchSchema.safeParse(next)
  if (result.success) return result.data
  if (
    !c.tap &&
    result.error.issues.some((i) => i.message.includes('Circular cable')) &&
    p.nodes.some((n) => n.id === c.from && n.kind === 'feedback')
  )
    return patchSchema.parse({ ...p, cables: [...p.cables, { ...c, tap: 'Return' }] })
  throw result.error
}

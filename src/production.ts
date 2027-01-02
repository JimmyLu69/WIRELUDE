import { packs, packSource } from './packs.ts'
import { z } from 'zod'
import { quarterNotes } from './songClock.ts'
import { conductor } from './conductor.ts'
import { instrumentSchema } from './voices-regions.ts'
import { IDS, type Project, type Track } from './types.ts'
import { checkNotes, patternNotes } from './pattern-notes.ts'
const number = (a: number, b: number) => z.number().finite().min(a).max(b)
const unit = number(0, 1)
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\x00-\x1f]+$/)
const id = z.string().regex(/^[\w-]{1,80}$/)
export const processorNames = [
  'equalizer',
  'resonance',
  'transient',
  'sidechain',
  'saturation',
  'amp',
  'freeze',
  'reverb',
  'phase',
  'compressor',
  'master',
  'linearEq',
  'graphicEq',
  'dynamicEq',
  'fet',
  'opto',
  'vca',
  'variMu',
  'plate',
  'spring',
  'hall',
  'chamber',
  'shimmer',
  'tape',
  'multidrive',
  'deEss',
  'denoise',
  'deClick',
  'dePlosive',
  'pitchCorrect',
  'midSide',
  'monoBass',
  'truePeak',
  'trim',
  'silicon',
  'tube',
  'deHum',
  'spectralRepair',
  'formant',
  'multiband',
  'breathControl',
  'matchEq',
  'earlyRoom',
  'bandComp',
  'grainDelay',
  'djFilter',
  'modalBody',
  'studioDrive',
  'adaptiveNotch',
  'spectralDuck',
  'autoPhase',
  'console',
  'tapDelay',
  'irMorph',
  'fdn',
  'deRoom',
  'bandTransient',
  'carve',
  'valve',
  'oxide',
  'transformer',
  'tapeDeck',
  'cabStack',
  'spectralMatch',
  'vocalShift',
  'stereoBands',
  'nyBus',
] as const
export const voices = [
  'piano',
  'guitar',
  'electricBass',
  'strings',
  'winds',
  'drumRoom',
  'membrane',
  'pipe',
  'violin',
  'cello',
  'harp',
  'trumpet',
  'archtop',
  'pickedbass',
  'rustykit',
  'feltkeys',
  'doubleBass',
  'clarinet',
  'guzheng',
  'erhu',
  'pipa',
  'guqin',
  'dizi',
  'shakuhachi',
  'choir',
  'modalKeys',
] as const
export const styles = [
  'natural',
  'soft',
  'staccato',
  'legato',
  'pizzicato',
  'strum',
  'slide',
  'hammer',
  'pull',
  'mute',
  'pick',
  'slap',
  'bow',
  'breath',
  'pop',
  'ghost',
  'finger',
  'spiccato',
  'tremolo',
  'vibrato',
  'ah',
  'ee',
  'oh',
  'harmonic',
  'palmMute',
  'sustain',
] as const
export const processorSchema = z
  .object({
    kind: z.enum(processorNames),
    amount: unit,
    q: number(0.15, 18).optional(),
    depth: unit.optional(),
    crosstalk: unit.optional(),
    micDistance: unit.optional(),
    micAngle: unit.optional(),
    height: unit.optional(),
    width: unit.optional(),
    end: number(0, 1200).optional(),
    high: number(30, 22000).optional(),
    shift: number(-12, 12).optional(),
    bands: z.array(number(-18, 18)).length(8).optional(),
    attack: number(0.1, 250).optional(),
    release: number(1, 2000).optional(),
    threshold: number(-70, 0).optional(),
    ratio: number(1, 30).optional(),
    decay: number(0.1, 12).optional(),
    syncBeats: number(0.0625, 8).optional(),
    grainPitch: number(-24, 24).optional(),
    density: number(0.5, 4).optional(),
    scatter: unit.optional(),
    shape: unit.optional(),
    freeze: z.boolean().optional(),
    sweep: number(-1, 1).optional(),
    body: z.enum(['keys', 'plate', 'tube']).optional(),
    exciter: z.enum(['input', 'strike', 'bow', 'air']).optional(),
    motion: z
      .array(z.object({ step: number(0, 16384), value: number(-1, 1) }).strict())
      .max(256)
      .optional(),
    jump: number(0.01, 1.8).optional(),
    rampMs: number(0.1, 12).optional(),
    ir: id.optional(),
    space: z.enum(['booth', 'studio', 'gallery', 'chamber', 'hall', 'chapel']).optional(),
    target: number(-36, -6).optional(),
    ceiling: number(-18, 0).optional(),
    frequency: number(20, 18000).optional(),
    gain: number(-18, 18).optional(),
    key: id.optional(),
    bypass: z.boolean().optional(),
    delay: number(-50, 50).optional(),
    invert: z.boolean().optional(),
    at: number(0, 600).optional(),
    mic: unit.optional(),
    cabinet: z.enum(['open', 'closed', 'bright']).optional(),
  })
  .strict()
  .refine(
    (p) =>
      !p.space ||
      (!p.ir &&
        ['hall', 'chamber', 'spring', 'plate', 'shimmer', 'earlyRoom', 'amp', 'cabStack'].includes(p.kind)),
    'Choose a room or a file impulse',
  )
export type Processor = z.infer<typeof processorSchema>
const chain = z.array(processorSchema).max(24)
export const laneSources = ['mix', ...IDS, 'sample', 'group', ...voices] as const
const note = z
  .object({
    pitch: number(21, 108).int(),
    step: number(0, 16384),
    length: number(0.01, 16384),
    velocity: number(0.001, 1),
    trimDb: number(-48, 18).optional(),
    bowDown: z.boolean().optional(),
    stringNo: number(1, 6).int().optional(),
    expression: z
      .array(
        z
          .object({ at: number(0, 16384), bend: number(-48, 48), pressure: unit, tone: number(0, 1) })
          .strict(),
      )
      .max(128)
      .optional(),
    style: z.enum(styles).optional(),
  })
  .strict()
const clipSchema = z
  .object({
    id,
    at: number(0, 16384),
    length: number(0.01, 16384),
    offset: number(0, 16384),
    stretch: number(0.25, 4),
    gain: number(0, 2),
    fadeIn: number(0, 16384),
    fadeOut: number(0, 16384),
    // Distances from the original clip boundaries, in project steps.
    trimHead: number(0, 16384).optional(),
    trimTail: number(0, 16384).optional(),
    take: number(0, 127).int(),
    reverse: z.boolean().optional(),
    samples: z.array(id).max(128),
    notes: z.array(note).max(8192),
    localNotes: z.boolean().optional(),
    // Only overridden source tracks are stored. An empty array is an intentional rest.
    patternNotes: z.record(z.enum(IDS), patternNotes).optional(),
  })
  .strict()
export const regionSchema = z
  .object({
    op: z.literal('region'),
    lane: id,
    clip: id.describe('Clip identifier within the lane.'),
    from: number(0, 16384),
    to: number(0, 16384),
    notes: z.array(note).max(8192),
  })
  .strict()
export type RegionEdit = z.infer<typeof regionSchema>
// Reference synth lanes can carry fractional swing, an explicit rest or
// a handoff. Preserve an editor override when one has subsequently been made.
export function playedPattern(l: Lane, c: Clip): Clip['patternNotes'] {
  const id = l.from
  if (id && id === l.source && c.localNotes && !c.patternNotes?.[id])
    return { ...c.patternNotes, [id]: c.notes }
  return c.patternNotes
}
export function clipTrackNotes(t: Track, c: Clip, lane?: Lane) {
  return (lane ? playedPattern(lane, c) : c.patternNotes)?.[t.id] ?? t.notes
}
export function audibleTracks(p: Project) {
  const solo = p.tracks.some((t) => t.solo)
  return p.tracks.filter((t) => !t.muted && t.volume > 0 && (!solo || t.solo))
}

// Split keeps the source notes intact. offset already includes the cut, while
// trimHead/trimTail describe the original audio envelope and must not be added again.
export function sourceWindow(c: Clip, start: number, end: number) {
  if (!c.gain || c.reverse || c.samples.length || c.at >= end || c.at + c.length <= start) return
  const from = c.offset + Math.max(0, start - c.at) / c.stretch
  const to = Math.min(16384, c.offset + Math.min(c.length, end - c.at) / c.stretch)
  if (from < to) return { from, to }
}
// Optional performance continuity across plain adjacent note clips. Keep the
// editable sources separate and respect splits, fades, linked patterns and rests.
export function performanceClips(lane: Lane) {
  if (
    !lane.continuePhrase ||
    lane.source === 'mix' ||
    lane.source === 'group' ||
    IDS.some((id) => id === lane.source)
  )
    return lane.clips
  const out: Clip[] = []
  const simple = (c: Clip) =>
    c.localNotes &&
    !c.samples.length &&
    !c.fadeIn &&
    !c.fadeOut &&
    !c.trimHead &&
    !c.trimTail &&
    !c.offset &&
    !c.reverse &&
    c.stretch === 1
  let count = 0
  for (const c of lane.clips.toSorted((a, b) => a.at - b.at)) {
    const prev = out.at(-1)
    if (
      prev &&
      simple(prev) &&
      simple(c) &&
      prev.at + prev.length === c.at &&
      prev.gain === c.gain &&
      prev.notes.length + c.notes.length <= 8192 &&
      count < 128 &&
      !prev.notes.some((n) => n.step + n.length > prev.length)
    ) {
      const shift = prev.length
      prev.notes.push(...c.notes.map((n) => ({ ...n, step: n.step + shift })))
      prev.length += c.length
      count++
    } else {
      out.push({ ...c, notes: c.notes.slice() })
      count = 1
    }
  }
  return out
}
// Reconstruct contiguous regions for analysis only. A cut is not a second attack.
export function analyticalClips(lane: Lane) {
  const clips: Clip[] = []
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6
  for (const c of lane.clips.toSorted((a, b) => a.at - b.at)) {
    const a = clips.at(-1)
    if (
      a?.trimTail &&
      c.trimHead &&
      !a.samples.length &&
      !c.samples.length &&
      close(a.at + a.length, c.at) &&
      close((a.trimHead ?? 0) + a.length, c.trimHead) &&
      close(a.trimTail, c.length + (c.trimTail ?? 0)) &&
      a.stretch === c.stretch &&
      !!a.reverse === !!c.reverse &&
      a.gain === c.gain &&
      (a.reverse
        ? close(c.offset + c.length / c.stretch, a.offset)
        : close(a.offset + a.length / a.stretch, c.offset)) &&
      !!a.localNotes === !!c.localNotes &&
      JSON.stringify(a.notes) === JSON.stringify(c.notes) &&
      JSON.stringify(a.patternNotes) === JSON.stringify(c.patternNotes)
    ) {
      clips[clips.length - 1] = {
        ...a,
        length: a.length + c.length,
        offset: Math.min(a.offset, c.offset),
        trimTail: c.trimTail,
      }
    } else clips.push(c)
  }
  return clips
}
export function clipNoteTime(c: Clip, at: number, length: number) {
  if (at < c.at || at >= c.at + c.length) throw Error('Choose a step inside this clip')
  const size = Math.min(length, c.at + c.length - at) / c.stretch
  if (size < 0.01) throw Error('Note is too short')
  const pos = c.reverse ? (c.at + c.length - at) / c.stretch - size : (at - c.at) / c.stretch
  return { step: c.offset + Math.max(0, pos), length: size }
}

export function sourceNotes(p: Project, l: Lane, c: Clip): PerformanceNote[] {
  if (l.from && l.source === l.from && c.patternNotes?.[l.from]) return c.patternNotes[l.from]!
  if (c.localNotes || c.notes.length) return c.notes
  return (
    p.tracks
      .find((t) => t.id === l.from)
      ?.notes.map(({ pitch, step, length, velocity, trimDb }) => ({
        pitch,
        step,
        length,
        velocity,
        ...(trimDb != null ? { trimDb } : {}),
      })) ?? []
  )
}
export function replaceRegion(p: Project, edit: RegionEdit) {
  const l = p.production?.timeline?.lanes.find((l) => l.id === edit.lane)
  const c = l?.clips.find((c) => c.id === edit.clip)
  if (
    !l ||
    !c ||
    c.samples.length ||
    l.frozen ||
    l.locked ||
    (!voices.some((v) => v === l.source) && !l.bank)
  )
    throw Error('Choose an unlocked instrument clip')
  const inside = (n: PerformanceNote) => n.step >= edit.from && n.step < edit.to
  if (
    edit.from >= edit.to ||
    edit.from < c.offset ||
    edit.to > c.offset + c.length / c.stretch + 1e-6 ||
    !edit.notes.every(inside)
  )
    throw Error('Choose a source range within this clip')
  const notes = [...sourceNotes(p, l, c).filter((n) => !inside(n)), ...edit.notes].sort(
    (a, b) => a.step - b.step || a.pitch - b.pitch,
  )
  if (notes.length > 8192) throw Error('Too many notes')
  c.notes = notes
  c.localNotes = true
}
import { compatible } from './slot-parameters.ts'
const insertSettings = processorSchema
  .innerType()
  .pick({
    gain: true,
    frequency: true,
    q: true,
    threshold: true,
    ratio: true,
    attack: true,
    release: true,
    decay: true,
    at: true,
    depth: true,
  })
  .strict()
const moveSchema = z
  .object({
    kind: z.enum(['mute', 'pan', 'room', 'saturation', 'gain', 'delay', 'filter', 'width', 'insert']),
    slot: z.number().int().min(0).max(23).optional(),
    processor: z.enum(processorNames).optional(),
    from: number(0, 65536),
    to: number(0, 65536),
    amount: number(-48, 18),
    frequency: number(20, 20000).optional(),
    startHz: number(20, 20000).optional(),
    settings: insertSettings.optional(),
    part: z.enum(IDS),
    keys: z.array(z.number().int().min(0).max(127)).max(32).optional(),
  })
  .strict()
  .refine(
    (m) =>
      m.to > m.from &&
      (!m.settings || m.kind === 'insert') &&
      (m.kind === 'insert'
        ? m.slot != null && m.processor != null && !m.keys
        : m.slot == null && m.processor == null) &&
      (m.frequency == null || m.kind === 'filter') &&
      (m.startHz == null || !!m.frequency) &&
      (m.kind === 'gain' ||
        (m.amount >= (m.kind === 'pan' || m.kind === 'width' ? -1 : 0) && m.amount <= 1)) &&
      (!m.keys?.length || m.part === 'drums'),
  )
export type MixMove = z.infer<typeof moveSchema>
const laneSchema = z
  .object({
    id,
    name,
    source: z.enum(laneSources),
    moves: z.array(moveSchema).max(64).optional(),
    pack: z.enum(packs).optional(),
    from: z.enum(IDS).optional(),
    parent: id.optional(),
    vca: id.optional(),
    volume: number(0, 2),
    pan: number(-1, 1),
    mute: z.boolean(),
    solo: z.boolean(),
    locked: z.boolean(),
    clips: z.array(clipSchema).max(4096),
    chain,
    style: z.enum(styles),
    human: unit,
    touch: unit.optional(),
    continuePhrase: z.boolean().optional(),
    musicalRole: z.enum(['melody', 'accompaniment']).optional(),
    closeMic: unit.optional(),
    ensemble: number(1, 8).int().optional(),
    resonance: unit.optional(),
    softPedal: unit.optional(),
    hammer: unit.optional(),
    fretHand: number(0, 24).int().optional(),
    glideMs: number(0, 600).optional(),
    palm: unit.optional(),
    pickPoint: unit.optional(),
    bowSpeed: unit.optional(),
    breathPressure: unit.optional(),
    doubleTongue: z.boolean().optional(),
    shell: unit.optional(),
    phaseFlip: z.boolean().optional(),
    strumMs: number(0, 90).optional(),
    stroke: z.enum(['up', 'down', 'alternate']).optional(),
    bendCents: number(-200, 200).optional(),
    polyphony: number(1, 128).int().optional(),
    voiceMode: z.enum(['quietest', 'rotate', 'reuse', 'mono', 'strings']).optional(),
    voiceOffsets: z.array(number(-24, 24).int()).min(1).max(128).optional(),
    bowPressure: unit.optional(),
    breathSeconds: number(1, 20).optional(),
    micAlign: unit.optional(),
    pedal: unit,
    pedalCurve: z
      .array(z.object({ step: number(0, 16384), value: unit }).strict())
      .max(1024)
      .optional(),
    room: unit,
    position: unit,
    noise: unit,
    bleed: unit.optional(),
    openness: unit.optional(),
    overhead: unit.optional(),
    automation: z
      .array(
        z.object({ step: number(0, 16384), bend: number(-1, 1).optional(), value: number(0, 2) }).strict(),
      )
      .max(4096),
    panAutomation: z
      .array(
        z.object({ step: number(0, 16384), bend: number(-1, 1).optional(), value: number(-1, 1) }).strict(),
      )
      .max(4096)
      .optional(),
    sendAutomation: z
      .array(z.object({ step: number(0, 16384), bend: number(-1, 1).optional(), value: unit }).strict())
      .max(4096)
      .optional(),
    frozen: id.optional(),
    releaseSample: id.optional(),
    send: id.optional(),
    sendGain: unit.optional(),
    bank: instrumentSchema.optional(),
  })
  .strict()
export type Lane = z.infer<typeof laneSchema>
export type Clip = z.infer<typeof clipSchema>
export type PerformanceNote = z.infer<typeof note>
export const productionSchema = z
  .object({
    master: chain,
    timeline: z
      .object({
        bars: number(1, 1024).int(),
        lanes: z.array(laneSchema),
        changes: z
          .array(
            z
              .object({
                bar: number(0, 1023).int(),
                bpm: number(40, 240),
                beats: number(1, 16).int(),
                unit: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
              })
              .strict(),
          )
          .max(1024)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine(({ timeline, master }, ctx) => {
    const lanes = timeline?.lanes ?? [],
      map = new Map(lanes.map((l) => [l.id, l]))
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (map.size !== lanes.length) fail('Duplicate track ID')
    const limit = timeline ? conductor(timeline, 120).span : 0
    for (const l of lanes)
      for (const m of l.moves ?? []) {
        if (m.to > limit) fail('Automation beyond the song')
        if (m.kind === 'insert' && (l.source === 'mix' || l.chain[m.slot!]?.kind !== m.processor))
          fail('Remove the insert automation before changing the slot')
        if (m.settings && (!l.chain[m.slot!] || !compatible(l.chain[m.slot!], m.settings)))
          fail('Unsupported insert parameter')
      }
    if (limit > 16384) fail('The score exceeds 16384 steps')
    if (timeline?.changes?.some((x, i, a) => x.bar >= timeline.bars || (i > 0 && x.bar <= a[i - 1].bar)))
      fail('Sort tempo events by bar and keep one per bar')
    const clips = new Set<string>()
    for (const l of lanes) {
      if (l.pack && (l.bank || l.source !== packSource[l.pack] || l.releaseSample))
        fail('Choose a compatible pack and lane source')
      if (l.vca && (map.get(l.vca)?.source !== 'group' || l.source === 'group' || l.vca === l.parent))
        fail('Choose a separate group as VCA')
      if (l.source === 'group' && l.frozen) fail('Freeze individual tracks before grouping')
      if (l.source === 'group' && l.clips.length) fail('Groups cannot contain clips')
      for (const route of [l.parent, l.send])
        if (route && map.get(route)?.source !== 'group') fail('Missing group')

      for (const c of l.clips) {
        if (c.patternNotes)
          for (const key of IDS) {
            const notes = c.patternNotes[key]
            if (notes) checkNotes(ctx, key, notes)
          }
        if (clips.has(c.id)) fail('Duplicate clip ID')
        clips.add(c.id)
        if (c.at + c.length > limit + 1e-6) fail('Clip exceeds the song')
        if (c.take >= Math.max(1, c.samples.length)) fail('Missing take')
      }
      if (
        [l.automation, l.panAutomation, l.sendAutomation].some((points) =>
          points?.some((v, i) => v.step > limit || (i && points[i - 1].step >= v.step)),
        )
      )
        fail('Check automation range and order')
    }
    for (const fx of [...master, ...lanes.flatMap((l) => l.chain)])
      if (fx.key && !map.has(fx.key)) fail('Missing sidechain source')
    try {
      laneOrder(lanes)
    } catch {
      fail('Circular group or sidechain')
    }
  })
export type Production = z.infer<typeof productionSchema>
export function laneOrder(lanes: Lane[]) {
  const out: Lane[] = [],
    pending = new Map(lanes.map((l) => [l.id, new Set(l.chain.flatMap((f) => (f.key ? [f.key] : [])))]))
  for (const lane of lanes) for (const id of [lane.parent, lane.send]) if (id) pending.get(id)?.add(lane.id)
  while (pending.size) {
    const len = pending.size
    for (const lane of lanes) {
      const deps = pending.get(lane.id)
      if (!deps || Array.from(deps).some((id) => pending.has(id))) continue
      out.push(lane)
      pending.delete(lane.id)
    }
    if (len === pending.size) throw Error('Circular routing')
  }
  return out
}
// Follow the same solo ancestry as the song mixer. A raw stem may still
// be requested explicitly, but muted groups must not spill into an OST.
export function audibleLanes(lanes: Lane[]) {
  const lookup = new Map(lanes.map((l) => [l.id, l]))
  const solo = lanes.some((l) => l.solo)
  return lanes.filter((l) => {
    if (l.source === 'group') return false
    let active = !solo
    for (let node: Lane | undefined = l; node; node = node.parent ? lookup.get(node.parent) : undefined) {
      const vca = node.vca ? lookup.get(node.vca) : undefined
      if (node.mute || node.volume === 0 || vca?.mute || vca?.volume === 0) return false
      if (node.solo) active = true
    }
    return active
  })
}
export function makeClip(at: number, length: number): Clip {
  return {
    id: crypto.randomUUID(),
    at,
    length,
    offset: 0,
    stretch: 1,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    take: 0,
    samples: [],
    notes: [],
  }
}
export function makeLane(source: Lane['source'], name: string = source): Lane {
  return {
    id: crypto.randomUUID(),
    source,
    name,
    volume: 1,
    pan: 0,
    mute: false,
    solo: false,
    locked: false,
    clips: [],
    chain: [],
    style: 'natural',
    human: 0,
    pedal: 0.35,
    room: 0.2,
    position: 0.45,
    noise: 0.12,
    automation: [],
  }
}
export function splitClip(clip: Clip, cut: number): [Clip, Clip] {
  const left = cut - clip.at,
    right = clip.length - left
  if (left < 0.01 || right < 0.01) throw Error('Cut inside the clip')
  return [
    {
      ...clip,
      length: left,
      offset: clip.offset + (clip.reverse ? right / clip.stretch : 0),
      trimTail: (clip.trimTail ?? 0) + right,
    },
    {
      ...clip,
      id: crypto.randomUUID(),
      at: cut,
      length: right,
      offset: clip.offset + (clip.reverse ? 0 : left / clip.stretch),
      trimHead: (clip.trimHead ?? 0) + left,
    },
  ]
}
export function compTake(c: Clip, from: number, to: number, take: number) {
  if (from < c.at || to > c.at + c.length || to <= from || !c.samples[take])
    throw Error('Choose a region within this take')
  const [a, b] = from === c.at ? [null, c] : splitClip(c, from)
  const [body, tail] = to === c.at + c.length ? [b, null] : splitClip(b, to)
  return [...(a ? [a] : []), { ...body, take }, ...(tail ? [tail] : [])]
}
export function productionSamples(p?: Project) {
  return [
    ...(p?.production?.master.flatMap((f) => (f.ir ? [f.ir] : [])) ?? []),
    ...(p?.production?.timeline?.lanes.flatMap((l) =>
      [
        ...l.clips.flatMap((c) => c.samples),
        ...(l.bank?.zones ?? []).map((z) => z.sample),
        l.frozen,
        l.releaseSample,
        ...l.chain.map((f) => f.ir),
      ].filter((v): v is string => !!v),
    ) ?? []),
  ]
}
export function checkProductionEdit(p: Project, value: Production | undefined, studio: boolean) {
  const before = p.production?.timeline,
    after = value?.timeline
  // A production edit cannot replace a protected source through a local copy.
  if (!studio) {
    const locked = p.tracks.filter((t) => t.locked)
    if (locked.length) {
      const existing = new Map(before?.lanes.flatMap((l) => l.clips.map((c) => [c.id, c] as const)))
      for (const l of after?.lanes ?? [])
        for (const c of l.clips) {
          const prior = existing.get(c.id)
          for (const t of locked) {
            if (JSON.stringify(c.patternNotes?.[t.id]) !== JSON.stringify(prior?.patternNotes?.[t.id]))
              throw Error(t.name + ' is locked')
          }
        }
    }
  }
  for (const l of before?.lanes ?? []) {
    const next = after?.lanes.find((n) => n.id === l.id)
    if (
      !studio &&
      next &&
      p.tracks.some(
        (t) =>
          t.locked &&
          JSON.stringify(l.moves?.filter((a) => a.part === t.id) ?? []) !==
            JSON.stringify(next.moves?.filter((a) => a.part === t.id) ?? []),
      )
    )
      throw Error('Protected track automation')
    if (!studio && l.locked !== !!next?.locked) throw Error('Only the studio can change track locks')
    if (l.locked && (!next || JSON.stringify({ ...l, locked: next.locked }) !== JSON.stringify(next)))
      throw Error(l.name + ' is locked')
  }
  if (!studio && after?.lanes.some((l) => l.locked && !before?.lanes.some((n) => n.id === l.id)))
    throw Error('Cannot add a locked track')
}
// Alternate starting point using the shipped CC0 performances, with all
// arrangement notes still linked and each lane independently editable.
export function acousticBand(p: Project): NonNullable<Production['timeline']> {
  const sources = { drums: 'rustykit', bass: 'pickedbass', lead: 'archtop', pad: 'feltkeys' } as const
  return {
    bars: 16,
    lanes: p.tracks.map((t) => {
      const l = makeLane(sources[t.id], t.name)
      l.from = t.id
      l.clips = [makeClip(0, 128), makeClip(128, 128)]
      l.volume = t.id === 'pad' ? 0.48 : 0.72
      l.pan = t.id === 'lead' ? -0.14 : t.id === 'pad' ? 0.14 : 0
      l.style = t.id === 'bass' ? 'finger' : t.id === 'lead' ? 'legato' : 'natural'
      l.room = 0.08
      l.touch = 0.52
      l.mute = t.muted
      l.solo = t.solo
      return l
    }),
  }
}
export function initialSong(p: Project, bars = 16) {
  const l = makeLane('mix', p.name)
  const beats = p.patch?.beats ?? 4,
    u = p.patch?.beatUnit
  const unit: 2 | 4 | 8 | 16 = u === 2 || u === 8 || u === 16 ? u : 4
  const steps = p.patch ? 4 * quarterNotes(p.patch) : 16
  const size = Math.min(bars, p.patch?.bars ?? 8) * steps
  const span = steps * bars
  for (let i = 0; i < span; i += size) l.clips.push(makeClip(i, Math.min(size, span - i)))
  const changes: Pick<NonNullable<Production['timeline']>, 'changes'> = beats === 4 && unit === 4
    ? {}
    : { changes: [{ bar: 0, bpm: p.bpm, beats, unit }] }
  return { bars, lanes: [l], ...changes }
}

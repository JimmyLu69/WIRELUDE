import { STEPS, MAX_NOTES, patternNotes as notes, checkNotes } from './pattern-notes.ts'
import { conductor } from './conductor.ts'
import { patchSchema, paramMap, nodeId, harmonySchema } from './patch.ts'
import { harmonyLabel } from './harmony.ts'
import { selectSong } from './songClock.ts'
import { z } from 'zod'
import { productionSchema, checkProductionEdit, regionSchema, replaceRegion } from './production.ts'
import { IDS, WAVES, type Edit, type Note, type Project } from './types.ts'

const trackId = z.enum(IDS)
const value = (min: number, max: number) => z.number().finite().min(min).max(max)
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !!s.trim() && !/[\x00-\x1f\x7f]/.test(s), 'Expected a nonblank, single-line label')
const header = { name: text(80), bpm: value(60, 200), key: text(32) }
const controls = {
  name: text(80),
  muted: z.boolean(),
  solo: z.boolean(),
  volume: value(0, 1),
  pan: value(-1, 1),
  wave: z.enum(WAVES),
  acoustic: value(0, 10).int().optional(),
  drumKit: value(0, 4).int().optional(),
  cutoff: value(80, 16000),
  resonance: value(0.1, 12),
  attack: value(0.001, 1),
  release: value(0.02, 2),
  lfoRate: value(0.1, 12),
  lfoDepth: value(0, 1),
  lfoTarget: z.enum(['cutoff', 'volume', 'off']),
  delay: value(0, 1),
}
const trackSchema = z
  .object({ id: trackId, locked: z.boolean(), ...controls, notes })
  .strict()
  .superRefine((track, ctx) => {
    checkNotes(ctx, track.id, track.notes)
    if (track.id === 'drums' && track.acoustic !== undefined)
      ctx.addIssue({ code: 'custom', message: 'Acoustic instruments require a pitched track' })
    if (track.id !== 'drums' && track.drumKit !== undefined)
      ctx.addIssue({ code: 'custom', message: 'Drum kits are only available on drums' })
  })
const projectSchema = z
  .object({
    version: z.literal(1),
    patch: patchSchema.optional(),
    production: productionSchema.optional(),
    ...header,
    tracks: z
      .array(trackSchema)
      .length(IDS.length)
      .refine(
        (tracks) => tracks.every((t, i) => t.id === IDS[i]),
        'Expected tracks in order: ' + IDS.join(', '),
      ),
  })
  .strict()

// Reusing a Zod field across alternatives emits cross-branch JSON pointers
// in tools/list. Keep each operation independently readable by MCP clients.
const region = () => ({ track: z.enum(IDS), from: value(0, STEPS - 1).int(), to: value(1, STEPS).int() })
const hasValues = (fields: object) =>
  Object.keys(fields).length > 0 && !Object.values(fields).includes(undefined)
const commonOps = [
  regionSchema,
  z.object({ op: z.literal('harmony'), value: harmonySchema.nullable() }).strict(),
  z
    .object({ op: z.literal('module'), id: nodeId, set: paramMap.refine(hasValues, 'Expected parameters') })
    .strict(),
  z
    .object(header)
    .partial()
    .extend({ op: z.literal('project') })
    .strict(),
  z
    .object({
      op: z.literal('track'),
      track: trackId,
      set: z.object(controls).partial().strict().refine(hasValues, 'Expected at least one track setting'),
    })
    .strict(),
  z.object({ op: z.literal('replace'), ...region(), notes }).strict(),
  z.object({ op: z.literal('transpose'), ...region(), semitones: value(-72, 72).int() }).strict(),
] as const

const agentOps = [
  ...commonOps,
  z.object({ op: z.literal('production'), value: productionSchema.nullable() }).strict(),
  z.object({ op: z.literal('patch'), value: patchSchema.nullable() }).strict(),
] as const

// The three edit tools used to inline the complete graph and workstation
// schemas (over 33 KB per tool). Advertise the containers and how to get
// their templates. The pipeline still validates every nested field.
const productionInput = productionSchema.innerType().extend({
  master: z.array(z.record(z.unknown())).describe('Ordered master processors.'),
  timeline: productionSchema
    .innerType()
    .shape.timeline.unwrap()
    .extend({
      lanes: z.array(z.record(z.unknown())).describe('Complete lanes and clips. See wirelude_timeline.'),
    })
    .optional(),
})
const patchInput = patchSchema.innerType().extend({
  nodes: z.array(z.record(z.unknown())).max(128).describe('Complete module nodes. See wirelude_modules.'),
  cables: z
    .array(
      patchSchema.innerType().shape.cables.element.extend({
        from: nodeId.innerType().describe('Source node ID.'),
        to: nodeId.innerType().describe('Destination node ID.'),
      }),
    )
    .max(384),
  harmony: z
    .object({
      root: harmonySchema.shape.root.describe('Pitch class, 0 for C.'),
      mode: harmonySchema.shape.mode.describe('Shared scale.'),
    })
    .strict()
    .optional(),
})
export const agentEditsSchema = z
  .array(
    z.discriminatedUnion('op', [
      ...commonOps,
      z
        .object({ op: z.literal('production'), value: productionInput.pipe(productionSchema).nullable() })
        .strict(),
      z.object({ op: z.literal('patch'), value: patchInput.pipe(patchSchema).nullable() }).strict(),
    ]),
  )
  .min(1)
  .max(128)
const editsSchema = z
  .array(
    z
      .discriminatedUnion('op', [
        ...agentOps,
        z.object({ op: z.literal('lock'), track: trackId, locked: z.boolean() }).strict(),
      ])
      .superRefine((edit, ctx) => {
        if (edit.op === 'track' && edit.track === 'drums' && edit.set.acoustic !== undefined)
          ctx.addIssue({ code: 'custom', message: 'Acoustic instruments require a pitched track' })
        if (edit.op === 'track' && edit.set.drumKit !== undefined && edit.track !== 'drums')
          ctx.addIssue({ code: 'custom', message: 'Drum kits are only available on drums' })
        if (edit.op === 'project') {
          const { op, ...changes } = edit
          if (!hasValues(changes))
            ctx.addIssue({ code: 'custom', message: 'Expected at least one project setting' })
        }
        if (edit.op === 'replace' || edit.op === 'transpose') {
          if (edit.from >= edit.to)
            ctx.addIssue({ code: 'custom', message: 'Expected a nonempty range with from < to' })
          if (edit.op === 'replace') checkNotes(ctx, edit.track, edit.notes, edit.from, edit.to)
          else if (edit.track === 'drums') ctx.addIssue({ code: 'custom', message: 'Cannot transpose drums' })
        }
      }),
  )
  .min(1)
  .max(128)

function closestField(key: string, names: string[]) {
  const bad = key.toLowerCase().slice(0, 50)
  const distance = (word: string) => {
    let row = Array.from({ length: bad.length + 1 }, (_, i) => i)
    for (const letter of word.toLowerCase()) {
      const next = [row[0] + 1]
      for (let j = 1; j <= bad.length; j++)
        next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(letter !== bad[j - 1])))
      row = next
    }
    return row[bad.length]
  }
  const best = names.toSorted((a, b) => distance(a) - distance(b))[0]
  return best && distance(best) <= Math.min(2, Math.floor(bad.length / 2)) ? best : undefined
}
function editHint(input: unknown, issue: z.ZodIssue) {
  if (!Array.isArray(input)) return ''
  const op = input[Number(issue.path[0])]?.op
  if (issue.code === 'invalid_union_discriminator') {
    const allowed = agentOps.map((x) => x.shape.op.value)
    const name = typeof op === 'string' ? op : ''
    const best = closestField(name, allowed)
    return (
      (/^(tempo|bpm)$/i.test(name)
        ? ' 修改速度请用 / Set tempo with [{"op":"project","bpm":120}].'
        : best
          ? ' 你想用的是 ' + best + ' 吗？ Did you mean ' + best + '?'
          : '') +
      ' 支持的操作 / Allowed operations: ' +
      allowed.join(', ')
    )
  }
  if (issue.code !== 'unrecognized_keys') return ''
  const schema = agentOps.find((x) => x.shape.op.value === op)
  if (!schema) return ''
  const names =
    issue.path.length === 1
      ? Object.keys(schema.shape)
      : op === 'track' && issue.path[1] === 'set'
        ? Object.keys(controls)
        : []
  if (!names.length) return ''
  const best = closestField(issue.keys[0], names)
  const example =
    op === 'project'
      ? { op, bpm: 93.75 }
      : op === 'track'
        ? { op, track: 'lead', set: { volume: 0.7 } }
        : op === 'module'
          ? { op, id: 'synth', set: { cutoff: 1800 } }
          : undefined
  return (
    (best ? ' Did you mean ' + best + '?' : '') +
    ' Allowed fields: ' +
    names.join(', ') +
    (example ? '. Example ' + JSON.stringify(example) : '')
  )
}
function read<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const { path, message } = result.error.issues[0]
  throw new Error(
    [label, ...path].join('.') +
      ': ' +
      message +
      (label === 'edits' ? editHint(input, result.error.issues[0]) : ''),
  )
}

function checkDuration(p: Project) {
  const song = p.production?.timeline
  if (song && conductor(song, p.bpm).duration > 1200)
    throw Error('The timeline cannot exceed twenty minutes at this tempo')
  return p
}
export function validateProject(input: unknown): Project {
  return checkDuration(read(projectSchema, input, 'project'))
}

export function parseEdits(input: unknown): Edit[] {
  return read(editsSchema, input, 'edits')
}

export function applyEdits(
  project: Project,
  edits: unknown,
  options: { allowLocks?: boolean } = {},
): Project {
  // Both schemas return deep copies, so a failed batch cannot leak partial changes.
  const next = validateProject(project)
  for (const edit of parseEdits(edits)) {
    if (edit.op === 'project') {
      const { op, ...changes } = edit
      Object.assign(next, changes)
      continue
    }
    if (edit.op === 'region') {
      replaceRegion(next, edit)
      continue
    }
    if (edit.op === 'production') {
      checkProductionEdit(next, edit.value ?? undefined, !!options.allowLocks)
      if (edit.value) next.production = edit.value
      else delete next.production
      continue
    }
    if (edit.op === 'patch') {
      if (edit.value) next.patch = edit.value
      else delete next.patch
      continue
    }
    if (edit.op === 'harmony') {
      if (!next.patch) throw Error('Enable patch routing before setting a scale')
      if (edit.value) next.patch.harmony = edit.value
      else delete next.patch.harmony
      continue
    }
    if (edit.op === 'module') {
      const node = next.patch?.nodes.find((n) => n.id === edit.id)
      if (!node) throw Error('Unknown module ' + edit.id)
      Object.assign(node.params, edit.set)
      if (node.kind === 'controllingSong' && node.songs?.[edit.set.scene] && next.patch) {
        next.patch = selectSong(next.patch, node.id, edit.set.scene)
        Object.assign(next.patch.nodes.find((n) => n.id === node.id)!.params, edit.set)
      }
      next.patch = read(patchSchema, next.patch, 'patch')
      continue
    }
    const track = next.tracks[IDS.indexOf(edit.track)]
    if (edit.op === 'lock') {
      if (!options.allowLocks) throw new Error('Only the editor can change track locks')
      track.locked = edit.locked
      continue
    }
    const monitorOnly =
      options.allowLocks &&
      edit.op === 'track' &&
      Object.keys(edit.set).every((field) => field === 'muted' || field === 'solo')
    if (track.locked && !monitorOnly) throw new Error(track.id + ' is locked')
    if (edit.op === 'track') {
      Object.assign(track, edit.set)
      continue
    }
    // Only the onset selects a note. Sustains that enter a range stay intact.
    const selected = (n: Note) => n.step >= edit.from && n.step < edit.to
    if (edit.op === 'replace') {
      const kept = track.notes.filter((n) => !selected(n))
      if (kept.length + edit.notes.length > MAX_NOTES)
        throw new Error('Track exceeds ' + MAX_NOTES + ' notes')
      // Imported projects need not be sorted. Keep all untouched events in their existing order.
      const index = kept.findIndex((n) => n.step >= edit.to)
      kept.splice(index === -1 ? kept.length : index, 0, ...edit.notes.toSorted((a, b) => a.step - b.step))
      track.notes = kept
    } else {
      for (const note of track.notes) {
        if (!selected(note)) continue
        const pitch = note.pitch + edit.semitones
        if (pitch < 24 || pitch > 96) throw new Error('Transposed pitch outside 24–96')
        note.pitch = pitch
      }
    }
  }
  return checkDuration(next)
}

function describe(edit: Edit): string {
  if (edit.op === 'region') return 'Clip · ' + edit.from + '–' + edit.to
  if (edit.op === 'production') return 'Production · ' + (edit.value?.timeline?.lanes.length ?? 0) + ' tracks'
  if (edit.op === 'project') {
    const { op, ...changes } = edit
    return 'Project · ' + Object.keys(changes).join(', ')
  }
  if (edit.op === 'patch')
    return edit.value ? 'Patch · ' + edit.value.nodes.length + ' modules' : 'Restore direct routing'
  if (edit.op === 'module') return edit.id + ' · ' + Object.keys(edit.set).join(', ')
  if (edit.op === 'harmony') return 'Patch scale · ' + harmonyLabel(edit.value ?? undefined)
  const track = edit.track[0].toUpperCase() + edit.track.slice(1)
  if (edit.op === 'lock') return (edit.locked ? 'Lock ' : 'Unlock ') + track
  if (edit.op === 'track') {
    const fields = Object.keys(edit.set)
    if (fields.length === 1 && edit.set.muted !== undefined)
      return (edit.set.muted ? 'Mute ' : 'Unmute ') + track
    if (fields.length === 1 && edit.set.solo !== undefined)
      return (edit.set.solo ? 'Solo ' : 'Unsolo ') + track
    const names = fields.slice(0, 2).map((f) => f.replace(/^lfo/, 'LFO '))
    return track + ' · ' + names.join(', ') + (fields.length > 2 ? ' +' + (fields.length - 2) : '')
  }
  const first = Math.floor(edit.from / 16) + 1
  const last = Math.ceil(edit.to / 16)
  const span =
    edit.from % 16 || edit.to % 16
      ? edit.from + 1 === edit.to
        ? 'step ' + edit.to
        : 'steps ' + (edit.from + 1) + '–' + edit.to
      : first === last
        ? 'bar ' + first
        : 'bars ' + first + '–' + last
  const action =
    edit.op === 'transpose'
      ? (edit.semitones > 0 ? '+' : '') + edit.semitones + ' st'
      : edit.notes.length
        ? 'replace'
        : 'clear'
  return track + ' · ' + action + ' ' + span
}

export function summarizeEdits(edits: Edit[]): string {
  const preview = edits.slice(0, 2).map(describe).join(' / ')
  return edits.length > 2 ? preview + ' +' + (edits.length - 2) + ' more' : preview
}

import { conductor } from './conductor.ts'
import { clipTrackNotes, sourceNotes, type PerformanceNote, type Production } from './production.ts'
import { harmonyLabel } from './harmony.ts'
import {
  liveSource,
  motionPath,
  pedalPath,
  flushPath,
  type Edit,
  type Note,
  type Project,
  type TrackId,
  type TrackPatch,
} from './types.ts'

function movement(
  a?: Pick<Note, 'length' | 'trimDb' | 'velocity'>,
  b?: Pick<Note, 'length' | 'trimDb' | 'velocity'>,
) {
  return {
    count: Number(!!b) - Number(!!a),
    velocity: a && b ? b.velocity - a.velocity : 0,
    trim: a && b ? (b.trimDb ?? 0) - (a.trimDb ?? 0) : 0,
    length: a && b ? b.length - a.length : 0,
  }
}
export type Change = {
  movement?: ReturnType<typeof movement>
  mixMove?: import('./production.ts').MixMove
  id: string
  track: TrackId | 'project'
  label: string
  detail: string
  bar?: number
  lane?: string
  clip?: string
  step?: number
  pitch?: number
  edit: Edit
  selectNotes?: (song: Production, ids: Set<string>) => void
}

import { instruments } from './voices-acoustic.ts'
const settings = {
  acoustic: 'Instrument',
  name: 'Name',
  muted: 'Mute',
  solo: 'Solo',
  volume: 'Level',
  pan: 'Pan',
  wave: 'Waveform',
  drumKit: 'Drum kit',
  cutoff: 'Cutoff',
  resonance: 'Resonance',
  attack: 'Attack',
  release: 'Release',
  lfoRate: 'LFO rate',
  lfoDepth: 'LFO depth',
  lfoTarget: 'LFO route',
  delay: 'Delay',
} satisfies Record<keyof TrackPatch, string>
const globals = { name: 'Name', bpm: 'Tempo', key: 'Key' }
const routes = { cutoff: 'Filter cutoff', volume: 'Amplitude', off: 'Disconnected' }

type Scalar = string | number | boolean

function same(a: Scalar | undefined, b: Scalar | undefined) {
  return (
    a === b ||
    (typeof a === 'number' &&
      typeof b === 'number' &&
      Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(a), Math.abs(b)))
  )
}

function detail(field: string, from: Scalar, to: Scalar): string {
  if (typeof from === 'number' && typeof to === 'number') {
    const percent = ['volume', 'pan', 'lfoDepth', 'delay'].includes(field)
    const ms = field === 'attack' || field === 'release'
    const scale = percent ? 100 : ms ? 1000 : 1
    const unit = percent ? '%' : ms ? ' ms' : field === 'bpm' ? ' BPM' : field === 'resonance' ? ' Q' : ' Hz'
    // Display rounded values only. The actual patch keeps the unrounded parameter.
    for (const digits of [3, 6, 9, 12]) {
      const a = Number((from * scale).toFixed(digits))
      const b = Number((to * scale).toFixed(digits))
      if (a !== b) return a + ' → ' + b + unit
    }
  }
  const display = (v: Scalar) => {
    if (typeof v === 'boolean') return v ? 'On' : 'Off'
    if (field === 'lfoTarget') return routes[v as keyof typeof routes]
    return String(v)
  }
  return display(from) + ' → ' + display(to)
}

function persistedNote({
  [liveSource]: _source,
  [motionPath]: _motion,
  [pedalPath]: _pedals,
  [flushPath]: _flush,
  ...saved
}: Note) {
  return saved
}

function noteDelta(before: Note[], after: Note[]) {
  // The project schema guarantees a single note per onset/pitch pair. Order is immaterial.
  const id = (n: Note) => n.step * 128 + n.pitch
  const previous = new Map(before.map((n) => [id(n), n]))
  let added = 0
  let adjusted = 0
  for (const n of after) {
    const old = previous.get(id(n))
    if (!old) added++
    // Adding or removing a single expression value is an audible edit even if
    // pitch, duration and velocity remain identical.
    else if (
      (Object.keys({ ...old, ...n }) as Extract<keyof Note, string>[]).some((key) => !same(old[key], n[key]))
    )
      adjusted++
    previous.delete(id(n))
  }
  const count = (n: number) => n + (n === 1 ? ' note' : ' notes')
  return [
    added && '+' + count(added),
    previous.size && '−' + count(previous.size),
    adjusted && count(adjusted) + ' adjusted',
  ]
    .filter(Boolean)
    .join(' · ')
}

// Note-only timeline proposals can be cherry-picked. A concurrent topology,
// routing or instrument change stays atomic. Never send a production snapshot per note.
import { parametersText } from './slot-parameters.ts'
function timelineChanges(before: Project, after: Project): Change[] | undefined {
  const a = before.production?.timeline,
    b = after.production?.timeline
  if (!a || !b) return
  const equal = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  const strip = (p: Production) => ({
    ...p,
    timeline: {
      ...p.timeline,
      lanes: p.timeline!.lanes.map((l) => ({
        ...l,
        moves: undefined,
        clips: l.clips.map(({ notes, patternNotes, localNotes, ...c }) => c),
      })),
    },
  })
  if (!equal(strip(before.production!), strip(after.production!))) return
  const rows: Change[] = [],
    clock = conductor(a, before.bpm)
  const edit: Edit = { op: 'production', value: after.production! }
  for (const [i, l] of a.lanes.entries()) {
    const x = l.moves ?? [],
      y = b.lanes[i].moves ?? []
    if (y.length < x.length) return
    for (const [j, m] of y.entries()) {
      if (equal(m, x[j])) continue
      const old = x[j]
      if (
        old &&
        (old.kind !== m.kind ||
          old.part !== m.part ||
          old.from !== m.from ||
          old.to !== m.to ||
          old.slot !== m.slot ||
          !equal(old.keys, m.keys))
      )
        return
      const id = 'move:' + l.id + ':' + j
      rows.push({
        id,
        track: m.part,
        lane: l.id,
        bar: clock.barAt(m.from),
        step: m.from,
        pitch: m.keys?.[0],
        mixMove: m,
        edit,
        label: l.name + ' · ' + m.kind,
        detail:
          m.part +
          ' ' +
          (m.keys?.join('/') ?? '') +
          ' · ' +
          (1 + clock.barAt(m.from)) +
          '–' +
          (1 + clock.barAt(m.to - 0.0001)) +
          ' · ' +
          (m.settings
            ? parametersText(m.settings)
            : m.frequency
              ? (m.startHz ? m.startHz + ' → ' : '') + m.frequency + ' Hz'
              : m.amount),
        selectNotes: (song) => {
          const dest = (song.timeline!.lanes[i].moves ??= [])
          if (old) dest[j] = m
          else dest.push(m)
        },
      })
    }
  }
  for (const [li, l] of a.lanes.entries())
    for (const [ci, c] of l.clips.entries()) {
      const next = b.lanes[li].clips[ci]
      if (equal(c, next)) continue
      if (c.reverse || c.samples.length) return
      const pattern = ['mix', 'drums', 'bass', 'lead', 'pad'].includes(l.source)
      if (pattern && (!equal(c.notes, next.notes) || c.localNotes !== next.localNotes)) return
      if (!pattern && !equal(c.patternNotes, next.patternNotes)) return
      const parts = pattern
        ? before.tracks.filter((t) => !equal(c.patternNotes?.[t.id], next.patternNotes?.[t.id]))
        : [undefined]
      for (const t of parts) {
        const first = t ? clipTrackNotes(t, c) : sourceNotes(before, l, c)
        const target = t ? clipTrackNotes(t, next) : sourceNotes(after, b.lanes[li], next)
        type Event = Note | PerformanceNote
        const keyed = (line: Event[]) => {
          const count = new Map<string, number>()
          return new Map(
            line.map((n) => {
              const k = n.step + '/' + n.pitch,
                ix = count.get(k) ?? 0
              count.set(k, ix + 1)
              return [k + '/' + ix, n] as const
            }),
          )
        }
        const left = keyed(first),
          right = keyed(target)
        const delta = [...new Set([...left.keys(), ...right.keys()])].filter(
          (k) => !equal(left.get(k), right.get(k)),
        )
        if (!delta.length || rows.length + delta.length > 8192) return
        const id = (i: number) => ['note', li, ci, t?.id ?? 'voice', i].join(':')
        const selectNotes = (song: Production, ids: Set<string>) => {
          const clip = song.timeline!.lanes[li].clips[ci]
          const all = delta.every((_, i) => ids.has(id(i)))
          const saved = new Map(left)
          delta.forEach((k, i) => {
            if (ids.has(id(i))) {
              const n = right.get(k)
              if (n) saved.set(k, n)
              else saved.delete(k)
            }
          })
          const notes = [...saved.values()].sort((x, y) => x.step - y.step || x.pitch - y.pitch)
          if (t) {
            clip.patternNotes ??= {}
            if (all && !next.patternNotes?.[t.id]) delete clip.patternNotes[t.id]
            else clip.patternNotes[t.id] = all ? next.patternNotes![t.id]! : (notes as Note[])
            if (!Object.keys(clip.patternNotes).length) delete clip.patternNotes
          } else {
            clip.notes = all ? next.notes : notes
            if (!all) clip.localNotes = true
            else if (next.localNotes == null) delete clip.localNotes
            else clip.localNotes = next.localNotes
          }
        }
        for (const [i, k] of delta.entries()) {
          const old = left.get(k),
            now = right.get(k),
            n = (now ?? old)!
          const step = c.at + (n.step - c.offset) * c.stretch
          const bar = clock.barAt(step)
          const show = (n?: Event) =>
            n
              ? String(+n.length.toFixed(3)) +
                ' × ' +
                Math.round(n.velocity * 100) +
                '%' +
                (n.trimDb ? ' · ' + n.trimDb + ' dB' : '')
              : '–'
          rows.push({
            movement: movement(old, now),
            id: id(i),
            track: t?.id ?? 'project',
            lane: l.id,
            clip: c.id,
            step,
            pitch: n.pitch,
            label: l.name + (t ? ' · ' + t.name : '') + ' · ' + (bar + 1) + ' @ ' + +step.toFixed(3),
            detail: 'MIDI ' + n.pitch + ' · ' + show(old) + ' → ' + show(now),
            edit,
            selectNotes,
          })
        }
      }
    }
  return rows.length ? rows : undefined
}

// Arrangement bar IDs remain the default for older clients. Detailed views
// carry the original bar edit and coalesce selected events before validation.
export function noteView(p: Project, rows: Change[]): Change[] {
  return rows.flatMap((c) => {
    const e = c.edit
    if (e.op !== 'replace' || c.bar == null) return [c]
    const line = p.tracks
      .find((t) => t.id === e.track)!
      .notes.filter((n) => n.step >= e.from && n.step < e.to)
    const id = (n: Note) => n.step * 128 + n.pitch
    const left = new Map(line.map((n) => [id(n), n])),
      right = new Map(e.notes.map((n) => [id(n), n]))
    return [...new Set([...left.keys(), ...right.keys()])].flatMap((k) => {
      const a = left.get(k),
        b = right.get(k),
        n = (b ?? a)!
      if (!noteDelta(a ? [a] : [], b ? [b] : [])) return []
      const show = (n?: Note) =>
        n
          ? n.length + ' × ' + Math.round(n.velocity * 100) + '%' + (n.trimDb ? ' · ' + n.trimDb + ' dB' : '')
          : '–'
      return [
        {
          ...c,
          movement: movement(a, b),
          id: 'event:' + e.track + ':' + k,
          step: n.step,
          pitch: n.pitch,
          detail: 'MIDI ' + n.pitch + ' @ ' + n.step + ' · ' + show(a) + ' → ' + show(b),
        },
      ]
    })
  })
}
export function selectedEdits(before: Project, picks: Change[]): Edit[] {
  const ops: Edit[] = []
  const seen = new Set<Edit>()
  const selected = new Set(picks.map((p) => p.id))
  for (const c of picks) {
    if (c.selectNotes || seen.has(c.edit)) continue
    seen.add(c.edit)
    const e = c.edit
    if (c.id.startsWith('event:') && e.op === 'replace') {
      const wanted = (n: Note) => selected.has('event:' + e.track + ':' + (n.step * 128 + n.pitch))
      const keep = before.tracks
        .find((t) => t.id === e.track)!
        .notes.filter((n) => n.step >= e.from && n.step < e.to && !wanted(n))
      ops.push({
        ...e,
        notes: [...keep, ...e.notes.filter(wanted)].sort((a, b) => a.step - b.step || a.pitch - b.pitch),
      })
    } else ops.push(e)
  }
  const select = new Set(picks.flatMap((c) => (c.selectNotes ? [c.selectNotes] : [])))
  if (select.size) {
    const song = structuredClone(before.production!)
    const ids = new Set(picks.map((c) => c.id))
    for (const fn of select) fn(song, ids)
    ops.unshift({ op: 'production', value: song })
  }
  return ops
}

/** Compare two valid project snapshots. IDs stay stable when the selection is filtered. */
export function changes(before: Project, after: Project, atomic = false): Change[] {
  const result: Change[] = []
  if (JSON.stringify(before.production) !== JSON.stringify(after.production)) {
    const rows = !atomic && timelineChanges(before, after)
    if (rows) result.push(...rows)
    else
      result.push({
        id: 'project:production',
        track: 'project',
        label: 'Production',
        detail:
          (after.production?.timeline?.lanes.length ?? 0) +
          ' tracks · ' +
          (after.production?.master.length ?? 0) +
          ' processors',
        edit: { op: 'production', value: after.production ?? null },
      })
  }
  if (JSON.stringify(before.patch) !== JSON.stringify(after.patch)) {
    // Topology and routing form one atomic decision. Independent tweaks stay selectable.
    const layout = (p: Project) =>
      JSON.stringify(
        p.patch && { ...p.patch, harmony: undefined, nodes: p.patch.nodes.map(({ params: _, ...n }) => n) },
      )
    const tweaks: Change[] = []
    if (before.patch && after.patch && layout(before) === layout(after)) {
      if (JSON.stringify(before.patch.harmony) !== JSON.stringify(after.patch.harmony))
        tweaks.push({
          id: 'project:harmony',
          track: 'project',
          label: 'Patch scale',
          detail: harmonyLabel(before.patch.harmony) + ' → ' + harmonyLabel(after.patch.harmony),
          edit: { op: 'harmony', value: after.patch.harmony ?? null },
        })
      for (const [i, n] of after.patch.nodes.entries()) {
        for (const [key, value] of Object.entries(n.params)) {
          const prev = before.patch.nodes[i].params[key]
          if (!same(prev, value))
            tweaks.push({
              id: 'mod:' + n.id + ':' + key,
              track: 'project',
              label: (n.name || n.id) + ' · ' + key,
              detail: prev + ' → ' + value,
              edit: { op: 'module', id: n.id, set: { [key]: value } },
            })
        }
      }
    }
    if (tweaks.length && tweaks.length <= 24) result.push(...tweaks)
    else
      result.push({
        id: 'project:patch',
        track: 'project',
        label: 'Patch · Routing',
        detail: after.patch
          ? after.patch.nodes.length + ' modules · ' + after.patch.cables.length + ' cables'
          : 'Direct output',
        edit: { op: 'patch', value: after.patch ?? null },
      })
  }
  for (const field of Object.keys(globals) as (keyof typeof globals)[]) {
    if (same(before[field], after[field])) continue
    result.push({
      id: 'project:' + field,
      track: 'project',
      label: 'Project · ' + globals[field],
      detail: detail(field, before[field], after[field]),
      edit: { op: 'project', [field]: after[field] },
    })
  }
  for (const [index, source] of before.tracks.entries()) {
    const target = after.tracks[index]
    const track = source.id
    if (source.locked || target.locked || target.id !== track) continue

    const bars: { change: Change; delta: number }[] = []
    let maxSelected = source.notes.length
    for (let bar = 0; bar < 8; bar++) {
      const from = bar * 16
      const to = from + 16
      const inBar = (n: Note) => n.step >= from && n.step < to
      const original = source.notes.filter(inBar)
      const notes = target.notes.filter(inBar)
      const info = noteDelta(original, notes)
      if (!info) continue
      const delta = notes.length - original.length
      maxSelected += Math.max(0, delta)
      bars.push({
        delta,
        change: {
          id: track + ':bar:' + bar,
          track,
          bar,
          label: 'Bar ' + (bar + 1) + ' · ' + source.name,
          detail: info,
          edit: { op: 'replace', track, from, to, notes: notes.map(persistedNote) },
        },
      })
    }
    // A full track can move notes to an earlier bar. Free space first if chronological
    // application would exceed the per-track limit between two otherwise valid edits.
    if (maxSelected > 512) bars.sort((a, b) => a.delta - b.delta)
    for (const { change } of bars) result.push(change)

    for (const field of Object.keys(settings) as (keyof TrackPatch)[]) {
      const prev = source[field] ?? 0,
        next = target[field] ?? 0
      if (same(prev, next)) continue
      result.push({
        id: track + ':' + field,
        track,
        label: source.name + ' · ' + settings[field],
        detail:
          field === 'acoustic'
            ? (instruments[Number(prev) - 1] ?? 'Oscillator') +
              ' → ' +
              (instruments[Number(next) - 1] ?? 'Oscillator')
            : field === 'drumKit'
              ? prev + ' → ' + next
              : detail(field, prev, next),
        edit: { op: 'track', track, set: { [field]: next } },
      })
    }
  }
  return result
}

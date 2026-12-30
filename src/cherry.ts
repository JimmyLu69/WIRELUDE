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

export type Change = {
  id: string
  track: TrackId | 'project'
  label: string
  detail: string
  bar?: number
  edit: Edit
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

/** Compare two valid project snapshots. IDs stay stable when the selection is filtered. */
export function changes(before: Project, after: Project): Change[] {
  const result: Change[] = []
  if (JSON.stringify(before.production) !== JSON.stringify(after.production))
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

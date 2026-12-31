import {
  audibleLanes,
  audibleTracks,
  clipTrackNotes,
  sourceNotes,
  type Clip,
  type Lane,
  type PerformanceNote,
} from './production.ts'
import type { Project, TrackId } from './types.ts'
export function instrumentPart(l: Lane): TrackId {
  if (l.from) return l.from
  if (['drums', 'rustykit', 'membrane', 'drumRoom'].includes(l.source)) return 'drums'
  if (['bass', 'doubleBass', 'electricBass', 'pickedbass'].includes(l.source)) return 'bass'
  if (['strings', 'pad', 'choir'].includes(l.source)) return 'pad'
  return 'lead'
}
export function canAssign(l: Lane) {
  return (
    !['mix', 'lead', 'pad', 'group', 'sample'].includes(l.source) &&
    ['lead', 'pad'].includes(instrumentPart(l))
  )
}
type Gate = { from: number; to: number; keys?: number[]; part?: string }
// Only spans with two closed endpoints (or a constant closed edge) are silent.
// A single zero point on a fade must not hide the following attack.
export function noteGates(l: Lane, byId: Map<string, Lane>) {
  const gates: Gate[] = []
  for (let a: Lane | undefined = l; a; a = a.parent ? byId.get(a.parent) : undefined) {
    for (const m of a.moves ?? []) {
      if (m.kind !== 'mute' || (a.source === 'group' && m.keys?.length)) continue
      // Only a mix clip extracts a named part. Instrument and group moves
      // affect the whole strip, even after its musical role changes.
      gates.push({ from: m.from, to: m.to, keys: m.keys, part: a.source === 'mix' ? m.part : undefined })
    }
    for (const points of [a.automation, a.vca ? byId.get(a.vca)?.automation : undefined]) {
      if (!points?.length) continue
      if (!points[0].value && points[0].step > 0) gates.push({ from: 0, to: points[0].step })
      for (const [i, x] of points.entries()) {
        const next = points[i + 1]
        if (!x.value && !next?.value) gates.push({ from: x.step, to: next?.step ?? Infinity })
      }
    }
  }
  return gates.sort((x, y) => x.from - y.from)
}

export function soundingNote(
  c: Clip,
  n: PerformanceNote,
  part: TrackId,
  gates: Gate[],
  emit?: (at: number, length: number, continuation: boolean) => void,
  muted?: () => void,
) {
  if (!c.gain || c.samples.length || !n.velocity) return false
  const lo = Math.max(0, (n.step - c.offset) * c.stretch)
  const hi = Math.min(c.length, (n.step + n.length - c.offset) * c.stretch)
  if (hi <= lo) return false
  const start = c.at + (c.reverse ? c.length - hi : lo)
  const end = start + hi - lo
  let cursor = start,
    heard = false
  for (const g of gates) {
    if (g.from >= end || cursor >= end) break
    if (g.to <= cursor || (g.part && g.part !== part) || (g.keys?.length && !g.keys.includes(n.pitch)))
      continue
    if (g.from > cursor) {
      heard = true
      if (!emit) return true
      emit(cursor, g.from - cursor, cursor > start)
    }
    muted?.()
    cursor = g.to
  }
  if (cursor < end) emit?.(cursor, end - cursor, cursor > start)
  return heard || cursor < end
}

// Use an upper line only when its sustained monophony and pitch movement
// distinguish it from a busier lower part. A high chord pad is not a solo.
export function melodyChoice(lanes: Lane[], p?: Project) {
  const lookup = new Map(lanes.map((l) => [l.id, l]))
  const live = p ? audibleTracks(p) : []
  const gates = new Map<Lane, Gate[]>()
  const audible = audibleLanes(lanes).filter((l) => {
    if (l.frozen) return false
    const blocked = noteGates(l, lookup)
    gates.set(l, blocked)
    const role =
      l.musicalRole === 'melody' ? 'lead' : l.musicalRole === 'accompaniment' ? 'pad' : instrumentPart(l)
    return l.clips.some((c) => {
      if (!c.gain || c.samples.length) return false
      if (l.source === 'mix' && p) {
        return live.some(
          (t) => t.id === 'lead' && clipTrackNotes(t, c).some((n) => soundingNote(c, n, t.id, blocked)),
        )
      }
      const t = p?.tracks.find((t) => t.id === l.source)
      if (t) return t.volume > 0 && clipTrackNotes(t, c).some((n) => soundingNote(c, n, t.id, blocked))
      if (!p && !c.localNotes && !c.notes.length && (l.from || ['lead', 'mix', 'pad'].includes(l.source)))
        return true
      return (p ? sourceNotes(p, l, c) : c.notes).some((n) => soundingNote(c, n, role, blocked))
    })
  })
  const active = audible.filter(canAssign)
  const manual = active.filter((l) => l.musicalRole === 'melody')
  if (manual.length) return { basis: 'manual', ids: manual.map((l) => l.id) }
  if (
    active.length < 2 ||
    audible.some((l) => l.from === 'lead' || l.source === 'lead' || l.source === 'mix')
  )
    return
  const lines = active
    .filter((l) => !l.musicalRole && !l.from)
    .flatMap((l) => {
      const pitches = new Set<number>()
      let count = 0,
        total = 0,
        onsets = 0,
        end = 0,
        overlap = 0
      for (const c of l.clips) {
        if (c.samples.length || !c.gain) continue
        const attacks = new Set<number>()
        end = 0
        for (const n of c.notes.toSorted((a, b) => a.step - b.step)) {
          if (n.step < c.offset || !soundingNote(c, n, instrumentPart(l), gates.get(l)!)) continue
          if (n.step < end - 0.15) overlap++
          end = Math.max(end, n.step + n.length)
          pitches.add(n.pitch)
          count++
          total += n.pitch
          attacks.add(n.step)
          if (count >= 512) break
        }
        onsets += attacks.size
        if (count >= 512) break
      }
      return count >= 12
        ? [{ id: l.id, mean: total / count, onsets, count, overlap, unique: pitches.size }]
        : []
    })
  const best = lines
    .filter((x) => x.mean >= 64 && x.unique >= 5 && x.onsets >= x.count * 0.94 && x.overlap < x.count * 0.35)
    .sort((a, b) => b.mean - a.mean)[0]
  if (best && lines.some((x) => x.mean <= best.mean - 9 && x.onsets >= best.onsets * 1.35)) {
    return {
      basis: 'upper moving line',
      ids: [best.id],
      averagePitch: Math.round(best.mean),
      onsets: best.onsets,
    }
  }
}
export function resolvePart(l: Lane, choice?: ReturnType<typeof melodyChoice>): TrackId {
  if (!canAssign(l)) return instrumentPart(l)
  if (l.musicalRole) return l.musicalRole === 'melody' ? 'lead' : 'pad'
  return choice ? (choice.ids.includes(l.id) ? 'lead' : 'pad') : instrumentPart(l)
}

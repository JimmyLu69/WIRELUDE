import type { Project } from './types.ts'
import { applyEdits } from './core.ts'
import { scoreMap } from './score-map.ts'
import { conductor } from './conductor.ts'
import { develop } from './develop.ts'
import { scoped, type Scope } from './committee.ts'
import { sourceNotes } from './production.ts'

export function jamBar(
  base: Project,
  bar: number,
  role: 'drums' | 'bass' | 'both' | 'lead' | 'pad' | 'all',
  seed: number,
  pitch?: number,
  current = base,
) {
  const clock = conductor(base.production?.timeline ?? { bars: base.patch?.bars ?? 8 }, base.bpm)
  const m = clock.markers[bar]
  if (!m) throw Error('Invalid bar')
  const scope: Scope = {
    from: m.start,
    to: m.end,
    seed,
    parts: role === 'all' ? ['drums', 'bass', 'lead', 'pad'] : role === 'both' ? ['drums', 'bass'] : [role],
    preserveMelody: role !== 'lead' && role !== 'all',
    followPitch: pitch,
  }
  const selection = scoped(base, scope)
  const edits = develop(
    base,
    scoreMap(base),
    selection,
    scope,
    seed % 3 === 0 ? 'pulse' : seed % 3 === 1 ? 'create_variations' : 'humanize_performance',
  )
  if (!edits.length) throw Error('No playable notes in the next bar')
  // Rebase only this passage onto the live take. Undo/stop never touches a session.
  const v = applyEdits(base, edits)
  if (current === base) return v
  const out = structuredClone(current)
  const splice = <T extends { step: number }>(before: T[], next: T[], origin = 0, stretch = 1) => {
    const inside = (n: T) => origin + stretch * n.step >= m.start && origin + stretch * n.step < m.end
    return [...before.filter((n) => !inside(n)), ...next.filter(inside)].sort((a, b) => a.step - b.step)
  }
  if (!out.production?.timeline) {
    for (const [i, t] of v.tracks.entries())
      if (scope.parts!.includes(t.id) && !t.locked) out.tracks[i].notes = splice(out.tracks[i].notes, t.notes)
  } else {
    for (const [i, l] of v.production!.timeline!.lanes.entries()) {
      if (!selection.lanes.some((v) => v.id === l.id)) continue
      const lane = out.production.timeline.lanes[i]
      for (const [j, c] of l.clips.entries()) {
        if (c.at >= m.end || c.at + c.length <= m.start || c.reverse) continue
        const dest = lane.clips[j],
          origin = c.at - c.offset * c.stretch
        for (const t of base.tracks)
          if (c.patternNotes?.[t.id] && scope.parts!.includes(t.id)) {
            dest.patternNotes ??= {}
            dest.patternNotes[t.id] = splice(
              dest.patternNotes[t.id] ?? t.notes,
              c.patternNotes[t.id]!,
              origin,
              c.stretch,
            )
          }
        if (
          c.localNotes &&
          JSON.stringify(c.notes) !== JSON.stringify(base.production!.timeline!.lanes[i].clips[j].notes)
        ) {
          dest.notes = splice(sourceNotes(out, lane, dest), c.notes, origin, c.stretch)
          dest.localNotes = true
        }
      }
    }
  }
  return applyEdits(
    current,
    out.production?.timeline
      ? [{ op: 'production', value: out.production }]
      : out.tracks.flatMap((t, i) =>
          JSON.stringify(t.notes) === JSON.stringify(current.tracks[i].notes)
            ? []
            : [{ op: 'replace' as const, track: t.id, notes: t.notes, from: 0, to: 128 }],
        ),
  )
}

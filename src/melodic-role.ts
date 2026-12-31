import { audibleLanes, type Lane } from './production.ts'
import type { TrackId } from './types.ts'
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
// Use an upper line only when its sustained monophony and pitch movement
// distinguish it from a busier lower part. A high chord pad is not a solo.
export function melodyChoice(lanes: Lane[]) {
  const audible = audibleLanes(lanes).filter(
    (l) =>
      !l.frozen &&
      l.clips.some(
        (c) =>
          c.gain > 0 &&
          !c.samples.length &&
          (c.notes.some(
            (n) => n.step < c.offset + c.length / c.stretch && n.step + n.length > c.offset && n.velocity > 0,
          ) ||
            (!c.localNotes && !c.notes.length && (!!l.from || ['lead', 'mix', 'pad'].includes(l.source)))),
      ),
  )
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
          if (n.step < c.offset || n.step >= c.offset + c.length / c.stretch) continue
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

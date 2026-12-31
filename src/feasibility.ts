import type { Project } from './types.ts'
import { audibleLanes, sourceNotes } from './production.ts'
import { fingering } from './players.ts'
import { conductor } from './conductor.ts'
// Indicative writing ranges, not the hard limits of a sample bank.
const registers: Record<string, [number, number]> = {
  piano: [21, 108],
  feltkeys: [21, 108],
  guitar: [40, 88],
  archtop: [40, 88],
  electricBass: [28, 67],
  pickedbass: [28, 67],
  violin: [55, 103],
  cello: [36, 88],
  trumpet: [54, 86],
  clarinet: [50, 94],
  dizi: [60, 96],
  erhu: [62, 93],
  guqin: [36, 79],
  pipa: [45, 86],
  guzheng: [38, 86],
}
export function playability(p: Project) {
  const timeline = p.production?.timeline
  if (!timeline) return []
  const clock = conductor(timeline, p.bpm)
  return audibleLanes(timeline.lanes).flatMap((l) => {
    const guitar = ['guitar', 'archtop', 'electricBass', 'pickedbass'].includes(l.source)
    const wind = ['pipe', 'winds', 'shakuhachi', 'clarinet', 'trumpet', 'dizi'].includes(l.source)
    const bounds = registers[l.source]
    let range = 0,
      hands = 0,
      breath = 0,
      technique = 0,
      notes = 0
    for (const c of l.clips) {
      if (c.samples.length) continue
      const events = sourceNotes(p, l, c)
        .filter((n) => n.step >= c.offset && n.step < c.offset + c.length / c.stretch)
        .map((n) => ({ ...n, style: n.style ?? l.style }))
        .sort((a, b) => a.step - b.step || a.pitch - b.pitch)
      const frets = guitar
        ? fingering(events, ['electricBass', 'pickedbass'].includes(l.source), l.fretHand)
        : []
      let last = -1,
        start = -1
      for (const [i, n] of events.entries()) {
        notes++
        if (bounds && (n.pitch < bounds[0] || n.pitch > bounds[1])) range++
        if (guitar && (!frets[i] || frets[i]?.collision)) hands++
        if (
          guitar &&
          ['slide', 'hammer', 'pull'].includes(n.style) &&
          (!i || frets[i]?.string !== frets[i - 1]?.string)
        )
          technique++
        if (wind) {
          const at = c.at + (n.step - c.offset) * c.stretch
          const t = clock.at(at),
            end = clock.at(Math.min(at + n.length * c.stretch, c.at + c.length))
          if (t - last > 0.1) start = t
          if (end - start > (l.breathSeconds ?? 6)) {
            breath++
            start = end
          }
          if (last > t + 0.05) technique++
          last = end
        }
      }
    }
    return notes ? [{ id: l.id, source: l.source, notes, range, hands, breath, technique }] : []
  })
}

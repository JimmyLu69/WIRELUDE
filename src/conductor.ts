import { tempoMap } from './songClock.ts'
import type { Production } from './production.ts'
type Meter = 2 | 4 | 8 | 16
type Timeline = NonNullable<Production['timeline']>
// Store all edits in absolute sixteenths. Meter changes move bar lines but never move notes.
export function conductor(song: Pick<Timeline, 'bars' | 'changes'>, tempo: number) {
  const events = song.changes ?? []
  let current = { bar: 0, bpm: tempo, beats: 4, unit: 4 as Meter },
    next = 0,
    span = 0
  const markers: { start: number; end: number; bar: number; bpm: number; beats: number; unit: Meter }[] = []
  const points: [number, number][] = []
  for (let i = 0; i < song.bars; i++) {
    if (events[next]?.bar === i) current = events[next++]
    if (!i || current.bpm !== points.at(-1)?.[1]) points.push([span / 4, current.bpm])
    const end = span + (current.beats * 16) / current.unit
    markers.push({ ...current, bar: i, start: span, end })
    span = end
  }
  const map = tempoMap(points),
    duration = map.at(span / 4)
  const at = (step: number) =>
    Math.floor(step / span) * duration + map.at((step - Math.floor(step / span) * span) / 4)
  const step = (time: number) =>
    Math.floor(time / duration) * span + 4 * map.beat(time - Math.floor(time / duration) * duration)
  function barAt(pos: number) {
    let lo = 0,
      hi = markers.length
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (markers[mid].start > pos) hi = mid
      else lo = mid
    }
    return lo
  }
  return {
    markers,
    span,
    at,
    step,
    barAt,
    duration,
    id: 'timeline',
    selection: 'timeline',
    signature: JSON.stringify([tempo, song.bars, events]),
    bpm: (s: number) => map.bpm(s / 4),
  }
}
export type Conductor = ReturnType<typeof conductor>
export function curveValue(t: number, bend = 0) {
  const a = (1 - bend) / 3,
    b = 1 - (1 + bend) / 3
  return t * (3 * (1 - t) * ((1 - t) * a + t * b) + t * t)
}

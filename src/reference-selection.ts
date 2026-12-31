import { directions, referenceSketch, type SketchLength } from './reference-sketch.ts'
import { collides, motifIndex, type MotifIndex } from './reference-distance.ts'
import type { Style } from './reference-style.ts'
import { mean } from './reference-rhythm.ts'

type Take = ReturnType<typeof referenceSketch>
// Compare the actual timeline, including fractional notes, across clip seams.
// Also check the underlying line after removing low-velocity grace notes.
function leadOf(take: Take) {
  const lane = take.edits
    .find((e) => e.op === 'production')!
    .value!.timeline!.lanes.find((l) => l.musicalRole === 'melody')!
  return lane.clips
    .flatMap((clip, i) =>
      (clip.localNotes || clip.notes.length ? clip.notes : take.phrases[i].lead).map((n) => ({
        pitch: n.pitch,
        at: clip.at + n.step,
        length: n.length,
        velocity: n.velocity,
      })),
    )
    .sort((a, b) => a.at - b.at)
}
export function leadIndex(take: Take) {
  const events = leadOf(take)
  const lines: number[][] = []
  for (const melody of [
    events,
    events.filter(
      (n, i) =>
        n.length >= 1 ||
        !events[i + 1] ||
        events[i + 1].at - n.at >= 1 ||
        events[i + 1].velocity < n.velocity,
    ),
  ]) {
    const line: number[] = []
    for (const n of melody) line.push(n.pitch)
    lines.push(line)
  }
  return motifIndex(lines)
}
export function conflicts(take: Take, guards: MotifIndex[]) {
  if (!guards.length) return false
  const line = leadIndex(take)
  return guards.some((g) => collides(g, line))
}
// Rank writing, never the likeness of an actual tune. Compare aggregate
// motion, range and articulation plus a small penalty for awkward leaps.
function fit(take: Take, style: Style) {
  const events = leadOf(take)
  const p = style.detail?.phrasing
  if (!p) return 0
  if (events.length < 2) return 1
  const intervals = events.slice(1).map((n, i) => n.pitch - events[i].pitch)
  const center = mean(events.map((n) => n.pitch))
  const leaps = mean(intervals.map((d) => +(Math.abs(d) >= 5)))
  const turns = mean(intervals.slice(1).map((d, i) => +(d * intervals[i] < 0)))
  const short = mean(events.map((n) => +(n.length < 2)))
  return (
    Math.abs(center - (48 + 36 * p.center)) / 24 +
    Math.abs(p.leaps - leaps) * 0.68 +
    Math.abs(p.turns - turns) * 0.42 +
    Math.abs(short - p.short) * 0.38 +
    mean(intervals.map((d) => +(Math.abs(d) > 10 || !d))) * 0.52
  )
}
// Each direction can retry independently, so a single collision in a long
// piece does not discard two good takes. Never return a rejected candidate.
export function selectTakes(style: Style, bars: SketchLength, initial: number, guards: MotifIndex[]) {
  const used = new Set<string>()
  const takes: Take[] = []
  for (const direction of directions) {
    let winner: Take | undefined
    let loss = Infinity,
      accepted = 0,
      signature = ''
    for (let i = 0; i < 18; i++) {
      const seed = (initial + Math.imul(0x9e3779b9, i)) >>> 0
      const take = referenceSketch(style, seed, direction, bars)
      if (conflicts(take, guards)) continue
      const line = leadOf(take)
      const key = line.map((n) => n.pitch - line[0].pitch).join(',')
      if (line.length >= 6 && used.has(key)) continue
      const error = fit(take, style)
      if (error < loss) {
        winner = take
        loss = error
        signature = key
      }
      if (++accepted >= (style.detail?.phrasing ? 3 : 1)) break
    }
    if (!winner) return []
    used.add(signature)
    takes.push(winner)
  }
  return takes
}

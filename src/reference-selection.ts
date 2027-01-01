import { directions, referenceSketch, type SketchLength, type Direction } from './reference-sketch.ts'
import { collides, motifIndex, nearLine, overlapping, type MotifIndex } from './reference-distance.ts'
import { bound, type Style } from './reference-style.ts'
import { shortGap } from './reference-phrasing.ts'
import { mean } from './reference-rhythm.ts'
import { barEnergy } from './reference-arrange.ts'
import { conductor } from './conductor.ts'
import type { Lane } from './production.ts'

type Take = ReturnType<typeof referenceSketch>
const timeline = (take: Take) => take.edits.find((e) => e.op === 'production')!.value!.timeline!
function eventsOf(take: Take, lane: Lane) {
  const song = timeline(take)
  const clock = song.bars ? conductor(song, take.bpm || 120) : undefined
  return lane.clips
    .flatMap((clip, i) =>
      (clip.localNotes || clip.notes.length ? clip.notes : take.phrases[i][lane.from ?? 'lead']).map((n) => {
        const at = clip.at + n.step
        return { ...n, at, seconds: clock?.at(at), bar: clock?.barAt(at) ?? Math.floor(at / 16) }
      }),
    )
    .sort((a, b) => a.at - b.at)
}
const leadOf = (take: Take) =>
  eventsOf(
    take,
    timeline(take).lanes.find((l) => l.musicalRole === 'melody')!,
  )
type Events = ReturnType<typeof eventsOf>
function lines(events: Events) {
  const plain = events.filter(
    (n, i) =>
      !(
        events[i + 1] &&
        ((n.length < 1 && n.velocity < events[i + 1].velocity && events[i + 1].at - n.at <= 1) ||
          (n.velocity <= 0.42 && n.length < 0.65 && i > 0 && Math.abs(n.pitch - events[i - 1].pitch) <= 2))
      ),
  )
  return plain.length === events.length ? [events] : [events, plain]
}
export function leadIndex(take: Take) {
  return motifIndex(lines(leadOf(take)).map((q) => q.map((n) => n.pitch)))
}
export function screen(take: Take, guards: MotifIndex[]) {
  const hits = new Set<number>()
  let compared = 0,
    shared = 0
  if (guards.length)
    for (const lane of timeline(take).lanes) {
      if (lane.musicalRole !== 'melody' && lane.name !== 'Response' && lane.name !== 'Pulse') continue
      for (const line of lines(eventsOf(take, lane))) {
        if (line.length < 5) continue
        const pitches = line.map((n) => n.pitch)
        const index = motifIndex([pitches])
        const exact = guards.some((g) => collides(g, index))
        let located = false
        for (let i = 0; i + 5 <= line.length; i++) {
          const hook = pitches.slice(i, i + 5)
          const short = motifIndex([hook])
          let hit = false
          for (const k of short.hooks) {
            compared++
            if (guards.some((g) => g.hooks.has(k))) shared++
            if (guards.some((g) => g.repeated.has(k) || (index.repeated.has(k) && g.hooks.has(k)))) hit = true
          }
          if (!hit) {
            const sample = line.slice(i, i + 8)
            // A rest can mark a new short statement. An internal hole
            // warrants a seven-onset check even inside a longer phrase.
            const boundary = i === 0 || line[i].at - line[i - 1].at >= 6
            const gaps = sample.slice(1).map((n, j) => n.at - sample[j].at)
            const hole =
              sample.length === 8 &&
              gaps.some((v, j) => j > 0 && j < 5 && v >= 1.7 * Math.max(gaps[j - 1], gaps[j + 1]))
            const local = pitches.slice(i, i + 8)
            const part = exact ? motifIndex([local]) : undefined
            if (
              guards.some(
                (g) =>
                  (part && collides(g, part)) ||
                  (g.grid &&
                    (((local.length === 8 || boundary) && overlapping(g.grid, sample)) ||
                      (hole && overlapping(g.grid, sample.slice(0, 7))))) ||
                  nearLine(g, local) ||
                  (local.length === 8 && nearLine(g, local.slice(0, 7))) ||
                  (i + 9 <= line.length && nearLine(g, pitches.slice(i, i + 9))),
              )
            )
              hit = true
          }
          if (hit) {
            located = true
            hits.add(line[i + 3].bar)
          }
        }
        // Run-length compression can move an exact match beyond eight onsets.
        if (exact && !located) for (const n of line) hits.add(n.bar)
      }
    }
  return {
    hits,
    compared,
    shared,
    independence: hits.size
      ? 0
      : !compared || !guards.some((g) => g.hooks.size)
        ? null
        : Math.round(100 * (1 - shared / compared)),
  }
}
export function conflicts(take: Take, guards: MotifIndex[]) {
  return screen(take, guards).hits.size > 0
}
export function motion(events: Events) {
  const changes = events.filter((n, i) => i === 0 || n.pitch !== events[i - 1].pitch)
  const gaps = changes.slice(1).flatMap((n, i) => {
    const gap = n.seconds! - changes[i].seconds!
    return gap > 0 && gap < 1.35 ? [{ gap, d: n.pitch - changes[i].pitch }] : []
  })
  const intervals = gaps.filter((g) => Math.abs(g.d) <= 12)
  return {
    short: mean(gaps.map((g) => +shortGap(g.gap))),
    leaps: mean(intervals.map((g) => +(Math.abs(g.d) >= 5))),
    turns: mean(intervals.slice(1).map((g, i) => +(g.d * intervals[i].d < 0))),
    center: bound((mean(events.map((n) => n.pitch)) - 48) / 36),
  }
}
// Inspect the performed timeline, including fractional starts and local clips.
// Style distance and musicality never reward matching ordered source pitches.
export function writing(take: Take, style: Style) {
  const melody = leadOf(take),
    observed = motion(melody),
    p = style.detail?.phrasing
  const phrase = p
    ? mean((['center', 'short', 'leaps', 'turns'] as const).map((k) => Math.abs(observed[k] - p[k])))
    : 0
  const bars = Array.from({ length: take.bars }, () => ({
    power: 0,
    drums: 0,
    bass: 0,
    lead: 0,
    pad: 0,
    extra: 0,
  }))
  const kicks: number[] = [],
    bass: number[] = [],
    chords: Events = []
  for (const [i, l] of timeline(take).lanes.entries())
    for (const n of eventsOf(take, l)) {
      const bar = bars[n.bar]
      if (!bar) continue
      bar.power += n.velocity ** 2
      bar[i < 4 && l.from ? l.from : 'extra']++
      if (l.from === 'drums' && n.pitch === 36) kicks.push(n.at)
      if (l.from === 'bass') bass.push(n.at)
      if (l.from === 'pad' && i < 4) chords.push(n)
    }
  const max = Math.max(0.001, ...bars.map((b) => b.power)),
    high = Math.max(...style.energy, 0.001)
  const form = mean(
    bars.map((b, i) => {
      const j = Math.floor((i * 8) / bars.length),
        s = style.detail?.sections?.findLast((x) => x.start <= (i + 0.5) / bars.length)
      const f = s ?? style.detail?.form[j]
      const energy = Math.abs(Math.sqrt(b.power / max) - barEnergy(style, i, bars.length, s) / high)
      const layers = f
        ? mean([
            +(f.drums > 0.12 !== b.drums > 0),
            +(f.melody > 0.16 !== b.lead > 0),
            +(f.chords > 0.26 !== b.pad > 0),
            +(f.bass > 0.015 !== b.bass > 0),
          ])
        : 0
      return 0.62 * energy + 0.38 * layers
    }),
  )
  const together = mean(bass.map((t) => +kicks.some((k) => Math.abs(k - t) < 0.42)))
  const groove = kicks.length && bass.length ? Math.abs(together - (0.68 - 0.38 * style.syncopation)) : 0
  const layers = Math.abs(mean(bars.map((b) => +(b.extra > 0))) - (style.detail?.palette.sustain ?? 0.5))
  const awkward = mean(
    melody
      .slice(1)
      .map((n, i) => (Math.abs(n.pitch - melody[i].pitch) > 10 ? 1 : n.pitch === melody[i].pitch ? 0.45 : 0)),
  )
  const dissonance = mean(
    melody
      .filter((n) => n.length > 1.5)
      .map(
        (n) =>
          +chords.some(
            (c) => c.at <= n.at && c.at + c.length > n.at && [1, 11].includes((120 + n.pitch - c.pitch) % 12),
          ),
      ),
  )
  const parallel = mean(
    melody
      .slice(1)
      .map((n, i) => +(melody[i].at + melody[i].length > n.at + 0.15 && melody[i].velocity > 0.5)),
  )
  const musicality =
    melody.length >= 2
      ? Math.round(100 * (1 - bound(0.52 * awkward + 0.3 * dissonance + 0.18 * parallel)))
      : null
  return { phrase, form, groove, layers, musicality, short: observed.short }
}
export function shortlist(
  style: Style,
  bars: SketchLength,
  initial: number,
  guards: MotifIndex[],
  direction: Direction,
  used = new Set<string>(),
) {
  const ranked: { take: Take; loss: number; signature: string }[] = []
  const cost = (take: Take) => {
    const w = writing(take, style)
    return (
      w.phrase * 0.32 +
      w.form * 0.32 +
      w.groove * 0.12 +
      w.layers * 0.08 +
      (100 - (w.musicality ?? 50)) * 0.0016
    )
  }
  // Rank inexpensive score candidates before checking the spectrogram.
  // Limit the render shortlist to three even for dense arrangements.
  const batch = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => {
      const seed = (initial + Math.imul(0x9e3779b9, start + i)) >>> 0
      const take = referenceSketch(style, seed, direction, bars)
      return { take, loss: cost(take) }
    }).sort((a, b) => a.loss - b.loss)
  function* pool() {
    yield* batch(0, 8)
    // A long arrangement has more ways to collide. Once it has a
    // safe winner avoid another batch. Reserve one bounded retry for
    // exhausted audio searches, checking every replacement as usual.
    if (bars === 32 && ranked.length) return
    yield* batch(8, 10)
    if (!ranked.length && bars >= 16 && guards.some((g) => g.grid)) yield* batch(18, 14)
  }
  for (const original of pool()) {
    let take = original.take
    let check = screen(take, guards)
    for (let pass = 0; check.hits.size && style.detail && pass < 3; pass++) {
      // If a phrase still overlaps the seam of a rewritten bar, vary
      // its other half before discarding an otherwise usable score.
      const mask =
        Array.from(check.hits).reduce((v, b) => {
          const bit = 1 << b
          if (!(take.repairs & bit)) return v | bit
          const after = b < bars - 1 ? 1 << (b + 1) : 0
          const before = b ? 1 << (b - 1) : 0
          return v | (after && !(take.repairs & after) ? after : before)
        }, take.repairs) >>> 0
      if (
        mask === take.repairs ||
        check.hits.size > bars / 4 ||
        (bars > 8 && mask.toString(2).split('1').length - 1 > bars / 2)
      )
        break
      take = referenceSketch(style, take.seed, direction, bars, mask)
      check = screen(take, guards)
    }
    if (check.hits.size) continue
    const line = leadOf(take)
    const signature = line.map((n) => n.pitch - line[0].pitch).join(',')
    if (line.length >= 6 && used.has(signature)) continue
    const loss =
      (take === original.take ? original.loss : cost(take)) + (100 - (check.independence ?? 100)) * 0.004
    ranked.push({ take, signature, loss })
    if (ranked.length >= 3 || (bars === 32 && guards.length > 1 && ranked.length >= 2)) break
  }
  return ranked.sort((a, b) => a.loss - b.loss)
}
export function selectTakes(
  style: Style,
  bars: SketchLength,
  initial: number,
  guards: MotifIndex[],
  partial = false,
) {
  const used = new Set<string>(),
    takes: Take[] = []
  for (const direction of directions) {
    const winner = shortlist(style, bars, initial, guards, direction, used)[0]
    if (!winner) {
      if (partial) continue
      return []
    }
    used.add(winner.signature)
    takes.push(winner.take)
  }
  return takes
}

import { directions, referenceSketch, type SketchLength, type Direction } from './reference-sketch.ts'
import { collides, motifIndex, nearLine, overlapping, type MotifIndex } from './reference-distance.ts'
import { bound, type Style } from './reference-style.ts'
import { shortGap } from './reference-phrasing.ts'
import { mean } from './reference-rhythm.ts'
import { barEnergy, unmetered } from './reference-arrange.ts'
import { conductor } from './conductor.ts'
import type { Lane } from './production.ts'

type Take = ReturnType<typeof referenceSketch> & {
  screened?: ReturnType<typeof screen>
  signature?: string
  alternatives?: { seed: number; repairs: number; repairBacking?: boolean }[]
}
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
  timeline(take)
    .lanes.filter((l) => l.musicalRole === 'melody')
    .flatMap((l) => eventsOf(take, l))
    .sort((a, b) => a.at - b.at)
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
// Keep simultaneous attacks in separate voices. Scanning a chord as if it
// were a fast scale creates false matches. Ignore drums and static pedals.
function voicedLines(events: Events, foreground: boolean, fragments = false) {
  const groups: Events[] = []
  // Keep ornaments separate on the tight pass. A second pass below
  // considers staggered attacks and repeated accompaniment independently.
  for (const e of events) {
    const chord = groups.at(-1)
    // A short roll is one attack. Bound by musical time and clock time.
    if (
      !chord ||
      e.at - chord[0].at > 0.12 ||
      (e.seconds != null && chord[0].seconds != null && e.seconds - chord[0].seconds > 0.015)
    )
      groups.push([e])
    else chord.push(e)
  }
  const poly = groups.some((g) => g.length > 1)
  const extraLines: Events[] = []
  // Keep both the literal line and the two onset orders for consistent
  // rolls. A lone short interval does not turn an arpeggio into a chord.
  const rolled: Events[] = []
  for (const e of events) {
    const prev = rolled.at(-1)
    if (
      !prev ||
      e.at - prev[0].at > 0.8 ||
      (e.seconds != null && prev[0].seconds != null && e.seconds - prev[0].seconds > 0.105)
    )
      rolled.push([e])
    else prev.push(e)
  }
  const paired = rolled.length >= 3 && rolled.filter((g) => g.length === 2).length >= 0.78 * rolled.length
  if (paired && !poly) for (const j of [0, 1]) extraLines.push(rolled.flatMap((g) => (g[j] ? [g[j]] : [])))
  const pitches = new Map<number, number>()
  for (const n of events) pitches.set(n.pitch, (pitches.get(n.pitch) ?? 0) + 1)
  const pedals = [...pitches]
    .filter(([, n]) => n >= 3 && n >= events.length * 0.31)
    .sort((a, b) => b[1] - a[1])
  const clusters = events.filter(
    (n, i) =>
      i &&
      (n.seconds == null || events[i - 1].seconds == null
        ? n.at - events[i - 1].at < 1.1
        : n.seconds - events[i - 1].seconds! < 0.12),
  )
  if (pedals.length && (poly || paired || clusters.length >= events.length * 0.25)) {
    const pedal = pedals[0][0]
    const melody = events.filter((e) => e.pitch !== pedal)
    if (melody.length >= 3 && new Set(melody.map((n) => n.pitch)).size >= 3) extraLines.push(melody)
  }
  if (!poly && (foreground || fragments) && !extraLines.length) return [events]
  const voices: Events[] = []
  // Preserve onset/part order alongside register order when two independent
  // lines cross. Stable insertion order is a hint, never a track-name rule.
  const extras: Events[] = extraLines
  if (poly && groups.filter((g) => g.length > 1).length === 1 && groups.length >= 6) extras.push(events)
  if (poly && groups.length >= 3 && groups.every((g) => g.length === 2)) {
    for (const j of [0, 1]) extras.push(groups.map((g) => g[j]))
  }
  const count = new Map<number, number>()
  for (const g of groups) {
    g.sort((a, b) => b.pitch - a.pitch)
    for (const [j, n] of g.entries()) (voices[j] ??= []).push(n)
    if (g.length > 1) for (const p of new Set(g.map((n) => n.pitch))) count.set(p, (count.get(p) ?? 0) + 1)
  }
  // Follow a moving voice through a pedal or a repeated two-note figure.
  // Unison events can belong to both the pedal and the moving voice.
  if (poly && groups.length >= 5) {
    const pedal = [...count]
      .filter(([, n]) => n >= groups.length * 0.42)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
    const recurring = new Set(pedal.map(([p]) => p))
    const trace: Events = []
    const continuous: Events[] = []
    for (const g of groups) {
      const moving = g.filter((n) => !recurring.has(n.pitch))
      const options = moving.length ? moving : g
      const prior = trace.at(-1)
      const cost = (e: Events[number], last?: Events[number]) =>
        last
          ? Math.abs(e.pitch - last.pitch) +
            2 * Math.abs(e.velocity - last.velocity) +
            Math.min(3, Math.abs(e.length - last.length))
          : -e.velocity
      trace.push(options.reduce((a, b) => (cost(a, prior) <= cost(b, prior) ? a : b)))
      const free = new Set(g)
      for (const v of continuous) {
        if (!free.size) break
        const prev = v.at(-1)
        const note = [...free].reduce((a, b) => (cost(a, prev) <= cost(b, prev) ? a : b))
        free.delete(note)
        v.push(note)
      }
      for (const n of free) continuous.push([n])
    }
    if (recurring.size) voices.push(trace)
    voices.push(...continuous)
  }
  if (!poly && (foreground || fragments)) voices.unshift(events)
  voices.push(...extras)
  const seen = new Set<string>()
  return voices
    .filter((v) => {
      const id = v.map((n) => n.at + '/' + n.pitch).join(',')
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    .map((v) => {
      if (fragments || (foreground && !poly) || extras.includes(v)) return v
      // Collapse a literal accompaniment ostinato to its first statement.
      // A tune carried by the bass still has to pass the same checks.
      const result: Events = []
      for (let i = 0; i < v.length;) {
        let skip = 0
        for (const span of [2, 3, 4]) {
          if (i < span || i + span > v.length) continue
          if (
            v
              .slice(i, i + span)
              .every(
                (e, j) =>
                  e.pitch === v[i + j - span].pitch &&
                  Math.abs(e.at - v[i + j - span].at - (v[i].at - v[i - span].at)) < 0.1,
              )
          ) {
            skip = span
            break
          }
        }
        if (!skip) result.push(v[i])
        i += skip || 1
      }
      return result
    })
    .filter((v) =>
      fragments
        ? v.length >= 2 && new Set(v.map((n) => n.pitch)).size >= 2
        : v.length >= 5 && new Set(v.map((n) => n.pitch)).size >= 3,
    )
}
// Coherent hand-offs can be shorter than a standalone motif. Only join
// non-competing attacks; never flatten simultaneous backing into an arpeggio.
function candidates(take: Take) {
  const parts = timeline(take)
    .lanes.filter((l) => l.from !== 'drums')
    .map((lane) => ({
      events: eventsOf(take, lane),
      foreground: lane.musicalRole === 'melody',
    }))
    .filter((p) => p.events.length)
  const result = parts.flatMap(({ events, foreground }) => {
    const paths = voicedLines(events, foreground)
    return paths.map((voice) => ({ voice, foreground, ambiguous: paths.length > 2 }))
  })
  const leads = parts.filter((p) => p.foreground)
  if (leads.length > 1) {
    const melody = leads.flatMap((p) => p.events).sort((a, b) => a.at - b.at)
    if (melody.every((n, i) => !i || n.at > melody[i - 1].at))
      result.push({ voice: melody, foreground: true, ambiguous: false })
  }
  let incomplete = false
  const fragments = parts.filter((p) => p.events.length < 5)
  if (fragments.length > 2) {
    const relay = fragments.flatMap((p) => p.events).sort((a, b) => a.at - b.at)
    if (
      relay.length >= 5 &&
      relay.every((n, i) => !i || (n.at - relay[i - 1].at >= 0.25 && n.at - relay[i - 1].at <= 24))
    )
      result.push({ voice: relay, foreground: true, ambiguous: false })
  }
  // Consider neighboring phrase fragments, even if the lane continues
  // much later. Collapse concurrent accompaniment before testing a relay.
  const strands = parts.map(({ events, foreground }) => voicedLines(events, foreground, true).slice(0, 4))
  const handed = new Set<number>()
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      for (const a of strands[i])
        for (const b of strands[j]) {
          const isolated = parts[i].events.length < 5 || parts[j].events.length < 5
          const combined = [...a, ...b].sort((x, y) => x.at - y.at)
          if (combined.length < 5) continue
          const hand: Events = []
          const left = new Set(a)
          let swaps = 0
          function flush() {
            // A bass pulse and an upper arpeggio often interlock on purpose.
            // A handoff follows a plausible register even when the timbre changes.
            const jumps = hand
              .slice(1)
              .flatMap((n, k) =>
                left.has(n) !== left.has(hand[k]) ? [Math.abs(n.pitch - hand[k].pitch)] : [],
              )
            const leftSize = hand.filter((n) => left.has(n)).length
            const short = isolated || Math.max(leftSize, hand.length - leftSize) < 5
            const coherent =
              swaps === 1 && short
                ? jumps[0] <= 19
                : jumps.filter((d) => d > 12).length <= jumps.length * 0.32 && mean(jumps) <= 10
            if (
              hand.length >= 5 &&
              swaps &&
              coherent &&
              (isolated || (leftSize >= 2 && hand.length - leftSize >= 2 && hand.length >= 7)) &&
              (short || swaps <= 2 || swaps >= hand.length * 0.7)
            ) {
              result.push({ voice: hand.slice(), foreground: true, ambiguous: !isolated })
              if (hand.filter((n) => left.has(n)).length === a.length) handed.add(i)
              if (hand.filter((n) => !left.has(n)).length === b.length) handed.add(j)
            }
            hand.length = 0
            swaps = 0
          }
          for (let k = 0; k < combined.length; k++) {
            const n = combined[k],
              prev = hand.at(-1)
            if (
              (combined[k - 1] && n.at - combined[k - 1].at < 0.25) ||
              (combined[k + 1] && combined[k + 1].at - n.at < 0.25)
            ) {
              flush()
              continue
            }
            if (prev && n.at - prev.at > 24) flush()
            if (hand.length && left.has(n) !== left.has(hand.at(-1)!)) swaps++
            hand.push(n)
          }
          flush()
        }
    }
  }
  for (const [i, p] of parts.entries())
    if (p.events.length < 5 && new Set(p.events.map((n) => n.pitch)).size >= 2 && !handed.has(i))
      incomplete = true
  const pitched = parts.flatMap((p) =>
    new Set(p.events.map((n) => n.pitch)).size >= 3 || p.foreground ? p.events : [],
  )
  const tested = new Set(result.flatMap((p) => (p.voice.length >= 5 ? p.voice : [])))
  const checked = pitched.filter((n) => tested.has(n)).length
  const coverage = pitched.length ? Math.round((100 * checked) / pitched.length) : 0
  return { result, incomplete, coverage }
}
export function screen(take: Take, guards: MotifIndex[]) {
  return checkVoices(take, guards)
}
function checkVoices(take: Take, guards: MotifIndex[], cache?: Map<string, boolean>) {
  const hits = new Set<number>()
  const observations = new Set<string>()
  let compared = 0,
    shared = 0
  const { result, incomplete, coverage } = guards.length
    ? candidates(take)
    : { result: [], incomplete: true, coverage: 0 }
  for (const { voice, foreground, ambiguous } of result) {
    for (const [variant, line] of lines(voice).entries()) {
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
          // Multiple voice hypotheses must not dilute a shared hook
          // by counting the same five attacks over and over.
          const token =
            k +
            '/' +
            line
              .slice(i, i + 5)
              .map((n) => n.at + '/' + n.pitch)
              .join(',')
          if (!observations.has(token)) {
            observations.add(token)
            compared++
            if (guards.some((g) => g.hooks.has(k))) shared++
          }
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
          const shortSample =
            !variant &&
            (!ambiguous || line.length <= 6) &&
            (local.length !== 5 || !boundary) &&
            (short.hooks.size || foreground || gaps.slice(0, 4).some((x) => x < 1))
              ? sample.slice(0, 5)
              : null
          const cut = hole ? sample.slice(0, 7) : null
          // Keep the cache local to a single search. Independent of key,
          // but specific to the actual timing, boundary and comparison set.
          const key =
            cache &&
            [
              !!variant,
              boundary,
              ambiguous && line.length > 6,
              !!shortSample,
              ...sample.map(
                (n) =>
                  n.pitch -
                  sample[0].pitch +
                  '/' +
                  (n.at - sample[0].at) +
                  '/' +
                  (n.seconds! - sample[0].seconds!),
              ),
            ].join(',')
          const spectral = () => {
            const cached = key ? cache?.get(key) : undefined
            if (cached != null) return cached
            const match = guards.some(
              (g) =>
                g.grid &&
                (((local.length === 8 || (boundary && (!ambiguous || line.length <= 6))) &&
                  (!variant || local.length > 6) &&
                  overlapping(g.grid, sample, !!variant)) ||
                  (shortSample && overlapping(g.grid, shortSample, true)) ||
                  (cut && overlapping(g.grid, cut))),
            )
            if (key && cache && cache.size < 24000) cache.set(key, match)
            return match
          }
          const tag =
            cache &&
            'phrase/' +
              pitches
                .slice(i, i + 9)
                .map((n) => n - pitches[i])
                .join(',')
          let symbolic = tag ? cache!.get(tag) : undefined
          if (symbolic === undefined) {
            symbolic = guards.some(
              (g) =>
                nearLine(g, local) ||
                (local.length === 8 && nearLine(g, local.slice(0, 7))) ||
                (i + 9 <= line.length && nearLine(g, pitches.slice(i, i + 9))),
            )
            if (tag && cache && cache.size < 24000) cache.set(tag, symbolic)
          }
          if ((part && guards.some((g) => collides(g, part))) || symbolic || spectral()) hit = true
        }
        if (hit) {
          located = true
          hits.add(line[i + 3].bar)
        }
      }
      // Recover the original bar of a match across held or doubled
      // pitches, retaining the conservative fallback for unknown spans.
      if (exact) {
        const distinct = line.filter((e, i) => !i || e.pitch !== line[i - 1].pitch)
        if (distinct.length < line.length)
          for (let j = 0; j + 5 <= distinct.length; j++) {
            const local = motifIndex([distinct.slice(j, j + 8).map((n) => n.pitch)])
            if (
              guards.some(
                (g) =>
                  collides(g, local) || [...local.hooks].some((k) => index.repeated.has(k) && g.hooks.has(k)),
              )
            ) {
              hits.add(distinct[j + 3].bar)
              located = true
            }
          }
        if (!located) for (const n of line) hits.add(n.bar)
      }
    }
  }
  return {
    hits,
    compared,
    shared,
    coverage,
    independence: hits.size
      ? 0
      : incomplete || coverage < 80 || !compared || !guards.every((g) => g.hooks.size)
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
// Relative timing preserves the shape of a cell through modest rubato.
type CellNote = Pick<Events[number], 'at' | 'pitch' | 'bar'> & { length?: number }
// Subtracting the same decimal onsets later in a piece can turn a gap of
// 0.38 into 0.38000000000000256. Allow for floating-point error in steps,
// without quantizing the performed rhythm used to score a match.
const stepEpsilon = 1e-9
function pulseSimilarity(a: CellNote[], b: CellNote[]) {
  const span = (x: CellNote[]) => Math.max(0.25, x.at(-1)!.at - x[0].at)
  const sa = span(a),
    sb = span(b)
  const distance = mean(a.map((n, i) => Math.abs((n.at - a[0].at) / sa - (b[i].at - b[0].at) / sb)))
  const gates = mean(a.map((n, i) => Math.abs((n.length ?? 0) / sa - (b[i].length ?? 0) / sb)))
  return bound(1 - distance * 2.4 - 0.18 * gates - 0.16 * Math.abs(Math.log2(sa / sb)))
}
// A motif can retain its rhythm while moving key or changing one note.
// Align one optional passing note, without permitting arbitrary warping.
function motifFit(a: CellNote[], b: CellNote[]) {
  if (a.length < b.length) [a, b] = [b, a]
  let best = 0
  const extra = a.length !== b.length
  for (let skip = extra ? 0 : -1; skip < (extra ? a.length : 0); skip++) {
    const line = extra ? a.filter((_, j) => j !== skip) : a
    const offset = (i: number) => line[i].pitch - b[i].pitch
    const shift = offset(0) === offset(1) ? offset(0) : offset(2)
    let misses = 0
    for (let j = 0; j < b.length && misses <= 1; j++) if (offset(j) !== shift) misses++
    if (misses > 1) continue
    // A substituted note plus an extra event is plausible for an ornament,
    // but not for an arbitrary inserted beat.
    if (
      extra &&
      misses &&
      (skip <= 0 ||
        skip >= a.length - 1 ||
        (a[skip].length ?? Infinity) > 0.38 + stepEpsilon ||
        Math.min(a[skip + 1].at - a[skip].at, a[skip].at - a[skip - 1].at) > 0.45 + stepEpsilon)
    )
      continue
    const fit = pulseSimilarity(line, b)
    if (fit >= (b.length === 4 && misses ? 0.94 : extra && misses ? 0.86 : 0.8))
      best = Math.max(best, fit * (extra ? (misses ? 0.74 : 0.83) : misses ? 0.76 : 1))
  }
  return best
}
// Count non-overlapping returns on the performance clock. A grace note
// belongs to the attack that follows it. A bar line is not a phrase break.
function recurringRuns(clean: CellNote[]) {
  let best = 0
  // Test a run at each onset, then extend it only if the next cell also
  // fits. Charge the first two occurrences to the free reprise budget.
  for (let size = 4; size <= 12 && size * 3 <= clean.length; size++) {
    let matched = 0
    for (let start = 0; start + size * 3 <= clean.length; start++) {
      const head = clean.slice(start, start + size)
      if (head.at(-1)!.at - head[0].at > 32 + stepEpsilon) continue
      const period = clean[start + size].at - head[0].at
      const fits = (i: number) =>
        Math.abs(clean[i].at - clean[i - size].at - period) <= 0.22 * period + stepEpsilon
          ? motifFit(head, clean.slice(i, i + size))
          : 0
      if (!fits(start + size)) continue
      let cursor = start + 2 * size
      for (; cursor + size <= clean.length; cursor += size) {
        const score = fits(cursor)
        if (!score) break
        matched += score * size
      }
      if (cursor > start + 2 * size) start = cursor - 1
    }
    best = Math.max(best, matched / Math.max(1, clean.length))
  }
  return best
}
export function phraseRepetition(notes: CellNote[], barTicks = 16) {
  if (notes.length < 4) return 0
  // Use the same attack sequence for short cells and long runs. A fast
  // staccato line with equally short notes is not a series of grace notes.
  const clean = notes.filter(
    (n, i) =>
      !(
        (n.length ?? Infinity) <= 0.32 + stepEpsilon &&
        i + 1 < notes.length &&
        (notes[i + 1].length ?? Infinity) > 0.32 + stepEpsilon &&
        notes[i + 1].at - n.at <= 0.38 + stepEpsilon &&
        notes[i + 1].at > n.at
      ),
  )
  const raw = repetitionScore(notes, barTicks)
  return clean.length < notes.length && clean.length >= 6
    ? Math.max(raw, repetitionScore(clean, barTicks))
    : raw
}
function repetitionScore(notes: CellNote[], barTicks: number) {
  // Keep the actual meter, but measure windows from the first attack.
  // A pickup or a shifted clip must not split identical runs differently
  // in either the short-cell counts or the overlapping five-note windows.
  // Allow an early downbeat within an eighth of a step (15.6 ms at 120
  // BPM). Only the grouping is tolerant. Compare the actual onset times.
  const tolerance = 0.125 + stepEpsilon
  let origin = notes[0].at
  let baseBar = 0
  const events: CellNote[] = []
  for (const n of notes) {
    const previous = events.at(-1)
    // After a full bar without attacks the pickup no longer sets the phase.
    // Keep the new passage outside the overlapping window of the last one.
    if (previous && n.at - previous.at > barTicks + tolerance) {
      baseBar = previous.bar + 3
      origin = n.at
    }
    const offset = n.at - origin
    const index = Math.floor((offset + tolerance) / barTicks)
    const bar = baseBar + index
    if (previous && bar > previous.bar && Math.abs(offset - index * barTicks) <= tolerance) {
      // Re-anchor once per downbeat so a small consistent drift cannot
      // accumulate into a spurious change of phrase halfway through a run.
      origin = n.at
      baseBar = bar
    }
    events.push({ ...n, bar })
  }
  // Track short cells across instruments and bar lines. A single return
  // is allowed. Overused onset grids are weaker evidence than pitches.
  const byBar = new Map<number, typeof events>()
  // Isolated phrases should contribute once even when an upbeat splits them
  // across two notated bars. For continuous writing keep the metric grid.
  const spans: CellNote[][] = []
  for (const e of events) {
    if (!spans.length || e.at - spans.at(-1)!.at(-1)!.at > 8 + tolerance) spans.push([])
    spans.at(-1)!.push(e)
  }
  // A pickup or a final cadence is not evidence against all earlier phrases.
  const phrase = (xs: CellNote[]) => xs.length >= 2 && xs.length <= 13
  const runs = spans.filter(phrase).length >= 3
  let group = 0
  const separated = runs
    ? spans.flatMap((xs) => {
        const base = group
        const whole = phrase(xs)
        group += 2 + (whole ? 0 : xs.at(-1)!.bar - xs[0].bar)
        return xs.map((x) => ({ ...x, bar: base + (whole ? 0 : x.bar - xs[0].bar) }))
      })
    : events
  for (const e of separated) {
    if (!byBar.has(e.bar)) byBar.set(e.bar, [])
    byBar.get(e.bar)!.push(e)
  }
  const shapes = new Map<string, CellNote[][]>()
  const grids = new Map<number, CellNote[][]>()
  const turns = new Map<string, number[][]>()
  let short = 0,
    long = 0
  for (const [bar, line] of byBar) {
    if (line.length > 1) {
      const similar = grids.get(line.length) ?? []
      const matches = similar.filter((a) =>
        line.every((n, i) => Math.abs(n.at - line[0].at - (a[i].at - a[0].at)) < 0.26 - stepEpsilon),
      )
      if (matches.length >= Math.max(3, Math.ceil(byBar.size / 7))) short += 0.26
      similar.push(line)
      grids.set(line.length, similar)
      // Count musical occurrences, independent of intervening rests.
      // A first reprise is free and exact overlapping windows are shared
      // with the longer detector below.
      if (line.length >= 4 && line.length <= 13) {
        let hits = 0,
          best = 0
        for (let length = Math.max(4, line.length - 1); length <= Math.min(13, line.length + 1); length++) {
          for (const other of grids.get(length) ?? []) {
            if (other === line || Math.min(other.length, line.length) > 12) continue
            const fit = motifFit(line, other)
            if (fit) {
              hits++
              best = Math.max(best, fit)
            }
          }
        }
        if (hits >= 2) long += best
      }
      if (line.length <= 4) {
        const contour = line.map((n) => n.pitch - line[0].pitch).join(',')
        const family = shapes.get(contour) ?? []
        // A single return is free. A second transposed return can still
        // be a loop with a shifted attack or altered gate.
        if (family.length >= 2) {
          const closest = Math.max(...family.map((other) => pulseSimilarity(line, other)))
          short += line.length === 2 ? closest ** 2 : 0.32 + 0.68 * closest
        }
        family.push(line)
        shapes.set(contour, family)
      }
    }
    const next = byBar.get(bar + 1)
    if (next && line.length <= 3) {
      const turn = [...line.slice(-2), ...next.slice(0, 2)]
      // Rounding into half steps put identical turns in different buckets
      // when a shifted onset landed either side of the quarter-step midpoint.
      const key = turn.map((n) => n.pitch - turn[0].pitch).join(',')
      const offsets = turn.map((n) => n.at - turn[0].at)
      const prior = turns.get(key) ?? []
      let hits = 0
      for (const other of prior) {
        if (offsets.every((t, i) => Math.abs(t - other[i]) < 0.26 - stepEpsilon)) hits++
        if (hits === 2) {
          short += 0.7
          break
        }
      }
      prior.push(offsets)
      turns.set(key, prior)
    }
  }
  const counts = new Map<string, CellNote[][]>()
  let repeats = 0,
    loops = 0
  for (let i = 4; i < events.length; i++) {
    const line = events.slice(i - 4, i + 1)
    if (line[4].bar - line[0].bar > 2) continue
    // Overlapping windows trace longer phrases. Bin only pitch intervals:
    // two attacks on opposite sides of a rounding boundary can be 1 ms apart.
    const key = line
      .slice(1)
      .map((n, j) => n.pitch - line[j].pitch)
      .join(',')
    const prior = counts.get(key) ?? []
    let seen = 0,
      lastBar = -1,
      closest = 0
    for (let j = prior.length - 1; j >= 0; j--) {
      const candidate = prior[j]
      // One bar can supply several overlapping matches. Assign at most
      // one reprise to that occurrence of the phrase.
      if (candidate[4].at >= line[0].at) continue
      if (candidate[0].bar === lastBar) continue
      const error = mean(
        line.slice(1).map((n, k) => Math.abs(n.at - line[k].at - (candidate[k + 1].at - candidate[k].at))),
      )
      const fit = pulseSimilarity(line, candidate) * bound(1 - Math.max(0, error - 0.22) * 1.45)
      if (fit >= 0.63) {
        lastBar = candidate[0].bar
        seen++
        closest = Math.max(closest, fit)
      }
      if (seen >= 2 && closest > 0.98) break
    }
    prior.push(line)
    counts.set(key, prior)
    if (seen) repeats += (seen === 1 ? 0.25 : 1) * closest
    if (line.slice(2).every((n, j) => n.pitch === line[j].pitch)) {
      const left = line.slice(0, 3),
        right = line.slice(2)
      const period = left[2].at - left[0].at
      if (period <= 8 + tolerance && right[2].at - right[0].at <= 8 + tolerance)
        loops += pulseSimilarity(left, right) ** 3
    }
  }
  return Math.max(
    recurringRuns(events),
    bound(
      Math.max((repeats + loops) / Math.max(8, events.length - 4), long / Math.max(1, byBar.size)) +
        short / Math.max(1, byBar.size),
    ),
  )
}
// Score internal relationships only. Compare interval motion, never
// reference pitches. A literal loop earns recall but no variation credit.
function development(melody: Events, responses: Events, stride: number, style: Style) {
  const groups = Array.from({ length: 8 }, (_, i) => melody.filter((n) => Math.floor(n.bar / stride) === i))
  const recall: number[] = [],
    variation: number[] = [],
    reply: number[] = [],
    cadence: number[] = []
  const shape = (a: Events, b: Events) => {
    const n = Math.min(a.length, b.length, 5)
    if (n < 3) return
    const aa = a.slice(0, n),
      bb = b.slice(0, n)
    const intervals = (notes: Events) => notes.slice(1).map((q, i) => q.pitch - notes[i].pitch)
    const x = intervals(aa),
      y = intervals(bb)
    const pitch = mean(
      x.map((d, i) => (Math.sign(d) === Math.sign(y[i]) ? 1 - bound(Math.abs(d - y[i]) / 7) : 0)),
    )
    const time = pulseSimilarity(aa, bb)
    const singable = mean(y.map((d) => bound((12 - Math.abs(d)) / 6)))
    const match = (0.82 * pitch + 0.18 * time) * singable
    return { match, changed: time < 0.94 || x.some((d, i) => d !== y[i]) }
  }
  for (const [i, b] of groups.entries()) {
    if (b.length < 3) continue
    const repeat = style.detail?.form[i]?.repeat ?? -1
    const earlier = groups.slice(0, i).filter((a) => a.length >= 3)
    const choices = (repeat >= 0 && repeat < i && groups[repeat].length >= 3 ? [groups[repeat]] : earlier)
      .map((a) => shape(a, b)!)
      .sort((a, b) => b.match - a.match)
    const best = choices[0]
    if (best) {
      recall.push(best.match)
      variation.push(best.changed ? best.match : 0)
    }
    const last = b.at(-1)!,
      penultimate = b.at(-2)!
    cadence.push(
      0.7 * bound((10 - Math.abs(last.pitch - penultimate.pitch)) / 6) +
        0.3 * bound(last.length / Math.max(0.1, penultimate.length)),
    )
    const answers = responses.filter((n) => Math.floor(n.bar / stride) === i)
    if (answers.length) {
      const separated =
        answers.filter((n) => !b.some((q) => q.at <= n.at && n.at < q.at + q.length)).length / answers.length
      const response = shape(b, answers)
      reply.push(response ? 0.6 * separated + 0.4 * response.match : separated)
    }
  }
  const avg = (v: number[]) => (v.length ? mean(v) : null)
  const values = { recall: avg(recall), variation: avg(variation), reply: avg(reply), cadence: avg(cadence) }
  const scores = [...recall, ...recall, ...variation, ...reply, ...cadence]
  return { ...values, fit: recall.length ? mean(scores) : null }
}
// Inspect the performed timeline, including fractional starts and local clips.
// Style distance and musicality never reward matching ordered source pitches.
export function writing(take: Take, style: Style) {
  const solo = unmetered(style)
  const melody = leadOf(take),
    observed = motion(melody),
    p = style.detail?.phrasing
  const phrase = p
    ? mean((['center', 'short', 'leaps', 'turns'] as const).map((k) => Math.abs(observed[k] - p[k])))
    : 0
  const bars = Array.from({ length: take.bars }, () => ({
    power: 0,
    leadPower: 0,
    space: 0,
    responses: 0,
    drums: 0,
    bass: 0,
    lead: 0,
    pad: 0,
    extra: 0,
  }))
  const kicks: number[] = [],
    bass: number[] = [],
    responses: Events = [],
    chords: Events = []
  for (const [i, l] of timeline(take).lanes.entries())
    for (const n of eventsOf(take, l)) {
      const bar = bars[n.bar]
      if (!bar) continue
      bar.power += n.velocity ** 2
      if (l.musicalRole === 'melody') {
        bar.leadPower += n.velocity ** 2 * Math.min(2, n.length)
        bar.space += n.length
      }
      if (l.name === 'Response') {
        bar.responses++
        responses.push(n)
      }
      bar[l.musicalRole === 'melody' ? 'lead' : i < 4 && l.from ? l.from : 'extra']++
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
            +((!solo && f.drums > 0.12) !== b.drums > 0),
            +(f.melody > 0.16 !== b.lead > 0),
            +(f.chords > 0.26 !== b.pad > 0),
            +(((!solo || style.bass >= 0.22) && f.bass > 0.015) !== b.bass > 0),
          ])
        : 0
      return 0.62 * energy + 0.38 * layers
    }),
  )
  // Compare relationships between sections without reference pitches.
  // Return position, relative loudness and the space left for a reply
  // matter even when two arrangements have identical average density.
  const stride = bars.length / 8
  const barTicks = style.rhythm?.meter === '6/8' || style.rhythm?.meter === '3/4' ? 12 : 16
  const ranges = Array.from({ length: 8 }, (_, i) => {
    const group = bars.slice(i * stride, (i + 1) * stride)
    return {
      level: Math.sqrt(mean(group.map((b) => b.leadPower + 0.3 * b.power))),
      attacks: mean(group.map((b) => b.lead)),
      rest: mean(group.map((b) => bound(1 - b.space / barTicks))),
      reply: mean(group.map((b) => +(b.responses > 0))),
    }
  })
  const peak = Math.max(...ranges.map((r) => r.level), 0.001)
  const returns =
    style.detail?.form.flatMap((f, i) => {
      const a = ranges[i],
        b = ranges[f.repeat]
      if (!b || f.repeat >= i) return []
      return [
        bound(
          (0.4 * Math.abs(a.level - b.level)) / peak +
            0.25 * Math.abs(a.rest - b.rest) +
            (0.25 * Math.abs(a.attacks - b.attacks)) / Math.max(a.attacks, b.attacks, 1) +
            0.1 * Math.abs(a.reply - b.reply),
        ),
      ]
    }) ?? []
  const contour = mean(
    ranges.slice(1).map((b, i) => {
      const expected = (style.energy[i + 1] - style.energy[i]) / high
      const actual = (b.level - ranges[i].level) / peak
      return Math.min(1, Math.abs(expected - actual))
    }),
  )
  const structure = returns.length ? mean(returns) * 0.6 + contour * 0.4 : contour
  const theme = development(melody, responses, stride, style)
  const reprise = theme.fit == null ? structure : 0.55 * structure + 0.45 * (1 - theme.fit)
  const together = mean(bass.map((t) => +kicks.some((k) => Math.abs(k - t) < 0.42)))
  const locks = style.detail?.backing?.flatMap((b) => (b.lock == null ? [] : [b.lock])) ?? []
  const coupling = take.bars > 8 && locks.length ? mean(locks) : 0.68 - 0.38 * style.syncopation
  const groove = kicks.length && bass.length ? Math.abs(together - coupling) : 0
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
  const repetition = phraseRepetition(melody, barTicks)
  const musicality =
    melody.length >= 2
      ? Math.round(100 * (1 - bound(0.52 * awkward + 0.3 * dissonance + 0.18 * parallel + 0.14 * repetition)))
      : null
  return {
    phrase,
    form,
    groove,
    layers,
    musicality,
    short: observed.short,
    reprise,
    structure,
    theme,
    repetition,
  }
}
export function shortlist(
  style: Style,
  bars: SketchLength,
  initial: number,
  guards: MotifIndex[],
  direction: Direction,
  used = new Set<string>(),
  cache = new Map<string, boolean>(),
) {
  const ranked: { take: Take; loss: number; signature: string; checked: ReturnType<typeof screen> }[] = []
  const relation = unmetered(style)
    ? 0.33
    : 0.12 * mean(style.detail?.form.map((s) => +(s.repeat >= 0)) ?? [])
  const cost = (take: Take) => {
    const w = writing(take, style)
    return (
      w.phrase * 0.32 +
      w.form * 0.32 +
      w.reprise * relation +
      0.075 * (1 - (w.theme.fit ?? 0.5)) +
      0.34 * w.repetition +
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
    if (!ranked.length && guards.some((g) => g.grid)) yield* batch(18, 14)
  }
  for (const original of pool()) {
    let take = original.take
    let check = checkVoices(take, guards, cache)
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
      take = referenceSketch(style, take.seed, direction, bars, mask, bars >= 16)
      check = checkVoices(take, guards, cache)
    }
    if (check.hits.size) continue
    const line = leadOf(take)
    const signature = line.map((n) => n.pitch - line[0].pitch).join(',')
    if (line.length >= 6 && used.has(signature)) continue
    const loss =
      (take === original.take ? original.loss : cost(take)) +
      (100 - (check.independence ?? (guards.length ? 96 : 100))) * 0.004 +
      (check.shared > 0 ? 0.004 : 0)
    ranked.push({ take, signature, loss, checked: check })
    if (ranked.length >= 3) break
  }
  return ranked.sort((a, b) => a.loss - b.loss)
}
export function selectTakes(
  style: Style,
  bars: SketchLength,
  initial: number,
  guards: MotifIndex[],
  partial = false,
  only?: Direction,
) {
  const used = new Set<string>(),
    takes: Take[] = []
  const cache = new Map<string, boolean>()
  for (const direction of only ? [only] : directions) {
    const [winner, ...alternatives] = shortlist(style, bars, initial, guards, direction, used, cache)
    if (!winner) {
      if (partial) continue
      return []
    }
    used.add(winner.signature)
    takes.push({
      ...winner.take,
      screened: winner.checked,
      signature: winner.signature,
      alternatives: alternatives.map(({ take }) => ({
        seed: take.seed,
        repairs: take.repairs,
        repairBacking: take.repairBacking,
      })),
    })
  }
  return takes
}

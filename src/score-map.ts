import { themeHandoffs } from './section-theme.ts'
import { melodyChoice, resolvePart } from './melodic-role.ts'
import { conductor } from './conductor.ts'
import type { Project } from './types.ts'
import {
  analyticalClips,
  audibleTracks,
  clipTrackNotes,
  sourceNotes,
  type PerformanceNote,
  type Lane,
} from './production.ts'
const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const round = (n: number) => Math.round(n * 100) / 100
const scale = [0, 2, 4, 5, 7, 9, 11],
  minor = [0, 2, 3, 5, 7, 8, 10]
export function harmony(hist: number[], chord = false) {
  const total = hist.reduce((a, b) => a + b, 0)
  if (total <= 0 || hist.filter((n) => n > 0).length < (chord ? 2 : 3)) return null
  const shapes = chord
    ? ([
        ['', [0, 4, 7]],
        ['m', [0, 3, 7]],
        ['dim', [0, 3, 6]],
        ['sus4', [0, 5, 7]],
        ['7', [0, 4, 7, 10]],
        ['maj7', [0, 4, 7, 11]],
        ['m7', [0, 3, 7, 10]],
      ] as const)
    : ([
        [' major', scale],
        [' minor', minor],
      ] as const)
  const ranked = names
    .flatMap((n, root) =>
      shapes.map(([suffix, pcs]) => {
        const weights = pcs.map((i) => hist[(i + root) % 12] / total)
        const covered = weights.reduce((a, b) => a + b, 0)
        const missing = weights.filter((x) => x < 0.01).length
        const score =
          covered +
          0.19 * weights[0] +
          0.06 * weights[chord ? 2 : 4] -
          (chord ? 0.17 * missing + 0.045 * (pcs.length - 3) : 0.012 * missing)
        return { name: n + suffix, score, covered }
      }),
    )
    .sort((a, b) => b.score - a.score)
  const top = ranked[0]
  const margin = round(top.score - ranked[1].score)
  return {
    name: top.name,
    coverage: round(top.covered),
    margin,
    alternative: !chord && margin <= 0.03 ? ranked[1].name : undefined,
  }
}
const bins = () => Array<number>(12).fill(0)
export function scoreMap(p: Project) {
  const song = p.production?.timeline,
    bars = song?.bars ?? p.patch?.bars ?? 8
  const clock = conductor(song ?? { bars }, p.bpm)
  const events: ScoredEvent[] = []
  const summary = Array.from({ length: bars }, () => ({ chroma: bins(), pattern: [] as string[], notes: 0 }))
  const pcs = bins()
  const rows = new Map<
    string,
    {
      id: string
      role: string
      notes: number
      low: number
      high: number
      sum: number
      square: number
      off: number
      grid: number
    }
  >()
  let audioOnly = 0,
    partial = !!p.patch && !song
  function add(
    id: string,
    role: string,
    n: PerformanceNote,
    at = n.step,
    length = n.length,
    continuation = false,
  ) {
    if (at >= clock.span || at + length <= 0) return
    const bar = clock.barAt(at),
      b = summary[bar]
    if (events.length < 65536)
      events.push({ id, role, at, pitch: n.pitch, length, v: n.velocity, bar, continuation })
    else partial = true
    if (!continuation) {
      const row = rows.get(id) ?? {
        id,
        role,
        notes: 0,
        low: 128,
        high: 0,
        sum: 0,
        square: 0,
        off: 0,
        grid: 0,
      }
      row.notes++
      row.sum += n.velocity
      row.square += n.velocity ** 2
      row.low = Math.min(row.low, n.pitch)
      row.high = Math.max(row.high, n.pitch)
      row.off += +(Math.abs(at / 4 - Math.round(at / 4)) > 0.05)
      row.grid += +(Math.abs(at - Math.round(at)) < 0.015)
      rows.set(id, row)
      b.notes++
      if (b.pattern.length < 1024)
        b.pattern.push([role, round(at - clock.markers[bar].start), n.pitch, round(length)].join('/'))
    }
    if (role === 'rhythm') return
    for (let k = bar; k < bars && clock.markers[k].start < at + length; k++) {
      const weight =
        n.velocity * (Math.min(clock.markers[k].end, at + length) - Math.max(at, clock.markers[k].start))
      pcs[n.pitch % 12] += weight
      summary[k].chroma[n.pitch % 12] += weight
    }
  }
  function role(source: string, from?: string) {
    return ['drums', 'drumRoom', 'rustykit', 'membrane'].includes(source) || from === 'drums'
      ? 'rhythm'
      : ['bass', 'doubleBass', 'electricBass', 'pickedbass'].includes(source) || from === 'bass'
        ? 'bass'
        : ['strings', 'pad', 'choir'].includes(source) || from === 'pad'
          ? 'accompaniment'
          : 'melody'
  }
  const silentAutomation = new Set<string>()
  // A lane is inaudible over an interval only if the entire control curve is zero.
  // A zero-valued point by itself can be the beginning of a fade.
  function closed(points: Lane['automation'] | undefined, from: number, to: number) {
    if (!points?.length) return false
    if (points[0].step > from && points[0].value > 0) return false
    let low = 0,
      high = points.length
    while (low < high) {
      const mid = (high + low) >> 1
      if (points[mid].step <= from) low = mid + 1
      else high = mid
    }
    for (let i = Math.max(0, low - 1); i < points.length; i++) {
      const a = points[i],
        b = points[i + 1]
      if (a.step >= to) break
      if ((!b || b.step > from) && (a.value > 0 || b?.value)) return false
    }
    return true
  }
  const live = audibleTracks(p)
  const choice = melodyChoice(song?.lanes ?? [])
  if (song) {
    const byId = new Map(song.lanes.map((l) => [l.id, l]))
    for (const l of song.lanes) {
      const controls: Lane['automation'][] = []
      let audible = !song.lanes.some((x) => x.solo)
      for (let a: Lane | undefined = l; a; a = a.parent ? byId.get(a.parent) : undefined) {
        const control = a.vca ? byId.get(a.vca) : undefined
        if (a.automation?.length) controls.push(a.automation)
        if (control?.automation?.length) controls.push(control.automation)
        if (a.mute || a.volume === 0 || control?.mute || control?.volume === 0) {
          audible = false
          break
        }
        if (a.solo) audible = true
      }
      if (!audible || l.source === 'group') continue
      if (l.frozen) {
        audioOnly++
        continue
      }
      // A fader stays closed only between zero endpoints, including constant edges.
      const closedSpans = controls.flatMap((points) => {
        if (!points?.length) return []
        const gates: { from: number; to: number; keys?: number[]; part?: string }[] = []
        if (!points[0].value) gates.push({ from: 0, to: points[0].step })
        for (const [i, a] of points.entries()) {
          const b = points[i + 1]
          if (!a.value && !b?.value) gates.push({ from: a.step, to: b?.step ?? clock.span })
        }
        return gates.filter((m) => m.to > m.from)
      })
      const mutes = [...closedSpans, ...(l.moves ?? []).filter((m) => m.kind === 'mute')].sort(
        (a, b) => a.from - b.from,
      )
      for (const c of analyticalClips(l)) {
        if (!c.gain) continue
        if (c.samples.length) {
          audioOnly++
          continue
        }
        const place = (id: string, scope: string, notes: PerformanceNote[]) => {
          for (const n of notes) {
            const lo = Math.max(0, (n.step - c.offset) * c.stretch),
              hi = Math.min(c.length, (n.step + n.length - c.offset) * c.stretch)
            if (hi <= lo) continue
            const start = c.at + (c.reverse ? c.length - hi : lo)
            const role =
              scope === 'rhythm'
                ? 'drums'
                : scope === 'melody'
                  ? 'lead'
                  : scope === 'accompaniment'
                    ? 'pad'
                    : 'bass'
            // Only audible portions contribute to harmony. Reopening a gate is not a new attack.
            const end = start + hi - lo
            let cursor = start
            const emit = (until: number) => {
              if (until <= cursor) return
              if (controls.some((curve) => closed(curve, cursor, until))) silentAutomation.add(id)
              else add(id, scope, n, cursor, until - cursor, cursor > start)
            }
            for (const m of mutes) {
              if (m.from >= end || cursor >= end) break
              if (
                (m.part && m.part !== role) ||
                m.to <= cursor ||
                (m.keys?.length && !m.keys.includes(n.pitch))
              )
                continue
              emit(m.from)
              silentAutomation.add(id)
              cursor = m.to
            }
            emit(end)
          }
        }
        const t = p.tracks.find((t) => t.id === l.source)
        if (l.source === 'mix') {
          if (p.patch) partial = true
          for (const t of live) place(l.id + '/' + t.id, role(t.id), clipTrackNotes(t, c))
        } else if (t) place(l.id, role(t.id), clipTrackNotes(t, c))
        else place(l.id, role(resolvePart(l, choice)), sourceNotes(p, l, c))
      }
    }
  } else for (const t of live) for (const n of t.notes) add(t.id, role(t.id), n)
  const seen = new Map<string, number>()
  // Upper melodic line, one pitch per onset. The same bar boundaries let
  // a candidate be compared with the source even if its phrase breaks move.
  const themes = themeHandoffs(events, song?.lanes ?? [], summary.length)
  const melodyByBar = summary.map(() => new Map<number, number>())
  for (const event of events) {
    if (event.role !== 'melody' || event.continuation) continue
    const line = melodyByBar[event.bar]
    line.set(event.at, Math.max(line.get(event.at) ?? -1, event.pitch))
  }
  const sections = summary.map((b, i) => {
    const k = b.pattern.sort().join(';'),
      repeatOf = k ? seen.get(k) : undefined
    if (k && !repeatOf) seen.set(k, i + 1)
    return {
      bar: i + 1,
      seconds: round(clock.at(clock.markers[i].start)),
      chord: harmony(b.chroma, true),
      notes: b.notes,
      melody: [...melodyByBar[i]]
        .sort(([a], [b]) => a - b)
        .slice(0, 16)
        .map(([, pitch]) => pitch),
      repeatOf,
    }
  })
  const parts = Array.from(rows.values(), ({ id, role, notes, low, high, sum, square, off, grid }) => ({
    id,
    role,
    notes,
    range: [low, high],
    velocityDeviation: round(Math.sqrt(Math.max(0, square / notes - (sum / notes) ** 2))),
    offBeatPct: round((100 * off) / notes),
    onGridPct: round((100 * grid) / notes),
    mechanical: notes >= 6 && grid / notes > 0.98 && square / notes - (sum / notes) ** 2 < 0.001,
  }))
  const map = readMusic(events, summary, sections, harmony(pcs), p.bpm, clock, partial || !!audioOnly)
  const names = new Map<string, string>((song?.lanes ?? p.tracks).map((l) => [l.id, l.name]))
  const form = map.form.map((s, i) => {
    const prior = map.form[i - 1]
    const entering = s.active.filter((id) => !prior?.active.includes(id)).map((id) => names.get(id) ?? id)
    const leaving =
      prior?.active.filter((id) => !s.active.includes(id)).map((id) => names.get(id) ?? id) ?? []
    const line = [...new Set(themes.owners.slice(s.from - 1, s.to).flat())]
    const handoff = themes.transfers.find((h) => h.bar >= s.from && h.bar <= s.to)
    const harmony = [
      ...new Set(map.harmony.slice(s.from - 1, s.to).flatMap((h) => (h.chord ? [h.chord] : []))),
    ]
    const movement = map.arc.slice(s.from - 1, s.to)
    const peak = movement.reduce((a, b) => (a.activity >= b.activity ? a : b))
    const change = prior ? s.density - prior.density : 0
    const feature = !s.active.length
      ? 'rest'
      : handoff
        ? 'response'
        : entering.length
          ? 'entry'
          : leaving.length
            ? 'exit'
            : harmony.length >= 2
              ? 'harmony'
              : change > 0.1
                ? 'build'
                : change < -0.1
                  ? 'release'
                  : 'continuation'
    const detail =
      feature === 'response'
        ? [(names.get(handoff!.from) ?? handoff!.from) + ' → ' + (names.get(handoff!.to) ?? handoff!.to)]
        : feature === 'entry'
          ? entering
          : feature === 'exit'
            ? leaving
            : feature === 'harmony'
              ? harmony.slice(0, 5)
              : feature === 'rest'
                ? []
                : line.map((id) => names.get(id) ?? id)
    return {
      ...s,
      feature,
      detail,
      leadIds: line,
      peakBar: s.from + movement.indexOf(peak),
      densityChange: round(change),
    }
  })
  return {
    music: { ...map, form, themeTransfers: themes.transfers, leadByBar: themes.owners },
    melodySelection: choice,
    declaredKey: p.key,
    inferredKey: harmony(pcs),
    tempo: p.bpm,
    parts,
    sections,
    silentAutomation: [...silentAutomation],
    audioOnlyClips: audioOnly,
    partial: partial || !!audioOnly,
  }
}

type ThemeNote = Pick<ScoredEvent, 'at' | 'length' | 'pitch' | 'v'>
// Keep the API summary compact without restricting local analysis to the first 128 attacks.
const completeLines = new WeakMap<ThemeNote[], ThemeNote[]>()
function remember(line: ScoredEvent[]) {
  const memory = line.slice(0, 128).map(({ at, length, pitch, v }) => ({ at, length, pitch, v }))
  if (line.length > memory.length) completeLines.set(memory, line)
  return memory
}
export function fullTheme(memory: ThemeNote[]) {
  return completeLines.get(memory) ?? memory
}

type ScoredEvent = {
  continuation: boolean
  id: string
  role: string
  at: number
  length: number
  pitch: number
  v: number
  bar: number
}
type Key = ReturnType<typeof harmony>
const rootOf = (name: string) => names.indexOf(name.match(/^[A-G][♯♭]?/)?.[0] ?? '')
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)
function readMusic(
  events: ScoredEvent[],
  bars: { chroma: number[] }[],
  sections: { bar: number; chord: Key; notes: number; repeatOf?: number }[],
  key: Key,
  bpm: number,
  clock: ReturnType<typeof conductor>,
  incomplete: boolean,
) {
  const tonic = key ? rootOf(key.name) : -1
  const mode = key?.name.endsWith('minor') ? minor : scale
  let previous = -1,
    previousDegree: string | null = null
  const functions = sections.map(({ bar, chord }, i) => {
    const pitches = bars[i].chroma
    const local = harmony(
      pitches.map((v, n) => v + (bars[i - 1]?.chroma[n] ?? 0) + (bars[i + 1]?.chroma[n] ?? 0)),
    )
    const offset = chord && tonic >= 0 ? (rootOf(chord.name) + 12 - tonic) % 12 : -1
    const index = mode.indexOf(offset)
    const roman = index < 0 ? null : ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'][index]
    const suffix = chord?.name.replace(/^[A-G][♯♭]?/, '') ?? ''
    const degree: string | null = !roman
      ? null
      : suffix === 'dim'
        ? roman.toLowerCase() + '°'
        : suffix === 'm' || suffix === 'm7'
          ? roman.toLowerCase()
          : roman
    const fn =
      offset < 0
        ? null
        : offset === 0
          ? 'tonic'
          : [7, 11].includes(offset)
            ? 'dominant'
            : index === 1 || index === 3
              ? 'predominant'
              : index < 0
                ? 'chromatic'
                : 'tonic substitute'
    const outside =
      tonic < 0
        ? null
        : sum(pitches.map((v, n) => (mode.includes((n + 12 - tonic) % 12) ? 0 : v))) /
          Math.max(1e-6, sum(pitches))
    const cadence: string | null =
      offset === 0 && previousDegree && (previous === 7 || previous === 5)
        ? previousDegree + '–' + degree
        : null
    previous = offset
    previousDegree = degree
    return {
      bar,
      chord: chord?.name ?? null,
      degree,
      fn,
      cadence,
      fit: chord?.coverage ?? null,
      nonScalePct: outside === null ? null : round(outside * 100),
      tension: !chord
        ? null
        : round(
            Math.min(
              1,
              1 -
                chord.coverage +
                (outside ?? 0) * 0.4 +
                (fn === 'dominant' ? 0.42 : fn === 'predominant' ? 0.25 : 0),
            ),
          ),
      local: local?.name ?? null,
      modulationCandidate:
        !!local &&
        !!key &&
        local.name !== key.name &&
        local.name !== key.alternative &&
        local.margin > 0.04 &&
        local.coverage > 0.85,
    }
  })
  // Sweep true note boundaries within each bar. Overlapping voices count once for coverage.
  const barsOfEvents = bars.map(() => [] as ScoredEvent[])
  const parts = sections.map(() => new Set<string>())
  for (const e of events)
    for (let j = e.bar; j < bars.length && clock.markers[j].start < e.at + e.length; j++) {
      barsOfEvents[j].push(e)
      parts[j].add(e.id)
    }
  const energy = bars.map(() => 0),
    coverage = bars.map(() => 0),
    signature = bars.map(() => 0)
  const beats = clock.markers.map((m, i) => {
    const xs = barsOfEvents[i]
    const points = xs
      .flatMap((e) => [
        { at: Math.max(m.start, e.at), e, d: 1 },
        { at: Math.min(m.end, e.at + e.length), e, d: -1 },
      ])
      .sort((a, b) => a.at - b.at || a.d - b.d || a.e.pitch - b.e.pitch || a.e.id.localeCompare(b.e.id))
    const active = new Int32Array(128),
      hist = bins(),
      segments: { start: number; end: number; hist: number[]; bass: number }[] = []
    let count = 0,
      hash = 2166136261
    for (let j = 0; j < points.length; j++) {
      const { at, e, d } = points[j],
        next = points[j + 1]?.at ?? at
      count += d
      if (d > 0) {
        energy[i] += (e.v ** 2 * (Math.min(m.end, e.at + e.length) - at)) / (m.end - m.start)
        const key = [e.id, e.at, e.pitch, e.length, e.v].join('/')
        for (let k = 0; k < key.length; k++) hash = Math.imul(hash ^ key.charCodeAt(k), 16777619)
      }
      if (e.role !== 'rhythm') {
        active[e.pitch] += d
        const pc = e.pitch % 12
        hist[pc] += d * e.v
        if (Math.abs(hist[pc]) < 1e-9) hist[pc] = 0
      }
      if (next - at <= 1e-8) continue
      if (count) coverage[i] += (next - at) / (m.end - m.start)
      if (hist.filter((v) => v > 0).length >= 3)
        segments.push({ start: at, end: next, hist: [...hist], bass: active.findIndex((n) => n > 0) })
    }
    signature[i] = hash >>> 0
    // Dense broken chords can produce a new vertical sonority at each release.
    // Pool only busy, staggered onsets. Keep separately attacked block chords
    // and their exact time boundaries even when they last less than one beat.
    const pitched = xs.filter((e) => e.role !== 'rhythm')
    const counts = new Map<number, number>()
    for (const e of pitched) if (e.at >= m.start) counts.set(e.at, (counts.get(e.at) ?? 0) + 1)
    if (
      pitched.length >= 8 &&
      counts.size >= 6 &&
      [...counts.values()].filter((n) => n >= 3).length < 2 &&
      segments.length >= 4
    ) {
      const backing = pitched.filter((e) => e.role !== 'melody')
      const foundation = new Set(backing.map((e) => e.pitch % 12)).size >= 3 ? backing : pitched
      const pool = (start: number, end: number) => {
        const notes = bins()
        let bottom = 128
        for (const e of foundation) {
          const held = Math.min(e.at + e.length, end) - Math.max(e.at, start)
          if (held <= 0) continue
          notes[e.pitch % 12] += e.v * held
          bottom = Math.min(bottom, e.pitch)
        }
        return { start, end, hist: notes, bass: bottom }
      }
      const middle = m.start + (m.end - m.start) / 2
      const halves = [pool(m.start, middle), pool(middle, m.end)]
      const full = pool(m.start, m.end)
      const labels = halves.map((x) => harmony(x.hist, true))
      if (
        labels.every((x) => x && x.coverage > 0.8) &&
        labels[0]?.name !== labels[1]?.name &&
        halves[0].bass % 12 !== halves[1].bass % 12 &&
        halves.every((x) => x.hist.filter((v) => v > 0).length >= 3)
      )
        return halves
      if (full.hist.filter((x) => x > 0).length >= 3 && (harmony(full.hist, true)?.coverage ?? 0) > 0.64)
        return [full]
    }
    return segments
  })
  const changes: {
    bar: number
    start: number
    end: number
    chord: string
    bass: string
    inversion: number | null
    confidence: number
    cadence: string | null
    borrowedCandidate: boolean
  }[] = []
  let prevRoot = -1
  let prevEnd = -1
  for (const [i, row] of beats.entries()) {
    const seq: string[] = []
    for (const b of row) {
      const c = harmony(b.hist, true)
      if (!c || c.coverage < 0.64 || b.hist.filter((v) => v > 0).length < 3) continue
      const root = rootOf(c.name),
        bass = names[b.bass % 12]
      const last = changes.at(-1)
      if (last && last.bar === i + 1 && last.chord === c.name && last.bass === bass && last.end === b.start) {
        last.end = b.end
        prevEnd = b.end
        continue
      }
      const inversion = [[0], [3, 4], [6, 7], [10, 11]].findIndex((x) =>
        x.includes((b.bass - root + 12) % 12),
      )
      const cadence =
        prevEnd === b.start && root === tonic
          ? prevRoot === (tonic + 7) % 12
            ? 'V–I'
            : prevRoot === (tonic + 5) % 12
              ? 'IV–I'
              : null
          : null
      changes.push({
        bar: i + 1,
        start: b.start,
        end: b.end,
        chord: c.name,
        bass,
        inversion: inversion < 0 ? null : inversion,
        confidence: round(Math.min(1, c.coverage * (0.5 + 2 * c.margin))),
        cadence,
        borrowedCandidate:
          tonic >= 0 && b.hist.some((v, j) => v > 0 && !mode.includes((j - tonic + 12) % 12)),
      })
      prevRoot = root
      prevEnd = b.end
      if (seq.at(-1) !== c.name) seq.push(c.name)
    }
    if (seq.length > 1) {
      // Legacy callers still receive exactly one summary row per bar.
      const name = seq.join(' → ')
      functions[i] = {
        ...functions[i],
        chord: name,
        fn: null,
        degree: null,
        cadence: null,
        fit: null,
        tension: null,
      }
      if (sections[i].chord) sections[i].chord = { ...sections[i].chord!, name }
    }
  }
  const sorted = events.sort((a, b) => a.at - b.at || b.pitch - a.pitch)
  const leads = new Map<string, ScoredEvent[]>(),
    kicks: number[] = [],
    bass: number[] = [],
    swung: number[] = [],
    accents = [0, 0, 0, 0]
  let sync = 0,
    drums = 0,
    k = 0,
    hat = 0
  for (const e of sorted) {
    if (e.continuation) continue
    if (e.role === 'melody') {
      const line = leads.get(e.id) ?? []
      if (line.at(-1)?.at !== e.at) line.push(e)
      else if (line.length >= 2) {
        const last = line.at(-1)!,
          prev = line.at(-2)!
        const cost = (x: ScoredEvent) => Math.abs(x.pitch - prev.pitch) - x.v * 3
        if (cost(e) < cost(last)) line[line.length - 1] = e
      }
      leads.set(e.id, line)
    }
    if (e.role === 'bass') bass.push(e.at)
    if (e.role !== 'rhythm') continue
    drums++
    const beat = ((Math.round(e.at) % 4) + 4) % 4
    accents[beat] += e.v
    if (beat) sync++
    if (e.pitch === 36) kicks.push(e.at)
    if (e.pitch === 42 || e.pitch === 46) {
      hat++
      const off = (e.at % 4) / 4
      if (off >= 0.375 && off <= 0.7) swung.push(off)
    }
  }
  const offsets: number[] = []
  for (const step of bass) {
    while (k + 1 < kicks.length && Math.abs(kicks[k + 1] - step) <= Math.abs(kicks[k] - step)) k++
    if (kicks.length && Math.abs(step - kicks[k]) <= 1) offsets.push(step - kicks[k])
  }
  // Compare each melodic onset with the local harmony, not a global key.
  const chordsInBar = sections.map(() => [] as typeof changes)
  for (const c of changes) chordsInBar[c.bar - 1].push(c)
  const tones = (e: ScoredEvent) => {
    const chord =
      chordsInBar[e.bar].find((c) => c.start <= e.at && e.at < c.end)?.chord ??
      functions[e.bar]?.chord?.split(' → ')[0]
    if (!chord) return null
    const root = rootOf(chord)
    const shape = chord.endsWith('dim')
      ? [0, 3, 6]
      : chord.endsWith('sus4')
        ? [0, 5, 7]
        : [0, /m(?!aj)/.test(chord) ? 3 : 4, 7]
    if (chord.endsWith('7')) shape.push(chord.endsWith('maj7') ? 11 : 10)
    return shape.includes((e.pitch + 12 - root) % 12)
  }
  const melody = Array.from(leads, ([id, line]) => {
    const membership = line.map(tones)
    const nonChord = line.flatMap((e, i) => {
      if (membership[i] !== false) return []
      const next = line[i + 1]
      const resolved =
        !!next &&
        membership[i + 1] === true &&
        next.at - e.at <= Math.max(e.length + 2, 4) &&
        Math.abs(next.pitch - e.pitch) <= 2
      return [{ bar: e.bar + 1, at: e.at, pitch: e.pitch, resolved }]
    })
    const intervals = line.slice(1).map((n, i) => n.pitch - line[i].pitch)
    const motifs = new Map<string, number[]>()
    let phrases = +!!line.length,
      maxLeap = 0,
      unanswered = 0
    for (let i = 0; i < intervals.length; i++) {
      const d = intervals[i]
      if (line[i + 1].at > line[i].at + line[i].length + 2) phrases++
      if (Math.abs(d) > maxLeap) maxLeap = Math.abs(d)
      if (Math.abs(d) >= 7 && d * (intervals[i + 1] ?? 0) >= 0) unanswered++
      if (i + 3 > intervals.length) continue
      const shape =
        intervals.slice(i, i + 3).join(',') +
        '@' +
        line
          .slice(i, i + 3)
          .map((e, j) => round(line[i + j + 1].at - e.at))
          .join(',')
      const loc = motifs.get(shape) ?? []
      loc.push(line[i].bar + 1)
      motifs.set(shape, loc)
    }
    return {
      id,
      phrases,
      totalOnsets: line.length,
      memory: remember(line),
      resolution: {
        assessed: membership.filter((x) => x != null).length,
        outside: nonChord.length,
        resolved: nonChord.filter((e) => e.resolved).length,
        examples: nonChord.slice(0, 8),
      },
      phraseStarts: line
        .filter((e, i) => !i || e.at > line[i - 1].at + line[i - 1].length + 2)
        .map((e) => e.at)
        .slice(0, 128),
      maxLeap,
      unanswered,
      contour: intervals.slice(0, 48),
      stepwisePct: intervals.length
        ? round((100 * intervals.filter((x) => Math.abs(x) <= 2).length) / intervals.length)
        : null,
      motifs: Array.from(motifs)
        .filter(([, v]) => v.length > 1)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 6)
        .map(([shape, v]) => ({ shape, count: v.length, bars: [...new Set(v)].slice(0, 16) })),
    }
  })
  const groove = {
    kicks: kicks.length,
    bass: bass.length,
    hats: hat,
    kickBassPct:
      bass.length && kicks.length
        ? round((100 * offsets.filter((v) => Math.abs(v) < 0.25).length) / bass.length)
        : null,
    bassLagSteps: offsets.length ? round(sum(offsets) / offsets.length) : null,
    swingPct: swung.length ? round((100 * sum(swung)) / swung.length) : null,
    offbeatPct: drums ? round((100 * sync) / drums) : null,
    accents: accents.map(round),
  }
  const peak = Math.max(0.001, ...energy)
  const arc = energy.map((v, i) => ({
    bar: i + 1,
    onsets: sections[i].notes,
    coverage: round(coverage[i]),
    power: round(v),
    signature: signature[i],
    activity: round(Math.sqrt(v / peak)),
    tension: functions[i].tension,
    change: round((v - (energy[i - 1] ?? v)) / peak),
  }))
  // Compare adjacent two-bar textures on four-bar phrase boundaries. A
  // repeated figure can change register while the mix energy stays constant.
  const textureCuts = new Map<number, string>()
  if (bars.length >= 12)
    for (let i = 4; i + 1 < bars.length; i += 4) {
      const texture = (j: number) => {
        const xs = barsOfEvents
          .slice(j, j + 2)
          .flatMap((bar, k) => bar.filter((x) => x.bar === j + k && !x.continuation))
        const top = xs.filter((e) => e.role === 'melody')
        return {
          voices: new Set(xs.map((e) => e.id)),
          n: top.length,
          register: top.reduce((a, e) => a + e.pitch, 0) / (top.length || 1),
          drums: xs.filter((e) => e.role === 'rhythm').length,
        }
      }
      const a = texture(i - 2),
        b = texture(i)
      const entering = [...parts[i]].some((id) => !a.voices.has(id))
      if (entering && (b.voices.size > a.voices.size || b.drums > a.drums * 1.15))
        textureCuts.set(i, 'layer entry')
      else if (
        a.n >= 3 &&
        b.n >= 3 &&
        Math.abs(a.register - b.register) >= 5 &&
        Math.max(a.n, b.n) >= 1.5 * Math.min(a.n, b.n)
      )
        textureCuts.set(i, 'melody register and density')
    }
  const cuts = [0]
  for (let i = 1; i < bars.length; i++) {
    const a = parts[i - 1],
      b = parts[i]
    const overlap = [...a].filter((k) => b.has(k)).length
    const turnover = !a.size && !b.size ? 0 : 1 - overlap / Math.max(1, a.size + b.size - overlap)
    const shift = Math.abs(arc[i].activity - arc[i - 1].activity)
    const returnToTheme = sections[i].repeatOf === 1 && sections[i - 1].repeatOf !== 1
    const gap = i - cuts.at(-1)!
    if (
      (a.size === 0) !== (b.size === 0) ||
      (gap >= 2 &&
        (turnover >= 0.33 ||
          shift >= 0.32 ||
          (gap >= 4 && textureCuts.has(i)) ||
          (returnToTheme && gap >= 4) ||
          (gap >= 4 && functions[i].modulationCandidate !== functions[i - 1].modulationCandidate)))
    )
      cuts.push(i)
  }
  cuts.push(bars.length)
  const average = sum(sections.map((s) => s.notes)) / sections.length
  const arrangement = cuts.slice(0, -1).map((i, k) => {
    const to = cuts[k + 1],
      group = sections.slice(i, to)
    const density = sum(group.map((s) => s.notes)) / group.length
    const recurrence = group.filter((s) => s.repeatOf && s.repeatOf <= i).length / group.length
    const active = [...new Set(parts.slice(i, to).flatMap((t) => [...t]))]
    const label = !active.length
      ? incomplete
        ? 'unknown'
        : 'rest'
      : !density
        ? 'sustain'
        : !i && density < average * 0.8
          ? 'intro'
          : to === bars.length && i > 0 && density < average * 0.7
            ? 'outro'
            : recurrence >= 0.5 && density >= average
              ? 'chorus'
              : i > 0 && sections[i - 1].notes < average * 0.6 && density > average * 1.2
                ? 'drop'
                : i >= bars.length * 0.5 && !recurrence && density < average * 0.9
                  ? 'bridge'
                  : cuts.length === 2
                    ? 'unresolved'
                    : 'verse'
    return {
      from: i + 1,
      to,
      label,
      density: round(density),
      recurrence: round(recurrence),
      active,
      coverage: round(sum(coverage.slice(i, to)) / (to - i)),
      evidence: {
        boundary: textureCuts.get(i),
        onsets: sum(group.map((s) => s.notes)),
        returnBars: group.filter((s) => s.repeatOf && s.repeatOf <= i).map((s) => s.bar),
        cadences: changes.filter((c) => c.bar > i && c.bar <= to && c.cadence).map((c) => c.end),
      },
      confidence:
        label === 'unknown'
          ? 0
          : !density
            ? 1
            : label === 'unresolved'
              ? 0.2
              : label === 'verse'
                ? 0.35
                : round(0.5 + 0.35 * recurrence),
    }
  })
  // Phrase matching is invariant to a uniform transposition and independent of clip IDs.
  const memories = new Map<string, { bar: number; pitch: number }>()
  const phrases = arrangement.flatMap((section) => {
    const boundaries = [section.from]
    for (let bar = section.from + 1; bar <= section.to; bar++) {
      const j = bar - 1
      if (bar - boundaries.at(-1)! >= 4 || functions[j - 1].cadence || (!coverage[j - 1] && coverage[j]))
        boundaries.push(bar)
    }
    return boundaries.map((from, i) => {
      const to = (boundaries[i + 1] ?? section.to + 1) - 1
      const notes = barsOfEvents
        .slice(from - 1, to)
        .flat()
        .filter((e) => e.bar + 1 >= from && e.bar + 1 <= to && clock.barAt(e.at) === e.bar)
      const attacks = [...new Set(notes)].sort((a, b) => a.at - b.at || a.pitch - b.pitch)
      const first = attacks.find((e) => e.role !== 'rhythm')?.pitch ?? 0
      const start = clock.markers[from - 1].start
      const shape = attacks
        .slice(0, 1024)
        .map((e) =>
          [e.role, round(e.at - start), round(e.length), e.pitch - (e.role === 'rhythm' ? 0 : first)].join(
            '/',
          ),
        )
        .join(';')
      const previous = memories.get(shape)
      if (shape && !previous && attacks.length <= 1024) memories.set(shape, { bar: from, pitch: first })
      return {
        from,
        to,
        section: section.label,
        onsets: attacks.length,
        returnsTo: previous?.bar,
        transpose: previous ? first - previous.pitch : undefined,
        localKey: functions[from - 1].local,
        cadence: functions[to - 1].cadence,
      }
    })
  })
  // Match the first statement of a returning refrain as well as its reprises.
  // Keep the original evidence visible and avoid inventing a form for a uniform loop.
  const occurrences = new Map<string, number>()
  const form = arrangement.map((s, i) => {
    const returns = arrangement.filter(
      (q, j) =>
        j > i &&
        q.label === 'chorus' &&
        q.evidence.returnBars.filter((b) => {
          const origin = sections[b - 1].repeatOf!
          return origin >= s.from && origin <= s.to
        }).length >= Math.max(2, (q.to - q.from + 1) * 0.5),
    )
    const refrain =
      returns.length > 0 &&
      ['verse', 'drop'].includes(s.label) &&
      s.density >= average * 0.9 &&
      arrangement.some((o) => o.density < s.density * 0.85)
    const label = refrain ? 'chorus' : s.label
    const occurrence = (occurrences.get(label) ?? 0) + 1
    occurrences.set(label, occurrence)
    return {
      ...s,
      label,
      occurrence,
      confidence: refrain ? 0.65 : s.confidence,
      start: clock.markers[s.from - 1].start,
      end: clock.markers[s.to - 1].end,
      returnsAt: returns.map((r) => r.from),
    }
  })
  // Group nearly simultaneous notes across different parts. A drum pickup
  // after the last ensemble accent must not be called a wholly silent bar.
  const entries = new Map<string, number>()
  const attacks: { at: number; bar: number; ids: Set<string> }[] = []
  for (const e of sorted) {
    if (e.continuation) continue
    if (!entries.has(e.id)) entries.set(e.id, e.bar + 1)
    const last = attacks.at(-1)
    if (last && Math.abs(last.at - e.at) <= 0.06) last.ids.add(e.id)
    else attacks.push({ at: e.at, bar: e.bar + 1, ids: new Set([e.id]) })
  }
  const shared = attacks.filter((x) => x.ids.size >= Math.max(2, Math.ceil(entries.size * 0.6)))
  const final = shared.at(-1)
  let hits = 1
  const interval = final && shared.length >= 2 ? final.at - shared.at(-2)!.at : 0
  if (final && interval >= 0.5 && interval <= 8)
    for (let i = shared.length - 2; i >= 0; i--) {
      if (
        Math.abs(shared[i + 1].at - shared[i].at - interval) > 0.12 ||
        shared[i].ids.size !== final.ids.size ||
        [...final.ids].some((id) => !shared[i].ids.has(id))
      )
        break
      hits++
    }
  const restBars = parts.length - 1 - parts.findLastIndex((x) => x.size)
  const ending =
    final && hits >= 3 && interval >= 0.5 && interval <= 8 && final.bar >= bars.length - restBars - 1
      ? {
          hits,
          firstBar: shared.at(-hits)!.bar,
          lastBar: final.bar,
          intervalSteps: round(interval),
          laterOnsets: attacks.filter((x) => x.at > final.at).length,
          restBars,
        }
      : null
  return {
    entries: Array.from(entries, ([id, bar]) => ({ id, bar })),
    ending,
    form,
    phrases,
    harmony: functions,
    changes,
    arc,
    melody,
    groove,
    arrangement,
    tempo: bpm,
    method:
      'Event-boundary estimates require three pitch classes. Ranges are absolute sixteenths. Dense staggered figures use duration-weighted evidence. Boundaries use entries, register, density, recurrence and energy. Confidence is heuristic.',
  }
}

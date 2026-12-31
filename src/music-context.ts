import { fullTheme, type scoreMap } from './score-map.ts'
type MapView = ReturnType<typeof scoreMap>
const round = (n: number) => Math.round(n * 100) / 100

// Compare adjacent four-onset cells by contour and their relative inter-onset times.
// Retain bounded evidence for the UI even on large imported timelines.
export function thematicContext(score: MapView) {
  const music = score.music
  type Cell = {
    part: string
    start: number
    end: number
    root: number
    pattern: string
    duration: number
    shape: string
  }
  const first = new Map<string, Cell>()
  const cells: Cell[] = []
  for (const line of music.melody) {
    const ns = fullTheme(line.memory)
    for (let i = 0; i + 3 < ns.length; i++) {
      const a = ns[i],
        b = ns[i + 3],
        duration = b.at - a.at
      if (duration <= 0 || duration > 32) continue
      const tail = ns.slice(i + 1, i + 4)
      const pattern = tail.map((n) => n.pitch - a.pitch).join(',')
      if (pattern === '0,0,0') continue
      cells.push({
        part: line.id,
        start: a.at,
        end: b.at,
        root: a.pitch,
        duration,
        pattern,
        shape: tail.map((n) => Math.round((24 * (n.at - a.at)) / duration)).join(','),
      })
    }
  }
  cells.sort((a, b) => a.start - b.start)
  const echoes: {
    source: string
    target: string
    from: number
    at: number
    transpose: number
    timeRatio: number
    type: string
  }[] = []
  const recent = new Map<string, number>()
  let repeats = 0
  for (const c of cells) {
    const key = c.pattern + '@' + c.shape
    const original = first.get(key)
    if (!original) {
      first.set(key, c)
      continue
    }
    if (original.end >= c.start || c.start <= (recent.get(c.part) ?? -1)) continue
    recent.set(c.part, c.end)
    const transpose = c.root - original.root,
      timeRatio = round(c.duration / original.duration)
    repeats++
    if (echoes.length < 48)
      echoes.push({
        source: original.part,
        target: c.part,
        from: original.start,
        at: c.start,
        transpose,
        timeRatio,
        type:
          c.part !== original.part
            ? 'response'
            : timeRatio !== 1
              ? 'rhythmic variation'
              : transpose
                ? 'transposition'
                : 'repeat',
      })
  }
  const sections = music.form.map((f) => {
    const bars = music.arc.slice(f.from - 1, f.to)
    const power = bars.reduce((v, b) => v + b.activity, 0) / bars.length
    const tension = bars.flatMap((b) => (b.tension == null ? [] : [b.tension]))
    const mean = tension.length ? round(tension.reduce((s, v) => s + v, 0) / tension.length) : null
    const direction = round(bars.at(-1)!.activity - bars[0].activity)
    return {
      section: f.label,
      occurrence: f.occurrence,
      from: f.from,
      to: f.to,
      energy: round(power),
      change: direction,
      tension: mean,
      character:
        direction > 0.2
          ? 'rising'
          : direction < -0.2
            ? 'releasing'
            : mean != null && mean > 0.4
              ? 'tense'
              : power < 0.4
                ? 'sparse'
                : 'stable',
    }
  })
  const active = music.arc.filter((b) => b.onsets > 0)
  const unique = new Set(active.map((b) => b.signature)).size
  const repetition = active.length ? round((100 * (active.length - unique)) / active.length) : null
  const flags = [
    ...music.melody
      .filter((l) => l.unanswered > 1)
      .map((l) => ({
        code: 'unanswered leaps',
        target: l.id,
        evidence: l.unanswered,
        action: 'resolve the phrase',
      })),
    ...score.parts
      .filter((l) => l.mechanical)
      .map((l) => ({
        code: 'rigid attacks',
        target: l.id,
        evidence: l.notes,
        action: 'humanize performance',
      })),
    ...(repetition != null && repetition >= 65 && active.length >= 4
      ? [{ code: 'repeated bars', target: 'form', evidence: repetition, action: 'vary the final phrase' }]
      : []),
    ...(music.groove.kickBassPct != null && music.groove.kickBassPct < 30
      ? [
          {
            code: 'kick and bass separation',
            target: 'bass',
            evidence: music.groove.kickBassPct,
            action: 'check syncopation against kick',
          },
        ]
      : []),
  ]
  return {
    echoes,
    entries: music.entries,
    ending: music.ending,
    repeats,
    sections,
    flags,
    repeatedBarsPct: repetition,
    partial: score.partial,
  }
}

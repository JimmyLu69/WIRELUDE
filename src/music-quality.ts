import type { Project } from './types.ts'
import { fullTheme, type scoreMap } from './score-map.ts'
import { playability } from './feasibility.ts'
import { restore, summarizeVotes } from './preference.ts'
type Score = ReturnType<typeof scoreMap>
const pct = (n: number, d: number) => (d ? Math.max(0, Math.min(100, Math.round((100 * n) / d))) : null)
export function qualityCard(p: Project, before: Score, after: Score, intent: number, mix: number) {
  const lines = after.music.melody
  const tones = lines.reduce((n, l) => n + l.resolution.outside, 0)
  const resolved = lines.reduce((n, l) => n + l.resolution.resolved, 0)
  const mechanical = after.parts.filter((l) => l.mechanical).map((l) => l.id)
  const real = playability(p),
    checked = real.reduce((n, l) => n + l.notes, 0)
  const faults = real.reduce((n, l) => n + l.range + l.breath + l.technique + l.hands, 0)
  const phrases = after.music.phrases
  const activity = after.music.arc.map((a) => a.activity)
  const contrast = activity.length ? +(Math.max(...activity) - Math.min(...activity)).toFixed(3) : null
  const themes = before.music.melody.map((line) => {
    const part = lines.find((l) => l.id === line.id)
    const source = fullTheme(line.memory)
    const edited = part ? fullTheme(part.memory) : []
    const seen = new Map(edited.map((n) => [n.at, n]))
    const partial =
      before.partial ||
      after.partial ||
      source.length < line.totalOnsets ||
      edited.length < (part?.totalOnsets ?? 0)
    let rhythm = 0,
      kept = 0,
      intervals = 0
    for (const [i, n] of source.entries()) {
      const m = seen.get(n.at)
      if (!m) continue
      if (Math.abs(m.length - n.length) < 1e-5) {
        rhythm++
        if (m.pitch === n.pitch) kept++
      }
      const prev = source[i - 1]
      const other = prev && seen.get(prev.at)
      if (other && m.pitch - other.pitch === n.pitch - prev.pitch) intervals++
    }
    return {
      id: line.id,
      checked: source.length,
      total: line.totalOnsets,
      partial,
      coveragePct: pct(source.length, line.totalOnsets),
      retained: partial ? null : pct(kept, source.length),
      rhythmPct: partial ? null : pct(rhythm, source.length),
      intervalPct: partial ? null : pct(intervals, source.length - 1),
    }
  })
  const votes = restore()
  return {
    intent,
    melody: {
      themes,
      unansweredLeaps: lines.reduce((a, l) => a + l.unanswered, 0),
      resolved,
      tones,
      resolutionPct: pct(resolved, tones),
    },
    form: {
      phrases: phrases.length,
      contrast,
      cadences: after.music.changes.filter((c) => c.cadence).length,
      modulations: after.music.harmony.filter((c) => c.modulationCandidate).map((c) => c.bar),
      kickBassPct: after.music.groove.kickBassPct,
    },
    performance: { checked, flags: faults, playablePct: pct(checked - faults, checked), mechanical },
    mix,
    human: {
      scope: 'local ballot archive, not a rating of this take',
      n: votes.length,
      ...summarizeVotes(votes.map((v) => v.choice)),
    },
    partial: before.partial || after.partial || themes.some((t) => t.partial),
  }
}

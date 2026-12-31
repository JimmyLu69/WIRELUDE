import type { Project } from './types.ts'
import type { scoreMap } from './score-map.ts'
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
    const seen = new Map(part?.memory.map((n) => [n.at, n]))
    const kept = line.memory.filter((n) => {
      const m = seen.get(n.at)
      return m && m.pitch === n.pitch && Math.abs(m.length - n.length) < 1e-5
    })
    return { id: line.id, checked: line.memory.length, retained: pct(kept.length, line.memory.length) }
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
    partial: after.partial,
  }
}

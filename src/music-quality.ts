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
    let shared = 0,
      velocityDiff = 0
    const positions = new Map(edited.map((n, i) => [n.at, i]))
    let rhythm = 0,
      kept = 0,
      intervals = 0
    for (const [i, n] of source.entries()) {
      const m = seen.get(n.at)
      if (!m) continue
      shared++
      velocityDiff += Math.abs(m.v - n.v)
      if (Math.abs(m.length - n.length) < 1e-5) {
        rhythm++
        if (m.pitch === n.pitch) kept++
      }
      const prev = source[i - 1]
      const other = prev && seen.get(prev.at)
      if (
        other &&
        positions.get(m.at) === positions.get(other.at)! + 1 &&
        m.pitch - other.pitch === n.pitch - prev.pitch
      )
        intervals++
    }
    return {
      id: line.id,
      checked: source.length,
      total: line.totalOnsets,
      partial,
      coveragePct: pct(source.length, line.totalOnsets),
      retained: partial ? null : pct(kept, source.length),
      edited: edited.length,
      added: partial ? null : edited.length - shared,
      removed: partial ? null : source.length - shared,
      precisionPct: partial ? null : pct(kept, edited.length),
      recallPct: partial ? null : pct(kept, source.length),
      noteF1Pct: partial ? null : pct(2 * kept, source.length + edited.length),
      rhythmF1Pct: partial ? null : pct(2 * rhythm, source.length + edited.length),
      densityChangePct: partial ? null : Math.round((100 * (edited.length - source.length)) / source.length),
      velocityDeviation: partial || !shared ? null : +(velocityDiff / shared).toFixed(3),
      rhythmPct: partial ? null : pct(rhythm, source.length),
      intervalPct: partial ? null : pct(intervals, source.length - 1),
    }
  })
  const votes = restore()
  const measured = after.music.harmony.filter((b) => b.fit != null)
  const groove = after.music.groove
  const previous = new Set(before.music.melody.map((l) => l.id))
  return {
    intent,
    checks: {
      directionPass: intent === 100,
      completeScore: !before.partial && !after.partial,
      phrasing: {
        breaths: real.reduce((sum, l) => sum + l.breath, 0),
        technique: real.reduce((sum, l) => sum + l.technique, 0),
        range: real.reduce((sum, l) => sum + l.range, 0),
      },
      themes: after.music.themeTransfers.length,
      unchangedLines: themes.filter((t) => t.noteF1Pct === 100 && t.velocityDeviation === 0).length,
      changedLines: themes.filter((t) => t.noteF1Pct != null && t.noteF1Pct < 100).map((t) => t.id),
      ballotCount: votes.length,
    },
    melody: {
      themes,
      newVoices: lines.filter((l) => !previous.has(l.id)).map((l) => ({ id: l.id, added: l.totalOnsets })),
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
    harmony: {
      assessed: measured.length,
      fitPct: measured.length
        ? Math.round((100 * measured.reduce((a, b) => a + b.fit!, 0)) / measured.length)
        : null,
      unresolved: tones - resolved,
    },
    rhythm: {
      swingPct: groove.swingPct,
      offbeatPct: groove.offbeatPct,
      bassLagSteps: groove.bassLagSteps,
      attacks: after.sections.reduce((n, b) => n + b.notes, 0),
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

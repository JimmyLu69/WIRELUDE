import type { Project } from './types.ts'
import type { Passage } from './passage.ts'
import type { Change } from './cherry.ts'
import { conductor } from './conductor.ts'
import { scoreMap } from './score-map.ts'
import { qualityCard } from './music-quality.ts'
import { sameSettings } from './slot-parameters.ts'
import { features } from './taste.ts'

const round = (x: number) => Math.round(x * 100) / 100
type MapView = ReturnType<typeof scoreMap>
import { thematicContext } from './music-context.ts'
export function musicalReading(score: MapView) {
  const { music: m } = score
  const lines = m.melody.map((x) => ({
    part: x.id,
    resolution: x.resolution,
    theme: x.memory.slice(0, 12),
    contour: x.contour.slice(0, 12),
    motifs: x.motifs.slice(0, 4),
    leapsWithoutReturn: x.unanswered,
    stepwise: x.stepwisePct,
  }))
  return {
    context: thematicContext(score),
    handoffs: m.themeTransfers,
    sections: m.form.map(({ from, to, feature, detail, densityChange, peakBar, leadIds }) => ({
      from,
      to,
      feature,
      detail,
      densityChange,
      peakBar,
      leadIds,
    })),
    melodySelection: score.melodySelection,
    key: score.inferredKey,
    partial: score.partial,
    lines,
    mutedByAutomation: score.silentAutomation,
    phrases: m.phrases
      .map((f) => {
        const arc = m.arc.slice(f.from - 1, f.to),
          h = m.harmony.slice(f.from - 1, f.to)
        const movement = round(arc.at(-1)!.activity - arc[0].activity)
        const tension = h.flatMap((b) => (b.tension == null ? [] : [b.tension]))
        const density = round(f.onsets / arc.length)
        const tensionPeak = tension.length ? Math.max(...tension) : null
        const energy = arc.reduce((s, b) => s + b.activity, 0) / arc.length
        const cue = !density
          ? 'rest'
          : movement > 0.2
            ? 'build'
            : movement < -0.2
              ? 'release'
              : tensionPeak != null && tensionPeak > 0.38
                ? 'tension'
                : energy < 0.45
                  ? 'space'
                  : 'steady'
        return {
          ...f,
          cue,
          density,
          movement,
          tensionPeak,
          functions: h.map((b) => b.degree),
          modulation: h.filter((b) => b.modulationCandidate).map((b) => b.bar),
        }
      })
      .slice(0, 128),
  }
}

export function reviewDirections(
  p: Project,
  v: Project,
  plan: Passage[],
  rows: Change[],
  original: AudioBuffer,
  candidate: AudioBuffer,
  technical: number,
  preference: number,
  moves: import('./mix-moves.ts').MoveReading[] = [],
) {
  const clock = conductor(p.production?.timeline ?? { bars: p.patch?.bars ?? 8 }, p.bpm)
  const before = scoreMap(p),
    after = scoreMap(v)
  const rate = original.sampleRate
  const bars = clock.markers.map((m, i) => {
    const from = clock.at(m.start),
      to = clock.at(m.end)
    const first = Math.round(from * rate),
      last = Math.min(original.length, candidate.length, Math.round(to * rate))
    let energy = 0
    for (let c = 0; c < 2; c++) {
      const a = original.getChannelData(c),
        b = candidate.getChannelData(c)
      for (let k = first; k < last; k++) energy += (a[k] - b[k]) ** 2
    }
    return {
      bar: i + 1,
      seconds: round(from),
      deltaDb: round(10 * Math.log10(Math.max(1e-12, energy / (2 * Math.max(1, last - first))))),
      onsets: after.sections[i].notes - before.sections[i].notes,
      activity: round(after.music.arc[i].activity - before.music.arc[i].activity),
      chord: after.music.harmony[i].chord,
      cadence: after.music.harmony[i].cadence,
    }
  })
  const clauses = plan.map((o) => {
    const from = clock.barAt(o.from ?? 0) + 1,
      to = o.to == null ? bars.length : clock.barAt(o.to - 1e-5) + 1
    const inside = bars.slice(from - 1, to)
    const focus = inside.reduce((a, b) => (a.deltaDb >= b.deltaDb ? a : b))
    const changed = rows.filter((r) => {
      if (o.setting) return r.edit.op === 'production'
      const lane = p.production?.timeline?.lanes.find((l) => l.id === r.lane)
      const role = r.track === 'project' ? (lane?.from ?? lane?.source) : r.track
      return (
        (!o.drumKeys?.length || o.drumKeys.includes(r.pitch!)) &&
        (!o.targetLane || o.targetLane === r.lane) &&
        !!r.mixMove === !!o.mixer &&
        (r.step == null || (r.step >= (o.from ?? 0) && r.step < (o.to ?? Infinity))) &&
        (!o.parts?.length || o.parts.some((t) => t === role) || (r.track === 'project' && !lane?.from))
      )
    })
    const count = changed.reduce((n, x) => n + (x.movement?.count ?? 0), 0)
    const trims = changed.flatMap((x) => (x.movement?.trim ? [x.movement.trim] : []))
    const signal = o.mixer
      ? moves.findLast(
          (e) =>
            e.move.from === (o.from ?? 0) &&
            e.move.to === (o.to ?? clock.span) &&
            e.move.kind === o.mixer!.kind &&
            e.move.slot === o.mixer!.slot &&
            e.move.amount === o.mixer!.amount &&
            e.move.frequency === o.mixer!.frequency &&
            e.move.startHz === o.mixer!.startHz &&
            sameSettings(e.move.settings, o.mixer!.settings) &&
            o.parts?.includes(e.move.part) &&
            (!o.targetLane || o.targetLane === e.lane) &&
            JSON.stringify(o.drumKeys ?? []) === JSON.stringify(e.move.keys ?? []),
        )
      : undefined
    const intent = o.answer
      ? changed.length > 0
      : o.mixer
        ? (signal?.passed === true ||
            (signal?.move.kind === 'insert' &&
              signal.move.slot != null &&
              signal.move.amount ===
                p.production?.timeline?.lanes.find((l) => l.id === signal.lane)?.chain[signal.move.slot]
                  ?.amount &&
              !signal.move.settings &&
              p.production?.timeline?.lanes
                .find((l) => l.id === signal.lane)
                ?.moves?.some(
                  (m) =>
                    m.kind === 'insert' &&
                    m.slot === signal.move.slot &&
                    m.from === signal.move.from &&
                    m.to === signal.move.to &&
                    m.amount !== signal.move.amount,
                ))) &&
          changed.some(
            (x) =>
              x.mixMove?.kind === o.mixer!.kind &&
              x.mixMove.amount === o.mixer!.amount &&
              x.mixMove.frequency === o.mixer!.frequency,
          )
        : o.direction === 'denser' || o.direction === 'counterline'
          ? count > 0
          : o.direction === 'sparser' || o.direction === 'space'
            ? count < 0
            : o.direction === 'trim'
              ? trims.length > 0 && trims.every((t) => Math.sign(t) === Math.sign(o.gainDb!))
              : o.direction === 'rest'
                ? count < 0
                : changed.length > 0
    return {
      request: o.request,
      signal,
      lane: o.targetLane,
      expected: o.setting ?? o.mixer ?? o.gainDb,
      protectedBars: o.protectedBars,
      excluded: o.exclude,
      keys: o.drumKeys,
      action: o.setting
        ? 'source' in o.setting
          ? 'instrument'
          : 'reverb'
        : (o.mixer?.kind ?? o.direction ?? 'vary'),
      from,
      to,
      parts: o.parts,
      changes: changed.length,
      notesDelta: count,
      passed: intent && focus.deltaDb > -96,
      focus,
    }
  })
  const compliance = round((100 * clauses.filter((c) => c.passed).length) / clauses.length)
  const reading = musicalReading(after)
  const comparisons = reading.phrases.map(({ from, to }) => {
    const excerpt = (map: MapView) => {
      const span = map.sections.slice(from - 1, to)
      const line = span.flatMap((s) => s.melody).slice(0, 16)
      return {
        contour: line.slice(1).map((x, i) => x - line[i]),
        chords: span.map((s) => s.chord?.name ?? '—'),
        density: round(span.reduce((total, s) => total + s.notes, 0) / span.length),
      }
    }
    return { from, to, before: excerpt(before), after: excerpt(after) }
  })
  const steps = after.music.melody.reduce((n, v) => n + v.unanswered, 0)
  const cadence = after.music.harmony.filter((x) => x.cadence).length
  const craft = Math.max(0, 100 - 3 * steps - 2 * after.parts.filter((x) => x.mechanical).length)
  const mix = round(Math.max(0, 100 - technical * 4))
  const quality = qualityCard(v, before, after, compliance, mix)
  return {
    quality,
    compliance,
    craft,
    mix,
    preference,
    clauses,
    features: features(p, v),
    cadences: cadence,
    unansweredLeaps: steps,
    rank: round(
      0.5 * compliance +
        0.25 * mix +
        0.15 * craft +
        0.05 * (quality.performance.playablePct ?? craft) +
        0.05 * (quality.melody.resolutionPct ?? craft) +
        Math.max(-6, Math.min(6, preference)),
    ),
    comparisons,
    reading,
    method:
      'Heuristic. Compliance uses changed events and measured audio difference, craft counts unresolved leaps and rigid parts. Separate local ballot counts. Missing observations stay null.',
  }
}

import { sampleSession, type SampleProgress } from './sample-stream.ts'
import { conflicts } from './reference-selection.ts'
import type { MotifIndex } from './reference-distance.ts'
import { sourceNotes } from './production.ts'
import { applyEdits } from './core.ts'
import { conductor } from './conductor.ts'
import { renderSong } from './song-render.ts'
import { bound, describeReference, type Style } from './reference-style.ts'
import { openStyle, referenceSketch, restoreTake, type Direction } from './reference-sketch.ts'
import { mean } from './reference-rhythm.ts'
import type { Project } from './types.ts'

type Sketch = ReturnType<typeof referenceSketch>
const similarity = (errors: number[]) => Math.round(100 * (1 - bound(mean(errors.map(Math.abs)))))
export function compareStyles(target: Style, measured: Style) {
  const ref = target.detail,
    obs = measured.detail
  const r = target.rhythm,
    o = measured.rhythm
  const tempo =
    target.bpm && measured.bpm
      ? Math.min(1, Math.abs(Math.log2(target.bpm / measured.bpm)))
      : target.bpm
        ? 0.5
        : 0
  const gap = (a: number[], b: number[]) => mean(a.map((v, i) => Math.abs(v - b[i])))
  const colors = ['major7', 'dominant7', 'minor7', 'sus2', 'sus4', 'ninth', 'hold'] as const
  const families = ['keys', 'bass', 'strings', 'winds', 'guitar', 'synth'] as const
  const formError =
    ref && obs
      ? mean(
          ref.form.map((f, i) => {
            const v = obs.form[i]
            return (
              Number(f.role !== v.role) * 0.3 +
              Number(f.repeat !== v.repeat) * 0.35 +
              0.35 * Math.abs(f.change - v.change)
            )
          }),
        )
      : 0
  const sections =
    ref?.sections && obs?.sections
      ? mean(
          Array.from({ length: 32 }, (_, i) => {
            const a = ref.sections!.findLast((s) => s.start <= i / 32)!,
              b = obs.sections!.findLast((s) => s.start <= i / 32)!
            return (
              0.35 * Number(a.role !== b.role) +
              0.35 * Number(a.color !== b.color) +
              0.3 * Math.abs(a.energy - b.energy)
            )
          }),
        )
      : 0
  const components = {
    rhythm: similarity([
      tempo,
      target.syncopation - measured.syncopation,
      target.activity - measured.activity,
      ...(ref?.backing && obs?.backing
        ? (['bassMotion', 'offbeat', 'pulse'] as const).map((k) =>
            gap(
              ref.backing!.map((b) => b[k]),
              obs.backing!.map((b) => b[k]),
            ),
          )
        : []),
      ...(r && o
        ? [
            4 * (r.swing - o.swing),
            r.triplet - o.triplet,
            ...(r.division && o.division ? [+(r.division !== o.division)] : []),
            2 * gap(r.accents, o.accents),
            4 * gap(r.speed, o.speed),
            ...(r.feel && o.feel
              ? [
                  gap(r.feel.weights, o.feel.weights),
                  5 * gap(r.feel.offsets, o.feel.offsets),
                  5 * (r.feel.bassDelay - o.feel.bassDelay),
                ]
              : []),
            ...(r.certainty > 0.24 ? [r.meter === o.meter ? 0 : 1] : []),
          ]
        : []),
    ]),
    harmony: similarity([
      target.minor - measured.minor,
      ...(ref && obs
        ? [
            ref.harmony.seventh - obs.harmony.seventh,
            ref.harmony.extension - obs.harmony.extension,
            ref.harmony.rate - obs.harmony.rate,
            ref.harmony.modulation - obs.harmony.modulation,
            ref.harmony.cadence - obs.harmony.cadence,
            Math.min(
              1,
              colors.reduce((v, k) => v + Math.abs((ref.harmony[k] ?? 0) - (obs.harmony[k] ?? 0)), 0),
            ),
            ref.harmony.confidence - obs.harmony.confidence,
          ]
        : []),
    ]),
    tone: similarity([
      target.bass - measured.bass,
      target.bright - measured.bright,
      ...(ref && obs
        ? [
            ref.palette.sustain - obs.palette.sustain,
            ...(ref.backing && obs.backing
              ? (['layers', 'sustain'] as const).map((k) =>
                  gap(
                    ref.backing!.map((b) => b[k]),
                    obs.backing!.map((b) => b[k]),
                  ),
                )
              : []),
            ...(ref.lines && obs.lines
              ? (['motion', 'short', 'center'] as const).map((k) =>
                  gap(
                    ref.lines!.map((b) => b[k]),
                    obs.lines!.map((b) => b[k]),
                  ),
                )
              : []),
            ...(ref.phrasing && obs.phrasing
              ? (['center', 'motion', 'span', 'leaps', 'short', 'turns', 'burst'] as const).map(
                  (k) => ref.phrasing![k] - obs.phrasing![k],
                )
              : []),
            ...(ref.color && obs.color
              ? (['hollow', 'brilliance', 'decay', 'lowPulse'] as const).map(
                  (k) => ref.color![k] - obs.color![k],
                )
              : []),
            ref.palette.drums - obs.palette.drums,
            ref.palette.register - obs.palette.register,
            ...families.map((k) => ref.palette[k] - obs.palette[k]),
          ]
        : []),
    ]),
    structure: similarity([
      gap(target.energy, measured.energy),
      mean(target.energy.map((e, i) => +(e < 0.023 !== measured.energy[i] < 0.023))),
      2 * formError,
      sections,
    ]),
    dynamics: similarity([
      target.contrast - measured.contrast,
      ...(ref && obs ? [ref.mix.compression - obs.mix.compression] : []),
    ]),
    mix: similarity([
      target.width - measured.width,
      ...(ref && obs
        ? [
            ref.mix.space - obs.mix.space,
            ref.mix.drive - obs.mix.drive,
            ref.mix.sub - obs.mix.sub,
            ref.mix.body - obs.mix.body,
            ref.mix.low - obs.mix.low,
          ]
        : []),
    ]),
  }
  return { components, score: Number(mean(Object.values(components)).toFixed(2)) }
}

function excerpt(project: Project, style: Style, center: number, seconds: number) {
  const timeline = project.production!.timeline!
  const clock = conductor(timeline, project.bpm)
  const rate = 24000
  const span = Math.round(rate * clock.duration)
  const frames = Math.min(span, rate * seconds)
  const section = (i: number) => clock.at(clock.markers[(i * timeline.bars) / 8]?.start ?? clock.span)
  const start = Math.round(
    Math.max(0, Math.min(span - frames, ((section(center) + section(center + 1)) * rate) / 2 - frames / 2)),
  )
  const bins = Array.from({ length: 8 }, (_, i) => {
    const time = (start + ((i + 0.5) * frames) / 8) / rate
    return Math.floor((clock.barAt(clock.step(time)) * 8) / timeline.bars)
  })
  const energy = bins.map((i) => style.energy[i])
  const target = {
    ...style,
    energy,
    rhythm: style.rhythm ? { ...style.rhythm, speed: bins.map((i) => style.rhythm!.speed[i]) } : undefined,
    detail: style.detail
      ? {
          ...style.detail,
          form: bins.map((i) => style.detail!.form[i]),
          sections: undefined,
          lines: style.detail.lines && bins.map((i) => style.detail!.lines![i]),
          backing: style.detail.backing && bins.map((i) => style.detail!.backing![i]),
        }
      : undefined,
  }
  if (target.bpm && style.rhythm)
    target.bpm = Math.round(target.bpm * mean(bins.map((i) => style.rhythm!.speed[i])))
  return {
    target,
    opts: { rate, window: { start, frames, mix: true } },
    seconds: frames / rate,
    start: start / rate,
  }
}
function passages(project: Project, style: Style) {
  const loud = style.energy.indexOf(Math.max(...style.energy))
  const other = style.energy
    .map((v, i) => ({ i, v }))
    .filter(({ i, v }) => Math.abs(i - loud) > 1 && v > 0.09 && style.detail?.form[i].role !== 'rest')
    .sort((a, b) => a.v - b.v)[0]
  if (other && style.energy[loud] - other.v > 0.19) {
    const a = excerpt(project, style, loud, 3),
      b = excerpt(project, style, other.i, 3)
    if (Math.abs(a.start - b.start) >= 3) return [a, b]
  }
  return [excerpt(project, style, loud, 6)]
}
// The score pass reads the full arrangement without rendering its audio.
export function inspectScore(p: Project, target: Style) {
  const timeline = p.production!.timeline!,
    clock = conductor(timeline, p.bpm)
  const bars = Array.from({ length: timeline.bars }, () => ({
    drums: 0,
    melody: 0,
    bass: 0,
    pad: 0,
    extra: 0,
    power: 0,
  }))
  for (const [i, l] of timeline.lanes.entries())
    for (const c of l.clips)
      for (const n of sourceNotes(p, l, c)) {
        const b = bars[clock.barAt(c.at + n.step)]
        if (!b) continue
        const part = i > 3 ? 'extra' : l.from === 'lead' ? 'melody' : (l.from ?? 'extra')
        b[part]++
        b.power += n.velocity * n.velocity
      }
  const peak = Math.max(1e-7, ...bars.map((b) => b.power))
  const errors = bars.map((b, i) => {
    const t = (i + 0.5) / bars.length,
      j = Math.floor(t * 8)
    const span = target.detail?.sections?.findLast((s) => s.start <= t)
    const f = span ?? target.detail?.form[j]
    const energy = span?.energy ?? target.energy[j]
    const silence = energy < 0.023
    const roles = f ? [f.drums > 0.12, f.bass > 0.015, f.melody > 0.16, f.chords > 0.26] : []
    const active = [b.drums, b.bass, b.melody, b.pad]
    const layers = mean(roles.map((r, k) => +((r && !silence) !== active[k] > 0)))
    return {
      form: Math.abs(energy - Math.sqrt(b.power / peak)),
      layers,
      density: Math.abs((silence ? 0 : target.activity) - bound(b.drums / 20)),
      notes: active.reduce((v, n) => v + n, 0) + b.extra,
    }
  })
  return {
    bars: bars.length,
    notes: errors.reduce((a, b) => a + b.notes, 0),
    form: similarity(errors.map((e) => e.form)),
    entries: similarity(errors.map((e) => e.layers)),
    density: similarity(errors.map((e) => e.density)),
  }
}
const changes = [
  'harmony',
  'melody',
  'orchestration',
  'bass',
  'width',
  'bright',
  'activity',
  'contrast',
  'headroom',
] as const
export type Correction = (typeof changes)[number]
export function adjust(sketch: Sketch, kind: Correction, delta: number, target: Style) {
  const result = structuredClone(sketch)
  const prod = result.edits.find((e) => e.op === 'production')!.value!
  const lanes = prod.timeline!.lanes
  const size = Math.max(-1, Math.min(1, delta * 1.6))
  if (['harmony', 'melody', 'activity', 'orchestration'].includes(kind) && target.detail && target.rhythm) {
    const profile = structuredClone(target)
    const h = profile.detail!.harmony
    if (kind === 'harmony') {
      h.seventh = bound(h.seventh + size)
      h.extension = Math.min(h.seventh, bound(h.extension + size * 0.75))
      h.ninth = Math.min(h.extension, h.ninth ?? 0)
      h.rate = bound(h.rate + size * 0.2)
    }
    if (kind === 'activity' || kind === 'melody') {
      profile.activity = bound(profile.activity + size)
      for (const f of [...profile.detail!.form, ...(profile.detail!.sections ?? [])]) {
        f.density = bound(f.density + size)
        if (kind === 'melody') f.melody = bound(f.melody + size)
      }
      if (kind === 'activity' && size < 0 && profile.rhythm!.division === 4) profile.rhythm!.division = 2
    }
    const dir =
      kind === 'orchestration' || kind === 'activity' ? (size > 0 ? 'driving' : 'sparse') : sketch.direction
    const next = referenceSketch(profile, sketch.seed, dir, sketch.bars)
    const other = next.edits.find((e) => e.op === 'production')!.value!.timeline!.lanes
    if (kind === 'orchestration') {
      lanes.splice(4, lanes.length - 4, ...other.slice(4))
      result.instruments = lanes.map((l) => l.source)
    } else {
      const part = kind === 'harmony' ? 'pad' : kind === 'melody' ? 'lead' : 'drums'
      lanes.find((l) => l.from === part)!.clips = other.find((l) => l.from === part)!.clips
      result.phrases.forEach((phrase, i) => {
        phrase[part] = next.phrases[i][part]
      })
      result.notes[part] = next.notes[part]
      for (const edit of result.edits)
        if (edit.op === 'replace' && edit.track === part) edit.notes = next.notes[part]
    }
    return result
  }
  for (const l of lanes) {
    if (kind === 'bass' && l.from === 'bass') l.volume *= 1 + 0.35 * size
    if (kind === 'activity' && l.from === 'drums') l.volume *= 1 + 0.32 * size
    if (kind === 'width' && l.from !== 'bass' && l.from !== 'drums') {
      l.pan = Math.max(-0.86, Math.min(0.86, l.pan * (1 + 0.6 * size)))
      l.room = bound(l.room + 0.13 * size)
    }
    if (kind === 'headroom') l.volume *= delta
  }
  if (kind === 'bright')
    prod.master.push({ kind: 'equalizer', frequency: 3400, gain: size * 4, q: 0.75, amount: 0.8 })
  if (kind === 'contrast') {
    const compressor = prod.master.find((f) => f.kind === 'compressor')
    if (!compressor && size < 0) prod.master.push({ kind: 'compressor', amount: -size * 0.38 })
    else
      for (const l of lanes)
        for (const f of l.chain) if (f.kind === 'compressor') f.amount = bound(f.amount - 0.25 * size)
  }
  return result
}

export async function refineReference(
  project: Project,
  target: Style,
  original: Sketch,
  passes = 2,
  signal?: AbortSignal,
  notify?: (progress: SampleProgress) => void,
  guards: MotifIndex[] = [],
) {
  const samples = sampleSession(signal, notify)
  const first = applyEdits(project, original.edits)
  const ranges = passages(first, target)
  const range = ranges[0]
  const started = performance.now()
  let renderMs = 0,
    analysisMs = 0
  async function evaluate(p: Project) {
    const scorecard = inspectScore(p, target)
    const windows = []
    for (const part of ranges) {
      signal?.throwIfAborted()
      const start = performance.now()
      const audio = await renderSong(p, { ...part.opts, signal, samples })
      const heard = performance.now()
      renderMs += heard - start
      signal?.throwIfAborted()
      let peak = 0
      for (let c = 0; c < audio.numberOfChannels; c++) {
        const x = audio.getChannelData(c)
        for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
      }
      if (!Number.isFinite(peak) || peak < 1e-5) throw Error('No measurable output in the selected passage')
      const measured = describeReference(audio).profile
      const match = compareStyles(part.target, measured)
      windows.push({ peak, measured, ...match })
      analysisMs += performance.now() - heard
    }
    const measured = windows[0].measured
    const peak = Math.max(...windows.map((w) => w.peak))
    const components = { ...windows[0].components }
    for (const k of Object.keys(components) as (keyof typeof components)[])
      components[k] = Math.round(mean(windows.map((w) => w.components[k])))
    const arrangement = Math.round(
      mean([
        components.rhythm,
        components.harmony,
        components.tone,
        components.structure,
        scorecard.form,
        scorecard.entries,
        scorecard.density,
      ]),
    )
    const mix = Math.round(mean([components.mix, components.dynamics]))
    const score = Number((0.7 * arrangement + 0.3 * mix).toFixed(2))
    return {
      measured,
      report: {
        score,
        components,
        peak,
        bpm: measured.bpm,
        meter: measured.rhythm?.meter,
        scorecard,
        arrangement,
        mix,
      },
    }
  }
  let best = original,
    trial = await evaluate(first)
  const before = trial.report
  const attempts: { kind: Correction; score: number; peak: number; kept: boolean }[] = []
  for (let i = 0; i < Math.min(3, Math.max(0, Math.floor(passes))); i++) {
    const { measured, report } = trial
    const candidates = changes
      // A saved style cannot carry the private rejection index. Keep the
      // selected lead when refining without the original audio in that case.
      .filter((k) => k !== 'headroom')
      .filter((k) => !(k === 'melody' && target.detail?.lines && !guards.length))
      .filter((k) => !attempts.some((a) => a.kind === k))
      .map((k) => {
        const a = range.target.detail,
          b = measured.detail
        const delta =
          k === 'harmony'
            ? a && b && a.harmony.confidence > 0.18
              ? a.harmony.seventh - b.harmony.seventh
              : 0
            : k === 'melody'
              ? a && b
                ? mean(a.form.map((s) => s.melody)) - mean(b.form.map((s) => s.melody))
                : 0
              : k === 'orchestration'
                ? a && b
                  ? a.palette.sustain - b.palette.sustain
                  : 0
                : range.target[k] - measured[k]
        return { kind: k, delta }
      })
    const move =
      report.peak > 0.95
        ? { kind: 'headroom' as const, delta: 0.87 / report.peak }
        : candidates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
    if (!move || Math.abs(move.delta) < 0.035) break
    const next = adjust(best, move.kind, move.delta, target)
    if (move.kind === 'melody' && conflicts(next, guards)) {
      attempts.push({ kind: move.kind, score: report.score, peak: report.peak, kept: false })
      continue
    }
    const tested = await evaluate(applyEdits(project, next.edits))
    const { score, peak } = tested.report
    const protectedMatch = Object.entries(report.components).every(
      ([k, v]) => v < 85 || tested.report.components[k as keyof typeof report.components] >= v - 4,
    )
    const kept =
      protectedMatch && peak <= 0.96 && score >= report.score && (score > report.score || report.peak > 0.95)
    attempts.push({ kind: move.kind, score, peak, kept })
    if (kept) {
      trial = tested
      best = next
    }
  }
  return {
    best,
    report: {
      before,
      after: trial.report,
      attempts,
      start: range.start,
      seconds: ranges.reduce((v, r) => v + r.seconds, 0),
      windows: ranges.map(({ start, seconds }) => ({ start, seconds })),
      timing: {
        totalMs: Math.round(performance.now() - started),
        renderMs: Math.round(renderMs),
        analysisMs: Math.round(analysisMs),
        lastSampleMs: Math.round(samples.progress.loadEnd),
        decodeWorkMs: Math.round(samples.progress.decodeMs),
        memoryHits: samples.progress.cacheHits,
        samples: samples.progress.done,
        bytes: samples.progress.bytes,
      },
    },
  }
}
export async function referenceProposal(
  p: Project,
  recipe: string,
  direction: Direction = 'balanced',
  passes = 2,
) {
  const saved = openStyle(recipe)
  const { profile, bars } = saved
  const take = restoreTake(saved, direction)
  const { best, report } = await refineReference(p, profile, take, passes)
  return { direction, bars, report, instruments: best.instruments, edits: best.edits }
}

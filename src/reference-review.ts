import { applyEdits } from './core.ts'
import { conductor } from './conductor.ts'
import { renderSong } from './song-render.ts'
import { bound, describeReference, type Style } from './reference-style.ts'
import { openStyle, referenceSketch, type Direction } from './reference-sketch.ts'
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
  const components = {
    rhythm: similarity([
      tempo,
      target.syncopation - measured.syncopation,
      target.activity - measured.activity,
      ...(r && o
        ? [
            4 * (r.swing - o.swing),
            r.triplet - o.triplet,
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
            ref.palette.drums - obs.palette.drums,
            ref.palette.register - obs.palette.register,
          ]
        : []),
    ]),
    structure: similarity(
      target.energy.flatMap((e, i) => [e - measured.energy[i], +(e < 0.023 !== measured.energy[i] < 0.023)]),
    ),
    dynamics: similarity([
      target.contrast - measured.contrast,
      ...(ref && obs ? [ref.mix.compression - obs.mix.compression] : []),
    ]),
    mix: similarity([
      target.width - measured.width,
      ...(ref && obs ? [ref.mix.space - obs.mix.space, ref.mix.drive - obs.mix.drive] : []),
    ]),
  }
  return { components, score: Number(mean(Object.values(components)).toFixed(2)) }
}

function excerpt(project: Project, style: Style) {
  const timeline = project.production!.timeline!
  const clock = conductor(timeline, project.bpm)
  const rate = 24000
  const span = Math.round(rate * clock.duration)
  const frames = Math.min(span, rate * 6)
  const center = style.energy.indexOf(Math.max(...style.energy))
  const section = (i: number) => clock.at(clock.markers[(i * timeline.bars) / 8]?.start ?? clock.span)
  const start = Math.round(
    Math.max(0, Math.min(span - frames, ((section(center) + section(center + 1)) * rate) / 2 - frames / 2)),
  )
  const bins = Array.from({ length: 8 }, (_, i) => {
    const time = (start + ((i + 0.5) * frames) / 8) / rate
    return Math.floor((clock.barAt(clock.step(time)) * 8) / timeline.bars)
  })
  const energy = bins.map((i) => style.energy[i])
  const target = { ...style, energy }
  if (target.bpm && style.rhythm)
    target.bpm = Math.round(target.bpm * mean(bins.map((i) => style.rhythm!.speed[i])))
  return {
    target,
    opts: { rate, window: { start, frames, mix: true } },
    seconds: frames / rate,
    start: start / rate,
  }
}
const changes = ['bass', 'width', 'bright', 'activity', 'contrast', 'headroom'] as const
export type Correction = (typeof changes)[number]
function adjust(sketch: Sketch, kind: Correction, delta: number) {
  const result = structuredClone(sketch)
  const prod = result.edits.find((e) => e.op === 'production')!.value!
  const lanes = prod.timeline!.lanes
  const size = Math.max(-1, Math.min(1, delta * 1.6))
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
) {
  const first = applyEdits(project, original.edits)
  const range = excerpt(first, target)
  async function evaluate(p: Project) {
    const audio = await renderSong(p, { ...range.opts, signal })
    signal?.throwIfAborted()
    let peak = 0
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const x = audio.getChannelData(c)
      for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
    }
    if (!Number.isFinite(peak) || peak < 1e-5) throw Error('No measurable output in the selected passage')
    const measured = describeReference(audio).profile
    const match = compareStyles(range.target, measured)
    return { measured, report: { ...match, peak, bpm: measured.bpm, meter: measured.rhythm?.meter } }
  }
  let best = original,
    trial = await evaluate(first)
  const before = trial.report
  const attempts: { kind: Correction; score: number; peak: number; kept: boolean }[] = []
  for (let i = 0; i < Math.min(3, Math.max(0, Math.floor(passes))); i++) {
    const { measured, report } = trial
    const candidates = changes
      .filter((k) => k !== 'headroom')
      .filter((k) => !attempts.some((a) => a.kind === k))
      .map((k) => ({ kind: k, delta: range.target[k] - measured[k] }))
    const move =
      report.peak > 0.95
        ? { kind: 'headroom' as const, delta: 0.87 / report.peak }
        : candidates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
    if (!move || Math.abs(move.delta) < 0.035) break
    const next = adjust(best, move.kind, move.delta)
    const tested = await evaluate(applyEdits(project, next.edits))
    const { score, peak } = tested.report
    const kept = peak <= 0.96 && score >= report.score && (score > report.score || report.peak > 0.95)
    attempts.push({ kind: move.kind, score, peak, kept })
    if (kept) {
      trial = tested
      best = next
    }
  }
  return {
    best,
    report: { before, after: trial.report, attempts, start: range.start, seconds: range.seconds },
  }
}
export async function referenceProposal(
  p: Project,
  recipe: string,
  direction: Direction = 'balanced',
  passes = 2,
) {
  const { profile, seed, bars } = openStyle(recipe)
  const take = referenceSketch(profile, seed, direction, bars)
  const { best, report } = await refineReference(p, profile, take, passes)
  return { direction, bars, report, instruments: best.instruments, edits: best.edits }
}

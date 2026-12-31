// Original measurement exercises. No commercial samples, recordings or melody transcriptions.
import { encodeWav } from '../src/audio.ts'
import { wav64 } from '../src/mix-feedback.ts'
import { describeReference, tempo } from '../src/reference-style.ts'
import { openStyle, referenceSketch, styleFile } from '../src/reference-sketch.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { conductor } from '../src/conductor.ts'
import { sourceNotes } from '../src/production.ts'
import { selectTakes, screen, writing } from '../src/reference-selection.ts'
import { refineReference, compareStyles } from '../src/reference-review.ts'
import { renderSong } from '../src/song-render.ts'

import { sr, cases, exercise } from './reference-exercises.js'
// Independent signal checks. Do not reuse the candidate score as a quality gate.
function signal(buf) {
  const l = buf.getChannelData(0),
    r = buf.getChannelData(1)
  let peak = 0,
    energy = 0,
    side = 0,
    zc = 0
  for (let i = 0; i < l.length; i++) {
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
    energy += l[i] ** 2 + r[i] ** 2
    side += (l[i] - r[i]) ** 2
    if (i && l[i] >= 0 !== l[i - 1] >= 0) zc++
  }
  return {
    peak,
    rms: Math.sqrt(energy / (2 * l.length)),
    side: Math.sqrt(side / (energy || 1)),
    zc: zc / buf.duration,
  }
}
const round = (v) => Number(v.toFixed(3))
window.referenceCases = cases.map((c) => c.id)
window.referenceBench = async (id, blind = false) => {
  const spec = cases.find((c) => c.id === id)
  const source = exercise(spec)
  const { profile: style, guard } = describeReference(source)
  const guards = guard?.exact.size ? [guard] : []
  const { detail: d, rhythm: r } = style
  const recipe = styleFile({ ...style, bpm: tempo(style) }, 8, 261231)
  const { profile, bars, seed } = openStyle(recipe)
  const sketch = referenceSketch(profile, seed, 'balanced', bars)
  const project = applyEdits(demoProject(), sketch.edits)
  const timeline = project.production.timeline,
    clock = conductor(timeline, project.bpm)
  const count = timeline.lanes.length
  const events = timeline.lanes.map((l) => sourceNotes(project, l, l.clips[0]))
  const pad = events[3]
  const first = pad.filter((n) => !n.step)
  const num = events.reduce((n, a) => n + a.length, 0)
  const output = await renderSong(project, { rate: sr, window: { start: 0, frames: sr * 3, mix: true } })
  const measured = signal(output)
  const selected = selectTakes(profile, 8, seed, guards)[0]
  const { independence, compared, hits } = screen(selected, guards)
  const { musicality } = writing(selected, profile)
  const window = await renderSong(applyEdits(demoProject(), selected.edits), {
    rate: sr,
    window: { start: 0, frames: sr * 3, mix: true },
  })
  const match = compareStyles(
    describeReference(
      (() => {
        const head = new AudioBuffer({ numberOfChannels: 2, sampleRate: sr, length: sr * 3 })
        for (let c = 0; c < 2; c++) head.getChannelData(c).set(source.getChannelData(c).subarray(0, sr * 3))
        return head
      })(),
    ).profile,
    describeReference(window).profile,
  )
  const quality = {
    style: match.score,
    confidence: match.confidence,
    coverage: match.coverage,
    independence,
    musicality,
    compared,
    conflicts: hits.size,
    signal: signal(window),
  }
  let clips
  if (blind) {
    const legacy = referenceSketch({ ...profile, rhythm: undefined, detail: undefined }, seed, 'balanced', 8)
    const control = await renderSong(applyEdits(demoProject(), legacy.edits), {
      rate: sr,
      window: { start: 0, frames: sr * 3, mix: true },
    })
    const normalize = async (buf) => {
      const excerpt = new AudioBuffer({ numberOfChannels: 2, length: sr * 3, sampleRate: sr })
      for (let i = 0; i < 2; i++)
        excerpt.getChannelData(i).set(buf.getChannelData(i).subarray(0, excerpt.length))
      const levels = signal(excerpt)
      const gain = Math.min(0.45 / levels.peak, 0.036 / levels.rms)
      for (let i = 0; i < 2; i++) {
        const x = excerpt.getChannelData(i)
        for (let j = 0; j < x.length; j++) x[j] *= gain * Math.min(1, (x.length - j) / 480)
      }
      return wav64(encodeWav(excerpt))
    }
    clips = await Promise.all([source, control, window].map(normalize))
  }
  const report =
    id === 'jazz'
      ? (await refineReference(demoProject(), profile, selected, 2, undefined, undefined, guards)).report
      : undefined
  const hats = events[0].filter((n) => n.pitch === 42)
  const stable =
    JSON.stringify(sketch.phrases) === JSON.stringify(referenceSketch(style, seed, 'balanced', 8).phrases)
  return {
    clips,
    quality,
    id,
    bpm: style.bpm,
    swing: round(r.swing),
    triplet: r.triplet,
    meter: r.meter,
    sub: round(d.mix.sub),
    seventh: round(d.harmony.seventh),
    extensions: round(d.harmony.extension),
    keys: round(d.palette.keys),
    guitar: round(d.palette.guitar),
    strings: round(d.palette.strings),
    energy: style.energy.map(round),
    roles: d.form.map((s) => s.role),
    voices: sketch.instruments,
    fx: project.production.master.map((f) => f.kind),
    first: first.length,
    grid: hats.slice(0, 4).map((n) => round(n.step)),
    duration: round(clock.duration),
    lanes: count,
    events: num,
    stable,
    signal: measured,
    report,
  }
}

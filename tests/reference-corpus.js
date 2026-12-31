// Original measurement exercises. No commercial samples, recordings or melody transcriptions.
import { encodeWav } from '../src/audio.ts'
import { wav64 } from '../src/mix-feedback.ts'
import { describeReference, tempo } from '../src/reference-style.ts'
import { openStyle, referenceSketch, styleFile } from '../src/reference-sketch.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { conductor } from '../src/conductor.ts'
import { sourceNotes } from '../src/production.ts'
import { refineReference } from '../src/reference-review.ts'
import { renderSong } from '../src/song-render.ts'

const sr = 24000
const cases = [
  { id: 'jazz', bpm: 120, sub: 0.667, hz: 920, chord: [0, 4, 7, 11, 14], bass: 92, width: 0.24 },
  { id: 'electronic', bpm: 128, sub: 0.5, hz: 5200, chord: [0, 3, 7], bass: 43, width: 0.13 },
  { id: 'rock', bpm: 120, hz: 2800, chord: [0, 7, 12], bass: 98, width: 0.35 },
  { id: 'symphonic', bpm: 100, meter: 3, hz: 820, chord: [0, 3, 7, 12], bass: 130, width: 0.86 },
  { id: 'lo-fi', bpm: 84, sub: 0.6, hz: 390, chord: [0, 3, 7, 10], bass: 81, width: 0.12 },
  { id: 'game', bpm: 120, triple: true, hz: 2300, chord: [0, 4, 7], bass: 110, width: 0.52 },
]
function exercise(spec) {
  const { id, bpm, sub, hz, chord, bass, width, meter = 4, triple } = spec
  const pulse = 60 / bpm
  const length = Math.round(8 * meter * pulse * sr)
  const buf = new AudioBuffer({ numberOfChannels: 2, sampleRate: sr, length })
  const x = buf.getChannelData(0),
    y = buf.getChannelData(1)
  const tone = (t, hz, g, duration, decay, side = 0) => {
    const a = Math.round(t * sr)
    for (let j = 0; j < duration * sr && a + j < length; j++) {
      const v =
        g *
        Math.sin((2 * Math.PI * hz * j) / sr) *
        Math.exp((-decay * j) / sr) *
        Math.min(1, (duration * sr - j) / 120)
      x[a + j] += v * (1 - side)
      y[a + j] += v * (1 + side)
    }
  }
  for (let bar = 0; bar < 8; bar++) {
    const t = bar * meter * pulse
    const level =
      id === 'symphonic'
        ? 0.32 + 0.09 * bar
        : id === 'electronic' && bar === 4
          ? 0.37
          : id === 'game' && bar === 3
            ? 0.55
            : 0.86
    const base = 196 * 2 ** ([0, 5, 2, 7][bar % 4] / 12)
    for (const [i, n] of chord.entries()) {
      const f = base * 2 ** (n / 12)
      tone(t, f, level * 0.034, meter * pulse, id === 'rock' ? 1.3 : 0.13, i % 2 ? width : -width)
      if (id === 'rock') tone(t, 3 * f, level * 0.012, meter * pulse, 1.8)
    }
    for (let k = 0; k < meter; k++) {
      const at = t + k * pulse
      tone(at, bass, level * (id === 'electronic' ? 0.18 : 0.042), pulse, id === 'electronic' ? 6 : 4)
      tone(at, hz, level * (triple ? (k % 2 ? 0.46 : 0.82) : k ? 0.51 : 0.87), 0.086, 64)
      if (sub) tone(at + sub * pulse, hz * 0.87, level * 0.285, 0.082, 64)
      if (triple) for (const u of [1 / 3, 2 / 3]) tone(at + u * pulse, hz * 0.92, level * 0.24, 0.055, 85)
    }
  }
  return buf
}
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
  const style = describeReference(source).profile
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
    clips = await Promise.all([source, control, output].map(normalize))
  }
  const report = id === 'jazz' ? (await refineReference(demoProject(), profile, sketch, 2)).report : undefined
  const hats = events[0].filter((n) => n.pitch === 42)
  const stable =
    JSON.stringify(sketch.phrases) === JSON.stringify(referenceSketch(style, seed, 'balanced', 8).phrases)
  return {
    clips,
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

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  planar,
  describeReference,
  blendReferences,
  tempo,
  referenceExcerpt,
  type Style,
  type Reference,
} from '../src/reference-style.ts'
import { directions, referenceSketch, openStyle, styleFile } from '../src/reference-sketch.ts'
import { ReferenceCache } from '../src/reference-cache.ts'
import { demoProject } from '../src/demo.ts'
import { applyEdits } from '../src/core.ts'
import { sourceNotes } from '../src/production.ts'
import { conductor } from '../src/conductor.ts'
import { compareStyles } from '../src/reference-review.ts'

const rate = 24000
function clicks(seconds: number, speed: number[], end = seconds, hz = 600) {
  const mono = new Float32Array(seconds * rate)
  for (let i = 0; i < speed.length; i++) {
    const from = (seconds * i) / speed.length,
      to = Math.min(end, (seconds * (i + 1)) / speed.length)
    for (let j = 0; from + (j * 60) / speed[i] < to - 1e-4; j++) {
      const start = Math.round((from + (j * 60) / speed[i]) * rate)
      for (let n = 0; n < 1800 && start + n < mono.length; n++)
        mono[start + n] = (j % 4 ? 0.46 : 0.83) * Math.sin((2 * Math.PI * hz * n) / rate) * Math.exp(-n / 345)
    }
  }
  return mono
}
const profile = (a: Float32Array) => describeReference(planar([a], rate)).profile
const regular = profile(clicks(8, [120]))
const project = (s: Style) => applyEdits(demoProject(), referenceSketch(s, 29, 'balanced').edits)
test('Center, stereo opposition and surround energy reach the analysis and the capped preview', () => {
  const x = clicks(6, [120]),
    zero = new Float32Array(x.length)
  for (const channels of [
    [x],
    [x, x],
    [x, x.map((n) => -n)],
    [zero, zero, x, zero, zero, zero],
    [zero, zero, zero, zero, x, zero],
  ]) {
    const audio = planar(channels, rate),
      measured = describeReference(audio)
    assert.equal(measured.profile.bpm, 120)
    const out = referenceExcerpt(audio, measured)
    assert(out.getChannelData(0).some((n) => n > 0.06))
    assert(!out.getChannelData(0).some((n) => Math.abs(n) > 0.551))
  }
})
test('Tempo changes survive a saved style, first and last bars follow the conductor', () => {
  const raw = profile(clicks(32, [120, 150]))
  const s = openStyle(styleFile(raw, 8, 29)).profile
  const p = project(s)
  const clock = conductor(p.production!.timeline!, p.bpm)
  assert.equal(clock.markers[0].bpm, 120)
  assert.equal(clock.markers[7].bpm, 150)
  assert.equal(tempo(s), 135)
  const fast = project({ ...s, bpm: 190, rhythm: { ...s.rhythm!, speed: Array(8).fill(1) } })
  assert.equal(fast.bpm, 180)
  assert.equal(conductor(fast.production!.timeline!, fast.bpm).markers[0].bpm, 190)
})
test('Long silent tail creates no attacks, even in the driving variation', () => {
  const style = profile(clicks(96, [120], 3))
  assert.equal(style.detail!.form.filter((s) => s.role === 'rest').length, 7)
  for (const d of directions) {
    const p = applyEdits(demoProject(), referenceSketch(style, 11, d).edits)
    const notes = p.production!.timeline!.lanes.flatMap((l) => sourceNotes(p, l, l.clips[0]))
    assert(notes.length && notes.every((n) => n.step < 16))
  }
})
test('Per-role pins and octave alignment are independent of source order and zero weight', () => {
  const a: Reference = {
    name: 'A',
    id: 'a',
    weight: 1,
    seconds: 8,
    levels: [],
    profile: { ...regular, bpm: 80 },
  }
  const b: Reference = { ...structuredClone(a), id: 'b', weight: 0 }
  b.profile.bpm = 160
  b.profile.bass = 0.92
  b.profile.width = 0.86
  b.profile.detail!.palette.drums = 0.18
  b.profile.detail!.harmony.seventh = 0.82
  b.profile.detail!.form[0].role = 'rest'
  b.profile.energy[0] = 0
  const pinned = blendReferences([a, b], {
    groove: 'a',
    tone: 'a',
    mood: 'a',
    drums: 'b',
    bass: 'b',
    harmony: 'b',
    structure: 'b',
    mix: 'b',
  })
  assert.equal(pinned.bpm, 80)
  assert.equal(pinned.bass, 0.92)
  assert.equal(pinned.width, 0.86)
  assert.equal(pinned.detail!.harmony.seventh, 0.82)
  assert.equal(pinned.detail!.palette.drums, 0.18)
  assert.equal(pinned.detail!.form[0].role, 'rest')
  b.weight = 1
  assert.equal(blendReferences([a, b]).bpm, 80)
  assert.equal(blendReferences([a, b], undefined, false).bpm, 120)
  assert.equal(blendReferences([a, b], { groove: 'b', tone: 'a', mood: 'a' }).bpm, 160)
})
test('An old pinned groove and a new palette save and reload together', () => {
  const legacy: Reference = {
    id: 'old',
    name: 'old',
    weight: 50,
    seconds: 0,
    levels: [],
    profile: { ...regular, rhythm: undefined, detail: undefined },
  }
  const modern: Reference = { ...legacy, id: 'new', profile: regular }
  const blend = blendReferences([legacy, modern], { groove: 'old', tone: 'new', mood: 'new' })
  const result = openStyle(styleFile(blend, 8, 0))
  assert.equal(result.format, 'wirelude-style-2')
  assert.equal(result.profile.rhythm?.meter, '4/4')
  assert(result.profile.detail)
})
test('Strict portable descriptors, one-factor comparisons, and the same seed preserve intent', () => {
  const a = structuredClone(regular),
    b = structuredClone(a)
  a.detail!.harmony.seventh = 0
  b.detail!.harmony.seventh = 1
  assert.equal(referenceSketch(a, 12, 'balanced').notes.pad.filter((n) => !n.step).length, 3)
  assert.equal(referenceSketch(b, 12, 'balanced').notes.pad.filter((n) => !n.step).length, 4)
  assert.deepEqual(
    referenceSketch(a, 12, 'balanced').notes.drums,
    referenceSketch(b, 12, 'balanced').notes.drums,
  )
  assert.equal(compareStyles(a, a).score, 100)
  assert(compareStyles(a, b).components.harmony < 100)
  const recipe = JSON.parse(styleFile(a, 8, 6))
  for (const extra of [
    { rawAudio: 'x' },
    { mix: { ...a.detail!.mix, sub: 1.1 } },
    { form: a.detail!.form.slice(2) },
  ]) {
    assert.throws(
      () => openStyle(JSON.stringify({ ...recipe, profile: { ...a, detail: { ...a.detail, ...extra } } })),
      /style/,
    )
  }
  assert.throws(() => openStyle(JSON.stringify({ ...recipe, format: 'wirelude-style-1' })), /style/)
})
test('Dense extensions fit all meters, multiple seeds and all lengths, with lock protection', () => {
  const s = structuredClone(regular)
  Object.assign(s.detail!.harmony, { seventh: 1, extension: 1, rate: 1, modulation: 1, confidence: 1 })
  const input = demoProject()
  for (const meter of ['3/4', '4/4', '6/8'] as const) {
    s.rhythm!.meter = meter
    for (let i = 0; i < 12; i++) {
      s.rhythm!.swing = 0.5 + i / 48
      const bars = ([8, 16, 32] as const)[i % 3]
      const take = referenceSketch(s, i, directions[i % 3], bars)
      for (const q of take.phrases) assert(q.pad.every((n) => n.pitch >= 24 && n.pitch <= 80))
      const p = applyEdits(input, take.edits)
      const t = p.production!.timeline!
      const clock = conductor(t, p.bpm)
      assert(t.lanes.every((l) => l.clips.every((c) => c.at + c.length <= clock.span)))
    }
  }
  input.tracks[0].locked = true
  assert.throws(() => applyEdits(input, referenceSketch(s, 1, 'balanced').edits), /lock/i)
})
test('Worker reuses regions, evicts least recently used PCM, honors explicit removal', () => {
  const x = clicks(9, [120])
  const cache = new ReferenceCache(x.byteLength * 2)
  const put = (id: string) => cache.read({ id, channels: [x], region: 'whole', sampleRate: rate })
  const get = (id: string) => cache.read({ id, region: 'opening' })
  put('a')
  put('b')
  const hit = get('a')
  assert(hit && 'measurement' in hit)
  const cached = get('a')
  assert(cached && 'measurement' in cached && cached.measurement === hit.measurement)
  put('c')
  assert(!get('b'))
  assert(get('a'))
  cache.read({ id: 'a', drop: true })
  assert(!get('a'))
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { chordRoot, harmony } from '../src/score-map.ts'
import { adjust, compareStyles, inspectScore, passages } from '../src/reference-review.ts'
import { blendReferences, describeReference, planar } from '../src/reference-style.ts'
import { referenceSketch, styleFile, openStyle } from '../src/reference-sketch.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { peakGrid, overlapping } from '../src/reference-distance.ts'
const rate = 24000
const input = Float32Array.from({ length: 8 * rate }, (_, i) => {
  const t = i / rate
  return (
    0.14 * Math.sin(2 * Math.PI * t * 330) +
    0.13 * Math.sin(2 * Math.PI * t * 440) +
    0.12 * Math.sin(2 * Math.PI * t * 554) +
    0.35 * Math.sin(2 * Math.PI * t * 2900) * Math.exp(-55 * (t % 0.5))
  )
})
const example = describeReference(planar([input], rate)).profile
const style = () => {
  const p = structuredClone(example)
  p.bpm = 120
  Object.assign(p.rhythm!, { meter: '4/4', division: 2, triplet: 0, certainty: 0.6 })
  p.rhythm!.speed.fill(1)
  delete p.detail!.sections
  for (const x of p.detail!.form)
    Object.assign(x, { chords: 1, melody: 1, drums: 0.7, role: 'flow', repeat: -1 })
  return p
}
test('Held spectral peaks changing rank cannot simulate attacks, a shifted phrase can omit one note', () => {
  const line = [65, 70, 68, 73, 64, 71, 69, 75]
  const notes = line.map((pitch, i) => ({ pitch: pitch + 4, at: i * 2, seconds: (i * 0.25) / 1.2 }))
  const frames = line.flatMap((pitch) =>
    Array.from({ length: 10 }, () => ({ chunk: 0, peaks: [pitch, 51, 56] })),
  )
  const grid = peakGrid(frames, 0.025, 60)
  for (const length of [5, 6, 7, 8]) assert(overlapping(grid, notes.slice(0, length)))
  assert(overlapping(grid, notes.toSpliced(3, 1)))
  const held = frames.map(({ peaks }, i) => ({
    chunk: 0,
    peaks: [peaks[0], ...line.filter((p) => p !== peaks[0])],
    strengths: line.map(() => 1 + (i % 2) * 0.02),
  }))
  assert(!overlapping(peakGrid(held, 0.025, 60), notes))
})
test('Dominant resolutions survive all twelve spellings', () => {
  for (let k = 0; k < 12; k++) {
    const label = (key: number, seventh: boolean) =>
      harmony(
        Array.from({ length: 12 }, (_, j) => +[0, 4, 7, seventh ? 10 : 0].includes((j - key + 24) % 12)),
        true,
      )!.name
    assert.equal((chordRoot(label(k + 5, false)) - chordRoot(label(k, true)) + 12) % 12, 5)
  }
  assert.equal(chordRoot('Ab7'), chordRoot('G♯7'))
})
test('Seventh density varies smoothly and recoloring keeps bass and chord anchors', () => {
  const a = style()
  Object.assign(a.detail!.harmony, { rate: 0.6, seventh: 0.45, ninth: 0, extension: 0.28 })
  const b = structuredClone(a)
  b.detail!.harmony.extension = 0.281
  let anchors = 0
  for (let seed = 100; seed < 112; seed++) {
    const x = referenceSketch(a, seed, 'balanced')
    const y = referenceSketch(b, seed, 'balanced')
    const next = adjust(x, 'harmony', 0.25, a)
    assert.deepEqual(next.notes.bass, x.notes.bass)
    assert.deepEqual(next.notes.lead, x.notes.lead)
    applyEdits(demoProject(), next.edits)
    for (let step = 0; step < 128; step += 16) {
      const chord = (s: typeof x) => s.notes.pad.filter((n) => n.step === step)
      assert.equal(chord(x)[0]?.pitch, chord(next)[0]?.pitch)
      assert.equal(chord(x).length >= 4, chord(y).length >= 4)
      anchors += +!!chord(x).length
    }
  }
  assert.equal(anchors, 96)
})
test('Pinned drums and bass timing survive mixed-generation recipes', () => {
  const a = style(),
    b = style()
  delete a.detail!.backing
  delete a.rhythm!.feel
  b.rhythm!.feel = { offsets: [0, 0, 0, 0], weights: [1, 0.5, 0, 0], bassDelay: 0.08 }
  const refs = [a, b].map((profile, i) => ({
    profile,
    id: String(i),
    weight: 1,
    seconds: 8,
    levels: [],
    name: 'local',
  }))
  const pins = { tone: '0', mood: '0', groove: '0' }
  const drum = blendReferences(refs, { ...pins, drums: '1' })
  assert(drum.detail!.backing?.[0].kit != null)
  assert.equal(drum.detail!.backing![0].pulse, undefined)
  assert.equal(drum.rhythm!.feel!.bassDelay, undefined)
  const bass = blendReferences(refs, { ...pins, bass: '1' })
  assert.equal(openStyle(styleFile(bass, 8, 12)).profile.rhythm!.feel!.bassDelay, 0.08)
})
test('Missing evidence stays separate from the measured result and common comparisons use identical traits', () => {
  const s = style()
  Object.assign(s.detail!.harmony, { seconds: 0.1, thirds: 0.1, fifths: 0.7, smooth: 0.7, resolution: 0.8 })
  for (const key of ['kit', 'lock', 'texture', 'shuffle', 'reply'] as const) {
    const other = structuredClone(s)
    for (const x of s.detail!.backing!) x[key] = 0
    for (const x of other.detail!.backing!) x[key] = 1
    assert(compareStyles(s, other).raw < 100, key)
  }
  const missing = structuredClone(s)
  for (const k of ['seconds', 'thirds', 'smooth', 'resolution'] as const) delete missing.detail!.harmony[k]
  const v = compareStyles(s, missing)
  assert(v.coverage < 100 && v.raw === 100 && v.score < 100)
  const different = structuredClone(s)
  different.detail!.harmony.smooth = 0
  assert(compareStyles(s, different).raw < compareStyles(s, different, [missing]).raw)
})
test('Explicit meter, tempo curve and listening duration are independent of accent confidence', () => {
  const a = style()
  a.bpm = 100
  a.energy = [0.22, 0.32, 0.4, 0.48, 0.59, 0.7, 0.86, 1]
  Object.assign(a.rhythm!, { meter: '3/4', manualMeter: true, accents: [0, 0, 0, 0], certainty: 0 })
  const p = applyEdits(demoProject(), referenceSketch(a, 123, 'balanced').edits)
  const b = structuredClone(a)
  b.rhythm!.meter = '4/4'
  assert(!inspectScore(p, b).meterMatches)
  assert(compareStyles(a, b).components.rhythm < 100)
  b.rhythm!.meter = '3/4'
  b.rhythm!.speed = [1.25, 1.25, 1, 1, 0.8, 0.8, 0.8, 0.8]
  assert(compareStyles(a, b).components.rhythm < 100)
  const ranges = passages(p, a)
  assert.equal(ranges.length, 2)
  for (const range of ranges) assert((range.seconds * 100) / 60 >= 9)
})

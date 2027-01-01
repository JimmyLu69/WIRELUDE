import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { verifyLongPulse } from '../src/reference-rhythm.ts'
import { applyEdits } from '../src/core.ts'
import { unmetered, voiceFamily } from '../src/reference-arrange.ts'
import { describeReference, planar, comparisonBpm } from '../src/reference-style.ts'
import { directions, referenceSketch, songLengths } from '../src/reference-sketch.ts'
import { compareStyles, inspectScore, adjust } from '../src/reference-review.ts'
import { selectTakes, shortlist, screen } from '../src/reference-selection.ts'
import { peakGrid, motifIndex, hasEvidence, overlapping } from '../src/reference-distance.ts'

const sr = 24000
function analyze(f: (t: number) => number) {
  return describeReference(planar([Float32Array.from({ length: sr * 6 }, (_, i) => f(i / sr) * 0.15)], sr))
}
const osc = (t: number, hz: number) => Math.sin(2 * Math.PI * t * hz)
test('Long pulse verification needs two agreeing envelopes and leaves silence alone', () => {
  const a = new Float32Array(36 * sr)
  assert.equal(verifyLongPulse(a, a, sr, 141), 141)
  for (const bpm of [84, 106, 132]) {
    for (let i = 0; i < a.length; i++) a[i] = osc(i / sr, 330) * Math.exp(-40 * ((i / sr) % (60 / bpm)))
    assert.equal(verifyLongPulse(a, a, sr, 141), bpm)
    assert.equal(verifyLongPulse(a, a, sr, bpm), bpm)
  }
})
const sustained = analyze((t) => osc(t, 220) + osc(t, 277) + osc(t, 330))
function example() {
  const p = structuredClone(sustained.profile),
    d = p.detail!
  p.bpm = 120
  p.bass = 0.1
  p.confidence = 0.14
  p.activity = 0.2
  p.energy = [0.6, 0.4, 0.72, 0.48, 0.95, 0.6, 0.8, 0.51]
  Object.assign(p.rhythm!, { meter: '4/4', swing: 0.55, division: 2, triplet: 0 })
  Object.assign(d.palette, { guitar: 0.3, drums: 0.16, sustain: 0.6, strings: 0.3, winds: 0.4 })
  d.color = { brilliance: 0.88, hollow: 0.1, decay: 0.25, lowPulse: 0.08 }
  d.phrasing = {
    center: 0.45,
    span: 0.44,
    leaps: 0.3,
    turns: 0.4,
    motion: 0.7,
    short: 0.45,
    burst: 0.4,
    clarity: 0.8,
  }
  d.expression = { rake: 0, accent: 0.4, separation: 0.3, vibrato: 0.1, slide: 0.15 }
  delete d.sections
  delete d.lines
  for (const [i, s] of d.form.entries())
    Object.assign(s, {
      role: i > 4 ? 'return' : 'flow',
      melody: 1,
      chords: 0.9,
      drums: 0.25,
      bass: 0.1,
      density: 0.3,
      repeat: i >= 4 ? i - 4 : -1,
    })
  return p
}
test('Free solos recall the eight-part form even when the analyzer finds only three passages', () => {
  const profile = example()
  const detail = profile.detail!
  const repeats = [-1, -1, -1, 1, 2, -1, 4, 0]
  detail.form.forEach((section, i) => (section.repeat = repeats[i]))
  const segmented = structuredClone(profile)
  segmented.detail!.sections = [0, 0.25, 0.875].map((start, i) => ({
    ...detail.form[i],
    start,
    energy: 0.6,
    color: 'keys',
    repeat: i === 2 ? 0 : -1,
  }))
  assert(unmetered(segmented))
  for (const direction of directions)
    for (const bars of songLengths) {
      const take = referenceSketch(segmented, 9182, direction, bars)
      assert.equal(take.instruments[2], 'guzheng')
      const baseline = referenceSketch(profile, 9182, direction, bars)
      assert.deepEqual(take.phrases, baseline.phrases)
      assert.equal(applyEdits(demoProject(), take.edits).production!.timeline!.bars, bars)
    }
})
test('Steady tones, a stationary chord, isolated drum pulses and unpitched noise cannot certify originality', () => {
  let state = 23
  const random = () => (state = (state * 16807) % 2147483647) / 1073741824 - 1
  for (const audio of [
    sustained,
    analyze((t) => osc(t, 440)),
    analyze((t) => osc(t, 65) * Math.exp(-25 * (t % 0.5))),
    analyze(random),
    analyze((t) => random() * Math.exp(-35 * (t % 0.5))),
  ]) {
    assert(!audio.guard || !hasEvidence(audio.guard))
  }
  assert.equal(screen(referenceSketch(example(), 133, 'balanced'), [motifIndex([])]).independence, null)
})
const pitches = [58, 63, 71, 59, 67, 70, 65, 72]
const frames = pitches.flatMap((pitch) =>
  Array.from({ length: 10 }, () => ({ chunk: 0, peaks: [pitch, 52, 48] })),
)
test('Changing the clock and stretching the events are independent, including compound meter', () => {
  for (const meter of ['4/4', '6/8'] as const) {
    const beat = meter === '6/8' ? 1 / 6 : 0.25
    for (const bpm of [120, null]) {
      const grid = peakGrid(frames, beat / 10, comparisonBpm(bpm, meter))
      assert(grid.usable)
      for (const r of [0.8, 1.2]) {
        for (const scale of [1, r]) {
          const notes = pitches.map((pitch, i) => ({
            pitch: pitch + 6,
            seconds: (i * beat) / r,
            at: (i * 2) / scale,
          }))
          assert(overlapping(grid, notes))
          assert(
            !overlapping(
              grid,
              notes.map((n, i) => ({ ...n, pitch: 60 + i * 2 })),
            ),
          )
        }
      }
    }
  }
})
test('An embedded five-note line is checked on the bass and inside a chord. Drums and stationary voices are exempt', () => {
  const s = referenceSketch(example(), 92, 'balanced')
  const song = s.edits.find((e) => e.op === 'production')!.value!.timeline!
  const guard = motifIndex([])
  guard.grid = peakGrid(frames, 0.025, 120)
  const line = [62, ...pitches.slice(0, 5), 60, 61, 62].map((pitch, i) => ({
    pitch: pitch + 3,
    step: 2 * i,
    length: 1,
    velocity: 0.7,
  }))
  for (const role of ['pad', 'bass', 'drums', 'lead'] as const) {
    const take = structuredClone(s)
    const lane = structuredClone(song.lanes.find((l) => l.from === role)!)
    lane.clips[0].localNotes = true
    lane.clips[0].notes =
      role === 'pad' ? line.flatMap((n) => [{ ...n, pitch: 48 }, n, { ...n, pitch: 85 }]) : line
    take.edits.find((e) => e.op === 'production')!.value!.timeline!.lanes = [lane]
    assert.equal(screen(take, [guard]).hits.size > 0, role !== 'drums', role)
    lane.clips[0].notes = line.map((n) => ({ ...n, pitch: 57 }))
    assert.equal(screen(take, [guard]).hits.size, 0)
  }
})
test('A brass phrase keeps its family across a swing boundary. Reeds, bowed strings and plucks remain distinct', () => {
  const p = example(),
    d = p.detail!
  assert.equal(voiceFamily(d), 'zither')
  assert.equal(referenceSketch(p, 100, 'sparse').instruments[2], 'guzheng')
  Object.assign(d.color!, { lowPulse: 0.5, decay: 0.02 })
  assert.equal(voiceFamily(d), 'brass')
  const render = (x: number) => {
    p.rhythm!.swing = x
    return referenceSketch(p, 100, 'balanced').instruments
  }
  const a = render(0.55)
  assert.equal(a[2], 'trumpet')
  assert.deepEqual(a, render(0.551))
  Object.assign(d.color!, { brilliance: 0.35, hollow: 0.22 })
  Object.assign(d.palette, { winds: 0.96, strings: 0.1 })
  assert.equal(voiceFamily(d), 'reed')
  Object.assign(d.palette, { strings: 0.94, sustain: 0.92 })
  d.expression!.vibrato = 0.63
  assert.equal(voiceFamily(d), 'bowed')
})
test('Free performance, part density and the entry score agree when the entire rhythm section is absent', () => {
  const p = example(),
    s = referenceSketch(p, 332, 'balanced')
  assert(unmetered(p))
  for (const amount of [0.073, 0.074, 0.4]) assert.deepEqual(adjust(s, 'activity', amount, p), s)
  const song = applyEdits(demoProject(), s.edits)
  const before = inspectScore(song, p)
  assert.equal(before.entries, 100)
  const lane = song.production!.timeline!.lanes.find((l) => l.musicalRole === 'melody')!
  for (const clip of lane.clips) {
    clip.localNotes = true
    clip.notes = []
  }
  const after = inspectScore(song, p)
  assert(after.notes < before.notes && after.density < before.density)
})
test('Form distinguishes part movement, even when average levels match', () => {
  const a = example()
  for (const [i, s] of a.detail!.form.entries())
    for (const k of ['chords', 'bass', 'melody', 'density', 'register', 'drums'] as const) s[k] = i / 7
  const b = structuredClone(a)
  b.detail!.form.reverse()
  assert(compareStyles(a, b).components.structure < compareStyles(a, a).components.structure)
})
test('Strong sub-pulses and sustained wide modulation can indicate an electronic ensemble', () => {
  const p = example(),
    d = p.detail!
  d.tone = { width: 0.73, body: 0.3, sub: 0.21 }
  Object.assign(d.palette, { synth: 0.51, bass: 0.95, strings: 0.8 })
  Object.assign(d.expression!, { vibrato: 0.89, separation: 0.04, rake: 0.03 })
  Object.assign(d.color!, { lowPulse: 0.54, decay: 0.16 })
  assert.equal(voiceFamily(d), 'electronic')
  for (const direction of ['balanced', 'sparse', 'driving'] as const) {
    const take = referenceSketch(p, 124, direction, 16)
    assert.deepEqual(take.instruments.slice(0, 4), ['membrane', 'bass', 'lead', 'pad'])
    applyEdits(demoProject(), take.edits)
  }
})
test('The two audition alternatives belong to the same shortlist and can be reconstructed exactly', () => {
  const p = example(),
    guards = [motifIndex([pitches])]
  const pool = shortlist(p, 8, 391, guards, 'balanced')
  const first = selectTakes(p, 8, 391, guards)[0]
  assert.equal(first.seed, pool[0].take.seed)
  assert.equal(first.alternatives?.length, 2)
  for (const [i, { seed, repairs }] of first.alternatives!.entries()) {
    const alternate = referenceSketch(p, seed, 'balanced', 8, repairs)
    // Editor IDs are freshly allocated each time the score opens.
    const performance = (t: typeof alternate) => JSON.stringify(t, (k, v) => (k === 'id' ? undefined : v))
    assert.equal(performance(alternate), performance(pool[i + 1].take))
    assert.equal(screen(alternate, guards).hits.size, 0)
  }
})

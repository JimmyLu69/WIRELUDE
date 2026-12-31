import test from 'node:test'
import { recoverFeel } from '../src/reference-rhythm.ts'
import assert from 'node:assert/strict'
import { referenceSketch, styleFile, restoreTake, openStyle } from '../src/reference-sketch.ts'
import { compareStyles, correction, adjust } from '../src/reference-review.ts'
import { describeReference, planar, blendReferences } from '../src/reference-style.ts'
import { collides, motifIndex, nearLine, overlapping, peakGrid } from '../src/reference-distance.ts'
import { conflicts, screen, writing, shortlist } from '../src/reference-selection.ts'
import { barEnergy } from '../src/reference-arrange.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'

const rate = 24000
const line = [66, 70, 68, 75, 69, 74, 67, 73]
const signal = Float32Array.from({ length: 8 * rate }, (_, i) => {
  const t = i / rate,
    u = (t * 4) % 1,
    p = line[Math.floor(t * 4) % 8]
  return (
    Math.sin(t * Math.PI * 880 * 2 ** ((p - 69) / 12)) * 0.44 * Math.min(1, u * 9, (1 - u) * 9) +
    Math.sin(2 * Math.PI * 123 * t) * 0.1
  )
})
const input = describeReference(planar([signal], rate))
const profile = () => {
  const s = structuredClone(input.profile)
  s.bpm = 120
  const d = s.detail!
  delete d.sections
  s.energy.fill(0.75)
  for (const f of d.form) Object.assign(f, { role: 'flow', melody: 1, chords: 0.7, drums: 0.65, repeat: -1 })
  return s
}
const timeline = (take: ReturnType<typeof referenceSketch>) =>
  take.edits.find((e) => e.op === 'production')!.value!.timeline!
test('The quieter second downbeat of a compound groove survives a four-pulse accent cycle', () => {
  const pcm = new Float32Array(8 * rate)
  for (let i = 0; i < 48; i++) {
    const t = Math.round((i * rate) / 6)
    const gain = i % 3 ? 0.24 : [0.7, 0.79, 0.48, 1][(i / 3) % 4]
    for (let k = 0; k < 580; k++) pcm[t + k] = gain * Math.sin(k * 1.46) * Math.exp(-k / 136)
  }
  const r = profile().rhythm!
  r.accents.fill(0)
  r.speed.fill(1)
  const pulse = recoverFeel(planar([pcm, pcm], rate), 120, r)
  assert.equal(pulse.division, 3)
  assert.equal(pulse.meter, '6/8')
  assert(pulse.certainty > 0.24)
})
test('6/8 keeps a downbeat answer in all 96 active even bars and honors explicit rests', () => {
  const s = profile()
  assert(s.detail!.phrasing)
  Object.assign(s.rhythm!, { meter: '6/8', division: 3, triplet: 1 })
  for (const direction of ['balanced', 'sparse'] as const)
    for (let seed = 0; seed < 12; seed++) {
      const t = referenceSketch(s, seed, direction)
      for (const b of [1, 3, 5, 7]) assert(t.notes.lead.some((n) => Math.floor(n.step / 12) === b))
    }
  s.detail!.form[3].role = 'rest'
  assert(!referenceSketch(s, 3, 'balanced').notes.lead.some((n) => Math.floor(n.step / 12) === 3))
})
test('Coverage falls with missing evidence and a fallback meter does not vote against triplets', () => {
  const s = profile(),
    v = structuredClone(s)
  assert.equal(compareStyles(s, v).score, 100)
  delete v.detail!.backing
  delete v.detail!.lines
  delete v.detail!.phrasing
  delete v.detail!.color
  const match = compareStyles(s, v)
  assert(match.coverage < 100 && match.score < 100)
  Object.assign(v.rhythm!, { certainty: 0, accents: [0, 0, 0, 0], meter: '4/4' })
  const score = compareStyles(s, v).components.rhythm
  Object.assign(v.rhythm!, { meter: '6/8', division: 3, triplet: 1, swing: 0.72 })
  assert.equal(compareStyles(s, v).components.rhythm, score)
})
test('Short pitch-change gaps use seconds across tempo changes and ignore repeated attacks', () => {
  const s = profile(),
    t = referenceSketch(s, 41, 'balanced')
  const tl = timeline(t),
    c = tl.lanes[2].clips[0]
  tl.changes = [
    { bar: 0, bpm: 60, unit: 4, beats: 4 },
    { bar: 1, bpm: 180, unit: 4, beats: 4 },
  ]
  c.localNotes = true
  c.notes = [14, 15, 16, 17, 18].map((step, i) => ({
    step,
    pitch: [65, 67, 70, 70, 72][i],
    length: 0.25,
    velocity: 0.63,
  }))
  assert.equal(writing(t, s).short, 1 / 3)
  tl.changes[0].bpm = 180
  assert.equal(writing(t, s).short, 1)
})
test('Both audio windows vote and opposing biases can change only local notes', () => {
  const s = profile(),
    a = structuredClone(s),
    b = structuredClone(s)
  s.activity = 0.52
  a.activity = 0.42
  b.activity = 0.92
  const readings = [a, b].map((measured) => ({ target: s, measured }))
  const local = correction('activity', readings)
  assert.equal(local.local, 1)
  assert(local.delta < -0.39)
  a.activity = 0.62
  assert(Math.abs(correction('activity', readings).delta + 0.25) < 1e-6)
  const t = referenceSketch(s, 24, 'balanced')
  const patch = adjust(t, 'activity', -0.5, s, { start: 4, seconds: 2 })
  const unaffected = (x: typeof t) => x.notes.drums.filter((n) => n.step < 32 || n.step >= 48)
  assert.deepEqual(unaffected(t), unaffected(patch))
  assert.deepEqual(t.notes.lead, patch.notes.lead)
  applyEdits(demoProject(), patch.edits)
})
test('Private screening handles transposition, edits, ornaments, repeated hooks and a counterline', () => {
  const source = motifIndex([line])
  const shift = line.map((x) => x + 5)
  for (const v of [
    shift,
    shift.map((p, i) => (i === 3 ? p - 1 : p)),
    shift.toSpliced(4, 0, 71),
    shift.toSpliced(3, 1),
  ])
    assert(nearLine(source, v))
  assert(!nearLine(source, shift.toReversed()))
  const hook = line.slice(0, 5)
  assert(collides(motifIndex([[...hook, 77, ...hook]]), motifIndex([hook])))
  assert(
    !collides(motifIndex([[60, 62, 64, 65, 67, 60, 62, 64, 65, 67]]), motifIndex([[60, 62, 64, 65, 67]])),
  )
  const t = referenceSketch(profile(), 30, 'balanced')
  const lanes = timeline(t).lanes,
    answer = structuredClone(lanes[2])
  answer.musicalRole = 'accompaniment'
  answer.name = 'Response'
  answer.clips[0].localNotes = true
  answer.clips[0].notes = shift.map((pitch, i) => ({ step: i * 2, pitch, length: 1, velocity: 0.68 }))
  lanes.push(answer)
  assert(conflicts(t, [source]))
  assert.equal(screen(t, []).independence, null)
})
test('Multiple simultaneous voices, shifted keys and fragment boundaries use independent evidence', () => {
  const frames = Array.from({ length: 80 }, (_, i) => ({
    peaks: [50, 54, line[Math.floor(i / 10)]].reverse(),
    chunk: 0,
  }))
  const notes = line.map((v, i) => ({ pitch: v + 4, at: i * 2, seconds: i * 0.25 }))
  assert(overlapping(peakGrid(frames, 0.025, 120), notes))
  assert(
    !overlapping(
      peakGrid(frames, 0.025, 120),
      notes.map((n, i) => ({ ...n, pitch: line[7 - i] })),
    ),
  )
  assert(
    !overlapping(
      peakGrid(
        frames.map((f, i) => ({ ...f, chunk: +(i >= 40) })),
        0.025,
        120,
      ),
      notes,
    ),
  )
})
test('A local rewrite preserves other bars, supports the sign bit, and replays without audio', () => {
  const s = profile()
  const mask = (1 << 2) >>> 0
  const a = referenceSketch(s, 71, 'balanced', 32),
    b = referenceSketch(s, 71, 'balanced', 32, mask)
  const others = (t: typeof a) => t.notes.lead.filter((n) => Math.floor(n.step / 16) !== 2)
  assert.deepEqual(others(a), others(b))
  assert.notDeepEqual(a.notes.lead, b.notes.lead)
  assert.deepEqual(a.notes.pad, b.notes.pad)
  const json = styleFile(s, 32, 71, undefined, { balanced: mask, sparse: 2 ** 31, driving: 0 })
  const file = openStyle(json)
  assert.equal(restoreTake(file, 'sparse').repairs, 2 ** 31)
  assert.deepEqual(restoreTake(file, 'balanced').phrases, b.phrases)
  assert(!/grid|partials|hooks|notes|pitches|anchors|fileName|guard|samples/.test(json))
  assert.throws(() => openStyle(JSON.stringify({ ...file, bars: 8 })))
})
test('Per-part descriptors follow pinned sources and control playing techniques and bass placement', () => {
  const a = profile(),
    b = structuredClone(a)
  assert(a.detail!.expression && a.detail!.backing)
  Object.assign(b.detail!.expression!, { slide: 0.8, vibrato: 0.99 })
  for (const x of b.detail!.backing!) Object.assign(x, { lock: 1, kit: 0.01 })
  const blend = blendReferences(
    [a, b].map((profile, i) => ({ id: String(i), profile, weight: 1, seconds: 8, name: 'x', levels: [] })),
    { groove: '0', tone: '0', mood: '0', phrasing: '1', bass: '1' },
  )
  assert.deepEqual(blend.detail!.expression, b.detail!.expression)
  assert.equal(blend.detail!.backing![0].kit, a.detail!.backing![0].kit)
  assert.equal(blend.detail!.backing![0].lock, 1)
  Object.assign(blend.detail!.palette, { winds: 0.9 })
  delete blend.detail!.color
  const lane = timeline(referenceSketch(blend, 92, 'balanced')).lanes[2]
  assert.equal(lane.style, 'vibrato')
  assert((lane.glideMs ?? 0) > 20)
})
test('Merged crescendos keep their interior slope and selection ranks multiple candidates', () => {
  const s = profile()
  s.energy = [0.2, 0.25, 0.31, 0.36, 0.45, 0.48, 0.53, 0.64]
  const merged = { role: 'flow', energy: 0.35 }
  assert(barEnergy(s, 4, 8, merged) > barEnergy(s, 0, 8, merged) * 1.6)
  const ranked = shortlist(s, 8, 5, [input.guard!], 'balanced')
  assert.equal(ranked.length, 3)
  assert(ranked[0].loss <= ranked[2].loss)
  assert(ranked.every((q) => !conflicts(q.take, [input.guard!])))
})

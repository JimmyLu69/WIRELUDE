import { compareStyles, adjust, inspectScore } from '../src/reference-review.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { sampleSession, requestSample } from '../src/sample-stream.ts'
import { planar, describeReference, blendReferences } from '../src/reference-style.ts'
import { referenceSketch, openStyle, styleFile } from '../src/reference-sketch.ts'
import { cases, exercise } from './reference-exercises.js'
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
globalThis.AudioBuffer = class {
  constructor({ numberOfChannels, length, sampleRate }) {
    return planar(
      Array.from({ length: numberOfChannels }, () => new Float32Array(length)),
      sampleRate,
    )
  }
}
const rate = 24000

const desc = (x) => describeReference(planar([x], rate)).profile
function rhythm(bpm, division, meter = 4, secs = 12, subtype = 'regular') {
  const x = new Float32Array(secs * rate)
  for (let i = 0; ; i++) {
    const a = Math.round((i * rate * 60) / (division * bpm))
    if (a >= x.length) break
    const base = i % division === 0
    const g = base
      ? i % (meter * division) === 0
        ? 0.92
        : 0.46
      : subtype === 'sync' && i % 8 === 3
        ? 0.85
        : 0.23
    for (let k = 0; k < 1800 && a + k < x.length; k++)
      x[a + k] += g * Math.sin((2 * Math.PI * 1050 * k) / rate) * Math.exp((-70 * k) / rate)
  }
  return desc(x)
}

function sustained(offsets) {
  const x = new Float32Array(rate * 8)
  for (const n of offsets)
    for (let i = 0; i < x.length; i++)
      x[i] += 0.09 * Math.sin((i * 2 * Math.PI * 440 * 2 ** ((n - 9) / 12)) / rate)
  return desc(x)
}
test('Chord qualities survive analysis and voicing, sustained chords stay on one root across 24 seeds', () => {
  const major = sustained([0, 4, 7, 11]),
    dominant = sustained([0, 4, 7, 10])
  assert.ok(compareStyles(major, dominant).components.harmony < 95)
  for (const [key, offsets] of Object.entries({
    major7: [0, 4, 7, 11],
    minor7: [0, 3, 7, 10],
    dominant7: [0, 4, 7, 10],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
    ninth: [0, 4, 7, 11, 14],
  })) {
    const s = sustained(offsets)
    assert.ok(s.detail.harmony[key] > 0.8, key)
    for (let i = 0; i < 24; i++) {
      const notes = referenceSketch(s, i, 'balanced').notes.pad
      const roots = notes.filter((n, i) => !i || n.step !== notes[i - 1].step)
      assert.equal(new Set(roots.map((n) => n.pitch % 12)).size, 1, key)
      assert.deepEqual(
        notes.filter((n) => !n.step).map((n) => (n.pitch - notes[0].pitch) % 12),
        offsets.map((n) => n % 12),
      )
    }
  }
})
test('Sixteen hat attacks in a bar, swing, compound limits and microtiming', () => {
  const p = rhythm(120, 4)
  assert.equal(p.rhythm.division, 4)
  const events = take(p).notes.drums.filter((n) => n.pitch === 42 && n.step < 16)
  assert.equal(events.length, 16)
  assert.ok(events[0].velocity > events[1].velocity)
  p.rhythm.feel.offsets[1] = 0.05
  p.rhythm.feel.bassDelay = 0.04
  const lanes = take(p).edits.at(-1).value.timeline.lanes
  assert.ok(lanes[0].clips[0].notes.some((n) => n.step === 1.2))
  assert.equal(lanes[1].clips[0].notes[0].step, 0.16)
  p.rhythm.meter = '6/8'
  p.bpm = 180
  assert.equal(take(p).bpm, 160)
  assert.equal(take(p).edits.at(-1).value.timeline.changes[0].bpm, 240)
})
test('Uneven form, return links, role isolation and score inspection', () => {
  const x = new Float32Array(16 * rate)
  for (let j = 0; j < x.length; j++)
    x[j] = (j >= 5 * rate && j < 10 * rate ? 0 : 0.2) * Math.sin((j * 2 * Math.PI * 330) / rate)
  const p = desc(x)
  p.bpm = 100
  const spans = p.detail.sections
  assert.ok(spans.some((s) => s.start === 5 / 16 && s.role === 'rest'))
  assert.ok(spans.some((s) => s.role === 'return'))
  assert.deepEqual(openStyle(styleFile(p, 16, 281)).profile.detail.sections, spans)
  const s = referenceSketch(p, 281, 'balanced', 16)
  const project = applyEdits(demoProject(), s.edits)
  const audit = inspectScore(project, p)
  assert.equal(audit.bars, 16)
  assert.ok(audit.notes > 0)
  assert.equal(s.phrases[0].lead.filter((n) => n.step >= 80).length, 0)
  assert.throws(() => styleFile({ ...p, detail: { ...p.detail, sections: [spans[1]] } }, 8, 4))
})
test('Style comparison detects isolated changes to previously ignored dimensions', () => {
  for (const edit of [
    (p) => p.rhythm.speed.fill(0.75),
    (p) => p.rhythm.accents.fill(0),
    (p) => (p.detail.harmony.modulation = 1),
    (p) => (p.detail.palette.winds = 1),
    (p) => (p.detail.form[5].repeat = 0),
  ]) {
    const a = corpus[0],
      b = structuredClone(a)
    edit(b)
    assert.ok(compareStyles(a, b).score < 100)
  }
})
test('Score edits modify only the selected part and still apply to a real project', () => {
  for (const [kind, track] of [
    ['harmony', 'pad'],
    ['melody', 'lead'],
    ['activity', 'drums'],
    ['orchestration', null],
  ]) {
    const a = corpus[0],
      s = take(a)
    const b = adjust(s, kind, -0.9, a)
    applyEdits(demoProject(), b.edits)
    for (const id of Object.keys(s.notes)) if (id !== track) assert.deepEqual(b.notes[id], s.notes[id])
    if (track) assert.notDeepEqual(b.notes[track], s.notes[track], kind)
    else assert.ok(b.instruments.length < s.instruments.length)
  }
})
test('Canceling a subscriber leaves shared downloads alive until the last user exits', async () => {
  const original = globalThis.fetch
  let resume,
    aborted = 0,
    calls = 0
  try {
    globalThis.fetch = (_url, { signal }) =>
      new Promise((resolve, reject) => {
        calls++
        resume = () => resolve(new Response(Uint8Array.of(7)))
        signal.addEventListener('abort', () => {
          aborted++
          reject(signal.reason)
        })
      })
    const a = new AbortController(),
      b = new AbortController()
    const one = requestSample('/instruments/test.ogg', sampleSession(a.signal)),
      two = requestSample('/instruments/test.ogg', sampleSession(b.signal))
    await Promise.resolve()
    a.abort()
    await assert.rejects(one)
    assert.equal(aborted, 0)
    assert.equal(calls, 1)
    resume()
    assert.equal((await two).byteLength, 1)
    const active = requestSample('/instruments/solo.ogg', sampleSession(b.signal))
    await Promise.resolve()
    const prior = aborted
    b.abort()
    await assert.rejects(active)
    assert.equal(aborted, prior + 1)
  } finally {
    globalThis.fetch = original
  }
})
const corpus = cases.map((c) => describeReference(exercise(c)).profile)
const asRef = (profile, id) => ({ name: id, id, profile, weight: 50 })
const pins = {
  groove: 'a',
  mood: 'a',
  tone: 'a',
  drums: 'a',
  bass: 'a',
  structure: 'a',
  mix: 'a',
  harmony: 'a',
}
const take = (p) => referenceSketch(p, 12, 'balanced')
test('Fixed tempo ternary and sixteenth pulses preserve a four-beat accent cycle', () => {
  const errors = []
  for (const division of [3, 4])
    for (const bpm of [72, 84, 90, 96, 100, 108, 112, 120, 128, 132, 144, 160]) {
      const s = rhythm(bpm, division)
      if (
        Math.abs(s.bpm - bpm) > 2 ||
        s.rhythm.meter !== '4/4' ||
        s.rhythm.speed.some((v) => Math.abs(v - 1) > 0.03)
      )
        errors.push([division, bpm, s.bpm, s.rhythm.meter, s.rhythm.speed])
    }
  assert.deepEqual(errors, [])
})
test('Slow triple meter is stable across the long track sampling boundary', () => {
  for (const length of [30, 48]) assert.equal(rhythm(72, 1, 3, length).rhythm.meter, '3/4')
  assert.equal(rhythm(120, 3, 2, 12).rhythm.meter, '6/8')
})
test('Unselected v2 sources cannot override a fully pinned legacy style', () => {
  const { ...old } = corpus[3]
  delete old.detail
  delete old.rhythm
  const profile = openStyle(styleFile(old, 8, 12)).profile
  for (const other of corpus) {
    const s = blendReferences([asRef(profile, 'a'), asRef(other, 'b')], pins)
    assert.deepEqual(take(s).instruments, take(profile).instruments)
    assert.deepEqual(take(s).phrases, take(profile).phrases)
  }
})
test('30 mix-only pairs keep every lane, pitch, time and velocity', () => {
  const notes = (p) =>
    take(p)
      .edits.at(-1)
      .value.timeline.lanes.map((l) => [l.source, l.clips.map((c) => c.notes)])
  for (const a of corpus)
    for (const b of corpus)
      if (a !== b) {
        const refs = [asRef(a, 'a'), asRef(b, 'b')],
          x = blendReferences(refs, pins),
          y = blendReferences(refs, { ...pins, mix: 'b' })
        assert.deepEqual(take(x).instruments, take(y).instruments)
        assert.deepEqual(take(x).phrases, take(y).phrases)
        assert.deepEqual(notes(x), notes(y))
      }
})

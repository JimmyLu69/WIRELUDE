import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEdits, parseEdits, summarizeEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Edit, Note } from '../src/types.ts'

const hit = (step: number, pitch: number, length = 1): Note => ({ step, pitch, length, velocity: 0.7 })
const ui = { allowLocks: true }

test('the bundled project round-trips without sharing mutable state', () => {
  const project = demoProject()
  const copy = validateProject(JSON.parse(JSON.stringify(project)))
  assert.deepEqual(copy, project)
  assert.notEqual(copy.tracks[0].notes[0], project.tracks[0].notes[0])
  assert.deepEqual(
    validateProject({ ...project, tracks: project.tracks.map((t) => ({ ...t, notes: [] })) }).tracks.map(
      (t) => t.notes.length,
    ),
    [0, 0, 0, 0],
  )
})

test('only versioned, ordered four-track projects with valid metadata load', () => {
  const p = demoProject()
  for (const patch of [
    { version: 2 },
    { bpm: '120' },
    { bpm: 200.1 },
    { bpm: Number.NaN },
    { bpm: 59 },
    { name: '   ' },
    { name: 'x'.repeat(81) },
    { key: 'a\nb' },
    { unknown: true },
    { tracks: p.tracks.slice(1) },
    { tracks: p.tracks.toReversed() },
    { tracks: [p.tracks[1], ...p.tracks.slice(1)] },
    { tracks: [{ ...p.tracks[0], notes: [hit(0, 39)] }, ...p.tracks.slice(1)] },
  ])
    assert.throws(() => validateProject({ ...p, ...patch }), /project/)
})

test('patches reject unsupported fields, routes, unsafe values and empty operations', () => {
  for (const set of [
    {},
    { volume: undefined },
    { name: '' },
    { id: 'pad' },
    { locked: true },
    { notes: [] },
    { wave: 'noise' },
    { muted: 1 },
    { solo: 'yes' },
    { volume: NaN },
    { pan: -1.1 },
    { cutoff: 79 },
    { resonance: Infinity },
    { attack: 0 },
    { release: 2.1 },
    { delay: 1.1 },
    { lfoTarget: 'feedback' },
    { lfoRate: 0 },
    { lfoDepth: 1.01 },
    { lfoDepth: -0.01 },
  ])
    assert.throws(() => parseEdits([{ op: 'track', track: 'pad', set }]), /edits/)
  for (const batch of [
    null,
    [],
    {},
    [{ op: 'project' }],
    [{ op: 'project', name: 'A', revision: 2 }],
    [{ op: 'track', track: 'synth', set: { volume: 0.3 } }],
    [{ op: 'execute' }],
    Array(129).fill({ op: 'project', bpm: 125 }),
  ])
    assert.throws(() => parseEdits(batch), /edits/)
})

test('replace selects absolute onsets, allows chords and preserves crossing sustains', () => {
  const p = demoProject()
  const original = [hit(63, 60, 3), hit(64, 61), hit(79, 62), hit(80, 63)]
  p.tracks[2].notes = original
  const notes = [hit(65, 63), hit(65, 66), hit(79, 67, 3)]
  const change = { op: 'replace', track: 'lead', from: 64, to: 80, notes }
  const next = applyEdits(p, [change])
  assert.deepEqual(next.tracks[2].notes, [original[0], ...notes, original[3]])
  assert.deepEqual(applyEdits(next, [{ ...change, notes: [] }]).tracks[2].notes, [original[0], original[3]])
  assert.deepEqual(next.tracks[3], p.tracks[3])
  assert.notEqual(next.tracks[2].notes[1], notes[0])
  assert.deepEqual(p.tracks[2].notes, original)
  p.tracks[2].notes = original.toReversed()
  assert.deepEqual(applyEdits(p, [{ ...change, notes: [] }]).tracks[2].notes, [original[3], original[0]])
})

test('out-of-region notes, invalid drum lanes, fractional steps and overruns fail validation', () => {
  const replace = { op: 'replace', track: 'drums', from: 112, to: 128, notes: [hit(127, 42)] }
  assert.deepEqual(parseEdits([replace]), [replace])
  for (const patch of [
    { from: 128 },
    { from: -1 },
    { to: 110 },
    { to: 129 },
    { to: 127 },
    { from: 111.5 },
    { notes: [hit(111, 42)] },
    { notes: [hit(127, 42, 2)] },
    { notes: [hit(120, 39)] },
    { notes: [hit(127, 36), hit(127, 36)] },
    { notes: [hit(113.2, 36)] },
    { notes: [hit(120, 36, 0)] },
    { notes: [{ ...hit(120, 42), velocity: 0 }] },
  ])
    assert.throws(() => parseEdits([{ ...replace, ...patch }]), /edits/)
})

test('a series of replacements cannot exceed the per-track note budget', () => {
  const notes = Array.from({ length: 512 }, (_, i) => hit(Math.floor(i / 8), 45 + (i % 8)))
  const replace = { op: 'replace', track: 'pad', from: 0, to: 128, notes }
  const more = { ...replace, from: 64, notes: [hit(64, 70)] }
  assert.equal(applyEdits(demoProject(), [replace]).tracks[3].notes.length, 512)
  assert.throws(() => applyEdits(demoProject(), [replace, more]), /512/)
})

test('lock authority is explicit, monitor-only changes cannot smuggle edits', () => {
  const lock = { op: 'lock', track: 'bass', locked: true }
  const patch = { op: 'track', track: 'bass', set: { solo: true, muted: false } }
  const unlock = { ...lock, locked: false }
  const change = { ...patch, set: { solo: true, volume: 0 } }
  assert.throws(() => applyEdits(demoProject(), [lock]), /lock/)
  const p = applyEdits(demoProject(), [lock], ui)
  assert.throws(() => applyEdits(p, [unlock, change]), /lock/)
  assert.throws(() => applyEdits(p, [patch]), /locked/)
  assert.throws(() => applyEdits(p, [change], ui), /locked/)
  assert.throws(
    () => applyEdits(p, [{ op: 'replace', track: 'bass', from: 0, to: 1, notes: [] }], ui),
    /locked/,
  )
  assert.equal(applyEdits(p, [patch], ui).tracks[1].solo, true)
  assert.equal(applyEdits(p, [unlock, change], ui).tracks[1].volume, 0)
  assert.deepEqual(applyEdits(p, [{ op: 'track', track: 'lead', set: { volume: 0 } }]).tracks[1], p.tracks[1])
})

test('ordered batches edit the selected range and fail atomically on out-of-range pitches', () => {
  const p = demoProject()
  const before = structuredClone(p)
  const edits: Edit[] = [
    { op: 'project', bpm: 134, name: 'Test' },
    { op: 'track', track: 'pad', set: { lfoTarget: 'volume', lfoDepth: 0.1, lfoRate: 1.5 } },
    { op: 'replace', track: 'lead', from: 0, to: 16, notes: [hit(0, 84)] },
    { op: 'transpose', track: 'lead', from: 0, to: 16, semitones: 12 },
  ]
  const next = applyEdits(p, edits)
  assert.equal(next.bpm, 134)
  assert.equal(next.tracks[3].lfoTarget, 'volume')
  assert.deepEqual(next.tracks[2].notes, [hit(0, 96), ...p.tracks[2].notes.filter((n) => n.step >= 16)])
  assert.throws(() => applyEdits(p, [...edits, edits[3]]), /pitch/)
  assert.throws(() => parseEdits([{ ...edits[3], track: 'drums' }]), /drums/)
  assert.throws(() => parseEdits([{ ...edits[3], semitones: 0.5 }]), /edits/)
  assert.deepEqual(p, before)
})

test('summaries distinguish exact steps, complete bars, tracks and lock changes', () => {
  const edit: Edit = { op: 'replace', track: 'drums', from: 64, to: 128, notes: [] }
  assert.match(summarizeEdits([edit]), /Drums.*clear bars 5–8/)
  assert.match(summarizeEdits([{ ...edit, from: 124 }]), /steps 125–128/)
  assert.equal(summarizeEdits([{ op: 'lock', track: 'lead', locked: true }]), 'Lock Lead')
  assert.match(summarizeEdits([edit, edit, edit]), /\+1 more/)
})

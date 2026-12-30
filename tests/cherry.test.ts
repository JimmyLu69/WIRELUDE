import assert from 'node:assert/strict'
import test from 'node:test'
import { changes } from '../src/cherry.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Note, TrackPatch } from '../src/types.ts'

const hit = (step: number, pitch: number): Note => ({ step, pitch, length: 1, velocity: 0.8 })

test('a single bar and knob can be auditioned together without taking the other changes', () => {
  const base = demoProject()
  const draft = applyEdits(base, [
    { op: 'track', track: 'bass', set: { cutoff: 960, pan: 0.32, volume: 0.54 } },
    { op: 'transpose', track: 'lead', from: 64, to: 128, semitones: -12 },
    { op: 'project', bpm: 124, key: 'D' },
  ])
  const all = changes(base, draft)
  assert.equal(all.length, 9)
  const selected = all.filter((c) => c.id === 'bass:cutoff' || c.id === 'lead:bar:7')
  assert.deepEqual(
    selected.map((c) => c.label),
    ['Bass · Cutoff', 'Bar 8 · Lead'],
  )
  assert.equal(selected[0].detail, '530 → 960 Hz')
  assert.equal(selected[1].bar, 7)
  const audition = applyEdits(
    base,
    selected.map((c) => c.edit),
  )
  assert.deepEqual(
    audition,
    applyEdits(base, [
      { op: 'track', track: 'bass', set: { cutoff: 960 } },
      { op: 'transpose', track: 'lead', from: 112, to: 128, semitones: -12 },
    ]),
  )
  assert.deepEqual(
    applyEdits(
      base,
      all.map((c) => c.edit),
    ),
    draft,
  )
  assert.deepEqual(base, demoProject())
})

test('notes are matched by onset and pitch, with adjustments, ties and clears accounted for', () => {
  const base = demoProject()
  base.tracks[0].notes = [{ ...hit(111, 46), length: 3 }, hit(112, 38), hit(112, 36)]
  const draft = applyEdits(base, [
    {
      op: 'replace',
      track: 'drums',
      from: 112,
      to: 128,
      notes: [hit(112, 36), hit(113, 42), hit(115, 42)],
    },
  ])
  const [change] = changes(base, draft)
  assert.equal(change.label, 'Bar 8 · Drums')
  assert.equal(change.detail, '+2 notes · −1 note')
  assert.deepEqual(applyEdits(base, [change.edit]), draft)
  const next = structuredClone(draft)
  next.tracks[0].notes[0].velocity = 0.5
  next.tracks[0].notes[0].length = 1
  const [tied] = changes(draft, next)
  assert.equal(tied.bar, 6)
  assert.equal(tied.detail, '1 note adjusted')
  next.tracks[0].notes = []
  const clear = changes(draft, next)
  assert.deepEqual(
    clear.map((c) => c.detail),
    ['−1 note', '−3 notes'],
  )
  assert.deepEqual(
    applyEdits(
      draft,
      clear.map((c) => c.edit),
    ),
    next,
  )
})

test('reordering and floating-point noise do not create phantom changes', () => {
  const base = demoProject()
  base.tracks[3].pan = 0.3
  base.tracks[3].notes[0].velocity = 0.3
  const draft = structuredClone(base)
  draft.tracks[3].pan = 0.1 + 0.2
  draft.tracks[3].notes[0].velocity = 0.1 + 0.2
  draft.tracks[3].notes.reverse()
  assert.deepEqual(changes(base, draft), [])
  draft.tracks[3].lfoRate += 0.000001
  const [small] = changes(base, draft)
  assert.equal(small.detail, '0.25 → 0.250001 Hz')
  assert.equal(applyEdits(base, [small.edit]).tracks[3].lfoRate, draft.tracks[3].lfoRate)
})

test('a draft can neither change locks nor smuggle locked track edits into the selection', () => {
  const base = demoProject()
  base.tracks[0].locked = true
  const draft = structuredClone(base)
  draft.tracks[0].locked = false
  draft.tracks[0].volume = 0.55
  draft.tracks[0].notes = []
  draft.tracks[1].locked = true
  draft.tracks[1].muted = true
  draft.tracks[2].release = 0.8
  const all = changes(base, draft)
  assert.deepEqual(
    all.map((c) => c.id),
    ['lead:release'],
  )
  assert.deepEqual(
    applyEdits(
      base,
      all.map((c) => c.edit),
    ).tracks.slice(0, 2),
    base.tracks.slice(0, 2),
  )
  base.tracks[2].locked = true
  assert.throws(
    () =>
      applyEdits(
        base,
        all.map((c) => c.edit),
      ),
    /locked/,
  )
})

test('all fields and all 32 bars fit in one atomic edit batch with unique, stable IDs', () => {
  const base = demoProject()
  const draft = structuredClone(base)
  Object.assign(draft, { name: 'Alternate', key: 'D', bpm: 130 })
  const controls = {
    name: 'New name',
    muted: true,
    solo: true,
    volume: 0,
    pan: -1,
    wave: 'square',
    cutoff: 999,
    resonance: 4.7,
    attack: 0.156,
    release: 1.8,
    lfoRate: 3.2,
    lfoDepth: 0.529,
    lfoTarget: 'volume',
    delay: 0.674,
  } satisfies Required<Omit<TrackPatch, 'drumKit' | 'acoustic'>>
  for (const t of draft.tracks) Object.assign(t, controls, { notes: [] })
  draft.tracks[0].drumKit = 3
  draft.tracks[1].acoustic = 2
  const all = changes(base, draft)
  assert.equal(all.length, 3 + 32 + 4 * Object.keys(controls).length + 2)
  assert.equal(new Set(all.map((c) => c.id)).size, all.length)
  assert.deepEqual(changes(base, structuredClone(draft)), all)
  assert.deepEqual(
    applyEdits(
      base,
      all.map((c) => c.edit),
    ),
    draft,
  )
})

test('a full track can move notes into an earlier bar without transient overflow', () => {
  const base = demoProject()
  base.tracks[3].notes = Array.from({ length: 512 }, (_, i) => hit(Math.floor(i / 4), 45 + (i % 4)))
  const draft = structuredClone(base)
  draft.tracks[3].notes.pop()
  draft.tracks[3].notes.unshift(hit(0, 50))
  const all = changes(base, draft)
  assert.deepEqual(
    all.map((c) => c.bar),
    [7, 0],
  )
  const combined = applyEdits(
    base,
    all.map((c) => c.edit),
  )
  assert.deepEqual(combined, validateProject(draft))
  draft.tracks[3].notes[0].pitch = 70
  assert.deepEqual(
    applyEdits(
      base,
      all.map((c) => c.edit),
    ),
    combined,
  )
})

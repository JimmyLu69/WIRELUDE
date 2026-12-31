import test from 'node:test'
import assert from 'node:assert/strict'
import { blendReferences, tempo, type Reference } from '../src/reference-style.ts'
import { directions, referenceSketch } from '../src/reference-sketch.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { scoreMap } from '../src/score-map.ts'
function reference(id: string, bpm: number | null, weight: number, v: number): Reference {
  return {
    id,
    name: id + '.wav',
    weight,
    seconds: 10,
    levels: [1],
    profile: {
      bpm,
      confidence: bpm ? 0.95 : 0,
      activity: v,
      syncopation: v,
      bass: 1 - v,
      bright: v,
      width: v,
      contrast: v,
      minor: v,
      energy: Array(8).fill(v),
    },
  }
}
test('Reference blend normalizes weights and isolates per-dimension choices', () => {
  const a = reference('low', 90, 75, 0),
    b = reference('high', 150, 25, 1)
  const blend = blendReferences([a, b])
  assert.equal(blend.bpm, 105)
  assert.equal(blend.bass, 0.75)
  assert.equal(blend.energy[6], 0.25)
  const mixed = blendReferences([a, b], { groove: b.id, tone: a.id, mood: b.id })
  assert.equal(mixed.bpm, 150)
  assert.equal(mixed.bass, 1)
  assert.equal(mixed.minor, 1)
  assert.equal(mixed.syncopation, 1)
  assert.deepEqual(mixed.energy, b.profile.energy)
  assert.deepEqual(blendReferences([a, { ...b, weight: 0 }]), a.profile)
  assert.throws(() => blendReferences([{ ...a, weight: 0 }]), /weights/)
  const unknown = reference('unknown', null, 100, 0)
  assert.equal(blendReferences([unknown, b]).bpm, 150)
  assert.equal(tempo(blendReferences([unknown])), 80)
})
test('Reference candidates are editable, independent of the file and lock-safe', () => {
  const input = demoProject(),
    original = structuredClone(input)
  for (const v of [0, 0.3, 0.5, 1]) {
    const { profile } = reference('private', 60 + 120 * v, 100, v)
    const results = new Set<string>()
    for (const direction of directions) {
      const take = referenceSketch(profile, 808, direction)
      assert.deepEqual(take.notes, referenceSketch(profile, 808, direction).notes)
      results.add(JSON.stringify(take.notes))
      const q = applyEdits(input, take.edits)
      assert.equal(q.bpm, profile.bpm)
      assert.equal(q.production?.timeline?.bars, 8)
      assert.equal(scoreMap(q).sections.length, 8)
      assert(!JSON.stringify(q).includes('private.wav'))
      for (const lane of q.production!.timeline!.lanes) {
        const track = q.tracks.find((t) => t.id === lane.from)!
        assert(track.notes.length > 0)
        assert.deepEqual(lane.clips[0].samples, [])
        if (lane.from === 'lead') assert.equal(lane.musicalRole, 'melody')
        if (lane.from === 'pad') assert.equal(lane.musicalRole, 'accompaniment')
      }
      const locked = structuredClone(q)
      locked.tracks[2].locked = true
      assert.throws(() => applyEdits(locked, take.edits), /lock/i)
    }
    assert.equal(results.size, 3)
  }
  assert.deepEqual(input, original)
})

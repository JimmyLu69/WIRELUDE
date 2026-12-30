import { test } from 'node:test'
import assert from 'node:assert/strict'
import { patchSchema, makeNode, noteStream } from '../src/patch.ts'
import { demoProject } from '../src/demo.ts'

test('reject invalid audio timeline spans, unrecognized pad indices and misplaced clip data', () => {
  const clip = { sample: 'take', step: 0, length: 8, level: 1, offset: 0, portion: 1, lane: 0 }
  const valid = (kind: string, data: object) =>
    patchSchema.safeParse({ nodes: [{ ...makeNode(kind, 'n', 0, 0), ...data }], cables: [] }).success
  assert.ok(valid('sampleCanvas', { clips: [clip] }))
  assert.ok(valid('beats', { clips: Array(64).fill(clip) }))
  assert.ok(!valid('beats', { clips: Array(65).fill(clip) }))
  for (const invalid of [
    { sample: '../../a' },
    { level: -1 },
    { length: 0 },
    { portion: 0 },
    { lane: 8 },
    { step: -1 },
    { offset: 1 },
  ]) {
    assert.ok(!valid('sampleCanvas', { clips: [{ ...clip, ...invalid }] }))
  }
  assert.ok(!valid('samplerGrid', { clips: [clip] }))
  assert.ok(!valid('sampleCanvas', { pads: { 1: 'a' } }))
  for (const key of ['64', '01', '-1', 'constructor', 'x']) {
    assert.ok(!valid('drumPlayer', { pads: { [key]: 'take' } }))
  }
  assert.ok(valid('drumPlayer', { pads: { 0: 'take', 63: 'last' } }))
})
test('live grid and kit pad preview triggers the instrument, with bypass respected', () => {
  for (const kind of ['drumPlayer', 'samplerGrid']) {
    const pad = makeNode(kind, 'pad', 0, 0)
    const project = { ...demoProject(), patch: { nodes: [pad], cables: [] } }
    const live = { id: 'pad', note: { pitch: 38, step: 0, length: 1, velocity: 0.75 } }
    assert.deepEqual(noteStream(project, 0, live).get('pad'), [live.note])
    pad.bypass = true
    assert.equal(noteStream(project, 0, live).has('pad'), false)
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { padCount, padIndex, padTrigger } from '../src/voices-samples.ts'
import { makeNode, patchSchema, noteStream } from '../src/patch.ts'
import { demoProject } from '../src/demo.ts'
import { sampleIds } from '../src/samples.ts'

test('legacy drum and chromatic slice indices stay stable, with independent velocities on grid rows', () => {
  const drum = makeNode('drumPlayer', 'kit', 0, 0)
  assert.deepEqual(
    [36, 38, 42, 46].map((n) => padIndex(drum, n, 1)),
    [0, 1, 2, 3],
  )
  drum.params.selection = 1
  assert.deepEqual(
    [35, 36, 37, 40].map((n) => padIndex(drum, n, 0.2)),
    [3, 0, 1, 0],
  )
  drum.params.selection = 2
  assert.deepEqual(
    [0, 0.249, 0.25, 0.499, 0.5, 0.75, 1].map((v) => padIndex(drum, 44, v)),
    [0, 0, 1, 1, 2, 3, 3],
  )
  const grid = makeNode('samplerGrid', 'grid', 0, 0, { rows: 2, cols: 3 })
  assert.deepEqual(
    [35, 36, 38, 39, 40, 42].map((p) => padIndex(grid, p, 1)),
    [5, 0, 2, 3, 4, 0],
  )
  grid.params.selection = 1
  assert.deepEqual(
    [35, 36, 38, 39].map((p) => [padIndex(grid, p, 0.2), padIndex(grid, p, 1)]),
    [
      [2, 5],
      [0, 3],
      [2, 5],
      [0, 3],
    ],
  )
})
test('every audition maps back to the chosen pad including reserved drum lanes and the last velocity layer', () => {
  for (const first of [0, 36, 44, 62, 119, 127]) {
    const nodes = []
    for (const selection of [0, 1, 2])
      for (let slices = 1; slices <= 64; slices++)
        nodes.push(makeNode('drumPlayer', 'drum', 0, 0, { first, selection, slices }))
    for (const selection of [0, 1])
      for (let rows = 1; rows <= 8; rows++)
        for (let cols = 1; cols <= 8; cols++)
          nodes.push(makeNode('samplerGrid', 'keys', 0, 0, { first, selection, rows, cols }))
    for (const n of nodes)
      for (let i = 0; i < padCount(n); i++) {
        const { pitch, velocity, low, high } = padTrigger(n, i)
        assert.ok(pitch >= 0 && pitch <= 127 && velocity > 0 && velocity <= 1 && low >= 1 && high <= 127)
        assert.equal(padIndex(n, pitch, velocity), i)
        assert.equal(padIndex(n, pitch, low / 127), i)
        assert.equal(padIndex(n, pitch, high / 127), i)
      }
  }
})
test('kit pad maps survive validation and feed live triggers without an upstream sequencer', () => {
  const node = {
    ...makeNode('drumPlayer', 'kit', 0, 0, { slices: 64 }),
    sample: 'base',
    pads: { 0: 'snare', 3: 'snare', 63: 'other' },
  }
  const patch = patchSchema.parse({ nodes: [node], cables: [] })
  assert.deepEqual(new Set(sampleIds(patch.nodes[0])), new Set(['base', 'snare', 'other']))
  const note = { step: 0, length: 1, velocity: 0.7, pitch: 36 }
  assert.deepEqual(noteStream({ ...demoProject(), patch }, 0, { id: 'kit', note }).get('kit'), [note])
  assert.equal(
    patchSchema.safeParse({ nodes: [{ ...node, pads: { 64: 'other' } }], cables: [] }).success,
    false,
  )
  assert.equal(
    patchSchema.safeParse({ nodes: [{ ...makeNode('sampler', 'osc', 0, 0), pads: { 0: 'x' } }], cables: [] })
      .success,
    false,
  )
})

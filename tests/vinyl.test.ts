import assert from 'node:assert/strict'
import test from 'node:test'
import { lockVinyl, type DeckState } from '../src/vinyl.ts'
import { makeNode, patchSchema } from '../src/patch.ts'

const measured = (speed: number): DeckState => ({
  speed,
  reference: speed,
  signal: true,
  ready: true,
  left: 0.5,
  right: 0.5,
  ratio: 1,
  test: null,
  setTest: () => {},
})

test('vinylControl preserves signed reference and original patch when learning', () => {
  const node = makeNode('vinylControl', 'turntable', 0, 0, { deck: 3, depth: 0.65 })
  const params = lockVinyl(node.params, measured(-945.512))
  assert.ok(params)
  assert.equal(params.reference, 945.51)
  assert.equal(params.polarity, 1)
  assert.equal(params.deck, 4)
  assert.equal(node.params.deck, 3)
  const patch = patchSchema.parse({ nodes: [{ ...node, params }], cables: [] })
  assert.equal(patch.nodes[0].params.depth, 0.65)
  assert.equal(lockVinyl(params, measured(882.7))?.polarity, 0)
})

test('vinylControl cannot calibrate stopped, unstable or missing input', () => {
  const p = { deck: 3 }
  assert.equal(lockVinyl(p), undefined)
  assert.equal(lockVinyl(p, { ...measured(1000), ready: false }), undefined)
  assert.equal(lockVinyl(p, { ...measured(1000), signal: false }), undefined)
  for (const hz of [0, 0.3, NaN, -Infinity, 8100]) assert.equal(lockVinyl(p, measured(hz)), undefined)
})

test('legacy decks still load and use unsigned, rounded references', () => {
  for (const deck of [0, 1, 2]) {
    const params = { deck, reference: 1000, depth: 1, time: 0.01 }
    const node = { id: 'vinyl', kind: 'vinylControl', x: 0, y: 0, params }
    const patch = patchSchema.parse({ nodes: [node], cables: [] })
    assert.deepEqual(patch.nodes[0].params, { ...params, polarity: 0 })
    assert.equal(lockVinyl(params, measured(-845.51))?.reference, 846)
    assert.equal(lockVinyl(params, measured(50)), undefined)
  }
})

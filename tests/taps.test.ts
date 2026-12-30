import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { makeNode, noteStream, patchSchema, taps } from '../src/patch.ts'

const pattern = Array.from({ length: 32 }, (_, i) => ({
  pitch: i % 2 ? 64 : 48,
  velocity: i % 3 ? 0.8 : 0.25,
  length: 0.5,
  step: i,
}))
function graph(kind: string, a: string, b: string) {
  const source = { ...makeNode('liveKeys', 'keys', 0, 0), pattern }
  const router = makeNode(kind, 'route', 0, 0)
  return {
    nodes: [source, router, makeNode('oscillator', 'one', 0, 0), makeNode('fmSynth', 'two', 0, 0)],
    cables: [
      { from: 'keys', to: 'route', port: 'events' },
      { from: 'route', to: 'one', port: 'events', tap: a },
      { from: 'route', to: 'two', port: 'events', tap: b },
    ],
  }
}
test('pin two simultaneous routes to one node without duplicating or dropping events', () => {
  for (const [kind, a, b] of [
    ['noteHocket', 'A', 'B'],
    ['pulseHocket', 'A', 'B'],
    ['noteRouter', 'Low', 'High'],
    ['pulseRouter', 'Odd', 'Even'],
    ['noteExpression', 'Match', 'Reject'],
    ['noteStepper', '1', '2'],
    ['noteSorter', 'Key 48', 'Key 64'],
  ]) {
    const patch = patchSchema.parse(graph(kind, a, b))
    const streams = noteStream({ ...demoProject(), patch })
    const left = streams.get('one')!,
      right = streams.get('two')!
    assert.ok(left.length && right.length, kind)
    assert.deepEqual(
      [...left, ...right].sort((a, b) => a.step - b.step),
      pattern,
      kind,
    )
    assert.equal(streams.get('route:' + a)?.length, left.length)
  }
})
test('cables can recombine named outputs but not duplicate the same tap', () => {
  const g = graph('noteRouter', 'Low', 'High')
  g.cables[2].to = 'one'
  const patch = patchSchema.parse(g)
  assert.deepEqual(noteStream({ ...demoProject(), patch }).get('one'), pattern)
  g.cables[2].tap = 'Low'
  assert.throws(() => patchSchema.parse(g), /Already connected/)
  g.cables[2].tap = 'Left'
  assert.throws(() => patchSchema.parse(g), /Unknown output/)
  assert.deepEqual(taps('constructor'), [])
})
test('the next-note output is independent of pass-through and works for live input', () => {
  const patch = patchSchema.parse(graph('noteChain', 'Input', 'Next'))
  const streams = noteStream({ ...demoProject(), patch }, 0, { id: 'keys', note: pattern[0] })
  assert.deepEqual(streams.get('one'), [pattern[0]])
  assert.equal(streams.get('two')!.length, 1)
  assert.equal(streams.get('two')![0].step, patch.nodes[1].params.delay)
})
test('radio lanes fire on their own step and the default outlet is unchanged', () => {
  const g = graph('radioSequencer', 'A', 'B')
  g.cables.shift()
  g.nodes[1].text = 'A B'
  const patch = patchSchema.parse(g)
  const streams = noteStream({ ...demoProject(), patch })
  assert.deepEqual(streams.get('one'), streams.get('route'))
  assert.deepEqual(
    streams
      .get('two')!
      .slice(0, 3)
      .map((e) => e.step),
    [2, 6, 10],
  )
})
test('direct note creator action does not wait for an external clock or apply the pattern offset', () => {
  const g = graph('noteCreator', 'A', 'B')
  g.cables = g.cables.slice(0, 1)
  g.cables.push({ from: 'route', to: 'one', port: 'events' })
  g.nodes[1].params.offset = 4
  const patch = patchSchema.parse(g)
  const streams = noteStream({ ...demoProject(), patch }, 0, { id: 'route', note: pattern[0] })
  assert.deepEqual(streams.get('one'), [pattern[0]])
})

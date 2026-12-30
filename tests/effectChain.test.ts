import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chainsFor, editChain, insertKinds, linkedInsert } from '../src/effectChain.ts'
import { makeNode, directPatch, patchSchema, synthPatch, taps, wire } from '../src/patch.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Patch } from '../src/patchTypes.ts'

const unit = (kind: string, id: string) => makeNode(kind, id, 0, 0)
const edge = (from: string, to: string, port = 'audio') => ({ from, to, port })
const path = (p: Patch, id = 'vol') => chainsFor(p, id)[0]
const sequence = (p: Patch, id = 'vol') => path(p, id).effects.map((n) => n.id)
function example(): Patch {
  return patchSchema.parse({
    bars: 3,
    beats: 5,
    beatUnit: 8,
    nodes: [
      unit('audioRouter', 'router'),
      { ...unit('gain', 'vol'), cc: { gain: 6 }, automation: { gain: [{ step: 2, value: 0.5 }] } },
      unit('sidechain', 'duck'),
      unit('delay', 'delay1'),
      unit('output', 'master'),
      unit('trackIn', 'key'),
      unit('lfo', 'mod'),
      unit('spectrum', 'meter'),
      unit('send', 'aux'),
    ],
    cables: [
      { ...edge('router', 'vol'), tap: '99', amount: -0.5 },
      { ...edge('vol', 'duck'), amount: 0.75 },
      edge('duck', 'delay1'),
      edge('delay1', 'master'),
      edge('key', 'duck', 'side'),
      { ...edge('mod', 'vol', '@gain'), amount: 0.3 },
      edge('vol', 'meter'),
      edge('vol', 'aux'),
      { ...edge('router', 'master'), tap: '2' },
    ],
  })
}

test('router exposes numbered taps, enforces bounds and round trips the public graph format', () => {
  const p = example()
  assert.deepEqual(
    taps('audioRouter'),
    Array.from({ length: 99 }, (_, i) => String(i + 1)),
  )
  for (const tap of ['0', '100', 'other']) assert.throws(() => wire(p, { ...edge('router', 'master'), tap }))
  const project = applyEdits(demoProject(), [
    { op: 'patch', value: p },
    { op: 'module', id: 'router', set: { route: 99, fade: 0 } },
  ])
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project)
  assert.equal(path(project.patch!, 'router').edges[0].tap, '99')
  for (const route of [0, 1.5, 100])
    assert.throws(() => applyEdits(project, [{ op: 'module', id: 'router', set: { route } }]))
})

test('moving an insert from any selected effect keeps unrelated cables, amounts and automation unchanged', () => {
  const p = example(),
    original = structuredClone(p)
  assert.deepEqual(sequence(p, 'duck'), ['vol', 'duck', 'delay1'])
  assert.equal(chainsFor(p, 'vol').length, 3)
  const q = editChain(p, path(p), { action: 'move', index: 0, direction: 1 })
  assert.deepEqual(sequence(q), ['duck', 'vol', 'delay1'])
  assert.deepEqual(p, original)
  assert.deepEqual(q.nodes, p.nodes)
  assert.deepEqual(q.cables.slice(4), p.cables.slice(4))
  assert.deepEqual(q.cables[0], { ...edge('router', 'duck'), tap: '99', amount: -0.5 })
  assert.deepEqual(q.cables[1], { ...edge('duck', 'vol'), amount: 0.75 })
  assert.deepEqual(editChain(q, path(q), { action: 'move', index: 1, direction: -1 }), p)
  assert.throws(() => editChain(q, path(p), { action: 'remove', index: 1 }), /current path/)
  assert.throws(() => editChain(p, path(p), { action: 'move', index: 0, direction: -1 }), /edge/)
})

test('removing a linked insert preserves sends, sidechain and modulation, and multiplies the bridged gain', () => {
  const p = example()
  assert.equal(linkedInsert(p, path(p), 'vol'), true)
  const q = editChain(p, path(p), { action: 'remove', index: 0 })
  assert.deepEqual(q.nodes, p.nodes)
  assert.deepEqual(q.cables.slice(4), p.cables.slice(4))
  assert.deepEqual(q.cables[0], p.cables[0])
  assert.deepEqual(q.cables[1], { ...edge('router', 'duck'), tap: '99', amount: -0.375 })
  assert.deepEqual(sequence(q, 'duck'), ['duck', 'delay1'])
  const r = editChain(q, path(q, 'duck'), { action: 'remove', index: 0 })
  assert.ok(r.nodes.some((n) => n.id === 'duck'))
  assert.deepEqual(
    r.cables.filter((c) => c.to === 'duck'),
    [edge('key', 'duck', 'side')],
  )
  assert.deepEqual(sequence(r, 'delay1'), ['delay1'])
})

test('a public preset can insert, bypass and remove each supported effect via the same serialized graph', () => {
  const p = patchSchema.parse(directPatch())
  assert.equal(path(p, 'mix').source.id, 'mix')
  assert.equal(path(p, 'mix').target.id, 'fft')
  for (const kind of insertKinds) {
    const q = editChain(p, path(p, 'mix'), { action: 'add', kind })
    assert.deepEqual(sequence(q, 'mix'), [kind + '1'])
    const project = applyEdits(demoProject(), [{ op: 'patch', value: q }])
    assert.deepEqual(project.patch, q)
    const r = editChain(q, path(q, 'mix'), { action: 'bypass', index: 0 })
    assert.equal(r.nodes.at(-1)?.bypass, true)
    const s = editChain(r, path(r, 'mix'), { action: 'remove', index: 0 })
    assert.deepEqual(s, p)
  }
  assert.deepEqual(sequence(synthPatch(), 'room'), ['room'])
})

test('ambiguous splits are separate selectable paths. Duplicate and cyclic rewires fail atomically', () => {
  const p = example()
  const extra = wire(p, edge('duck', 'master'))
  assert.deepEqual(sequence(extra), ['vol'])
  assert.equal(chainsFor(extra, 'duck').length, 3)
  assert.throws(
    () => editChain(extra, path(extra, 'delay1'), { action: 'remove', index: 0 }),
    /Already connected/,
  )
  const cycle = wire(p, edge('vol', 'duck', 'side'))
  assert.throws(() => editChain(cycle, path(cycle), { action: 'move', index: 0, direction: 1 }), /Circular/)
  assert.deepEqual(sequence(cycle), ['vol', 'duck', 'delay1'])
  const withCue = patchSchema.parse({
    ...p,
    nodes: [
      ...p.nodes,
      { ...unit('eventCanvas', 'cue'), cues: [{ step: 1, target: 'delay1', key: 'mix', value: 0.4 }] },
    ],
  })
  const keep = editChain(withCue, path(withCue), { action: 'remove', index: 2 })
  assert.deepEqual(keep.nodes, withCue.nodes)
})

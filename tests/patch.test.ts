import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bandPatch,
  harmonyPatch,
  directPatch,
  synthPatch,
  specs,
  inputs,
  makeNode,
  patchSchema,
  wire,
  noteStream,
  stepsFor,
} from '../src/patch.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { changes } from '../src/cherry.ts'
import { demoProject } from '../src/demo.ts'
import { makeMidi, readMidi } from '../src/midi.ts'
import { effectSpecs } from '../src/effects.ts'
import { sourceSpecs, voiceSpecs, modSpecs } from '../src/voices.ts'
import { eventSpecs } from '../src/events.ts'

test('every registered graph type validates, with complete defaults and unique keys', () => {
  const catalogs = [sourceSpecs, voiceSpecs, modSpecs, eventSpecs, effectSpecs]
  const keys = catalogs.flatMap((c) => Object.keys(c))
  assert.equal(keys.length, new Set(keys).size)
  for (const [kind, spec] of Object.entries(specs)) {
    const node = makeNode(kind, 'u', 10, 10)
    const parsed = patchSchema.parse({ nodes: [{ ...node, params: {} }], cables: [] })
    // Sparse imports preserve older voicing. Explicit factory defaults must round-trip unchanged.
    const compatibility: Record<string, Record<string, number>> = {
      oscillator: { unison: 0 },
      drumSynth: { kit: 0 },
      karplusStrong: { engine: 1 },
      pitchShift: { engine: 1 },
      pitchChorus: { engine: 1 },
    }
    assert.deepEqual(parsed.nodes[0].params, { ...node.params, ...compatibility[kind] }, kind)
    assert.deepEqual(patchSchema.parse({ nodes: [node], cables: [] }).nodes[0].params, node.params, kind)
    for (const key of spec.modulatable ?? []) {
      assert.ok(spec.params[key], kind + ' has ' + key)
      assert.ok(inputs(kind).includes('@' + key))
    }
  }
})
test('patch presets contain only connectable native ports', () => {
  for (const value of [directPatch(), synthPatch(), bandPatch(), harmonyPatch()]) {
    const p = applyEdits(demoProject(), [{ op: 'patch', value }])
    assert.deepEqual(p.patch, value)
    assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), p)
    assert.deepEqual(applyEdits(p, [{ op: 'patch', value: null }]), demoProject())
  }
})
test('cycles, broken types, bad ports, duplicates and invalid parameter changes do not commit', () => {
  const p = directPatch()
  assert.throws(() => wire(p, p.cables[0]))
  for (const from of ['master', 'fft', 'missing', 'mix'])
    assert.throws(() => wire(p, { from, to: 'mix', port: 'audio' }))
  assert.throws(() => wire(p, { from: 'track0', to: 'mix', port: '@gain' }))
  const song = { ...demoProject(), patch: p }
  for (const set of [{ fake: 1 }, { gain: 12 }, { gain: null }, { gain: Infinity }])
    assert.throws(() => applyEdits(song, [{ op: 'module', id: 'mix', set }]))
  assert.equal(p.nodes.find((n) => n.id === 'mix')!.params.gain, 1)
  assert.throws(() => validateProject({ ...song, patch: { nodes: [p.nodes[0], p.nodes[0]], cables: [] } }))
})
test('parameter review retains independent decisions across the graph', () => {
  const p = { ...demoProject(), patch: synthPatch() }
  const edits = [
    { op: 'module', id: 'voice', set: { cutoff: 1100, level: 0.2 } },
    { op: 'module', id: 'motion', set: { rate: 3 } },
  ]
  const mod = applyEdits(p, edits)
  const list = changes(p, mod)
  assert.equal(list.length, 3)
  const selected = applyEdits(
    p,
    list.filter((c) => c.id === 'mod:voice:cutoff').map((c) => c.edit),
  )
  assert.equal(selected.patch!.nodes[1].params.cutoff, 1100)
  assert.equal(selected.patch!.nodes[1].params.level, p.patch.nodes[1].params.level)
  assert.deepEqual(selected.patch!.nodes[2].params, p.patch.nodes[2].params)
  assert.equal(changes(p, { ...p, patch: directPatch() }).length, 1)
})
test('event routing, independent meter, live keys and song sections', () => {
  const song = { ...demoProject(), patch: synthPatch() }
  const input = song.tracks[2].notes
  assert.equal(noteStream(song).get('voice')!.length, input.length)
  const n = { step: 0, pitch: 49, length: 2, velocity: 0.6 }
  assert.deepEqual(noteStream(song, 0, { id: 'keys', note: n }).get('voice'), [n])
  const first = { ...makeNode('noteGrid', 'grid', 10, 10), pattern: [n, { ...n, pitch: 50, step: 16 }] }
  const second = { ...makeNode('songBuilder', 'song', 10, 10), text: 'B - A' }
  const p = {
    ...song,
    patch: {
      nodes: [first, second],
      cables: [{ from: 'grid', to: 'song', port: 'events' }],
      bars: 4,
      beats: 3,
    },
  }
  assert.equal(stepsFor(p.patch), 48)
  assert.deepEqual(
    noteStream(p)
      .get('song')
      ?.map((e) => [e.step, e.pitch]),
    [
      [0, 50],
      [32, 49],
    ],
  )
})
test('MIDI note import round-trips timing and velocity and clamps tails', () => {
  const notes = [
    { step: 0, length: 1.5, pitch: 60, velocity: 90 / 127 },
    { step: 1.5, length: 2, pitch: 61, velocity: 1 },
  ]
  const bytes = makeMidi(notes, 112, 3)
  assert.deepEqual(readMidi(bytes, 48), notes)
  assert.equal(readMidi(bytes, 2)[1].length, 0.5)
})

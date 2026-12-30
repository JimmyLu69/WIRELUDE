import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits } from '../src/core.ts'
import { changes } from '../src/cherry.ts'
import { demoProject } from '../src/demo.ts'
import { makeNode, noteStream, patchSchema } from '../src/patch.ts'
import { harmonicNode, modes, degrees } from '../src/harmony.ts'
import { scaleBank } from '../src/scaleBank.ts'
import { detectEvents } from '../src/detection.ts'
import type { Patch } from '../src/patchTypes.ts'
const make = (kind: string, p: Record<string, number> = {}) => makeNode(kind, kind, 0, 0, p)
const harmony = { root: 2, mode: 'Dorian' }
const hit = (pitch: number) => ({ pitch, velocity: 1, step: 0, length: 1 })

test('an agent can propose a patch scale separately, restore local scales and reject bad modes atomically', () => {
  const project = { ...demoProject(), patch: patchSchema.parse({ nodes: [make('scale')], cables: [] }) }
  const draft = applyEdits(project, [
    { op: 'harmony', value: harmony },
    { op: 'module', id: 'scale', set: { bias: 2 } },
  ])
  const diff = changes(project, draft)
  assert.deepEqual(
    diff.map((v) => v.id),
    ['project:harmony', 'mod:scale:bias'],
  )
  assert.equal(diff[0].detail, 'Local scales → D Dorian')
  const keyOnly = applyEdits(project, [diff[0].edit])
  assert.deepEqual(keyOnly.patch?.harmony, harmony)
  assert.equal(keyOnly.patch?.nodes[0].params.bias, 0)
  assert.deepEqual(applyEdits(keyOnly, [{ op: 'harmony', value: null }]), project)
  for (const value of [
    { root: 12, mode: 'Minor' },
    { root: 3.3, mode: 'Major' },
    { root: 1, mode: '__proto__' },
  ])
    assert.throws(() => applyEdits(project, [{ op: 'harmony', value }]))
  assert.throws(() => applyEdits(demoProject(), [{ op: 'harmony', value: harmony }]), /Enable patch/)
  assert.equal(project.patch.harmony, undefined)
})
test('linked theory, keyboard, progression and vocal modules use all fifteen modes without editing the local settings', () => {
  const src = { ...make('liveKeys'), pattern: [hit(60)] }
  const keyboard = { ...make('gridKeyboard', { layout: 2, start: 60, root: 48 }) }
  const song = { ...make('chaosEngine'), text: 'I V VI' }
  const nodes = [
    src,
    keyboard,
    song,
    make('diatonicChord'),
    make('whiteKeys'),
    make('scaleDegree'),
    make('scale'),
    { ...make('noteSinger'), pattern: [hit(60)] },
    make('autoTalent'),
  ]
  const patch: Patch = {
    nodes,
    cables: nodes
      .filter((n) => ['scale', 'scaleDegree', 'whiteKeys', 'diatonicChord', 'gridKeyboard'].includes(n.kind))
      .map((n) => ({ from: src.id, to: n.id, port: 'events' })),
  }
  for (const mode of modes) {
    const p = patchSchema.parse({ ...patch, harmony: { root: 6, mode }, tuning: 432 })
    const streams = noteStream({ ...demoProject(), patch: p })
    for (const id of [
      'scale',
      'scaleDegree',
      'whiteKeys',
      'diatonicChord',
      'gridKeyboard',
      'chaosEngine',
      'noteSinger',
    ]) {
      const notes = streams.get(id)!
      assert.ok(notes?.length, mode + ' ' + id)
      assert.ok(
        notes.every((n) => degrees(mode).includes((n.pitch + 6) % 12)),
        mode + ' ' + id,
      )
    }
    assert.equal(streams.get('gridKeyboard')?.[0].pitch, 54)
    const tuning = harmonicNode(p.nodes.at(-1)!, p).params
    assert.deepEqual([tuning.tuning, tuning.scale, tuning.tone6], [432, 5, 1])
    assert.equal(p.nodes[1].params.root, 48)
    const custom = { ...keyboard, localScale: true }
    assert.equal(harmonicNode(custom, p), custom)
    assert.equal(harmonicNode(keyboard, p), harmonicNode(keyboard, p))
  }
  assert.equal(modes.length, 15)
})
test('scale bank spans four scale octaves with a cap of 40 bins, suppresses weak octaves and follows concert tuning', () => {
  const rate = 48000
  const p = make('noteSinger', { scale: 1, threshold: 0.01, analysis: 1 }).params
  assert.equal(scaleBank(rate, { ...p, scale: 0 }).bins.length, 40)
  const signal = (f: number, mix: number) =>
    Float32Array.from(
      { length: rate / 2 },
      (_, i) => 0.2 * (Math.sin((2 * Math.PI * f * i) / rate) + mix * Math.sin((4 * Math.PI * f * i) / rate)),
    )
  for (const [mix, pitch] of [
    [0, 57],
    [1.4, 57],
    [2.5, 69],
  ]) {
    const bank = scaleBank(rate, p, 432)
    assert.equal(bank.bins.length, 28)
    assert.equal(bank.push(signal(216, mix)), pitch)
  }
  const x = new Float32Array(rate * 2)
  x.set(signal(216, 0))
  x.set(signal(432, 0), rate)
  const notes = detectEvents('noteSinger', x, rate, 120, p, 432)
  assert.deepEqual(
    notes.map((n) => n.pitch),
    [57, 69],
  )
  assert.deepEqual(
    notes.map((n) => Math.round(n.step + n.length)),
    [4, 12],
  )
  assert.equal(notes[0].velocity, 80 / 127)
  assert.deepEqual(detectEvents('noteSinger', new Float32Array(48000), rate, 120, p), [])
})

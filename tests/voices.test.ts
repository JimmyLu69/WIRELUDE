import assert from 'node:assert/strict'
import test from 'node:test'
import { createVoice, modSpecs, sampleKinds, sourceSpecs, voiceSpecs } from '../src/voices.ts'
import { motionPath, trajectory } from '../src/voices-path.ts'
import { changes } from '../src/cherry.ts'
import { demoProject } from '../src/demo.ts'

test('patch synthesis catalogue has unique kinds, valid defaults and routable parameters', () => {
  const specs = { ...voiceSpecs, ...sourceSpecs, ...modSpecs }
  const groups = [voiceSpecs, sourceSpecs, modSpecs]
  assert.equal(
    Object.keys(specs).length,
    groups.reduce((n, group) => n + Object.keys(group).length, 0),
  )
  for (const [kind, spec] of Object.entries(specs)) {
    assert.ok(spec.name && spec.description && spec.group, kind)
    for (const key of spec.modulatable ?? []) assert.ok(spec.params[key], kind + '.' + key)
    for (const [key, p] of Object.entries(spec.params)) {
      assert.ok(p.min <= p.initial && p.initial <= p.max && p.step > 0, kind + '.' + key)
      if (p.options) assert.ok(p.options[p.initial], kind + '.' + key)
    }
    if (kind in voiceSpecs)
      assert.deepEqual(spec.inputs, kind === 'karplusStrong' ? ['events', 'audio'] : ['events'])
    if (kind in sourceSpecs) assert.deepEqual(spec.inputs ?? [], kind === 'signalGenerator' ? ['events'] : [])
  }
  assert.equal(new Set(sampleKinds).size, sampleKinds.length)
  for (const key of sampleKinds) assert.ok(voiceSpecs[key] ?? sourceSpecs[key])
})

test('foreign node types pass through the voice factory without allocating audio nodes', () => {
  for (const kind of ['output', 'compressor', 'constructor', 'toString']) {
    const unit = createVoice({ currentTime: 0 } as BaseAudioContext, {
      id: 'n',
      kind,
      params: {},
      x: 0,
      y: 0,
    })
    assert.equal(unit, undefined)
  }
})

test('gesture playback interpolates normalized lanes and recovers from malformed input', () => {
  const path = motionPath('[[0,0,-1],[0.5,1,1],[1,-1,0]]')
  const x = trajectory(path, 0)
  assert.equal(x(0.25), 0.5)
  assert.equal(x(0.75), 0)
  assert.equal(trajectory(path, 1)(0.25), 0)
  assert.equal(trajectory(path, 2)(0.5), 1)
  for (const bad of ['{', '[]', '[[0,3,0],[1,.1,.4]]', '[[1,0,0],[0,0,0]]']) {
    assert.deepEqual(motionPath(bad), motionPath())
  }
})

test('expression-only changes remain selectable by bar, including removals', () => {
  const base = demoProject()
  const draft = structuredClone(base)
  const note = draft.tracks[2].notes[0]
  Object.assign(note, { pressure: 0.4, bend: -2, wheel: 0.7, vibrato: 0.5, pan: 0.12 })
  assert.deepEqual(
    changes(base, draft).map((c) => c.id),
    ['lead:bar:0'],
  )
  assert.deepEqual(
    changes(draft, base).map((c) => c.id),
    ['lead:bar:0'],
  )
})

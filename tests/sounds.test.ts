import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { makeNode, specs, synthPatch } from '../src/patch.ts'
import { factorySounds, withSound } from '../src/sounds.ts'

test('sessions from before the sound library keep their synthesis engines', () => {
  const base = demoProject()
  delete base.tracks.find((t) => t.id === 'drums')!.drumKit
  const legacy: Record<string, [string, number]> = {
    oscillator: ['unison', 0],
    drumSynth: ['kit', 0],
    karplusStrong: ['engine', 1],
    pitchShift: ['engine', 1],
    pitchChorus: ['engine', 1],
    ...Object.fromEntries(
      [
        'freeverb',
        'delay',
        'multiTapDelay',
        'basicEq',
        'biquad',
        'butterworth',
        'compressor',
        'distortion',
        'bitcrush',
      ].map((k) => [k, ['mode', 0] as [string, number]]),
    ),
  }
  base.patch = synthPatch()
  for (const kind of Object.keys(legacy)) {
    if (!base.patch.nodes.some((n) => n.kind === kind)) base.patch.nodes.push(makeNode(kind, kind, 0, 0))
  }
  for (const n of base.patch.nodes) if (legacy[n.kind]) delete n.params[legacy[n.kind][0]]
  const saved = validateProject(base)
  for (const n of saved.patch!.nodes)
    if (legacy[n.kind]) {
      const [param, value] = legacy[n.kind]
      assert.equal(n.params[param], value, n.kind)
    }
  assert.deepEqual(validateProject(saved), saved)
  const switched = applyEdits(saved, [{ op: 'track', track: 'drums', set: { drumKit: 3 } }])
  assert.equal(switched.tracks.find((t) => t.id === 'drums')!.drumKit, 3)
  assert.throws(() => applyEdits(saved, [{ op: 'track', track: 'lead', set: { drumKit: 3 } }]))
  assert.throws(() => applyEdits(saved, [{ op: 'track', track: 'drums', set: { drumKit: 5 } }]))
})

test('agent preset edits match the studio and preserve modulation cables and notes', () => {
  const names = new Set<string>()
  for (const kind of Object.keys(specs)) {
    for (const sound of factorySounds(kind)) {
      const patch = synthPatch()
      const target = patch.nodes.find((n) => n.kind === kind) ?? makeNode(kind, 'target', 0, 0)
      if (!patch.nodes.includes(target)) patch.nodes.push(target)
      const base = validateProject({ ...demoProject(), patch })
      const edited = applyEdits(base, [{ op: 'module', id: target.id, set: sound.set }])
      assert.deepEqual(
        edited.patch!.nodes.find((n) => n.id === target.id),
        withSound(
          base.patch!.nodes.find((n) => n.id === target.id)!,
          sound,
        ),
        sound.name,
      )
      assert.deepEqual(edited.patch!.cables, base.patch!.cables)
      assert.deepEqual(edited.tracks, base.tracks)
      assert.ok(!names.has(sound.name), sound.name)
      names.add(sound.name)
    }
  }
  assert.ok(names.size >= 63)
})

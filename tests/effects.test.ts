import assert from 'node:assert/strict'
import test from 'node:test'
import { effectSpecs } from '../src/effects.ts'

test('effects expose valid defaults, typed inputs and real modulation targets', () => {
  const all = Object.entries(effectSpecs)
  assert.ok(all.length >= 47)
  for (const [kind, spec] of all) {
    assert.match(kind, /^[a-z][A-Za-z0-9]*$/)
    assert.equal(spec.inputs?.[0], 'audio')
    assert.ok(spec.name && spec.group && spec.description)
    for (const [key, p] of Object.entries(spec.params)) {
      assert.ok(p.initial >= p.min && p.initial <= p.max && p.step > 0, kind + '.' + key)
      if (p.options) assert.equal(p.options.length, p.max - p.min + 1)
    }
    for (const key of spec.modulatable ?? []) assert.ok(key in spec.params, kind + '.' + key)
  }
})

test('live harmony accepts events and bank switching does not require graph rebuilds', () => {
  assert.deepEqual(effectSpecs.pitchChorus.inputs, ['audio', 'events'])
  assert.equal(effectSpecs.pitchChorus.params.reference.initial, 60)
  assert.deepEqual(effectSpecs.loopStorer.params.slot.options, Array.from('ABCDEFGHIJKLMNOP'))
  for (const control of ['slot', 'mode', 'amount']) {
    assert.ok(effectSpecs.loopStorer.modulatable?.includes(control))
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { synthPatch } from '../src/patch.ts'
import { morph } from '../src/morph.ts'
import { panicMidi } from '../src/patchAudio.ts'

test('morph two snapshots by identity, preserve automation, topology, and explicit parameter choices', () => {
  const first = synthPatch(),
    last = structuredClone(first),
    destination = structuredClone(first)
  const patchVoice = destination.nodes.find((n) => n.kind === 'oscillator')!
  patchVoice.name = 'Current'
  const voice = last.nodes.find((n) => n.id === patchVoice.id)!
  voice.params.level = 0.12
  const level = patchVoice.params.level
  last.nodes.reverse()
  const middle = morph(destination, first, last, 0.25)
  assert.equal(middle.count, 1)
  assert.equal(middle.changes, 1)
  assert.equal(
    middle.patch.nodes.find((n) => n.id === patchVoice.id)?.params.level,
    Number((level * 0.75 + 0.03).toPrecision(12)),
  )
  assert.deepEqual(destination.cables, middle.patch.cables)
  assert.equal(patchVoice.params.level, level)
  patchVoice.automation = { level: [{ step: 0, value: 0.5 }] }
  assert.equal(morph(destination, first, last, 0.8).count, 0)
  assert.throws(() => morph(destination, first, last, -1))
})
test('panic clears pending MIDI, sustain, sounding and held notes on all sixteen channels', () => {
  const calls: number[][] = []
  panicMidi({
    clear: () => calls.push([]),
    send: (bytes: number[]) => calls.push(bytes),
  } as unknown as MIDIOutput)
  assert.deepEqual(calls, [
    [],
    ...Array.from({ length: 16 }, (_, i) => [64, 120, 123].map((cc) => [176 + i, cc, 0])).flat(),
  ])
})

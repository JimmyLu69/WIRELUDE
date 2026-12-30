import assert from 'node:assert/strict'
import test from 'node:test'
import { detectEvents } from '../src/detection.ts'
import { createHardware, hardwareSpecs } from '../src/hardware.ts'
import { processEvents } from '../src/events.ts'
import type { PatchNode } from '../src/patchTypes.ts'

function output(kind: string, values: Record<string, number> = {}) {
  const params = Object.fromEntries(
    Object.entries(hardwareSpecs[kind].params).map(([k, v]) => [k, v.initial]),
  )
  const n: PatchNode = { id: 'sink', x: 0, y: 0, kind, params: { ...params, ...values } }
  const messages: { data: number[]; time?: number }[] = []
  const port = {
    state: 'connected',
    send: (data: number[], time?: number) => messages.push({ data, time }),
  } as unknown as MIDIOutput
  const ctx = { currentTime: 2 } as BaseAudioContext
  const unit = createHardware(ctx, n, port)
  assert(unit?.trigger)
  return { unit, trigger: unit.trigger, messages, n, ctx, port }
}

test('MIDI controller events schedule on the selected channel and only run with a live port', () => {
  const { trigger, messages, n, ctx, port } = output('midiCC', { channel: 10, source: 1, controller: 74 })
  const start = performance.now()
  trigger(2.5, 1, 60, 0.5)
  assert.deepEqual(messages[0].data, [0xb9, 74, 64])
  assert(messages[0].time! >= start + 500)
  assert(!createHardware(ctx, n)?.trigger)
  assert(!createHardware({ startRendering: () => {} } as unknown as BaseAudioContext, n, port)?.trigger)
  assert(!createHardware(ctx, { ...n, kind: 'unknown' }, port))
  Object.assign(port, { state: 'disconnected' })
  trigger(2, 1, 60, 0.8)
  assert.equal(messages.length, 1)
})

test('Volca controller range and LinnStrument color messages use device-specific addresses', () => {
  for (let parameter = 0; parameter < 20; parameter++) {
    const { trigger, messages } = output('volcaBeatsControl', { parameter, value: 51 })
    trigger(2, 0.1, 60, 0.9)
    assert.deepEqual(messages[0].data, [0xb0, 40 + parameter, 51])
  }
  const { trigger, unit, messages } = output('linnstrumentControl', {
    row: 3,
    column: 2,
    mode: 1,
    base: 36,
    color: 5,
  })
  trigger(2, 1, 40, 0.5)
  trigger(2, 1, 115, 0.5)
  assert.deepEqual(
    messages.map((m) => m.data),
    [
      [176, 20, 6],
      [176, 21, 3],
      [176, 22, 5],
    ],
  )
  unit.dispose?.()
  assert.deepEqual(messages.at(-1)?.data, [176, 22, 0])
})

test('attack and monophonic pitch detection preserve a rest and return tempo-relative timing', () => {
  for (const rate of [8000, 44100, 48000]) {
    const mono = Float32Array.from({ length: rate }, (_, i) =>
      i >= rate * 0.4 && i < rate * 0.6
        ? 0
        : Math.sin((2 * Math.PI * (i < rate * 0.4 ? 440 : 220) * i) / rate),
    )
    const pitched = detectEvents('noteSinger', mono, rate, 120)
    assert.deepEqual(
      pitched.map((n) => n.pitch),
      [69, 57],
    )
    assert(pitched[0].step + pitched[0].length < pitched[1].step)
    const pulses = detectEvents('audioToPulse', mono, rate, 120)
    assert.equal(pulses.length, 2)
    assert(Math.abs(pulses[1].step - 4.8) < 0.05)
    assert.equal(detectEvents('audioToPulse', mono, rate, 60)[1].step, pulses[1].step / 2)
    const notes = processEvents(
      { id: 'n', kind: 'noteSinger', x: 0, y: 0, params: { transpose: 12 }, pattern: pitched },
      [],
      { steps: 16, cycle: 0, bpm: 120, tracks: [], side: [] },
    )
    assert.deepEqual(
      notes.map((n) => n.pitch),
      [81, 69],
    )
  }
})

test('silent and invalid sample inputs produce no detected events', () => {
  for (const kind of ['noteSinger', 'audioToPulse']) {
    assert.deepEqual(detectEvents(kind, new Float32Array(12000), 12000, 120), [])
    assert.deepEqual(detectEvents(kind, new Float32Array(0), 0, 0), [])
    assert.deepEqual(detectEvents(kind, new Float32Array([NaN]), Infinity, 120), [])
  }
})

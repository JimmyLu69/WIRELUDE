import assert from 'node:assert/strict'
import test from 'node:test'
import { demoProject } from '../src/demo.ts'
import { makeNode, noteStream, patchSchema } from '../src/patch.ts'
import { strumInput, stringsAt } from '../src/StrumControl.tsx'

function setup(mode: number) {
  const score = {
    ...makeNode('noteGrid', 'score', 0, 0),
    pattern: [70, 61, 66].map((pitch) => ({ step: 1, length: 3, pitch, velocity: 0.75, pressure: 0.4 })),
  }
  const strum = makeNode('noteStrummer', 'hand', 0, 0, { mode })
  const patch = patchSchema.parse({
    nodes: [
      score,
      strum,
      makeNode('capo', 'shift', 0, 0, { semitones: 2 }),
      makeNode('oscillator', 'voice', 0, 0),
    ],
    cables: [
      { from: 'score', to: 'hand', port: 'events' },
      { from: 'hand', to: 'shift', port: 'events' },
      { from: 'shift', to: 'voice', port: 'events' },
    ],
  })
  return { ...demoProject(), patch }
}

test('Automatic strum keeps the original separation. Manual strokes feed only the downstream path.', () => {
  const initial = setup(0)
  assert.deepEqual(
    noteStream(initial)
      .get('voice')
      ?.map((n) => [n.pitch, n.step]),
    [
      [63, 1],
      [68, 1.125],
      [72, 1.25],
    ],
  )
  const silent = setup(1)
  assert.equal(noteStream(silent).get('voice'), undefined)
  const notes = stringsAt(strumInput(silent, silent.patch, 'hand'), 2)
  assert.deepEqual(
    notes.map((n) => n.pitch),
    [61, 66, 70],
  )
  const picked = { ...notes[1], step: 0 }
  const live = noteStream(silent, 0, { id: 'hand', note: picked })
  assert.deepEqual(live.get('voice'), [{ ...picked, pitch: 68 }])
  assert.equal(live.get('score'), undefined)
})

test('Strumming respects named output taps, swing, and the end of a held chord', () => {
  const song = setup(1),
    patch = song.patch
  patch.swing = 0.5
  patch.nodes.push(makeNode('noteSorter', 'picked', 0, 0))
  patch.cables[0] = { from: 'score', to: 'picked', port: 'events' }
  patch.cables.push({ from: 'picked', tap: 'Key 66', to: 'hand', port: 'events' })
  const input = strumInput(song, patch, 'hand')
  assert.deepEqual(stringsAt(input, 1), [])
  assert.deepEqual(
    stringsAt(input, 1.5).map((n) => n.pitch),
    [66],
  )
  assert.deepEqual(stringsAt(input, 4.5), [])
})

test('A Ramper accepts the Events cable and a manual restart. A bypassed Ramper ignores both.', () => {
  const ramper = makeNode('ramper', 'ramp', 0, 0)
  const patch = patchSchema.parse({
    nodes: [makeNode('pulser', 'clock', 0, 0), ramper],
    cables: [{ from: 'clock', to: 'ramp', port: 'events' }],
  })
  const song = { ...demoProject(), patch }
  const live = { id: 'ramp', note: { step: 0, length: 1, pitch: 60, velocity: 1 } }
  assert.ok((noteStream(song).get('ramp') ?? []).length > 1)
  assert.deepEqual(noteStream(song, 0, live).get('ramp'), [live.note])
  patch.nodes[1].bypass = true
  assert.equal(noteStream(song, 0, live).get('ramp'), undefined)
  assert.equal(noteStream(song).get('ramp'), undefined)
})

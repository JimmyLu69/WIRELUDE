import test from 'node:test'
import assert from 'node:assert/strict'
import { drumRows, paintCells, ringPhase, sliderTokens, strength, writeDot } from '../src/sequencer-tools.ts'
import { eventSpecs, processEvents } from '../src/events.ts'

function run(kind: string, text: string, settings: Record<string, number> = {}) {
  const params = Object.fromEntries(
    Object.entries(eventSpecs[kind].params).map(([name, p]) => [name, p.initial]),
  )
  return processEvents({ kind, id: 'a', x: 0, y: 0, text, params: { ...params, ...settings } }, [], {
    steps: 16,
    bpm: 120,
    cycle: 0,
    tracks: [],
    side: [],
  })
}

test('Painting a named drum row keeps whitespace, separators and independent loop lengths', () => {
  const text = 'C2: X. o- ; ignored\n 38 : ... x...X\r\n42: 9...'
  const rows = drumRows(text)
  assert.deepEqual(
    rows.map((r) => [r.pitch, r.cells.length]),
    [
      [36, 4],
      [38, 8],
      [42, 4],
    ],
  )
  assert.equal(strength(text[rows[0].cells[2]]), 0.42)
  const changed = paintCells(text, rows[1].cells.slice(1, 4), '5')
  assert.equal(changed, 'C2: X. o- ; ignored\n 38 : .55 5...X\r\n42: 9...')
  assert.deepEqual(
    run('drumSequencer', changed)
      .filter((n) => n.pitch === 38)
      .map((n) => n.step),
    [1, 2, 3, 7, 9, 10, 11, 15],
  )
})

test('Rotating a cycle by an arc retains equal spacing across the phase boundary', () => {
  assert.equal(ringPhase(0, -1, 5), 0)
  assert.equal(ringPhase(1, 0, 5), 0.25)
  assert.equal(ringPhase(-1, 0, 5), 0.75)
  const notes = run('circleSequencer', '', { count: 5, phase: ringPhase(1, 0, 5) })
  assert.equal(notes.length, 5)
  assert.ok(notes.every((n, i) => Math.abs(n.step - (0.25 + i) * 3.2) < 1e-6))
})

test('Slider edits preserve unaffected token spelling, clamp to the open end and feed the existing warp', () => {
  const original = '0:C3:1, 0.125:F#4:0.28 | 0.6:49.5'
  const event = sliderTokens(original)[1]
  const text = writeDot(original, event, 0.5, 0.25, event.pitch)
  assert.equal(text, '0:C3:1, 0.5:F#4:0.75 | 0.6:49.5')
  const changed = run('sliderSequencer', text, { warp: 2, phase: 0.125 }).find((n) => n.pitch === 66)
  assert.equal(changed?.step, 6)
  assert.equal(changed?.velocity, 0.75)
  assert.equal(writeDot('', undefined, 1, -2, '42'), '0.9999:42:1')
  assert.equal(sliderTokens(Array(520).fill('0:36').join(' ')).length, 512)
})

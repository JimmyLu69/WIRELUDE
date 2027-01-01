import assert from 'node:assert/strict'
import test from 'node:test'
import { addTap, TAP_SETTLE_MS, type TapSeries } from '../src/tapTempo.ts'

const sequence = (...times: number[]) => times.reduce<TapSeries | undefined>(addTap, undefined)!

test('tap estimates project quarter-note BPM, including slow and fast limits', () => {
  assert.equal(sequence(100).bpm, undefined)
  assert.equal(sequence(100, 1100, 2100).bpm, 60)
  assert.equal(sequence(0, 500).bpm, 120)
  assert.equal(sequence(0, 333, 666).bpm, 180)
  assert.equal(sequence(0, 312.5, 625).bpm, 192)
  assert.equal(sequence(0, 270).bpm, 200)
  assert.equal(sequence(0, 1050).bpm, 60)
  assert.equal(sequence(0, 441, 875, 1314).bpm, 137)
})

test('missed beats, key repeats, double clicks, invalid time and a fresh start', () => {
  const taps = sequence(0, 510, 1000, 2000, 2500, 3000)
  assert.equal(taps.bpm, 120)
  for (const now of [3000, 3075, 3100, NaN, Infinity, -1]) assert.equal(addTap(taps, now), taps)
  assert.equal(addTap(taps, 3000 + TAP_SETTLE_MS)?.bpm, undefined)
  assert.equal(sequence(0, 500, 1000, 1220, 1500, 2000, 2500).bpm, 120)
})

test('the rolling window follows tempo changes without retaining an unbounded clock log', () => {
  const taps = sequence(0, 500, 1000, 1500, ...Array.from({ length: 200 }, (_, i) => 2100 + 600 * i))
  assert.equal(taps.bpm, 100)
  assert.equal(taps.times.length, 8)
})

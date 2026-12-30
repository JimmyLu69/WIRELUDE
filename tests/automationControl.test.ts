import test from 'node:test'
import assert from 'node:assert/strict'
import { AutomationTake } from '../src/AutomationControl.tsx'
import { specs } from '../src/patch.ts'

const level = specs.oscillator.params.level
const tick = 1 / 1024

test('a punch keeps untouched points and restores the interpolated curve on both sides', () => {
  const old = [
    { step: 1, value: 0.25 },
    { step: 5, value: 0.5 },
    { step: 9, value: 0.75 },
    { step: 88, value: 1 },
  ]
  const take = new AutomationTake(0, 16)
  take.sample(3, 0.2)
  take.sample(5, 0.99)
  take.sample(5, 0.98)
  take.sample(7, 0.1)
  const lane = take.merge(old, 0.9, level, 16)
  assert.deepEqual(lane, [
    old[0],
    { step: 3 - tick, value: 0.375 - tick / 16 },
    { step: 3, value: 0.2 },
    { step: 5, value: 0.98 },
    { step: 7, value: 0.1 },
    { step: 7 + tick, value: 0.625 + tick / 16 },
    old[2],
    old[3],
  ])
  assert.equal(old[1].value, 0.5)
})
test('full and selected loop wraps leave the middle intact and the newest lap wins', () => {
  for (const begin of [0, 16]) {
    const end = begin + 16
    const old = [
      { step: begin + 8, value: 0.5 },
      { step: begin + 10, value: 0.4 },
      { step: end + 1, value: 0.6 },
    ]
    const take = new AutomationTake(begin, end)
    take.sample(end - 2, 0.6)
    take.sample(end - 0.2, 0.8)
    take.sample(begin + 0.25, 0.3)
    take.sample(begin + 2, 0.1)
    const first = take.merge(old, 0.7, level, 64)
    assert.equal(first.find((x) => x.step === begin)?.value, 0.3)
    assert.equal(first.find((x) => x.step === end - tick)?.value, 0.8)
    assert.ok(old.every((x) => first.includes(x)))
    take.sample(begin + 9, 0.7)
    take.sample(end - 1, 0.65)
    take.sample(begin, 0.9)
    take.sample(begin + 4, 0.85)
    const lane = take.merge(old, 0.7, level, 64)
    assert.equal(lane.find((x) => x.step === begin)?.value, 0.9)
    assert.equal(lane.find((x) => x.step === begin + 9)?.value, 0.7)
    assert.equal(lane.find((x) => x.step === end - tick)?.value, 0.65)
    assert.ok(!lane.includes(old[0]) && !lane.includes(old[1]) && lane.includes(old[2]))
    assert.ok(lane.every((p, i) => !i || p.step > lane[i - 1].step))
  }
})
test('dense gestures simplify the new section only, with legal integer values and a hard point limit', () => {
  const old = Array.from({ length: 490 }, (_, i) => ({ step: i / 100, value: 520 + i }))
  const take = new AutomationTake(0, 128)
  for (let i = 0; i < 6000; i++) take.sample(5 + i / 100, 500 + Math.round(Math.sin(i / 200) * 200))
  const lane = take.merge(old, 500, specs.oscillator.params.cutoff, 128)
  assert.ok(lane.length <= 512)
  assert.ok(lane.every((p) => Number.isInteger(p.value)))
  assert.ok(old.every((x) => lane.includes(x)))
  assert.ok(lane.some((x) => x.step > 5 && x.value <= 301))
  assert.ok(lane.some((x) => x.step > 5 && x.value >= 699))
  const full = Array.from({ length: 512 }, (_, i) => ({ step: i / 120, value: 500 }))
  assert.throws(() => take.merge(full, 500, specs.oscillator.params.cutoff, 128), /lane full/i)
  assert.equal(full.length, 512)
})
test('stationary holds retain the end of the plateau and a new lane returns to its baseline', () => {
  const take = new AutomationTake(0, 16)
  for (let step = 2; step <= 6; step += 0.25) take.sample(step, 0.25)
  take.sample(6, 0.6)
  assert.deepEqual(take.merge([], 0.8, level, 16), [
    { step: 2 - tick, value: 0.8 },
    { step: 2, value: 0.25 },
    { step: 5.75, value: 0.25 },
    { step: 6, value: 0.6 },
    { step: 6 + tick, value: 0.8 },
  ])
})

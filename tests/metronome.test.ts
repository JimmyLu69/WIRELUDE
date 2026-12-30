import assert from 'node:assert/strict'
import test from 'node:test'
import { Engine } from '../src/audio.ts'
import { clickMeter, clickTiming, clickSamples } from '../src/metronome.ts'

test('click is off per engine by default and never needs an AudioContext to configure', () => {
  const engine = new Engine()
  assert.deepEqual(engine.getMetronome(), { enabled: false, level: 0.38, accent: true })
  engine.setMetronome({ enabled: true, level: 1.2, accent: false })
  engine.setClickEnd(24)
  engine.stop()
  assert.deepEqual(engine.getMetronome(), { enabled: true, level: 1, accent: false })
  engine.setMetronome({ level: NaN })
  assert.equal(engine.getMetronome().level, 1)
  engine.setMetronome({ level: -2 })
  assert.equal(engine.getMetronome().level, 0)
  assert.ok(!new Engine().getMetronome().enabled)
})

test('native bar loop follows the beat unit at fractional tempo and arbitrary seek positions', () => {
  const standard = clickMeter(120)
  assert.deepEqual(standard, { bpm: 120, beats: 4, unit: 4 })
  assert.equal(clickTiming(standard, 48000, 32).offset, 0)
  for (const beatUnit of [2, 4, 8, 16]) {
    for (const rate of [44100, 48000, 96000]) {
      const meter = clickMeter(137, { beatUnit, beats: 7, nodes: [], cables: [] })
      const bar = 7 * (16 / beatUnit)
      const dt = 15 / 137
      const clock = clickTiming(meter, rate, 2 * bar + 0.625, 3 * bar)
      assert.ok(Math.abs(clock.frames / clock.speed / rate - bar * dt) < 1e-10)
      assert.ok(Math.abs(clock.offset / clock.speed - dt * 0.625) < 1e-10)
      assert.ok(Math.abs(clock.duration - dt * (bar - 0.625)) < 1e-10)
      assert.equal(clickTiming(meter, rate, bar, bar).duration, 0)
    }
  }
})

test('procedural click has only one short attack per beat and optional stronger downbeat', () => {
  const rate = 24000
  const meter = clickMeter(120, { beats: 5, beatUnit: 8, nodes: [], cables: [] })
  const { frames } = clickTiming(meter, rate, 0)
  const peaks = (accent: boolean) => {
    const pcm = new Float32Array(frames)
    clickSamples(pcm, rate, meter.beats, accent)
    const beat = frames / meter.beats
    return Array.from({ length: meter.beats }, (_, i) => {
      const slice = pcm.subarray(i * beat, (i + 1) * beat)
      assert.ok(slice.subarray(rate * 0.034).every((v) => v === 0))
      return Math.max(...slice.map(Math.abs))
    })
  }
  const flat = peaks(false),
    accented = peaks(true)
  assert.ok(flat[0] > 0.2 && flat.every((v) => v === flat[0]))
  assert.ok(accented[0] > 1.25 * flat[0] && accented[0] < 1)
  assert.deepEqual(accented.slice(1), flat.slice(1))
})

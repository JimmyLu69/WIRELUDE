import assert from 'node:assert/strict'
import test from 'node:test'
import { createFrameTracker, protectMonitor } from '../src/output-safety.ts'

test('an initial stamp predating node creation must catch up exactly to the creation clock', () => {
  const { observe, counts } = createFrameTracker(48000, 3840)
  observe(3456, 128)
  observe(3968, 128)
  observe(4096, 128)
  assert.equal(counts.frameDiscontinuities, 1)
  assert.equal(counts.skippedFrames, 384)
  assert.equal(counts.clockResyncs, 1)
  assert.equal(counts.gaps, 0)
  observe(4608, 128)
  assert.equal(counts.gaps, 1, 'the same jump during playback must be detected')

  for (const [first, second] of [
    [3456, 4096],
    [3840, 4096],
    [3968, 4224],
  ]) {
    const clock = createFrameTracker(48000, 3840)
    clock.observe(first, 128)
    clock.observe(second, 128)
    assert.equal(clock.counts.gaps, 1, 'a real initial skip must be detected')
  }
})

test('a stale stamp and its exact catch-up are one resync, even across meter reports', () => {
  const { observe, counts } = createFrameTracker(48000)
  for (let i = 0; i < 31; i++) observe(i * 128, 128)
  observe(30 * 128, 128)
  assert.equal(counts.frameDiscontinuities, 1)
  assert.equal(counts.gaps, 0)
  assert.equal(counts.clockResyncs, 0)
  observe(32 * 128, 128)
  observe(33 * 128, 128)
  assert.deepEqual(counts, {
    frameDiscontinuities: 2,
    skippedFrames: 128,
    repeatedFrames: 128,
    gaps: 0,
    clockResyncs: 1,
  })
})

test('exact recovery uses actual block lengths, including multiple held timestamps', () => {
  const { observe, counts } = createFrameTracker(44100)
  observe(2048, 256)
  observe(2048, 128)
  observe(2048, 64)
  observe(2496, 128)
  observe(2624, 256)
  assert.equal(counts.skippedFrames, 384)
  assert.equal(counts.repeatedFrames, 384)
  assert.equal(counts.frameDiscontinuities, 3)
  assert.equal(counts.clockResyncs, 1)
  assert.equal(counts.gaps, 0)
})

test('forward skips, rewinds and inexact recoveries are still gaps', () => {
  for (const frames of [
    [0, 256, 384],
    [384, 256, 384],
    [0, 128, 128, 256],
    [0, 128, 128, 383],
    [0, 128, 128, 385],
    [0, 128, 128, 512],
  ]) {
    const { observe, counts } = createFrameTracker(48000)
    for (const frame of frames) observe(frame, 128)
    assert.equal(counts.gaps, 1, frames.join(','))
    assert.equal(counts.clockResyncs, 0)
  }
})

test('a stuck clock raises a gap without waiting forever or counting it twice', () => {
  const { observe, counts } = createFrameTracker(48000)
  for (let i = 0; i < 65; i++) observe(0, 128)
  assert.equal(counts.gaps, 1)
  observe(65 * 128, 128)
  observe(66 * 128, 128)
  assert.equal(counts.gaps, 1)
  assert.equal(counts.clockResyncs, 0)
  observe(68 * 128, 128)
  assert.equal(counts.gaps, 2)
})

test('meter polling caches the device counter independently of callback timing', (t) => {
  let now = 0
  let reads = 0
  t.mock.method(performance, 'now', () => now)
  const ctx = {
    sampleRate: 48000,
    state: 'running',
    get currentTime() {
      return now / 1000
    },
    playbackStats: {
      get underrunEvents() {
        return ++reads
      },
    },
    createWaveShaper: () => ({}),
  } as unknown as AudioContext
  const node = { connect: () => node } as unknown as AudioNode
  const monitor = protectMonitor(ctx, node, node)
  assert.equal(monitor.read().clock, undefined)
  for (; now < 750; now++) assert.equal(monitor.read().underruns, 1)
  now = 800
  const next = monitor.read()
  assert.equal(next.underruns, 2)
  assert.equal(next.clock, 1)
  assert.equal(next.gaps, 0)
  assert.equal(reads, 2)
})

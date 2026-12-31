import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { kernelModule } from '../src/kernel.ts'
import { prepareRack } from '../src/live-rack.ts'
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

test('the DSP advances by delivered frames through stale stamps and follows genuine jumps', () => {
  const clock = createFrameTracker(48000, 1024)
  const frames = [
    clock.observe(896, 128),
    clock.observe(1152, 128),
    clock.observe(1152, 64),
    clock.observe(1152, 128),
    clock.observe(1472, 128),
  ]
  assert.deepEqual(frames, [1024, 1152, 1280, 1344, 1472])
  assert.equal(clock.counts.gaps, 0)
  assert.equal(clock.counts.clockResyncs, 2)
  assert.equal(clock.counts.frameDiscontinuities, 4)
  assert.equal(clock.observe(1856, 128), 1856)
  assert.equal(clock.observe(512, 128), 512)
  assert.equal(clock.counts.gaps, 2)
})

test('a repeated worklet stamp never replays automation or delays a scheduled edit', async () => {
  // Run the actual processor against scripted stamps without changing browser telemetry.
  let source = ''
  const ctx = {
    audioWorklet: {
      async addModule(url: string) {
        source = await (await fetch(url)).text()
      },
    },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location')
  try {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol: 'http:' } })
    await prepareRack(ctx as unknown as AudioContext)
  } finally {
    if (original) Object.defineProperty(globalThis, 'location', original)
    else Reflect.deleteProperty(globalThis, 'location')
  }
  const scope = {
    currentFrame: 0,
    sampleRate: 48000,
    AudioWorkletProcessor: class {
      port = { postMessage() {} }
    },
    registerProcessor: (_: string, rack: unknown) => rack,
  }
  const Strip = runInNewContext(source, scope)
  const render = (stamps: number[]) => {
    const rack = new Strip({ processorOptions: { mod: kernelModule(), createdAtFrame: 0 } })
    const input = new Float32Array(128).fill(0.4)
    const left = new Float32Array(128)
    const right = new Float32Array(128)
    const ramp = Float32Array.from({ length: 54 }, (_, i) => Math.floor(i / 3) / 16)
    const set = (frame: number, f: Float32Array) =>
      rack.port.onmessage({
        data: { frame, f, frames: 2048, divisions: 16, last: 16, at: 0, fx: '[]', rooms: [] },
      })
    set(0, ramp)
    return stamps.flatMap((stamp, i) => {
      scope.currentFrame = stamp
      if (i === 1) set(256, ramp.map((x) => 1 - x))
      rack.process([[input, input], []], [[left, right]])
      return Array.from(left)
    })
  }
  const expected = render([0, 128, 256, 384, 512, 640])
  assert.ok(expected[400] > expected[200])
  assert.deepEqual(render([0, 128, 128, 128, 512, 640]), expected)
  assert.notDeepEqual(render([0, 128, 384, 512, 640, 768]), expected)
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

test('device-sized clock steps keep the raw measurement and distinguish sustained drift', (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate: 48000,
    baseLatency: 0.08,
    createWaveShaper: () => ({}),
  }
  const node = { connect: () => node } as unknown as AudioNode
  const monitor = protectMonitor(ctx as unknown as AudioContext, node, node)
  monitor.read()
  function tick(seconds: number) {
    now += 1000
    ctx.currentTime += seconds
    monitor.read()
    return monitor.slowClock
  }
  assert.equal(tick(0.93), false)
  assert.equal(monitor.read().clock, 0.93)
  assert.equal(tick(1.07), false)
  assert.equal(tick(0.93), false)
  assert.equal(tick(0.93), true)
  assert.equal(tick(1), false)
  assert.equal(tick(0.88), true)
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

import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { thresholdDefaults, thresholdProcessor } from '../src/thresholdCapture.ts'

// Exercise the exact processor source with synthetic stereo frames at 1 frame/ms.
function driver(changes: Partial<typeof thresholdDefaults> = {}) {
  type Sink = {
    process: (inputs: Float32Array[][], output: Float32Array[][]) => boolean
    port: { onmessage: (event: { data: string }) => void }
  }
  let capture!: Sink
  const takes: number[][] = []
  let received: number[] = []
  let phase = ''
  runInNewContext(thresholdProcessor, {
    sampleRate: 1000,
    AudioWorkletProcessor: class {
      port = {
        postMessage(m: { type: string; pcm: Float32Array; state: string; frames: number }) {
          if (m.type === 'status') phase = m.state
          if (m.type === 'audio') received.push(...m.pcm)
          if (m.type === 'take') {
            assert.equal(received.length, m.frames * 2)
            takes.push(received)
            received = []
          }
        },
      }
    },
    registerProcessor(_name: string, Processor: new (options: object) => Sink) {
      capture = new Processor({
        processorOptions: { ...thresholdDefaults, threshold: -12, preRoll: 4, tail: 3, limit: 2, ...changes },
      })
    },
  })
  function feed(left: number[], right = left) {
    const silent = new Float32Array(left.length)
    const running = capture.process([[Float32Array.from(left), Float32Array.from(right)]], [[silent]])
    assert.ok(silent.every((v) => v === 0))
    return running
  }
  return {
    feed,
    takes,
    phase: () => phase,
    received: () => received,
    command: (data: string) => capture.port.onmessage({ data }),
  }
}
test('threshold detector waits without leaking PCM, preserves circular pre-roll and fires from either channel', () => {
  const d = driver()
  d.feed([0, 0, 0, 0.125, 0.0625, 0.03125, 0.015625])
  assert.equal(d.received().length, 0)
  d.feed([0, 0, 0], [0.75, 0.125, 0])
  assert.equal(d.phase(), 'recording')
  assert.equal(d.feed([0]), false)
  assert.deepEqual(d.takes, [
    [0.125, 0.125, 0.0625, 0.0625, 0.03125, 0.03125, 0.015625, 0.015625, 0, 0.75, 0, 0.125, 0, 0, 0, 0],
  ])
})
test('hysteresis rejects brief dips and a sustained loud level cannot retrigger at the take limit', () => {
  const d = driver({ repeat: true, preRoll: 0, limit: 0.01 })
  d.feed([0.5, 0, 0, 0.2, 0, 0, 0.25, 0, 0, 0.5, ...Array(96).fill(0.6)])
  assert.equal(d.takes.length, 1)
  assert.equal(d.takes[0].length, 20)
  assert.equal(d.phase(), 'quiet')
  d.feed([0, 0, 0, 0.5, 0, 0, 0])
  assert.equal(d.takes.length, 2)
  assert.equal(d.phase(), 'waiting')
})
test('manual finish saves one partial take, cancellation while waiting or recording saves none', () => {
  const d = driver({ repeat: true })
  d.feed([0.125, 0.75, 0.5])
  d.command('finish')
  assert.equal(d.feed([0.5]), false)
  assert.deepEqual(d.takes, [[0.125, 0.125, 0.75, 0.75, 0.5, 0.5]])
  const race = driver({ repeat: true })
  race.feed([0.75, 0, 0, 0])
  race.command('finish')
  assert.equal(race.feed([0.75, 0, 0, 0]), false)
  assert.equal(race.takes.length, 1)
  for (const frame of [0, 0.8]) {
    const run = driver()
    run.feed([frame])
    run.command('cancel')
    assert.equal(run.feed([0.75, 0, 0, 0]), false)
    assert.equal(run.takes.length, 0)
  }
})
test('repeated capture stops at the configured run budget and long recordings retain block boundaries', () => {
  const d = driver({ repeat: true, preRoll: 0, limit: 2 })
  assert.equal(d.feed(Array.from({ length: 18 }, () => [0.7, 0, 0, 0]).flat()), false)
  assert.equal(d.takes.length, 16)
  const long = driver({ limit: 10, preRoll: 0 })
  long.feed(Array(8500).fill(0.5))
  long.feed([Number.NaN, 0, 0])
  assert.equal(long.takes[0].length, 8503 * 2)
  assert.ok(long.takes[0].slice(0, 17000).every((x) => x === 0.5))
  assert.ok(long.takes[0].slice(-6).every((x) => x === 0))
})

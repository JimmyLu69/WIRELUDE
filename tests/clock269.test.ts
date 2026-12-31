import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { prepareEffects } from '../src/effects-worklet.ts'
import { prepareStrings, stringParams } from '../src/voices-strings.ts'
import { preparePlugin } from '../src/plugin.ts'

// Load the processors that ship in the browser. Feed the same audio with
// different raw stamps across a start inside the third quantum.
test('module clocks follow samples across a repeated stamp and exact recovery', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol: 'http:' } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'location', original)
    else Reflect.deleteProperty(globalThis, 'location')
  })
  const processors: Record<string, unknown> = {}
  const messages: number[] = []
  const scope = {
    currentFrame: 0,
    sampleRate: 48000,
    processors,
    AudioWorkletProcessor: class {
      port = { postMessage: (m: number) => messages.push(m) }
    },
    registerProcessor: (name: string, ctor: unknown) => (processors[name] = ctor),
  }
  const ctx = {
    audioWorklet: {
      async addModule(url: string) {
        runInNewContext('{\n' + (await (await fetch(url)).text()) + '\n}', scope)
      },
    },
  } as unknown as BaseAudioContext
  await prepareEffects(ctx)
  await prepareStrings(ctx)
  await preparePlugin(ctx)
  const reference = [0, 128, 256, 384, 512, 640, 768, 896, 1024]
  const repeated = [0, 128, 128, 128, 512, 640, 768, 768, 1024]
  const render = (kind: string, stamps: number[]) => {
    messages.length = 0
    scope.currentFrame = 0
    const Kernel = runInNewContext('processors["wirelude-' + kind + '"]', scope)
    const params = Object.fromEntries(
      (Kernel.parameterDescriptors ?? []).map((d: { name: string; defaultValue: number }) => [
        d.name,
        [d.defaultValue],
      ]),
    )
    if (kind === 'slowLayers') params.method = [1]
    const initial = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, (v as number[])[0]]))
    const processor = new Kernel({
      processorOptions: {
        kind,
        initial,
        start: 297 / 48000,
        end: 794 / 48000,
        createdAtFrame: 0,
        offsetSeconds: 0,
        beatsPerBar: 4,
        bpm: 120,
        seeds: [],
        id: kind,
        graph: kind,
        targets: [],
        routes: [],
        frequency: 440,
        velocity: 0.7,
        pressure: 0,
        p: Object.fromEntries(Object.entries(stringParams).map(([k, v]) => [k, v.initial])),
      },
    })
    if (kind === 'effect-return') processor.port.onmessage({ data: 'instrument' })
    const pcm: number[] = []
    for (const [i, stamp] of stamps.entries()) {
      scope.currentFrame = stamp
      const input = new Float32Array(128).fill(0.05 * (i + 1))
      const left = new Float32Array(128)
      const keep = processor.process([[input, input], []], [[left, new Float32Array(128)]], params)
      pcm.push(...left)
      if (!keep) break
    }
    assert(pcm.every(Number.isFinite), kind)
    return { pcm, elapsed: processor.elapsed ?? processor.time, messages: messages.slice() }
  }
  for (const kind of ['analogTape', 'slowLayers', 'looper', 'string-v1', 'effect-return']) {
    const normal = render(kind, reference)
    if (kind === 'effect-return') assert.deepEqual(normal.messages, [0, 512])
    else if (kind === 'string-v1') {
      assert(normal.pcm.slice(297, 794).some((x) => x !== 0))
      assert(normal.pcm.slice(794).every((x) => x === 0))
    } else assert.equal(normal.elapsed, reference.length * 128 - 297, kind)
    assert.deepEqual(render(kind, repeated), normal, kind)
  }
})

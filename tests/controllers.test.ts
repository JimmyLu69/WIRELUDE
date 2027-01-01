import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  controllerSpecs,
  createController,
  controllerSession,
  connectGrid,
  connectKontrol,
  readPad,
  listPads,
  connectPad,
  gridHit,
  gridPitch,
  watchGrid,
  isGridPort,
  rumble,
  disconnectController,
  reconcileControllers,
  type Hit,
} from '../src/controllers.ts'
import type { PatchNode } from '../src/patchTypes.ts'
import type { Note } from '../src/types.ts'

function moduleNode(kind: string, overrides: Record<string, number> = {}): PatchNode {
  return {
    id: 'controller',
    kind,
    x: 1,
    y: 1,
    params: {
      ...Object.fromEntries(Object.entries(controllerSpecs[kind].params).map(([k, p]) => [k, p.initial])),
      ...overrides,
    },
  }
}
function input(id: string) {
  const port = Object.assign(new EventTarget(), { id, name: id, state: 'connected' })
  const midi = (...data: number[]) =>
    port.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(data) }))
  return { port: port as unknown as MIDIInput, midi }
}
function access(t: TestContext, ...ports: MIDIInput[]) {
  t.after(() => reconcileControllers())
  return Object.assign(new EventTarget(), {
    inputs: new Map(ports.map((p) => [p.id, p])),
  }) as unknown as MIDIAccess
}
function context() {
  const samples: number[] = []
  const cv = {
    value: 0,
    setTargetAtTime(v: number) {
      samples.push(v)
    },
  }
  let level = 0
  const ctx = {
    currentTime: 0,
    state: 'running',
    createConstantSource() {
      return { offset: cv, start() {}, stop() {} }
    },
    createAnalyser() {
      return {
        getFloatTimeDomainData(dst: Float32Array) {
          dst.fill(level)
        },
      }
    },
  } as unknown as BaseAudioContext
  return {
    ctx,
    samples,
    cv,
    setLevel: (v: number) => {
      level = v
    },
  }
}
// Simulated drivers only. Device enumeration, actuator calls and note messages are all observed.
function game(t: TestContext) {
  const calls: GamepadEffectParameters[] = []
  let resets = 0,
    scans = 0
  const pad = {
    index: 1,
    id: 'test',
    connected: true,
    axes: [-0.6, 0],
    buttons: [{ value: 0.85 }],
    vibrationActuator: {
      async playEffect(type: string, p: GamepadEffectParameters) {
        assert.equal(type, 'dual-rumble')
        calls.push(p)
        return 'complete'
      },
      async reset() {
        resets++
        return 'complete'
      },
    },
  } as unknown as Gamepad
  let frame: (t: number) => void = () => {}
  const globals = {
    requestAnimationFrame: (f: (t: number) => void) => {
      frame = f
      return 12
    },
    cancelAnimationFrame: () => {
      frame = () => {}
    },
    window: new EventTarget(),
    navigator: {
      getGamepads: () => {
        scans++
        return [null, pad]
      },
    },
  }
  for (const [key, v] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value: v })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  t.after(() => reconcileControllers())
  return { pad, calls, tick: (time: number) => frame(time), resets: () => resets, scans: () => scans }
}

test('gamepad modulation stays inert before connection, applies dead zone, speed and pressure, then releases on unplug', (t) => {
  const { pad, tick, scans } = game(t)
  const { ctx, samples } = context()
  const n = moduleNode('psMove', { dead: 0.2 })
  const unit = createController(ctx, n)!
  assert.equal(scans(), 0)
  assert.deepEqual(listPads(), [pad])
  assert.ok(Math.abs(readPad(n.params, pad) + 0.5) < 1e-8)
  assert.equal(Math.abs(readPad(n.params, pad, -0.5)), 0)
  assert.equal(readPad({ ...n.params, source: 2 }, pad, 0, -0.2, 25), 1)
  assert.equal(readPad({ ...n.params, source: 2 }, pad, 0, -0.2, 450), 0)
  assert.equal(readPad({ ...n.params, source: 1, dead: 0 }, pad), 0.85)
  assert.equal(readPad({ ...n.params, index: 50 }, pad), 0)
  connectPad(n, pad)
  tick(10)
  assert.ok(Math.abs(samples[0] + 0.5) < 1e-8)
  Object.assign(pad, { connected: false })
  tick(20)
  assert.equal(samples.at(-1), 0)
  assert.equal(controllerSession(n.id), undefined)
  unit.dispose?.()
})

test('haptic scheduling requires an explicit connection, follows velocity and CV crossing and cancels pending pulses', async (t) => {
  // When the event loop stalls, both real timers can fire in one tick,
  // accidentally placing the CV crossing inside the 25 ms debounce.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  t.mock.method(performance, 'now', () => Date.now())
  const { pad, calls, tick, resets } = game(t)
  const { ctx, setLevel } = context()
  const n = moduleNode('controlTactileFeedback', { strong: 0.8, weak: 0.4, duration: 50 })
  const unit = createController(ctx, n)!
  unit.trigger!(0, 0.25, 60, 1)
  assert.equal(calls.length, 0)
  connectPad(n, pad)
  unit.trigger!(0, 0.25, 60, 0.5)
  t.mock.timers.tick(1)
  t.mock.timers.tick(39)
  assert.deepEqual(calls, [{ strongMagnitude: 0.4, weakMagnitude: 0.2, duration: 50, startDelay: 0 }])
  setLevel(0.8)
  tick(10)
  tick(30)
  assert.equal(calls.length, 2)
  unit.trigger!(0.035, 0.25, 60, 0.75)
  unit.dispose?.()
  t.mock.timers.tick(65)
  assert.equal(calls.length, 2)
  assert.ok(resets() > 0)
  disconnectController(n.id)
  await assert.rejects(rumble({ ...pad, connected: false }, n.params, 1), /unavailable/)
})

test('two MIDI grids tile without duplicate port ownership, preserve velocity, and stop cleanly at unplug', (t) => {
  const a = input('left'),
    b = input('right')
  const midi = access(t, a.port, b.port)
  const n = moduleNode('comboGrid')
  const first = { port: a.port, first: 36, stride: 8, flip: false }
  const second = { port: b.port, first: 11, stride: 10, flip: true }
  const hits: Note[] = []
  reconcileControllers({ nodes: [n], cables: [] }, (_, note) => hits.push(note))
  assert.throws(() => connectGrid(n, midi, [first, first]), /different/)
  assert.throws(() => connectGrid(n, midi, [first, { ...second, first: 99 }]), /eight rows/)
  connectGrid(n, midi, [first, second])
  assert.ok(isGridPort('left'))
  a.midi(0x90, 36, 127)
  b.midi(0x92, 81, 100)
  b.midi(0x92, 89, 127)
  assert.deepEqual(
    hits.map((n) => n.pitch),
    [36, 44],
  )
  assert.equal(hits[1].velocity, 100 / 127)
  a.midi(0x90, 36, 0)
  b.midi(0x82, 81, 60)
  assert.equal(controllerSession(n.id)?.held?.size, 0)
  const seen: Hit[] = []
  const remove = watchGrid(n.id, (h) => seen.push(h))
  b.midi(0x92, 11, 100)
  assert.deepEqual(seen, [{ x: 8, y: 7, velocity: 100 / 127 }])
  assert.equal(hits.length, 2)
  remove()
  Object.assign(a.port, { state: 'disconnected' })
  midi.dispatchEvent(new Event('statechange'))
  b.midi(0x92, 81, 77)
  assert.equal(hits.length, 2)
  assert.equal(isGridPort('right'), false)
})

test('2 × 2 grid coordinates and channel filtering agree with note mapping', () => {
  const n = moduleNode('comboGrid', { layout: 2, channel: 4, base: 0, row: 2 })
  const panel = { port: input('panel').port, first: 36, stride: 8, flip: false }
  const hit = gridHit(Uint8Array.of(0x93, 99, 127), 3, panel, n.params)!
  assert.deepEqual(hit, { x: 15, y: 15, velocity: 1 })
  assert.equal(gridPitch(hit, n.params), 45)
  assert.equal(gridHit(Uint8Array.of(0x90, 99, 127), 3, panel, n.params), undefined)
})

test('Komplete Kontrol template remembers eight knobs, switches CV sources and ignores unrelated channels', (t) => {
  const a = input('keyboard')
  const midi = access(t, a.port)
  const n = moduleNode('kompleteKontrol', { channel: 2 })
  const { ctx, samples } = context()
  const unit = createController(ctx, n)!
  connectKontrol(n, midi, a.port)
  a.midi(0xb0, 14, 127)
  a.midi(0x91, 14, 127)
  a.midi(0xb1, 22, 127)
  assert.deepEqual(samples, [])
  a.midi(0xb1, 14, 63)
  a.midi(0xb1, 21, 127)
  assert.deepEqual(samples, [63 / 127])
  reconcileControllers({ nodes: [{ ...n, params: { ...n.params, knob: 8 } }], cables: [] })
  assert.equal(samples.at(-1), 1)
  reconcileControllers({ nodes: [{ ...n, params: { ...n.params, first: 44, format: 1 } }], cables: [] })
  a.midi(0xb1, 44, 3)
  a.midi(0xb1, 44, 127)
  assert.equal(samples.at(-1), 2 / 127)
  disconnectController(n.id)
  a.midi(0xb1, 44, 1)
  assert.equal(samples.at(-1), 0)
  unit.dispose?.()
})

test('offline rendering uses neutral controller CV and has no hardware side effects', (t) => {
  const { scans } = game(t)
  const { ctx, cv } = context()
  Object.assign(ctx, { startRendering() {} })
  assert.deepEqual(createController(ctx, moduleNode('controlTactileFeedback')), {})
  const unit = createController(ctx, moduleNode('psMove'))
  assert.equal(cv.value, 0)
  assert.ok(unit?.output)
  unit?.dispose?.()
  assert.equal(scans(), 0)
})

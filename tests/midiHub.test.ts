import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { MidiRouter, scaleCC } from '../src/MidiHub.tsx'
import { synthPatch, specs } from '../src/patch.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Note, Project, Session } from '../src/types.ts'
import type { Engine } from '../src/audio.ts'
import type { UIAction, Send } from '../src/util.ts'

function studio(t: TestContext) {
  const router = new MidiRouter()
  t.after(() => router.close())
  const project: Project = { ...demoProject(), bpm: 120, patch: synthPatch() }
  const node = project.patch!.nodes.find((n) => n.id === 'voice')!
  node.cc = { level: 7 }
  node.cc14 = { cutoff: 2 }
  const sessionRef: { current: Session } = {
    current: { revision: 1, project, canUndo: false, canRedo: false, draft: null, activity: [] },
  }
  const inFlight = { current: false }
  const actions: UIAction[] = []
  const notes: { id: string; note: Note }[] = []
  const released: number[] = []
  const params: [string, string, number][] = []
  const expressions: (number | undefined)[][] = []
  const notices: string[] = []
  const engine = {
    getStep: () => 127.625,
    expression(...args: (number | undefined)[]) {
      expressions.push(args)
    },
    trigger(id: string, note: Note) {
      notes.push({ id, note })
      return () => released.push(note.pitch)
    },
    setParam(id: string, k: string, v: number) {
      params.push([id, k, v])
    },
  } as unknown as Engine
  const send: Send = async (action, revision) => {
    const current = sessionRef.current
    assert.equal(revision, current.revision)
    assert.equal(action.type, 'apply')
    actions.push(action)
    const project = applyEdits(current.project, action.edits, { allowLocks: true })
    const next = { ...current, revision: current.revision + 1, project }
    sessionRef.current = next
    router.update({ ...router.props!, project })
    return next
  }
  router.update({
    engine,
    project,
    sessionRef,
    inFlight,
    playing: true,
    preview: false,
    connected: true,
    send,
    notify: (m) => notices.push(m),
  })
  const midi = (data: number[], at = 10, port = 'kbd') => router.receive(Uint8Array.from(data), port, at)
  const get = (id: string) => sessionRef.current.project.patch!.nodes.find((n) => n.id === id)!
  return {
    router,
    actions,
    notes,
    released,
    params,
    expressions,
    notices,
    inFlight,
    sessionRef,
    get,
    midi,
    send,
  }
}

test('global MIDI input captures actual independent note lengths through a loop wrap and keeps expression', async (t) => {
  const { router, midi, notes, expressions, released, get, actions } = studio(t)
  router.overdub('keys')
  midi([0xd1, 63])
  midi([0xe1, 0, 96])
  midi([0xb1, 1, 74])
  midi([0x91, 60, 80], 100)
  midi([0x90, 60, 32], 120)
  midi([0x91, 60, 72], 150, 'second')
  assert.deepEqual(expressions, [[63 / 127], [undefined, undefined, 1], [undefined, 74 / 127]])
  assert.deepEqual(notes[0], {
    id: 'keys',
    note: { step: 0, pitch: 60, length: 2, velocity: 80 / 127, pressure: 63 / 127, bend: 1, wheel: 74 / 127 },
  })
  assert.equal(notes[1].note.pressure, undefined)
  assert.equal(notes[2].note.bend, undefined)
  midi([0x80, 60, 44], 245)
  midi([0x91, 60, 0], 350)
  midi([0x81, 60, 0], 650, 'second')
  assert.equal(released.length, 3)
  router.overdub('keys')
  await router.flush()
  assert.equal(actions.length, 1)
  assert.deepEqual(
    get('keys').pattern?.map((n) => [n.step, n.length]),
    [
      [127.625, 2],
      [127.625, 1],
      [127.625, 4],
    ],
  )
  assert.equal(router.take, undefined)
})

test('keyboard and touch share the release path, with retrigger, panic and transport stop cleanup', (t) => {
  const { router, midi, released, notes } = studio(t)
  router.overdub('keys')
  router.press('keys:KeyA', 60, 1, 20)
  router.press('touch:1', 61, 0.9, 25)
  router.lift('touch:1', 75)
  router.lift('touch:1', 80)
  router.lift('keys:KeyA', 220)
  midi([0x90, 64, 80], 225)
  midi([0x90, 64, 70], 275)
  midi([0xb0, 123, 0], 400)
  assert.deepEqual(released, [61, 60, 64, 64])
  assert.deepEqual(
    router.take?.notes.map((n) => n.length),
    [1.6, 0.4, 0.4, 1],
  )
  midi([0x90, 65, 80])
  router.update({ ...router.props!, playing: false })
  midi([0x90, 66, 80])
  assert.equal(released.at(-1), 65)
  assert.equal(notes.length, 5)
  router.discardTake()
  assert.equal(router.take, undefined)
})

test('14-bit CC is paired by input and channel, and a whole gesture sends one revision', async (t) => {
  const { router, midi, params, actions, inFlight, get } = studio(t)
  const cutoff = specs.oscillator.params.cutoff
  midi([0xb0, 34, 1])
  midi([0xb0, 34, 99], 1, 'other')
  midi([0xb1, 34, 66])
  assert.equal(params.length, 0)
  midi([0xb0, 2, 64])
  assert.deepEqual(params.at(-1), ['voice', 'cutoff', scaleCC(cutoff, 8193, true)])
  midi([0xb0, 34, 2])
  assert.deepEqual(params.at(-1), ['voice', 'cutoff', scaleCC(cutoff, 8194, true)])
  for (let i = 0; i < 128; i++) midi([0xb0, 7, i])
  midi([0xb0, 2, 127])
  midi([0xb0, 34, 127])
  assert.equal(actions.length, 0)
  inFlight.current = true
  await router.flush()
  assert.equal(actions.length, 0)
  inFlight.current = false
  await router.flush()
  assert.deepEqual(actions, [
    {
      type: 'apply',
      edits: [{ op: 'module', id: 'voice', set: { cutoff: 18000, level: 1 } }],
      label: 'MIDI controller',
    },
  ])
  assert.equal(get('voice').params.level, 1)
  midi([0xb0, 7, 127])
  await router.flush()
  assert.equal(actions.length, 1)
})

test('CC Learn accepts the low byte first and replaces the previous mapping on just that control', async (t) => {
  const { router, midi, get } = studio(t)
  const target = { id: 'voice', kind: 'oscillator', key: 'level' }
  router.startLearn({ ...target, mode: 'cc14' })
  midi([0xb0, 72, 100])
  assert.ok(router.learn)
  midi([0xb0, 37, 3])
  await router.flush()
  assert.deepEqual(get('voice').cc14, { cutoff: 2, level: 5 })
  assert.deepEqual(get('voice').cc, {})
  midi([0xb0, 5, 95])
  await router.flush()
  const fineValue = get('voice').params.level
  midi([0xb0, 37, 4])
  await router.flush()
  assert.ok(get('voice').params.level > fineValue)
  router.startLearn({ ...target, mode: 'cc' })
  midi([0xb0, 111, 127])
  await router.flush()
  assert.deepEqual(get('voice').cc14, { cutoff: 2 })
  assert.deepEqual(get('voice').cc, { level: 111 })
  router.clearBindings('voice')
  await router.flush()
  assert.deepEqual([get('voice').cc, get('voice').cc14], [{}, {}])
})

test('queued MIDI edits leave manual edits, remapped parameters and draft sessions alone', async (t) => {
  const { router, midi, get, sessionRef, actions } = studio(t)
  midi([0xb0, 7, 127])
  midi([0xb0, 2, 90])
  get('voice').params.level = 0.12
  get('voice').cc14 = { cutoff: 3 }
  sessionRef.current.revision++
  await router.flush()
  assert.equal(actions.length, 0)
  assert.equal(get('voice').params.level, 0.12)
  midi([0xb0, 7, 100])
  sessionRef.current.draft = { project: sessionRef.current.project, base: 2, label: 'Draft', author: 'Agent' }
  await router.flush()
  midi([0xb0, 7, 10])
  sessionRef.current.draft = null
  router.update({ ...router.props!, preview: true })
  midi([0xb0, 7, 23])
  await router.flush()
  assert.equal(actions.length, 0)
})

test('controller movement during a slow write persists the latest value without overlapping sends', async (t) => {
  const { router, midi, get, send, actions } = studio(t)
  let resolve!: () => void
  const delay = new Promise<void>((r) => {
    resolve = r
  })
  let count = 0
  router.update({
    ...router.props!,
    send: async (a, r) => {
      count++
      await delay
      return send(a, r)
    },
  })
  midi([0xb0, 7, 0])
  const first = router.flush()
  midi([0xb0, 7, 127])
  await router.flush()
  assert.equal(count, 1)
  resolve()
  await first
  await router.flush()
  assert.equal(actions.length, 2)
  assert.equal(get('voice').params.level, 1)
})

test('Web MIDI hotplug removes listeners and releases held notes, with Push User Port reserved by default', (t) => {
  const { router, notes, released } = studio(t)
  const keyboard = Object.assign(new EventTarget(), { id: 'a', name: 'Keyboard', state: 'connected' })
  const push = Object.assign(new EventTarget(), { id: 'b', name: 'Push 2 User Port', state: 'connected' })
  const input = (p: EventTarget) =>
    p.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.of(0x90, 72, 85) }))
  const access = Object.assign(new EventTarget(), { inputs: new Map([['b', push]]) })
  const stop = router.listen(access as unknown as MIDIAccess)
  input(push)
  assert.equal(notes.length, 0)
  access.inputs.set('a', keyboard)
  access.dispatchEvent(new Event('statechange'))
  access.dispatchEvent(new Event('statechange'))
  input(keyboard)
  assert.equal(notes.length, 1)
  keyboard.state = 'disconnected'
  access.dispatchEvent(new Event('statechange'))
  assert.deepEqual(released, [72])
  input(keyboard)
  router.changeInput('b')
  input(push)
  router.changeInput('off')
  input(push)
  assert.equal(notes.length, 2)
  assert.deepEqual(released, [72, 72])
  stop()
  router.changeInput('b')
  input(push)
  assert.equal(notes.length, 2)
})

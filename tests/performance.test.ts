import assert from 'node:assert/strict'
import test from 'node:test'
import type { Note } from '../src/types.ts'
import { liveSource } from '../src/types.ts'
import { makeNode, noteStream, patchSchema } from '../src/patch.ts'
import { processEvents } from '../src/events.ts'
import { scaleMatches, chordNames } from '../src/events-monitors.ts'
import { demoProject } from '../src/demo.ts'
import { gridPitches } from '../src/gridLayouts.ts'
import {
  expressionAt,
  performanceSession,
  liveHistory,
  setPedal,
  flushNow,
  moveBender,
  midiOrigin,
  matchesOrigin,
  withOrigin,
} from '../src/performanceRuntime.ts'
import { noteRule } from '../src/noteRules.ts'
import { MidiRouter } from '../src/MidiHub.tsx'
import type { Engine } from '../src/audio.ts'

const note = (pitch = 60, velocity = 0.7): Note => ({ pitch, velocity, step: 0, length: 10 })
const project = demoProject()
const context = { steps: 32, side: [], cycle: 0, bpm: 120, tracks: project.tracks }
function run(kind: string, notes: Note[], params: Record<string, number> = {}) {
  return processEvents(makeNode(kind, kind, 0, 0, params), notes, context)
}
test('scaledetect · latest attack is tonic, duplicates collapse, incompatible modes disappear and reset clears', () => {
  const r = scaleMatches([note(60), note(64), note(67), note(72)])
  assert.equal(r.root, 0)
  assert.deepEqual(r.intervals, [0, 4, 7])
  assert.ok(r.matches.includes('Major') && !r.matches.includes('Minor'))
  assert.equal(scaleMatches([note(60), note(64), note(67)]).root, 7)
  assert.deepEqual(scaleMatches([]).matches, [])
})
test('gridnotedisplayer · linked keys mirror a live attack, its velocity and release', () => {
  const bus = performanceSession()
  const n = run('gridNoteDisplayer', [note(53, 0.4)])[0]
  const grid = makeNode('gridKeyboard', 'grid', 0, 0)
  const release = bus.observe('display', [n], 0.125, true)
  const seen = liveHistory('display')[0]
  assert.equal(seen.note.velocity, 0.4)
  assert.equal(seen.ended, Infinity)
  assert.deepEqual(
    [5, 8].map((i) => gridPitches(i, grid.params)),
    [[53], [53]],
  )
  release()
  assert.ok(Number.isFinite(seen.ended))
  bus.dispose()
})
test('sustainpedal · note-off is deferred, repeated key clears its previous voice and pedal-up releases only sustained notes', () => {
  const bus = performanceSession()
  const [a, b] = run('sustainPedal', [note(), note(62)])
  const calls: string[] = []
  bus.gate(a, () => calls.push('old'))()
  const key = bus.gate(b, () => calls.push('held'))
  assert.equal(calls.length, 0)
  const off = bus.gate(a, () => calls.push('new'))
  assert.deepEqual(calls, ['old'])
  off()
  setPedal('sustainPedal', false)
  assert.deepEqual(calls, ['old', 'new'])
  key()
  assert.deepEqual(calls, ['old', 'new', 'held'])
  bus.dispose()
})
test('pitchbender · temporary offset sums with input and static bend and springs back without mutating notes', () => {
  const n = run('pitchBender', [{ ...note(), bend: 1 }], { cents: -50 })[0]
  moveBender('pitchBender', 2)
  assert.equal(expressionAt(n, 0.8, {}, undefined, 0, true).bend, 2.5)
  assert.equal(expressionAt(n, 0.8).bend, 0.5)
  moveBender('pitchBender', 0)
  assert.equal(expressionAt(n, 0.8, {}, undefined, 0, true).bend, 0.5)
})
test('noteflusher · manual flush terminates routed held voices exactly once without cutting unrelated paths', () => {
  const bus = performanceSession()
  const calls: number[] = []
  const [a, b] = run('noteFlusher', [note(), note(75)], { manual: 1 })
  const old = bus.gate(a, () => calls.push(1))
  bus.gate(b, () => calls.push(2))
  bus.gate(note(), () => calls.push(3))
  flushNow('noteFlusher')
  old()
  flushNow('noteFlusher')
  assert.deepEqual(calls, [1, 2])
  bus.dispose()
  assert.deepEqual(calls, [1, 2, 3])
})
test('modulationvizualizer · simultaneous channel state, aftertouch, CC74 and pitch bend are isolated per MIDI voice', () => {
  const router = new MidiRouter()
  const notes: Note[] = [],
    off: number[] = []
  const p = { ...project, patch: { nodes: [makeNode('liveKeys', 'keys', 0, 0)], cables: [] } }
  const engine = {
    getStep: () => 0,
    expression() {},
    trigger(_: string, n: Note) {
      notes.push({ ...n, [liveSource]: midiOrigin() })
      return () => off.push(n.pitch)
    },
  } as unknown as Engine
  router.update({
    project: p,
    engine,
    playing: true,
    connected: true,
    preview: false,
    send: async () => null,
    notify: () => {},
    inFlight: { current: false },
    sessionRef: {
      current: { revision: 1, project: p, draft: null, activity: [], canUndo: false, canRedo: false },
    },
  })
  const midi = (...v: number[]) => router.receive(Uint8Array.from(v), 'keys', 10)
  midi(0x91, 60, 120)
  midi(0x92, 61, 120)
  midi(0x91, 62, 120)
  midi(0xa1, 60, 102)
  midi(0xb2, 74, 50)
  midi(0xe1, 0, 96)
  const view = run('modulationVisualizer', notes)
  const state = view.map((n) => expressionAt(n, 0.1, n[liveSource]?.changes))
  assert.deepEqual(
    state.map((x) => [x.bend, x.pressure, x.wheel]),
    [
      [1, 102 / 127, 0],
      [0, 0, 50 / 127],
      [1, 0, 0],
    ],
  )
  withOrigin({ address: 'midi:keys:1:', channel: 1, key: 60, changes: {} }, () =>
    assert.deepEqual(view.map(matchesOrigin), [true, false, false]),
  )
  midi(0xb1, 64, 127)
  midi(0x81, 60, 0)
  midi(0x82, 61, 0)
  assert.deepEqual(off, [61])
  midi(0xb1, 64, 0)
  assert.deepEqual(off, [61, 60])
  router.close()
})
test('chorddisplayer · inversion, scale degree, semitone intervals and multiple interpretations', () => {
  const p = { root: 0, advanced: 1, degrees: 1, intervals: 1 }
  assert.deepEqual(chordNames([note(64), note(67), note(72)], p), ['I Major / III · 0 4 7'])
  const result = chordNames([note(60), note(64), note(67), note(69)], p)
  assert.equal(result.length, 2)
  assert.ok(result.some((x) => x.includes('Min7')))
})
test('notestream · attack and release history holds finite durations and bounds its live queue', () => {
  const bus = performanceSession()
  for (let i = 0; i < 270; i++) bus.observe('roll', [note(i % 128)], 0.1, false)
  const rows = liveHistory('roll')
  assert.equal(rows.length, 256)
  assert.ok(Math.abs(rows[0].ended - rows[0].started - 1000) < 0.0001)
  bus.dispose()
  assert.equal(liveHistory('roll').length, 0)
})
for (const [kind, key] of [
  ['unstablePitch', 'bend'],
  ['unstablePressure', 'pressure'],
  ['unstableModWheel', 'wheel'],
] as const)
  test(
    kind.toLowerCase() + ' · sustained modulation changes with time and voice while retaining the same seed',
    () => {
      const source = [
        { ...note(), voice: 1 },
        { ...note(), voice: 2 },
      ]
      const values = run(kind, source)
      const curve = (n: Note) => [0, 0.1, 0.3, 0.5, 0.65].map((t) => expressionAt(n, t)[key])
      assert.notDeepEqual(curve(values[0]), curve(values[1]))
      assert.ok(new Set(curve(values[0])).size > 2)
      assert.deepEqual(curve(values[0]), curve(run(kind, source)[0]))
      assert.equal(values[0].pitch, 60)
      assert.ok(!JSON.stringify(values).includes('ops'))
    },
  )
test('mpesmoother · independent axis time constants, bypass and per-voice state', () => {
  const n = run('mpeSmoother', [note()], { time: 1000, bend: 0, wheel: 0.1, pressure: 1 })[0]
  const memory = new Map()
  expressionAt(n, 0, {}, memory)
  const next = expressionAt(n, 0.1, { bend: 1, pressure: 1, wheel: 1 }, memory, 0.1)
  assert.equal(next.bend, 1)
  assert.ok(next.wheel > 0.63 && next.pressure < 0.1)
  assert.equal(expressionAt(n, 0.1, { pressure: 1 }, new Map(), 0.1).pressure, 1)
})
test('mpetweaker · live gain, inversion and bias transform incoming expression without losing per-voice bend', () => {
  const n = run('mpeTweaker', [note()], {
    pressureScale: -1,
    pressureOffset: 1,
    bendScale: 3,
    bendOffset: 1,
    wheelOffset: 0.1,
  })[0]
  assert.deepEqual(expressionAt(n, 0.1, { pressure: 0.75, bend: 2, wheel: 0.4 }), {
    pressure: 0.25,
    bend: 7,
    wheel: 0.5,
  })
})
test('noteexpression · five parallel predicates overlap and preserve velocity, while unsafe syntax fails closed', () => {
  const src = { ...makeNode('liveKeys', 'keys', 0, 0), pattern: [note(60, 0.8), note(72, 0.3)] }
  const router = {
    ...makeNode('noteExpression', 'expr', 0, 0),
    text: 'p = 60\nvel > 80\np >= 70\n(p + 12) % 12 = 0\n0',
  }
  const sinks = Array.from('ABCDE', (k) => makeNode('oscillator', 'out' + k, 0, 0))
  const patch = patchSchema.parse({
    nodes: [src, router, ...sinks],
    cables: [
      { from: 'keys', to: 'expr', port: 'events' },
      ...sinks.map((n) => ({ from: 'expr', to: n.id, port: 'events', tap: n.id.at(-1) })),
    ],
  })
  const streams = noteStream({ ...project, patch })
  assert.deepEqual(
    sinks.map((s) => streams.get(s.id)?.map((n) => n.pitch) ?? []),
    [[60], [60], [72], [60, 72], []],
  )
  assert.equal(noteRule('v > 99', true)(note(60, 0.8), 0), true)
  assert.throws(() => noteRule('globalThis.process.exit()'))
})
test('gridkeyboard · isomorphic, guitar, diatonic, chord, drum and split layouts map incoming MIDI keys', () => {
  const grid = (index: number, layout: number, arrangement = 0) =>
    run('gridKeyboard', [note(36 + index)], { layout, arrangement }).map((n) => n.pitch)
  assert.deepEqual(grid(8, 0), [53])
  assert.deepEqual(grid(8, 2), [53])
  assert.deepEqual(grid(8, 3), [52])
  assert.deepEqual(grid(0, 5), [48, 52, 55])
  assert.deepEqual(grid(32, 6), [67])
  assert.deepEqual(grid(0, 8), [0])
  assert.deepEqual(grid(1, 1, 2), [])
  assert.deepEqual(grid(10, 1, 2), [54])
})

test('gridkeyboard · momentary degrees, chord latch, bypass and optional root protection are independent of key latch', () => {
  const pad = (i: number, step: number, length = 2) => ({ ...note(36 + i), step, length })
  const controls = [pad(17, 0), pad(3, 1), pad(3, 2), pad(1, 3), pad(3, 4), pad(17, 5), pad(3, 6)]
  const play = (latchChords: number, preserveRoot: number) =>
    run('gridKeyboard', controls, { layout: 1, arrangement: 1, latchChords, preserveRoot }).map((n) => [
      n.step,
      n.pitch,
    ])
  assert.deepEqual(play(0, 1), [
    [1, 48],
    [1, 52],
    [2, 48],
    [4, 48],
    [6, 48],
    [6, 52],
  ])
  assert.deepEqual(play(1, 1), [
    [1, 48],
    [1, 52],
    [2, 48],
    [2, 52],
    [4, 48],
    [4, 52],
    [6, 48],
  ])
  assert.deepEqual(play(1, 0), [
    [1, 48],
    [1, 52],
    [2, 48],
    [2, 52],
    [4, 52],
  ])
  const bypass = run('gridKeyboard', [pad(57, 0), pad(17, 1), pad(3, 5), pad(56, 6), pad(3, 7)], {
    layout: 1,
    arrangement: 1,
  })
  assert.deepEqual(
    bypass.map((n) => n.pitch),
    [48, 52, 48],
  )
})
test('gridkeyboard · independent MIDI messages share live chord selection and respond to key release', () => {
  const grid = makeNode('gridKeyboard', 'grid', 0, 0, { layout: 1, arrangement: 1 })
  const buttons = new Set<() => void>()
  const press = (i: number) =>
    processEvents(
      grid,
      [
        {
          ...note(36 + i),
          [liveSource]: { address: 'pads', channel: 0, key: i, changes: {}, onLift: buttons },
        },
      ],
      context,
    ).map((n) => n.pitch)
  assert.deepEqual(press(17), [])
  assert.deepEqual(press(3), [48, 52])
  buttons.forEach((fn) => fn())
  assert.deepEqual(press(3), [48])
})

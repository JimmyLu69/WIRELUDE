import assert from 'node:assert/strict'
import test from 'node:test'
import { demoProject } from '../src/demo.ts'
import { eventMonitor, eventSpecs, eventTextExamples, processEvents } from '../src/events.ts'
import { makeNode, noteStream, patchSchema, specs } from '../src/patch.ts'
import type { Note } from '../src/types.ts'
import type { Context } from '../src/events-kit.ts'
import type { PatchNode } from '../src/patchTypes.ts'

const hit = (step: number, pitch = 60, length = 1, velocity = 0.8): Note => ({
  step,
  pitch,
  length,
  velocity,
})
const tracks = demoProject().tracks
const ctx: Context = { tracks, cycle: 0, bpm: 120, steps: 16, side: [] }
function run(
  kind: string,
  notes: Note[] = [],
  params: Record<string, number> = {},
  context: Partial<Context> = {},
  extra: Partial<PatchNode> = {},
) {
  return processEvents({ ...makeNode(kind, 'unit', 10, 10, params), ...extra }, notes, { ...ctx, ...context })
}
const onsets = (notes: Note[]) => notes.map((n) => n.step)
const keys = (notes: Note[]) => notes.map((n) => n.pitch)

test('all event modules validate in a patch, have bounded controls and produce deterministic in-range events', () => {
  const input = [hit(12, 127, 20), hit(1, 60), hit(0.25, 0, 2), hit(1, 64, 3)]
  const side = [hit(0), hit(2), hit(4), hit(8)]
  const before = JSON.stringify([input, side, tracks])
  for (const [kind, spec] of Object.entries(eventSpecs)) {
    assert.equal(specs[kind], spec, kind)
    const node = makeNode(kind, 'unit', 0, 0)
    assert.deepEqual(patchSchema.parse({ nodes: [node], cables: [] }).nodes[0], node)
    if (eventTextExamples[kind]) assert.equal(node.text, eventTextExamples[kind])
    for (const control of Object.values(spec.params)) {
      assert(control.initial >= control.min && control.initial <= control.max && control.step > 0, kind)
      if (control.options) assert.equal(control.max + 1, control.options.length, kind)
    }
    for (const key of ['initial', 'min', 'max'] as const) {
      const params = Object.fromEntries(Object.entries(spec.params).map(([id, v]) => [id, v[key]]))
      const invoke = () => run(kind, input, params, { side }, { pattern: input })
      const events = invoke()
      assert.deepEqual(events, invoke(), kind)
      assert(events.length <= 4096, kind)
      for (const [i, n] of events.entries()) {
        assert(n.step >= 0 && n.step < 16 && n.length > 0 && n.step + n.length <= 16.000001, kind)
        assert(n.velocity > 0 && n.velocity <= 1 && n.pitch >= 0 && n.pitch <= 127, kind)
        assert(Object.values(n).every(Number.isFinite), kind)
        if (i) assert(n.step >= events[i - 1].step, kind)
      }
    }
  }
  assert.equal(JSON.stringify([input, side, tracks]), before)
})

test('track and grid readers preserve fractional pitch and time. A silent connected clock stays silent', () => {
  assert.deepEqual(run('trackNotes', [], { track: 2 }, { steps: 128 }), tracks[2].notes)
  const pattern = [hit(0.125, 60.75, 1.5)]
  const notes = run('noteGrid', [], {}, {}, { pattern })
  assert.deepEqual(notes, pattern)
  assert.notEqual(notes[0], pattern[0])
  for (const name of [
    'noteCreator',
    'noteCounter',
    'randomNote',
    'noteSequencer',
    'drumSequencer',
    'euclideanSequencer',
    'pulseSequence',
  ]) {
    assert.deepEqual(run(name, [], {}, { connected: true }), [], name)
  }
  assert.deepEqual(run('arpeggiator', [hit(0, 60, 8)], {}, { sideConnected: true }), [])
  assert.deepEqual(run('noteGate', pattern, {}, { sideConnected: true }), [])
})

test('Euclidean clocks, polyrhythms, fractional placements and drum masks', () => {
  assert.deepEqual(
    onsets(run('euclideanSequencer', [], { steps: 8, hits: 3, rotation: 1 })),
    [1, 4, 7, 9, 12, 15],
  )
  assert.equal(run('euclideanSequencer', [], { hits: 0 }).length, 0)
  assert.equal(run('euclideanSequencer', [], { steps: 8, hits: 64 }).length, 16)
  const poly = run('polyrhythms')
  assert.deepEqual(onsets(poly.filter((n) => n.pitch === 38)), [0, 16 / 3, 32 / 3])
  assert.deepEqual(onsets(poly.filter((n) => n.pitch === 42)), [0, 4, 8, 12])
  const drums = run('drumSequencer', [], {}, {}, { text: '36: X...\n38: ..x.' })
  assert.deepEqual(keys(drums), [36, 38, 36, 38, 36, 38, 36, 38])
  assert.deepEqual(
    onsets(run('sliderSequencer', [], { phase: 0.25 }, {}, { text: '0:48:1 .875:60:.5' })),
    [2, 4],
  )
  assert.deepEqual(onsets(run('circleSequencer', [], { count: 4, phase: 0.5 })), [2, 6, 10, 14])
})

test('text sequencers support chords, rests, fractional onsets and variable clock stages', () => {
  const n = run(
    'noteSequencer',
    [],
    { interval: 2, velocity: 1 },
    { steps: 8 },
    { text: 'C4+Gb4 .*1 A#4*2@0.4' },
  )
  assert.deepEqual(keys(n), [60, 66, 70, 70])
  assert.deepEqual(onsets(n), [0, 0, 4, 6])
  assert.equal(n.at(-1)?.velocity, 0.4)
  const stage = run('m185Sequencer', [], { gate: 1 }, { steps: 8 }, { text: 'C4*3 62*2! .*3' })
  assert.deepEqual(
    stage.map((n) => [n.step, n.length]),
    [
      [0, 3],
      [3, 1],
      [4, 1],
    ],
  )
  const script = run(
    'noteScript',
    [],
    { period: 8 },
    {},
    { text: '0 C#4+G4 1 .5 # chord\nbad input; 4.5 59.5 1 .3' },
  )
  assert.deepEqual(keys(script), [61, 67, 59.5, 61, 67, 59.5])
  assert.deepEqual(onsets(script), [0, 0, 4.5, 8, 8, 12.5])
  assert.deepEqual(run('noteScript', [], {}, {}, { text: 'throw new Error("no")' }), [])
})

test('pulse flags alter clock indexing. Side chains trigger, reset and gate notes', () => {
  const ticks = [0, 1, 2, 3, 4].map((t) => hit(t))
  const reset = run('pulseFlag', ticks, { every: 3 })
  assert.deepEqual(keys(run('noteCounter', reset, { pitch: 60 })), [60, 61, 62, 60, 61])
  const reverse = run('pulseFlag', ticks, { flag: 2, every: 1 })
  assert.deepEqual(keys(run('noteCounter', reverse, { pitch: 60, length: 3 })), [60, 62, 61, 60, 62])
  const held = run('pulseFlag', ticks, { flag: 1, every: 1 })
  assert.deepEqual(keys(run('noteSequencer', held, {}, {}, { text: '48 60' })), [48, 48, 48, 48, 48])
  assert.match(eventMonitor('pulseDisplayer', held, 1), /Hold/)
  assert.deepEqual(onsets(run('pulseLimit', ticks, { count: 2 }, { side: [hit(3)] })), [0, 1, 3, 4])
  assert.deepEqual(onsets(run('pulseGate', ticks, {}, { side: [hit(2, 55, 2)] })), [2, 3])
  assert.deepEqual(
    onsets(run('pulseLogic', ticks, { operation: 2 }, { side: [hit(1), hit(6)] })),
    [0, 2, 3, 4, 6],
  )
  assert.deepEqual(
    onsets(run('pulseMultiply', [hit(0), hit(3)], { count: 2 }, { steps: 8 })),
    [0, 1.5, 3, 5.5],
  )
})

test('theory transforms follow scale direction, inversion, register and side harmony', () => {
  assert.deepEqual(keys(run('scale', [hit(0, 61), hit(2, 66)])), [60, 65])
  assert.deepEqual(keys(run('scaleDegree', [hit(0, 71)], { degrees: 1 })), [72])
  assert.deepEqual(keys(run('whiteKeys', [hit(0, 60), hit(1, 61), hit(2, 64)], { scale: 1 })), [60, 63])
  assert.deepEqual(keys(run('diatonicChord', [hit(0, 62)])), [62, 65, 69])
  const chord = run('chorder', [hit(0)], { quality: 0, inversion: 1 })
  assert.deepEqual(keys(chord), [64, 67, 72])
  assert.equal(eventMonitor('chordDisplayer', chord, 0), 'C Major / E')
  assert.match(eventMonitor('scaleDetect', chord), /3\/3/)
  assert.deepEqual(keys(run('chordFollow', [hit(0, 62), hit(3, 61)], {}, { side: chord })), [60, 61])
  assert.deepEqual(keys(run('noteTable', [hit(0, 59), hit(1, 67)])), [59, 72])
})

test('arpeggiation uses held voices only and can follow irregular side pulses', () => {
  const held = [hit(0, 64, 5), hit(0, 60, 7), hit(0, 67, 4)]
  assert.deepEqual(
    keys(run('arpeggiator', held, { interval: 1, direction: 2 }, { steps: 4 })),
    [60, 64, 67, 64],
  )
  const arp = run('arpeggiator', held, { gate: 1 }, { side: [hit(0), hit(0.5), hit(3), hit(6), hit(8)] })
  assert.deepEqual(onsets(arp), [0, 0.5, 3, 6])
  assert.equal(arp.at(-1)?.length, 1)
  assert.deepEqual(onsets(run('rhythmSequencer', [hit(2, 60, 4)], {}, {}, { text: 'X.' })), [2, 4])
})

test('note utilities preserve input semantics and protect out-of-range portions', () => {
  const a = [hit(0, 60, 6), hit(2, 62), hit(4, 60), hit(6, 67)]
  assert.deepEqual(keys(run('noteExpression', a, {}, {}, { text: 'p % 12 = 0 & t < 3 | p=67' })), [60, 67])
  assert.deepEqual(run('noteExpression', a, {}, {}, { text: 'process.exit()' }), [])
  assert.deepEqual(run('noteFlusher', a, {}, { side: [hit(1)] })[0].length, 1)
  assert.equal(run('noteLatch', a)[0].length, 4)
  assert.equal(run('sustainPedal', a)[0].length, 4)
  assert.deepEqual(onsets(run('noteRatchet', [hit(2, 50, 1)], { count: 4 })), [2, 2.25, 2.5, 2.75])
  assert.equal(run('noteDelayer', [hit(0)], { steps: 0, ms: 125 })[0].step, 1)
  assert.deepEqual(
    keys(run('playSequencer', [hit(0.1, 62)], { mode: 1 }, {}, { pattern: a })),
    [62, 62, 60, 67],
  )
  assert.deepEqual(keys(run('pitchRemap', [hit(0, 46), hit(2, 42)])), [42, 46])
  assert.equal(run('velocityCurve', [hit(0, 60, 1, 0.5)], { exponent: 2 })[0].velocity, 0.25)
})

test('randomized decisions repeat by seed and hocket outputs reconstruct the original', () => {
  const input = Array.from({ length: 64 }, (_, i) => hit(i / 4, 60, 0.25))
  for (const kind of ['noteHocket', 'pulseHocket']) {
    const a = run(kind, input, { lane: 0 }),
      b = run(kind, input, { lane: 1 })
    assert(a.length > 0 && b.length > 0)
    assert.deepEqual(
      [...a, ...b].sort((x, y) => x.step - y.step),
      input,
    )
  }
  assert.deepEqual(run('noteChance', input), run('noteChance', input, {}, { cycle: 3 }))
  assert.notDeepEqual(run('noteChance', input), run('noteChance', input, { evolve: 1 }, { cycle: 3 }))
})

test('per-note expression survives transformations and monotonic glide uses the previous target', () => {
  const pressure = run('pressure', [hit(0, 48, 4), hit(1, 55)], { amount: 0.6 })
  const lane = run('voiceSetter', run('notePanAlternator', run('pressureToModWheel', pressure)), { span: 2 })
  const expressive = run('pitchBender', run('modWheelToVibrato', lane, { depth: 0.5 }), { cents: 40 })
  assert.deepEqual(
    expressive.map((n) => [n.pan, n.pressure, n.wheel, n.bend, n.vibrato, n.voice]),
    [
      [-0.65, 0.6, 0.6, 0.4, 0.3, 0],
      [0.65, 0.6, 0.6, 0.4, 0.3, 1],
    ],
  )
  const glide = run('portamento', expressive, { time: 120 })
  assert.equal(glide[0].length, 1)
  assert(Math.abs(glide[1].bendStart! + 7) < 1e-6)
  assert.equal(glide[1].bendTime, 120)
  assert.equal(run('noteEcho', glide)[2].vibrato, 0.3)
  assert.match(eventMonitor('modulationVisualizer', glide, 1), /Pressure 60%/)
})

test('a real graph can clock a sequence, apply pressure and feed a voice. Disconnecting the clock resumes free run', () => {
  const nodes = ['pulser', 'pulseChance', 'noteSequencer', 'pressure', 'oscillator'].map((kind, i) =>
    makeNode(kind, 'n' + i, i * 220, 0),
  )
  nodes[1].params.chance = 0
  const cables = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id, port: 'events' }))
  const graph = (edges: typeof cables) =>
    noteStream({ ...demoProject(), patch: patchSchema.parse({ nodes, cables: edges }) })
  assert.equal(graph(cables).get('n2')?.length, 0)
  const events = graph(cables.filter((c) => c.to !== 'n2')).get('n4')
  assert(events?.length)
  assert(events.every((n) => n.pressure === 0.65))
})

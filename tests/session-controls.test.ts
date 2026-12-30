import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeNode, patchSchema, noteStream, wire } from '../src/patch.ts'
import { processEvents } from '../src/events.ts'
import { positions } from '../src/events-kit.ts'
import { demoProject } from '../src/demo.ts'
import { curveValue, sliderIndex, metrics, readMetric } from '../src/provider.ts'
import {
  captureScene,
  commandTimeline,
  recall,
  recordStrokes,
  startLiveTake,
  switches,
  unionGates,
} from '../src/commands.ts'
import { combineTake } from '../src/studioSequences.ts'
import type { Note } from '../src/types.ts'
import type { PatchNode, Patch } from '../src/patchTypes.ts'
const make = (kind: string, params: Record<string, number> = {}) => makeNode(kind, kind, 0, 0, params)
const hit = (step: number, pitch = 60, length = 1, velocity = 0.75): Note => ({
  step,
  pitch,
  length,
  velocity,
})
const run = (n: PatchNode, input: Note[] = []) =>
  processEvents(n, input, { bpm: 120, cycle: 0, steps: 16, tracks: [], side: [] })
const song = (nodes: PatchNode[], cables: Patch['cables'] = []) => ({
  ...demoProject(),
  patch: patchSchema.parse({ nodes, cables, bars: 1 }),
})
test('feedback · only the separate delayed outlet can return to an upstream bus', () => {
  const bus = make('bus'),
    feedback = make('feedback')
  const p = { nodes: [bus, feedback], cables: [{ from: 'bus', to: 'feedback', port: 'audio' }] }
  assert.equal(wire(p, { from: 'feedback', to: 'bus', port: 'audio' }).cables[1].tap, 'Return')
  assert.throws(() => wire(p, { from: 'feedback', tap: 'Through', to: 'bus', port: 'audio' }), /Circular/)
  assert.throws(() => wire(p, { from: 'bus', to: 'bus', port: 'audio' }), /Circular/)
})
test('circlesequencer · four independent rings with offset, velocity, rests, per-ring lengths', () => {
  const n = make('circleSequencer', { period: 16 })
  n.rings = [
    { pitch: 36, phase: 0, values: [1, 0, 0.25, 0] },
    { pitch: 38, phase: 0.25, values: [0.75, 0] },
    { pitch: 40, phase: 0, values: [1] },
    { pitch: 42, phase: -0.125, values: [0.5, 0.5] },
  ]
  assert.deepEqual(
    run(n).map((x) => [x.step, x.pitch, x.velocity]),
    [
      [0, 36, 1],
      [0, 40, 1],
      [2, 42, 0.5],
      [8, 36, 0.25],
      [10, 42, 0.5],
      [12, 38, 0.75],
    ],
  )
})
test('notelooper · clocked key-up, overdub, four saved takes, erase and mute', () => {
  const n = make('noteLooper', { period: 4 })
  const notes: Note[] = []
  const off = startLiveTake(n.id, (n) => notes.push(n))
  let now = 1
  const release = recordStrokes(new Map([[n.id, [hit(0)]]]), 5, () => now, 0.125, true)
  assert.equal(notes.length, 0)
  now = 1.25
  release()
  off()
  n.pattern = combineTake(n, notes, 16)
  n.slots = [[], [], [], n.pattern]
  const saved = song([n]).patch.nodes[0]
  assert.deepEqual(saved.slots![3], [hit(1, 60, 2)])
  assert.deepEqual(
    run(saved).map((x) => x.step),
    [1, 5, 9, 13],
  )
  assert.deepEqual(combineTake(n, [hit(1)], 16, true), [])
  assert.deepEqual(run({ ...saved, muted: [60] }), [])
})
test('playsequencer · quantized roll, velocity, mute, punch and looping', () => {
  const n = make('playSequencer', { cycle: 8, roll: 1, grid: 1, mode: 2 })
  n.pattern = [hit(1), hit(4, 64), hit(6, 70)]
  n.muted = [70]
  assert.deepEqual(
    run(n, [hit(2.1, 60, 2, 0.42)]).map((x) => [x.step, x.pitch, x.velocity]),
    [
      [2, 60, 0.42],
      [3, 60, 0.42],
      [4, 64, 0.75],
      [10, 60, 0.42],
      [11, 60, 0.42],
      [12, 64, 0.75],
    ],
  )
})
test('m185sequencer · reference stage modes, zero skip, trigger and reset', () => {
  const n = make('m185Sequencer', { interval: 1, gate: 1 })
  n.stages = [
    { pitch: 40, count: 0, gate: 'repeat' },
    { pitch: 41, count: 2, gate: 'once' },
    { pitch: 42, count: 3, gate: 'hold' },
    { pitch: 43, count: 2, gate: 'repeat' },
    { pitch: 44, count: 1, gate: 'rest' },
  ]
  assert.deepEqual(
    run(n)
      .slice(0, 5)
      .map((x) => [x.step, x.pitch, x.length]),
    [
      [0, 41, 1],
      [2, 42, 3],
      [5, 43, 1],
      [6, 43, 1],
      [8, 41, 1],
    ],
  )
  assert.deepEqual(
    run(n, [hit(0), hit(1), { ...hit(3), flags: 1 } as Note]).map((e) => e.pitch),
    [41, 41],
  )
})
test('eventcanvas · clocked control changes alter a sequencer at the selected step', () => {
  const n = make('eventCanvas')
  const source = make('noteCounter', { interval: 2, increment: 0, pitch: 60 })
  n.cues = [{ step: 4, target: source.id, key: 'pitch', value: 74 }]
  assert.deepEqual(
    noteStream(song([n, source]))
      .get(source.id)
      ?.map((e) => e.pitch),
    [60, 60, 74, 74, 74, 74, 74, 74],
  )
  n.cues[0].value = 240
  assert.throws(() => song([n, source]), /Invalid scene control/)
})
test('selector · pitch modulo group size switches active target, leaving one selected', () => {
  const n = make('selector')
  n.targets = ['a', 'b', 'c']
  const lanes = commandTimeline({ nodes: [n], cables: [] }, 16, new Map([[n.id, [hit(2, 64)]]]))
  assert.deepEqual(
    n.targets.map((id) => lanes.get(id)?.at(-1)?.value),
    [0, 1, 0],
  )
})
test('groupcontrol · changes enabled controls and boolean parameters together', () => {
  const n = make('groupControl'),
    osc = make('oscillator'),
    st = make('noteStepper')
  n.targets = [osc.id, st.id + '/chords']
  const p = recall({ nodes: [n, osc, st], cables: [] }, switches(n, 0))
  assert.equal(p.nodes[1].bypass, true)
  const again = recall(p, switches(n, 1))
  assert.equal(again.nodes[1].bypass, false)
  assert.equal(again.nodes[2].params.chords, 1)
})
test('notetoggle · overlapping notes keep the control open through last key-up', () => {
  const notes = [hit(0, 60, 4), hit(2, 65, 5), hit(9, 70, 1)]
  assert.deepEqual(unionGates(notes), [
    { step: 0, end: 7 },
    { step: 9, end: 10 },
  ])
  const n = make('noteToggle')
  n.targets = ['synth']
  assert.deepEqual(
    run(n, notes).map((e) => e.length),
    [7, 1],
  )
  assert.deepEqual(
    commandTimeline({ nodes: [n], cables: [] }, 16, new Map([[n.id, notes]]))
      .get('synth')
      ?.map((c) => [c.step, c.value]),
    [
      [0, 0],
      [0, 1],
      [7, 0],
      [9, 1],
      [10, 0],
    ],
  )
})
test('songbuilder · snapshot, recall, repeat and stop parameter scenes', () => {
  const n = make('songBuilder', { arrange: 1, length: 4 })
  const osc = make('oscillator', { cutoff: 860 })
  const a = captureScene({ nodes: [osc, n], cables: [] }, n, 'A')
  osc.params.cutoff = 1410
  const b = captureScene({ nodes: [osc, n], cables: [] }, n, 'B')
  n.scenes = [a, b]
  n.text = 'B A STOP'
  const p = song([n, osc]).patch
  assert.equal(recall(p, a.values).nodes[1].params.cutoff, 860)
  assert.deepEqual(
    commandTimeline(p, 16)
      .get(osc.id)
      ?.filter((c) => c.key === 'cutoff')
      .map((c) => [c.step, c.value]),
    [
      [0, 1410],
      [4, 860],
    ],
  )
})
test('curvelooper · cyclic interpolation between hand-drawn points', () => {
  const c = [
    { x: 0.25, y: 1 },
    { x: 0.75, y: -1 },
  ]
  assert.deepEqual(
    [0, 0.25, 0.5, 0.75, 1].map((t) => curveValue(c, t)),
    [0, 1, 0, -1, 0],
  )
})
test('gridsliders · horizontal and vertical 8x8 mapping with endpoints', () => {
  assert.deepEqual(sliderIndex(2, 0, false), { id: 's3', value: 1 })
  assert.deepEqual(sliderIndex(0, 5, true), { id: 's6', value: 0 })
  assert.deepEqual(sliderIndex(3, 5, true), { id: 's6', value: 3 / 7 })
})
test('dataprovider · 57 raw metrics plus 3 normalized, measure, timing, hardware, date and counts', () => {
  const p = { nodes: [make('dataProvider')], cables: [], beats: 3, beatUnit: 4 }
  const values = metrics.map((_, i) =>
    readMetric(
      i,
      p,
      120,
      48000,
      18,
      11,
      [0, 0, 0, 0, 0, 1, 0, 0, 0, 1],
      [1, 6],
      new Date(2026, 5, 7, 13, 45),
    ),
  )
  assert.equal(values.length, 60)
  assert.ok(values.every(Number.isFinite))
  assert.deepEqual(values.slice(3, 9), [1, 1.5, 0.5, 0.5, 500, 3])
  assert.deepEqual(
    [values[15], values[22], values[37], values[43], values[44], values[50]],
    [48000, 6, 13, 2026, 1, 1],
  )
})
test('boundstopulse · upper and lower outputs see transitions, sustained boundary is silent', () => {
  const n = make('boundsToPulse', { low: 0.1, high: 0.9 }),
    bus = make('bus')
  n.watch = { target: bus.id, key: 'gain' }
  bus.params.gain = 0.5
  bus.automation = { gain: [0.1, 0, 0.5, 0.9, 1, 0.1].map((value, step) => ({ step, value })) }
  const edges = noteStream(
    song(
      [n, bus, make('oscillator'), make('fmSynth')],
      ['Min', 'Max'].map((tap, i) => ({ from: n.id, to: i ? 'oscillator' : 'fmSynth', tap, port: 'events' })),
    ),
  )
  assert.deepEqual(
    edges.get('oscillator')?.map((e) => e.step),
    [3],
  )
  assert.deepEqual(
    edges.get('fmSynth')?.map((e) => e.step),
    [0, 5],
  )
  n.watch.normalized = true
  n.params.low = 0
  n.params.high = 1
  bus.automation.gain = [1, 1.5, 0.1, 0].map((value, step) => ({ step, value }))
  assert.deepEqual(
    noteStream(song([n, bus]))
      .get(n.id)
      ?.map((e) => [e.step, e.pitch]),
    [
      [1, 61],
      [3, 60],
    ],
  )
})
test('pulseflag · reset/random/sync/backward/align/repeat/none and combine or replace', () => {
  const cmds = [0, 1, 2, 3, 4, 5, 6, 7].map(
    (flag) => run(make('pulseFlag', { flag, every: 1 }), [hit(5)])[0] as Note & { flags: number },
  )
  assert.deepEqual(
    cmds.map((e) => e.flags),
    [1, 2, 4, 8, 16, 32, 64, 0],
  )
  assert.deepEqual(positions([cmds[5], cmds[0], cmds[1], cmds[7]], 8), [5, 0, 1, 1])
  assert.equal((run(make('pulseFlag', { flag: 1, every: 1 }), [cmds[2]])[0] as (typeof cmds)[0]).flags, 6)
  assert.equal((run(make('pulseFlag', { flag: 7, replace: 1 }), [cmds[2]])[0] as (typeof cmds)[0]).flags, 0)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeNode, patchSchema, inputs, noteStream } from '../src/patch.ts'
import { sampleIds } from '../src/samples.ts'
import { cueIndex, cues, conductor } from '../src/media-kit.ts'
import { makeMidi } from '../src/midi.ts'
import { processEvents } from '../src/events.ts'
import { detectEvents, makePeakGate, vocalPitch } from '../src/detection.ts'
import { blockEdges } from '../src/slices.ts'
import { extraAudioSpecs, leaderFor, stemFile, stemPlan, partialDetunes } from '../src/extra-events.ts'
import { demoProject } from '../src/demo.ts'
const ctx = { bpm: 120, cycle: 0, steps: 16, side: [], tracks: [] }
const unit = (kind: string, p: Record<string, number> = {}) => makeNode(kind, kind, 0, 0, p)
const hit = { pitch: 61, step: 0, length: 2, velocity: 0.6 }

test('sampler and sampleplayer accept audio recording cables and live notes, and cue edits stay inside the file', () => {
  const grid = { ...unit('noteGrid'), pattern: [hit] }
  for (const kind of ['sampler', 'samplePlayer']) {
    assert.ok(inputs(kind).includes('audio'))
    assert.ok(inputs(kind).includes('events'))
    const patch = patchSchema.parse({
      nodes: [unit(kind), unit('signalGenerator'), grid],
      cables: [
        { from: 'signalGenerator', to: kind, port: 'audio' },
        { from: 'noteGrid', to: kind, port: 'events' },
      ],
    })
    const p = { ...demoProject(), patch }
    assert.deepEqual(noteStream(p).get(kind), [hit])
    assert.deepEqual(noteStream(p, 0, { id: kind, note: hit }).get(kind), [hit])
  }
  const n = {
    ...unit('samplePlayer', { cues: 4, first: 48 }),
    text: JSON.stringify([{ start: 0.75, length: 1, speed: 12, gate: true }]),
  }
  assert.deepEqual(cues(n)[0], { start: 0.75, length: 0.25, speed: 4, gate: true })
  assert.equal(cues(n)[2].start, 0.5)
  assert.equal(cueIndex(n, 47), 3)
  assert.equal(cueIndex(n, 52), 0)
})

test('notesinger snaps a monophonic estimate to the local scale, then applies octave and transposition', () => {
  const n = { ...unit('noteSinger', { scale: 1, root: 0, transpose: 2, octave: 1 }), pattern: [hit] }
  assert.equal(vocalPitch(61, n.params), 74)
  assert.equal(processEvents(n, [], ctx)[0].pitch, 74)
  const signal = Float32Array.from(
    { length: 12000 },
    (_, i) => 0.6 * Math.sin((2 * Math.PI * 440 * i) / 48000),
  )
  assert.equal(detectEvents(n.kind, signal, 48000, 120)[0].pitch, 69)
})
test('audiotopulse requires the below-threshold release interval before a new rising edge can pass', () => {
  const gate = makePeakGate(0.2, 50)
  assert.equal(gate.step(0.3, 0.1), true)
  assert.equal(gate.step(0.1, 0.03), false)
  assert.equal(gate.step(0.9, 0.1), false)
  assert.equal(gate.step(0.1, 0.08), false)
  assert.equal(gate.armed, true)
  assert.equal(gate.step(0.35, 0.1), true)
  const data = new Float32Array(6000)
  data.fill(0.5, 300, 350)
  data.fill(0.8, 450, 500)
  data.fill(0.7, 1500, 2000)
  const hits = detectEvents('audioToPulse', data, 12000, 120, {
    threshold: 0.4,
    release: 50,
    pitch: 42,
    width: 0.5,
  })
  assert.deepEqual(
    hits.map((n) => [n.step, n.pitch, n.length]),
    [
      [0.2, 42, 0.5],
      [1, 42, 0.5],
    ],
  )
})

test('chaosengine holds a specific degree, advances a section, supports rests, and preserves the root', () => {
  const n = {
    ...unit('chaosEngine', { progression: 1, position: 2, spacing: 4, section: 1 }),
    text: 'I\nII V/1',
  }
  const held = processEvents(n, [], ctx)
  assert.deepEqual(
    held.filter((t) => t.step === 0).map((e) => e.pitch),
    [67, 59, 62],
  )
  assert.deepEqual(
    held.filter((t) => t.step === 8).map((e) => e.pitch),
    [67, 59, 62],
  )
  n.params.progression = 0
  assert.equal(processEvents(n, [], ctx)[0].pitch, 50)
})
test('controllingsong reads tempo only and followingsong resolves the matching set without substituting a wrong stem', () => {
  const { sourceBpm } = conductor(makeMidi([], 108, 4))
  assert.equal(sourceBpm, 108)
  const a = {
    ...unit('controllingSong', { sourceBpm, beatOffset: 1, scene: 2 }),
    pads: { 1: 'sourceB' },
    sample: 'fallback',
  }
  const b = { ...unit('followingSong'), pads: { 0: 'otherSet' }, sample: 'wrong' }
  const patch = patchSchema.parse({ nodes: [a, b], cables: [] })
  assert.equal(leaderFor(b, patch)?.id, a.id)
  assert.equal(stemFile(a, patch), 'sourceB')
  assert.equal(stemFile(b, patch), undefined)
  assert.equal(stemPlan(a, patch, 120, 0)?.start, 60 / 108)
  assert.equal(stemPlan(b, patch, 120, 0)?.start, 60 / 108)
  assert.ok(sampleIds(b).includes('otherSet'))
})

test('beatbloks supports uneven cuts, retaining equal divisions if the user changes slice count', () => {
  const n = {
    ...unit('beatBloks', { count: 4 }),
    pattern: [0, 0.1, 0.25, 0.8].map((step) => ({ ...hit, step })),
  }
  assert.deepEqual(blockEdges(n), [0, 0.1, 0.25, 0.8, 1])
  n.params.count = 5
  assert.deepEqual(blockEdges(n), [0, 0.2, 0.4, 0.6, 0.8, 1])
})
test('cliplauncher has an independent audio companion while the existing event scene stays routable', () => {
  const scene = unit('clipLauncher', { length: 4, scene: 1 })
  assert.deepEqual(
    processEvents(scene, [{ ...hit, step: 5 }], ctx).map((n) => n.step),
    [1, 5, 9, 13],
  )
  const audio = {
    ...unit('audioClipLauncher'),
    clips: [{ sample: 'loopA', offset: 0, portion: 1, step: 0, level: 1, lane: 0, length: 16 }],
  }
  assert.deepEqual(patchSchema.parse({ nodes: [audio], cables: [] }).nodes[0], audio)
  assert.ok(sampleIds(audio).includes('loopA'))
  assert.ok(extraAudioSpecs.audioClipLauncher)
})
test('razor older manual levels remain in tune while cents are bounded per partial', () => {
  const weights = Array(16).fill(1).join(' ')
  assert.deepEqual(partialDetunes(weights), Array(16).fill(0))
  assert.deepEqual(partialDetunes(weights + ' 125 -110 4.2').slice(0, 3), [100, -100, 4.2])
})

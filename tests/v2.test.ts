import assert from 'node:assert/strict'
import test from 'node:test'
import { demoProject } from '../src/demo.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { makeClip, makeLane, splitClip } from '../src/production.ts'
import { placeClip } from '../src/song-render.ts'
import { mergeVersion } from '../src/versions.ts'
function buffer() {
  const data = [new Float32Array(256000), new Float32Array(256000)]
  return {
    getChannelData: (i: number) => data[i],
    sampleRate: 48000,
    numberOfChannels: 2,
    length: data[0].length,
  } as AudioBuffer
}
for (const stretch of [1, 1.5, 0.8])
  for (const reverse of [false, true])
    test('Non-destructive splits at ' + stretch + 'x, reverse ' + reverse, () => {
      const c = { ...makeClip(1.125, 16), offset: 2.3, stretch, reverse, fadeIn: 8, fadeOut: 7 }
      const source = buffer(),
        whole = buffer(),
        cut = buffer()
      for (let ch = 0; ch < 2; ch++)
        for (let i = 0; i < source.length; i++)
          source.getChannelData(ch)[i] = ((i % 439) / 438) * (ch ? -1 : 1)
      const [a, b] = splitClip(c, 6.875)
      const dt = 15 / 113
      placeClip(whole, source, c, dt)
      for (const x of [a, ...splitClip(b, 14.375)]) placeClip(cut, source, x, dt)
      for (let ch = 0; ch < 2; ch++)
        assert.equal(
          whole.getChannelData(ch).findIndex((x, i) => x !== cut.getChannelData(ch)[i]),
          -1,
        )
    })
test('Concurrent agents can change different clips and must flag collisions', () => {
  const p = demoProject(),
    lane = makeLane('piano')
  lane.clips = [makeClip(0, 16), makeClip(16, 16)]
  p.production = { timeline: { bars: 2, lanes: [lane] }, master: [] }
  const a = structuredClone(p),
    b = structuredClone(p)
  const clips = (s: typeof p) => s.production!.timeline!.lanes[0].clips
  clips(a)[0].gain = 0.47
  clips(b)[1].gain = 0.2
  const result = mergeVersion(p, a, b)
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(
    clips(applyEdits(b, result.edits)).map((c) => c.gain),
    [0.47, 0.2],
  )
  clips(b)[0].gain = 0.66
  assert.ok(mergeVersion(p, a, b).conflicts.length)
  clips(b).shift()
  assert.ok(mergeVersion(p, a, b).conflicts.length)
})
test('Long session validates 10 min', () => {
  const p = demoProject()
  p.bpm = 120
  p.production = { master: [], timeline: { bars: 300, lanes: [] } }
  assert.doesNotThrow(() => validateProject(p))
})

import { conductor, curveValue } from '../src/conductor.ts'
import { scoreMap, harmony } from '../src/score-map.ts'
test('Changing tempo and meter keeps a reversible sixteenth grid including negative pre-roll and looping', () => {
  const p = demoProject()
  const t = {
    bars: 4,
    lanes: [],
    changes: [
      { bar: 1, bpm: 60, beats: 3, unit: 4 as const },
      { bar: 2, bpm: 120, beats: 7, unit: 8 as const },
    ],
  }
  const c = conductor(t, 120)
  assert.deepEqual(
    c.markers.map((x) => x.start),
    [0, 16, 28, 42],
  )
  assert.equal(c.duration, 8.5)
  for (const i of [-120, -1, 0, 11, 16, 24.55, 32, 55, 58, 120])
    assert.ok(Math.abs(c.step(c.at(i)) - i) < 1e-6)
  p.bpm = 120
  p.production = { timeline: t, master: [] }
  assert.deepEqual(
    scoreMap(validateProject(p)).sections.map((s) => s.seconds),
    [0, 2, 5, 6.75],
  )
  assert.throws(() =>
    validateProject({
      ...p,
      production: { master: [], timeline: { ...t, changes: t.changes.toReversed() } },
    }),
  )
  assert.equal(curveValue(0.5), 0.5)
  assert.ok(curveValue(0.5, 1) < 0.5 && curveValue(0.5, -1) > 0.5)
})
test('Score inference distinguishes a minor triad, rests and uniform velocity', () => {
  const pc = Array(12).fill(0)
  pc[0] = pc[3] = pc[7] = 1
  assert.equal(harmony(pc, true)?.name, 'Cm')
  assert.equal(harmony(Array(12).fill(0)), null)
  const p = demoProject(),
    l = makeLane('piano')
  l.clips = [
    {
      ...makeClip(0, 16),
      notes: Array.from({ length: 8 }, (_, i) => ({
        pitch: [60, 63, 67][i % 3],
        step: i * 2,
        velocity: 0.7,
        length: 1,
      })),
    },
  ]
  p.production = { master: [], timeline: { bars: 2, lanes: [l] } }
  const s = scoreMap(p)
  assert.equal(s.parts[0].mechanical, true)
  assert.equal(s.sections[0].chord?.name, 'Cm')
  assert.equal(s.sections[1].chord, null)
})

import { adjustNotes, crossfade, writeMoves, performanceMidi, sliceRecording } from '../src/edits-studio.ts'
import { writeMidi } from 'midi-file'
test('MPE, brush, crossfade, slicing and latch keep independent data', () => {
  const midi = writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 120 },
    tracks: [
      [
        { type: 'noteOn', channel: 1, velocity: 80, noteNumber: 63, deltaTime: 7 },
        { type: 'controller', channel: 1, controllerType: 74, value: 64, deltaTime: 2 },
        { type: 'pitchBend', channel: 1, value: 2048, deltaTime: 4 },
        { type: 'channelAftertouch', channel: 1, amount: 127, deltaTime: 4 },
        { type: 'noteOff', channel: 1, velocity: 80, noteNumber: 63, deltaTime: 120 },
        { type: 'endOfTrack', deltaTime: 0 },
      ],
    ],
  })
  const notes = performanceMidi(new Uint8Array(midi), 16)
  assert.equal(notes[0].expression?.at(-1)?.bend, 12)
  assert.equal(notes[0].expression?.at(-1)?.pressure, 1)
  assert.equal(adjustNotes(notes, [], 0.5, 1)[0].step, 0)
  const lane = makeLane('sample'),
    a = makeClip(0, 8),
    b = makeClip(6, 8)
  lane.clips = [a, b]
  assert.deepEqual(
    crossfade(lane, a.id).map((x) => [x.fadeIn, x.fadeOut]),
    [
      [0, 2],
      [2, 0],
    ],
  )
  assert.deepEqual(
    sliceRecording(a, [0, 0.25, 0.75], 0.125).map((x) => x.length),
    [2, 4, 2],
  )
  assert.deepEqual(
    writeMoves([], [{ step: 3, value: 0.4 }], 'touch', 8, 1).map((x) => x.value),
    [1, 0.4, 1],
  )
})

import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../server/store.ts'
test('Atomic checkpoints retain valid edits and preserve an unreadable working copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wirelude-repair-'))
  try {
    const s = openStore(dir)
    for (const revision of [1, 2])
      s.dispatch({ type: 'apply', revision, edits: [{ op: 'project', bpm: 120 + revision }] })
    const file = join(dir, 'session.json')
    writeFileSync(file, 'incomplete')
    const recovered = openStore(dir).read()
    assert.equal(recovered.project.bpm, 121)
    assert.ok(recovered.revision > 3)
    const invalid = readdirSync(dir).find((n) => n.includes('unreadable'))!
    assert.equal(readFileSync(join(dir, invalid), 'utf8'), 'incomplete')
    assert.deepEqual(openStore(dir).read(), recovered)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

import { readRack } from '../src/extensions.ts'
test('An exchanged rack carries attribution and rejects private references', () => {
  const rack = {
    name: 'Room',
    author: 'Studio',
    license: 'CC0-1.0',
    format: 'wirelude-rack/1',
    effects: [{ kind: 'hall', amount: 0.25 }],
  }
  assert.deepEqual(readRack(rack), rack)
  assert.throws(() => readRack({ ...rack, license: '' }))
  assert.throws(() => readRack({ ...rack, effects: [{ ...rack.effects[0], ir: 'private' }] }))
})

test('Equally plausible relative keys stay visible to the agent', () => {
  const pcs = Array(12).fill(0)
  for (const k of [0, 2, 4, 5, 7, 9, 11]) pcs[k] = 1
  const result = harmony(pcs)
  assert.deepEqual(new Set([result?.name, result?.alternative]), new Set(['C major', 'A minor']))
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { directPatch, stepsFor } from '../src/patch.ts'
import { clipNoteTime, initialSong, makeLane, makeClip, splitClip } from '../src/production.ts'
import { playability } from '../src/playability.ts'
import { scoreMap } from '../src/score-map.ts'
import { makeMidi } from '../src/midi.ts'
import { performanceMidi } from '../src/edits-studio.ts'
import { conductor } from '../src/conductor.ts'
import { validateProject } from '../src/core.ts'
test('Current mix carries the patch meter into both the clock and its repeats', () => {
  for (const [beats, beatUnit] of [
    [3, 4],
    [4, 4],
    [5, 4],
    [6, 8],
    [7, 8],
  ] as const) {
    const p = demoProject()
    p.patch = { ...directPatch(), bars: 8, beats, beatUnit }
    const timeline = initialSong(p)
    p.production = { timeline, master: [] }
    validateProject(p)
    assert.equal(conductor(timeline, p.bpm).span, 2 * stepsFor(p.patch))
    assert.deepEqual(
      timeline.lanes[0].clips.map((c) => c.length),
      [stepsFor(p.patch), stepsFor(p.patch)],
    )
  }
})
test('Manual note insertion uses the selected clip source and clips its release', () => {
  const c = makeClip(128, 64)
  assert.deepEqual(clipNoteTime(c, 160, 2), { step: 32, length: 2 })
  assert.deepEqual(clipNoteTime({ ...c, offset: 8, stretch: 2 }, 190, 8), { step: 39, length: 1 })
  assert.deepEqual(clipNoteTime({ ...c, reverse: true }, 130, 4), { step: 58, length: 4 })
  assert.throws(() => clipNoteTime(c, 192, 2))
})
test('MIDI import into the right cut starts at its source offset', () => {
  const p = demoProject(),
    phrase = p.tracks[2].notes.filter((n) => n.step + n.length <= 16)
  const c = splitClip(makeClip(0, 128), 64)[1]
  const out = performanceMidi(makeMidi(phrase, p.bpm), c.length, c.offset)
  assert.deepEqual(
    out.map((n) => n.step),
    phrase.map((n) => n.step + 64),
  )
})
test('Note off beyond MIDI range holds to the cut', () => {
  const p = demoProject()
  assert.equal(performanceMidi(makeMidi([p.tracks[3].notes[0]], p.bpm), 6)[0].length, 6)
})
test('Sustains do not gain attacks when sliced multiple times', () => {
  const p = demoProject(),
    timeline = initialSong(p, 8)
  p.production = { master: [], timeline }
  const l = timeline.lanes[0],
    base = scoreMap(p)
  const [a, b] = splitClip(l.clips[0], 5.5)
  l.clips = [a, ...splitClip(b, 10.5)]
  assert.deepEqual(scoreMap(p), base)
  l.clips[1].gain = 0
  assert.notDeepEqual(scoreMap(p), base)
})
test('Breaths follow real duration after stretch and tempo changes', () => {
  const p = demoProject(),
    l = makeLane('winds')
  l.breathSeconds = 2
  p.bpm = 120
  for (const [stretch, bpm, count] of [
    [1, 120, 0],
    [4, 120, 1],
    [1, 40, 1],
    [1, 180, 0],
  ]) {
    l.clips = [{ ...makeClip(0, 128), stretch, notes: [{ ...p.tracks[3].notes[0], length: 8 }] }]
    p.production = {
      master: [],
      timeline: { bars: 8, lanes: [l], changes: [{ bar: 0, bpm, beats: 4, unit: 4 }] },
    }
    assert.equal(playability(validateProject(p)).total, count)
  }
})

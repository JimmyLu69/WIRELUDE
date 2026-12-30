import { demoProject } from '../src/demo.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { scoreMap } from '../src/score-map.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { advise } from '../src/committee.ts'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Independent generated exercises, not listener votes or examples from the demo song.
const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const genres = ['electronic', 'pop', 'rock', 'jazz', 'classical', 'film']
export function exercise(bars: number, style: number) {
  const p = demoProject()
  p.bpm = [128, 104, 140, 120, 88, 72][style]
  const accompaniment = makeLane('choir'),
    drums = makeLane('membrane'),
    lead = makeLane('guitar')
  accompaniment.id = 'bed'
  lead.id = 'theme'
  drums.id = 'kit'
  const lanes = [accompaniment, lead, drums]
  const beats = [4, 4, 4, 3, 3, 5][style]
  const span = beats * 4
  const cuts = [Math.floor(bars * 0.2), Math.floor(bars * 0.54), Math.floor(bars * 0.8)]
  const chords: string[] = []
  let seed = bars * 1951 + style * 311
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 9
  for (let j = 0; j < bars; j++) {
    const at = j * span
    const a = makeClip(at, span),
      m = makeClip(at, span),
      kit = makeClip(at, span)
    const band = j < cuts[0] ? 0 : j < cuts[1] ? 1 : j < cuts[2] ? 2 : 0
    for (let i = 0; i < 2; i++) {
      const r = rnd() % 12,
        minor = rnd() % 2
      const seventh = style === 3
      const start = i ? Math.floor(beats / 2) : 0,
        len = (i ? beats : Math.floor(beats / 2)) - start
      const chord = names[r] + (minor ? 'm' : '') + (seventh ? '7' : '')
      for (let b = 0; b < len; b++) chords.push(chord)
      const tones = [0, minor ? 3 : 4, 7, ...(seventh ? [10] : [])]
      for (const [n, interval] of tones.entries())
        a.notes.push({
          pitch: 48 + r + interval + (n === 0 && j % 3 === 1 ? 12 : 0),
          step: start * 4,
          length: len * 4,
          velocity: 0.62,
        })
      if (band >= 1)
        for (let b = 0; b < len; b++)
          m.notes.push({
            pitch: 60 + r + tones[(j + b) % tones.length],
            step: (start + b) * 4,
            length: 3,
            velocity: 0.59,
          })
    }
    if (band === 2)
      for (let i = 0; i < span; i += style === 2 ? 1 : 2)
        kit.notes.push({
          step: i,
          pitch: i % 4 ? 42 : i % 8 ? 38 : 36,
          length: 1,
          velocity: i % 4 ? 0.56 : 0.94,
        })
    accompaniment.clips.push(a)
    if (m.notes.length) lead.clips.push(m)
    if (kit.notes.length) drums.clips.push(kit)
  }
  p.production = { timeline: { bars, lanes, changes: [{ bar: 0, beats, unit: 4, bpm: p.bpm }] }, master: [] }
  validateProject(p)
  return { p, cuts, chords, span }
}
async function benchmark() {
  const cases = []
  for (const bars of [16, 32, 64])
    for (let style = 0; style < genres.length; style++) {
      const { p, cuts, chords, span } = exercise(bars, style)
      const info = scoreMap(p)
      let correct = 0
      for (const c of info.music.changes)
        for (let i = c.start / 4; i < c.end / 4; i++) correct += +(chords[i] === c.chord)
      const actual = info.music.arrangement.slice(1).map((a) => a.from - 1)
      const matches = actual.filter((x) => cuts.includes(x))
      const f1 = (2 * matches.length) / (actual.length + cuts.length)
      p.production!.timeline!.lanes[1].locked = true
      const from = span * cuts[1],
        to = span * cuts[2]
      const candidates = await advise(p, info, { development: true, goal: 'natural', from, to })
      const edits = candidates.flatMap((c) => c.edits)
      assert.ok(edits.length > 0)
      for (const c of candidates) {
        if (!c.edits.length) continue
        const result = applyEdits(p, c.edits)
        assert.deepEqual(result.production!.timeline!.lanes[1], p.production!.timeline!.lanes[1])
        for (const e of c.edits) {
          assert.equal(e.op, 'region')
          if (e.op !== 'region') throw Error('out of scope')
          const original = p
            .production!.timeline!.lanes.find((l) => l.id === e.lane)!
            .clips.find((c) => c.id === e.clip)!
          assert.ok(original.at + e.from >= from && original.at + e.to <= to)
        }
      }
      assert.ok(correct / chords.length >= 0.95 && f1 >= 0.65)
      cases.push({
        style: genres[style],
        bars,
        beats: chords.length,
        correct,
        accuracy: correct / chords.length,
        expected: cuts,
        detected: actual,
        f1,
        edits: edits.length,
      })
    }
  const result = {
    kind: 'Symbolic controls only. Style names denote fixture parameters, not human annotations.',
    works: cases.length,
    beats: cases.reduce((s, c) => s + c.beats, 0),
    correct: cases.reduce((s, c) => s + c.correct, 0),
    meanBoundaryF1: cases.reduce((s, c) => s + c.f1, 0) / cases.length,
    violations: 0,
    cases,
  }
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n')
  console.log({ ...result, cases: undefined })
}
await benchmark()

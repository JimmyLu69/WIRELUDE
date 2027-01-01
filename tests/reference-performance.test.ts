import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { sourceNotes } from '../src/production.ts'
import { describeReference, planar, blendReferences, type Reference } from '../src/reference-style.ts'
import { harmonicPulse } from '../src/reference-rhythm.ts'
import { voiceFamily, unmetered } from '../src/reference-arrange.ts'
import { phraseRepetition } from '../src/reference-selection.ts'
import { referenceSketch, openStyle, styleFile, restoreTake } from '../src/reference-sketch.ts'

test('Bass partials distinguish triple and duple pulses without assuming a tempo for silence or a short pickup', () => {
  const rate = 8000
  for (const [bpm, beats] of [
    [93, 3],
    [117, 4],
  ]) {
    const audio = Float32Array.from({ length: rate * 40 }, (_, i) => {
      const t = (i * bpm) / 60 / rate
      return (
        0.2 *
        Math.cos((2 * Math.PI * 125 * i) / rate) *
        Math.exp(-4 * (t % 1)) *
        (Math.floor(t) % beats ? 0.38 : 1)
      )
    })
    const hit = harmonicPulse(audio, audio, rate)
    assert.equal(hit?.bpm, bpm)
    assert.equal(hit?.meter, beats + '/4')
    audio.fill(0, rate * 4)
    assert.equal(harmonicPulse(audio, audio, rate), undefined)
    audio.fill(0)
    assert.equal(harmonicPulse(audio, audio, rate), undefined)
  }
})

const sr = 24000
const signal = Float32Array.from({ length: sr * 6 }, (_, i) => 0.18 * Math.cos(2 * Math.PI * (i / sr) * 220))
const base = describeReference(planar([signal], sr)).profile
function source(name: string): Reference {
  const p = structuredClone(base),
    d = p.detail!
  p.bpm = null
  p.confidence = 0
  p.activity = 0.14
  p.bass = 0.12
  p.energy = [0.7, 0.8, 0.6, 0.6, 0.9, 0.8, 0.9, 0.6]
  Object.assign(p.rhythm!, { meter: '4/4', division: 2, swing: 0.5, speed: Array(8).fill(1) })
  Object.assign(d.palette, {
    strings: 0.79,
    sustain: 0.6,
    keys: 0.82,
    synth: 0.2,
    drums: 0.24,
    bass: 0.4,
    guitar: 0.23,
  })
  Object.assign(d.harmony, { seventh: 0.51, confidence: 0.72, rate: 0.65 })
  d.tone = { width: 0.75, body: 0.44, sub: 0.01 }
  d.mix.body = 0.51
  d.color = { hollow: 0.1, brilliance: 0.61, decay: 0.16, lowPulse: 0.14 }
  d.expression = { slide: 0.06, vibrato: 0.9, separation: 0.04, rake: 0.16, accent: 0.51 }
  d.phrasing = {
    center: 0.53,
    span: 0.61,
    leaps: 0.3,
    motion: 0.41,
    short: 0.46,
    turns: 0.64,
    burst: 0.18,
    clarity: 0.8,
  }
  d.backing = Array.from({ length: 8 }, () => ({ sustain: 0.51, lock: 0.5, layers: 0.5 }))
  delete d.sections
  for (const f of d.form)
    Object.assign(f, { role: 'flow', melody: 0.8, drums: 0.32, chords: 0.7, repeat: -1 })
  return { id: name, profile: p, weight: 50, seconds: 60, levels: [], name }
}
function band() {
  const synth = source('A'),
    keys = source('B'),
    bow = source('C')
  Object.assign(synth.profile, { bpm: 120, confidence: 0.66, bass: 0.7 })
  const d = synth.profile.detail!
  Object.assign(d.tone!, { sub: 0.45 })
  Object.assign(d.palette, { bass: 0.91, synth: 0.81 })
  d.color!.lowPulse = 0.92
  const k = keys.profile.detail!
  Object.assign(k.expression!, { separation: 0.36, vibrato: 0.36, rake: 0.03, slide: 0.01 })
  Object.assign(k.color!, { brilliance: 0.31, lowPulse: 0.29 })
  return [synth, keys, bow]
}
test('A clear rhythmic source survives softer references. Independent keyboard and string evidence survives weighting and explicit pins', () => {
  const refs = band()
  assert.deepEqual(
    refs.map((r) => voiceFamily(r.profile.detail!)),
    ['electronic', 'keys', 'bowed'],
  )
  const mix = blendReferences(refs)
  assert(!unmetered(mix))
  assert.deepEqual(mix, blendReferences([...refs].reverse()))
  const parts = mix.detail!.identity!.parts
  assert.equal(parts.drums, 'membrane')
  assert.equal(parts.bass, 'bass')
  assert.equal(parts.pad, 'piano')
  assert.equal(parts.lead, 'strings')
  assert.equal(
    blendReferences(refs, { tone: 'A', mood: '', groove: '' }).detail?.identity?.parts.lead,
    'lead',
  )
  refs[2].weight = 0
  assert.equal(blendReferences(refs).detail?.identity?.parts.lead, 'piano')
})
test('A saved automatic duet reopens note for note, including the piano handoff and one bounded master trim', () => {
  const style = blendReferences(band())
  const s = referenceSketch(style, 8121, 'balanced', 32)
  const restored = restoreTake(openStyle(styleFile(style, 32, s.seed)), 'balanced')
  const map = (take: typeof s) => {
    const song = validateProject(applyEdits(demoProject(), take.edits))
    const voices = song.production!.timeline!.lanes.filter((l) => l.musicalRole === 'melody')
    assert.deepEqual(
      voices.map((l) => l.source),
      ['strings', 'piano'],
    )
    const trim = song.production!.master.filter((f) => f.kind === 'trim')
    assert.equal(trim.length, 1)
    assert(trim[0].gain! > 0 && trim[0].gain! <= 11)
    const notes = voices
      .flatMap((l) =>
        l.clips.flatMap((c) => sourceNotes(song, l, c).map((n) => [c.at + n.step, n.pitch, l.source])),
      )
      .sort((a, b) => Number(a[0]) - Number(b[0]))
    assert.equal(notes[0][2], 'piano')
    assert.equal(notes.at(-1)![2], 'strings')
    assert.equal(new Set(notes.map((n) => n[0])).size, notes.length)
    assert.equal(notes.length, take.phrases.flatMap((f) => f.lead).length)
    return notes
  }
  assert.deepEqual(map(s), map(restored))
})
test('Transposed loops and repeated two-note turns cost more than a motif with changing answers', () => {
  const line = (offsets: number[]) =>
    Array.from({ length: 32 }, (_, i) => ({
      at: i * 4,
      pitch: 55 + Math.floor(i / 4) + offsets[i % offsets.length],
      bar: Math.floor(i / 4),
    }))
  assert(
    phraseRepetition(line([0, 2, 3, 5])) >
      phraseRepetition(line([0, 2, 3, 5, 3, 0, 2, -1, 5, 3, 0, 7, 1, 5, 3, 4])),
  )
  assert(phraseRepetition(line([0, 2, 0, 2])) > 0.5)
  assert.equal(phraseRepetition([]), 0)
})

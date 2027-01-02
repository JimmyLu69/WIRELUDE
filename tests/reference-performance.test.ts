import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { melodyParts, trimPassage, roleErrors } from '../src/reference-review.ts'
import { playedPattern, sourceNotes } from '../src/production.ts'
import {
  automatic,
  referenceBlend,
  referenceClock,
  hasRoleWeights,
  roleShares,
  unassigned,
  describeReference,
  planar,
  blendReferences,
  type Reference,
} from '../src/reference-style.ts'
import { requestSample, MissingTake, sharedDecode, sampleSession } from '../src/sample-stream.ts'
import { previewScore, previewWindows, seam, startupDebt } from '../src/reference-stream.ts'
import { chooseVoices, leadOptions, sectionalVoice } from '../src/reference-voices.ts'
import { bandPulse, harmonicPulse } from '../src/reference-rhythm.ts'
import { voiceFamily, unmetered } from '../src/reference-arrange.ts'
import { writing, phraseRepetition } from '../src/reference-selection.ts'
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
    const cut = audio.subarray(0, rate * 15)
    assert.equal(harmonicPulse(cut, cut, rate)?.bpm, bpm)
    audio.fill(0, rate * 4)
    assert.equal(harmonicPulse(audio, audio, rate), undefined)
    audio.fill(0)
    assert.equal(harmonicPulse(audio, audio, rate), undefined)
  }
})

test('A slow pulse survives half beats and the same pulse with two thirds keeps compound time', () => {
  const rate = 8000
  for (const division of [2, 3]) {
    const pcm = Float32Array.from({ length: 16 * rate }, (_, i) => {
      const t = (i * division * 80) / (60 * rate)
      const n = Math.floor(t)
      const gain = n % division ? 0.31 : (n / division) % 2 ? 0.61 : 1
      const k = Math.round(((t - n) * rate * 60) / (80 * division))
      return gain * Math.exp(-k / 88) * (Math.sin(k * 0.1) + Math.sin(k * 0.79) + Math.sin(k * 2.23)) * 0.22
    })
    assert.equal(bandPulse(pcm, pcm, rate)?.ternary, division === 3)
    const profile = describeReference(planar([pcm], rate)).profile
    assert.equal(profile.bpm, 80)
    assert.equal(profile.rhythm?.meter, division === 3 ? '6/8' : '4/4')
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
test('One attack keeps the project clock without contributing a measured tempo to other references', () => {
  const a = source('single')
  const s = a.profile
  delete s.detail!.phrasing
  s.activity = 0.01
  s.energy = [0.8, 0.001, 0, 0, 0, 0, 0, 0]
  s.rhythm!.certainty = 0
  const project = demoProject()
  project.bpm = 92
  assert.deepEqual(referenceClock(s, project), { bpm: 92, meter: '4/4' })
  const opening = { bar: 0, beats: 6, unit: 8 as const, bpm: 132 }
  const song = {
    ...project,
    production: { master: [], timeline: { bars: 8, changes: [opening], lanes: [] } },
  }
  assert.deepEqual(referenceClock(s, song), { bpm: 88, meter: '6/8' })
  assert.equal(referenceClock(s).bpm, demoProject().bpm)
  assert.equal(s.bpm, null)
  assert.equal(s.rhythm!.certainty, 0)
  const timed = band()[0]
  timed.profile.bpm = 145
  assert.equal(blendReferences([a, timed]).bpm, 145)
  Object.assign(s.rhythm!, { manualMeter: true, meter: '3/4' })
  assert.deepEqual(referenceClock(s, song), { bpm: 132, meter: '3/4' })
  s.bpm = 112
  assert.deepEqual(referenceClock(s, song), { bpm: 112, meter: '3/4' })
})

test('An isolated polyphonic attack uses the sounding window, including under stereo fold-down', () => {
  const s = source('chord').profile
  const d = s.detail!
  delete d.phrasing
  delete d.color
  delete d.expression
  const attack = d.backing![0]
  for (const width of [0, 1]) {
    Object.assign(d.tone!, { width, body: 0.21 })
    Object.assign(attack, { bow: 0.32, hammer: 0.23, reed: 0.18, layers: 0.56 })
    assert.equal(voiceFamily(d), 'bowed')
    for (const direction of ['balanced', 'sparse', 'driving'] as const) {
      const v = chooseVoices(s, d, direction, s.rhythm!)
      assert.deepEqual([v.lead, v.pad], ['strings', 'piano'])
    }
    Object.assign(attack, { bow: 0.05, hammer: 0.39, layers: 0.33 })
    assert.equal(voiceFamily(d), 'keys')
    assert.equal(chooseVoices(s, d, 'balanced', s.rhythm!).lead, 'feltkeys')
  }
  d.harmony.confidence = 0
  assert.equal(voiceFamily(d), undefined)
})

test('Sparse arrangements retain a recognized piano while an explicit felt piano still wins', () => {
  const s = source('keys').profile
  const d = s.detail!
  Object.assign(d.tone!, { body: 0.6 })
  Object.assign(d.expression!, { vibrato: 0, rake: 0, separation: 0.1, slide: 0 })
  Object.assign(d.color!, { brilliance: 0.32, decay: 0.12, lowPulse: 0.33 })
  Object.assign(d.palette, { keys: 0.86, sustain: 0.63 })
  for (const part of d.backing!) Object.assign(part, { hammer: 0.56, bow: 0.12, reed: 0.28, layers: 0.77 })
  assert.equal(voiceFamily(d), 'keys')
  for (const dir of ['balanced', 'sparse', 'driving'] as const)
    assert.equal(chooseVoices(s, d, dir, s.rhythm!).lead, 'piano')
  d.identity = { parts: { lead: 'feltkeys' } }
  assert.equal(chooseVoices(s, d, 'sparse', s.rhythm!).lead, 'feltkeys')
})

test('An unmeasured hit cannot erase a weaker reference’s swing, subdivision or bass delay', () => {
  const [beat, hit] = band()
  hit.weight = 90
  beat.weight = 10
  Object.assign(hit.profile.rhythm!, {
    division: 1,
    certainty: 0,
    triplet: 0,
    swing: 0.5,
    accents: [0, 0, 0, 0],
    feel: { offsets: [0, 0, 0, 0], weights: [0, 0, 0, 0], bassDelay: 0 },
  })
  Object.assign(beat.profile.rhythm!, {
    meter: '6/8',
    certainty: 0.7,
    division: 3,
    triplet: 1,
    swing: 0.6,
    accents: [1, 0.6, 0.9, 0.4],
    feel: { offsets: [0, 0, 0, 0], weights: [1, 0.6, 0.5, 0], bassDelay: 0.04 },
  })
  const single = blendReferences([beat])
  const mix = blendReferences([hit, beat])
  assert.equal(mix.bpm, single.bpm)
  assert.deepEqual(mix.rhythm, single.rhythm)
  assert.deepEqual(roleShares([hit, beat], automatic, 'tone'), [0.9, 0.1])
  const pinned = blendReferences([hit, beat], { ...automatic, drums: hit.id })
  assert.equal(pinned.rhythm?.division, 1)
  assert.equal(pinned.rhythm?.triplet, 0)
})

test('Fractional padding does not move attack and timbre analysis windows', () => {
  const rate = 8000
  const core = Float32Array.from({ length: rate * 16 }, (_, i) => {
    const k = i % (rate / 2)
    return Math.exp(-k / 130) * 0.3 * (Math.sin(k * 0.1) + Math.sin(k * 1.1)) + 0.003 * Math.cos(i * 0.25)
  })
  const original = describeReference(planar([core], rate)).profile
  for (const [head, tail] of [
    [233, 0],
    [817, 763],
  ]) {
    const input = new Float32Array(core.length + 8 * (head + tail))
    input.set(core, 8 * head)
    const { profile, seconds } = describeReference(planar([input], rate))
    assert.equal(seconds, input.length / rate)
    assert.equal(profile.bpm, original.bpm)
    assert.equal(profile.rhythm!.meter, original.rhythm!.meter)
    assert.equal(profile.activity, original.activity)
    assert(Math.abs(profile.contrast - original.contrast) < 0.01)
  }
})

test('Only a sounding subdivision votes on its offset and boundary delays survive a style round trip', () => {
  const [a, b] = band()
  a.weight = 1
  b.weight = 2
  for (const r of [a, b]) {
    r.profile.bpm = 120
    r.profile.rhythm!.feel = {
      weights: [1, 0.5, r === a ? 1 : 0, 0],
      offsets: [0, 0.1, r === a ? -0.06 : 0, 0],
      bassDelay: -0.1,
    }
  }
  const mix = blendReferences([a, b])
  const { profile } = openStyle(styleFile(mix, 16, 296))
  const feel = profile.rhythm!.feel!
  assert.deepEqual(feel.offsets, [0, 0.1, -0.06, 0])
  assert.equal(feel.weights[2], 1 / 3)
  assert.equal(feel.bassDelay, -0.1)
})

test('A saved replacement lead supersedes an outdated player list when remixed', () => {
  const [a, b, c] = band()
  const original = blendReferences([a, b])
  original.detail!.identity!.parts.lead = 'trumpet'
  const saved = { ...a, profile: openStyle(styleFile(original, 16, 296)).profile, weight: 80 }
  c.weight = 20
  for (const refs of [
    [saved, c],
    [c, saved],
  ]) {
    const mix = blendReferences(refs)
    const players = mix.detail!.identity!.players!
    assert.equal(mix.detail!.identity!.parts.lead, 'trumpet')
    assert.equal(players.find((p) => p.voice === 'trumpet')?.share, 0.8)
    const reopened = openStyle(styleFile(mix, 16, 296))
    assert.doesNotThrow(() => applyEdits(demoProject(), restoreTake(reopened, 'balanced').edits))
  }
})

test('A replacement lead cannot reactivate an outdated duet on restore or pin', () => {
  const [a, b, other] = band()
  const original = blendReferences([a, b])
  const file = JSON.parse(styleFile(original, 16, 296))
  assert(file.profile.detail.identity.duet)
  file.profile.detail.identity.parts.lead = 'trumpet'
  const restored = openStyle(JSON.stringify(file))
  const saved = { ...a, profile: restored.profile }
  // Direct and file-based generation should also agree on accompaniment gains.
  const levels = (p: typeof base) =>
    referenceSketch(p, 296, 'balanced', 16)
      .edits.find((e) => e.op === 'production')!
      .value!.timeline!.lanes.map((lane) => [lane.source, lane.volume])
  assert.deepEqual(levels(file.profile), levels(restored.profile))
  for (const profile of [
    restored.profile,
    blendReferences([saved]),
    blendReferences([saved, other], { ...automatic, tone: saved.id }),
  ]) {
    const solo = profile.detail!.identity!
    assert(!solo.players && !solo.duet && solo.support == null)
    const take = referenceSketch(profile, 296, 'balanced', 16)
    assert.deepEqual(
      melodyParts(take)
        .filter((x) => x.notes)
        .map((x) => x.source),
      ['trumpet'],
    )
  }
})

test('Legacy duets retain both voices through instrument pins, rhythm edits and remixing', () => {
  const [a, b, c] = band()
  const original = blendReferences([a, b])
  const id = original.detail!.identity!
  delete id.players
  assert(id.duet && id.duet !== id.parts.lead)
  const saved = { ...a, profile: openStyle(styleFile(original, 16, 296)).profile, weight: 80 }
  const voices = (p: typeof base) =>
    melodyParts(referenceSketch(p, 296, 'balanced', 16))
      .filter((v) => v.notes)
      .map((v) => v.source)
      .sort()
  const expected = voices(saved.profile)
  assert.equal(expected.length, 2)
  c.weight = 0
  for (const pin of [{ tone: a.id }, { bass: c.id }, { drums: c.id }]) {
    const p = blendReferences([saved, c], { ...automatic, ...pin })
    assert.deepEqual(voices(p), expected)
    assert.equal(p.detail!.identity!.players, undefined)
  }
  c.weight = 20
  const players = blendReferences([saved, c]).detail!.identity!.players!
  const share = players.find((x) => x.voice === id.duet)?.share
  assert(share && Math.abs(share - id.support! * 0.8) < 1e-6)
})

test('An octave-aligned blend never exceeds the style file tempo range', () => {
  const [a, b] = band()
  a.weight = 10
  a.profile.bpm = 104
  b.weight = 100
  b.profile.bpm = 200
  for (const refs of [
    [a, b],
    [b, a],
  ]) {
    const p = blendReferences(refs)
    assert.equal(p.bpm, 200)
    assert.equal(openStyle(styleFile(p, 16, 296)).profile.bpm, 200)
    assert.equal(blendReferences(refs, automatic, false).bpm, 191)
  }
})

test('Translating a passage at grace and rest boundaries leaves recurrence unchanged', () => {
  for (const ticks of [12, 16]) {
    function score(start: number, grace: boolean) {
      const cell = Array.from({ length: grace ? 6 : 3 }, (_, i) => {
        const at = start + i * (grace ? 12 : 32)
        const note = (delta: number, pitch: number, length = 0.5) => ({
          at: at + delta,
          bar: Math.floor((at + delta) / ticks),
          pitch,
          length,
        })
        const root = 58 + (i % 3)
        return grace
          ? [note(0, root), ...(i % 2 ? [note(2 - 0.38, 65 + i, 0.1)] : []), note(2, root + 5)]
          : [note(0, root), note(8.125, root + 5), note(16.25, root + 10)]
      })
      return phraseRepetition(cell.flat(), ticks)
    }
    for (const grace of [true, false]) {
      const expected = score(0, grace)
      assert(expected > 0.3)
      for (const shift of [0.1, 2, 7.1, 19.4, 95.7]) assert(Math.abs(score(shift, grace) - expected) < 1e-8)
    }
  }
})

test('Padding keeps the measured pulse and leaves the silent ends in the form and audition range', () => {
  const rate = 8000
  const core = Float32Array.from({ length: 16 * rate }, (_, i) => {
    const k = i % (rate / 2)
    return Math.exp(-k / 130) * 0.3 * (Math.sin(k * 0.1) + Math.sin(k * 1.1))
  })
  const padded = new Float32Array(40 * rate)
  padded.set(core, 8 * rate)
  const original = describeReference(planar([core], rate))
  const after = describeReference(planar([padded], rate))
  assert.equal(original.profile.bpm, 120)
  assert.equal(after.profile.bpm, original.profile.bpm)
  assert.equal(after.profile.rhythm!.meter, original.profile.rhythm!.meter)
  assert.equal(after.seconds, 40)
  assert.deepEqual(after.range, { start: 0, end: 40 })
  assert(after.cue <= 8 && after.cue + 12 >= 8)
  assert.equal(after.profile.detail!.form[0].role, 'rest')
  assert.equal(after.profile.detail!.form.at(-1)!.role, 'rest')
  assert(after.profile.detail!.form.some((f) => f.role !== 'rest'))
  assert.equal(after.levels.length, 64)
})

test('An attack after the middle of an empty bar starts its motif at a valid pitch in every direction', () => {
  const s = source('late entrance').profile
  const d = s.detail!
  delete d.phrasing
  delete d.expression
  delete d.color
  const base = { ...d.form[0], color: 'keys' as const, repeat: -1 }
  for (const bars of [8, 16, 32] as const) {
    d.sections = [
      { ...base, start: 0, role: 'rest', energy: 0 },
      { ...base, start: 1.75 / bars, role: 'build', energy: 0.7 },
      { ...base, start: 3 / bars, role: 'rest', energy: 0 },
    ]
    for (const direction of ['balanced', 'sparse', 'driving'] as const) {
      const sketch = referenceSketch(s, 296, direction, bars)
      const p = applyEdits(demoProject(), sketch.edits)
      const lead = p.production!.timeline!.lanes.find((l) => l.musicalRole === 'melody')!
      const notes = sourceNotes(p, lead, lead.clips[0])
      assert(notes.length && notes.every((n) => Number.isFinite(n.pitch)))
      assert(notes[0].step >= 16 && notes[0].step < 32)
    }
  }
})

test('A soft hammer and sustained backing do not imply a clarinet solo', () => {
  const p = source('soft').profile
  const d = p.detail!
  Object.assign(d.palette, { synth: 0.4, keys: 0.7 })
  Object.assign(d.tone!, { body: 0.62 })
  Object.assign(d.expression!, { vibrato: 0.1, rake: 0.86 })
  Object.assign(d.color!, { brilliance: 0.12, hollow: 0.02 })
  Object.assign(d.phrasing!, { short: 0.16 })
  for (const part of d.backing!) Object.assign(part, { hammer: 0.6, bow: 0.08, reed: 0.3 })
  const voices = chooseVoices(p, d, 'balanced', p.rhythm!)
  assert.deepEqual([voices.lead, voices.pad], ['feltkeys', 'pad'])
  Object.assign(d.tone!, { width: 0, body: 0.46 })
  Object.assign(d.expression!, { vibrato: 0.32 })
  Object.assign(d.phrasing!, { short: 0.44 })
  assert.equal(chooseVoices(p, d, 'balanced', p.rhythm!).lead, 'feltkeys')
  for (const part of d.backing!) Object.assign(part, { hammer: 0.05, reed: 0.68 })
  Object.assign(d.color!, { hollow: 0.45 })
  d.palette.winds = 0.4
  assert.equal(voiceFamily(d), 'reed')
  d.palette.winds = 0.19
  assert.equal(chooseVoices(p, d, 'balanced', p.rhythm!).lead, 'clarinet')
})

test('Repeated bow attacks over a pulsed bass distinguish a high solo from synthesis', () => {
  const p = band()[0].profile
  const d = p.detail!
  Object.assign(d.palette, { strings: 0.59, sustain: 0.38, synth: 0.48 })
  Object.assign(d.phrasing!, { center: 0.67 })
  Object.assign(d.color!, { brilliance: 0.7 })
  const play = () => chooseVoices(p, d, 'balanced', p.rhythm!)
  for (const part of d.backing!) Object.assign(part, { bow: 0.18, reed: 0.3 })
  d.backing![0].bow = 0.8
  assert.equal(play().lead, 'lead')
  for (const part of d.backing!.slice(1, 6)) part.bow = 0.7
  assert.deepEqual([play().lead, play().pad], ['violin', 'strings'])
  d.palette.strings = 0.46
  d.tone!.width = 0
  assert.deepEqual([play().lead, play().pad], ['violin', 'strings'])
})

test('Attacks under a sustained lead can belong to a separate decaying chord bed', () => {
  const p = source('ensemble').profile
  const d = p.detail!
  const play = () => chooseVoices(p, d, 'balanced', p.rhythm!)
  d.backing!.forEach((part, i) =>
    Object.assign(part, { bow: 0.64, hammer: i % 2 ? 0.3 : 0.04, sustain: 0.44 }),
  )
  assert.deepEqual([play().lead, play().pad], ['strings', 'piano'])
  for (const part of d.backing!) part.sustain = 0.65
  assert.deepEqual([play().lead, play().pad], ['strings', 'strings'])
})

test('Explicit silence leaves unpinned handoffs intact and borrowed phrasing leaves the soloist intact', () => {
  const [s, k, c] = band()
  const d = c.profile.detail!
  d.backing!.forEach((v, i) => Object.assign(v, { bow: i < 2 ? 0.14 : 0.65, reed: i < 2 ? 0.61 : 0.16 }))
  k.weight = 0
  k.weights = { tone: 0, bass: 0, drums: 0 }
  assert.deepEqual(blendReferences([c, k]), blendReferences([c]))
  c.weight = 100
  const handoffs = blendReferences([c, k])
  c.weights = { tone: 100 }
  assert.deepEqual(blendReferences([c, k]), handoffs)
  assert.equal(sectionalVoice(blendReferences([c, k]).detail!, 0), 'winds')
  const borrowed = blendReferences([c, k], { ...automatic, phrasing: k.id })
  assert.deepEqual(borrowed.detail!.expression, k.profile.detail!.expression)
  assert.equal(chooseVoices(borrowed, borrowed.detail!, 'balanced', borrowed.rhythm!).lead, 'strings')
  assert.equal(sectionalVoice(borrowed.detail!, 0), 'winds')
  const before = blendReferences([s])
  const after = blendReferences([s, k], { ...automatic, mix: k.id })
  assert.deepEqual(after.detail!.tone, before.detail!.tone)
  assert.equal(voiceFamily(after.detail!), voiceFamily(before.detail!))
})

test('A zero on an unused source does not detach child roles from their pinned parent', () => {
  const [a, b, z] = band()
  a.weight = 80
  b.weight = 20
  z.weight = 0
  const refs = [a, b, z]
  const pins = { ...automatic, tone: b.id, groove: b.id, mood: b.id }
  const expected = blendReferences(refs, pins)
  for (const role of ['drums', 'bass', 'mix', 'phrasing', 'harmony', 'structure'] as const) {
    z.weights = { [role]: 0 }
    assert.equal(hasRoleWeights(refs, pins, role), false)
    assert.deepEqual(roleShares(refs, pins, role), [0, 1, 0])
    assert.deepEqual(blendReferences(refs, pins), expected)
  }
  z.weights = { drums: 0 }
  assert.deepEqual(roleShares(refs, { ...pins, groove: z.id }, 'drums'), [0.8, 0.2, 0])
  z.weights.groove = 100
  assert.deepEqual(roleShares(refs, automatic, 'drums'), [0.8, 0.2, 0])
})

test('Reordering fields on reimport cannot split the weight of the same source', () => {
  const [a, b] = band()
  a.weight = 65
  b.weight = 80
  const half = { ...b, weight: 40 }
  const copy = structuredClone({ ...half, id: 'reopened' })
  const color = copy.profile.detail!.color!
  copy.profile.detail!.color = {
    lowPulse: color.lowPulse,
    hollow: color.hollow,
    decay: color.decay,
    brilliance: color.brilliance,
  }
  assert.deepEqual(blendReferences([a, b]), blendReferences([half, a, copy]))
  for (const scale of [1, 0.01, 0.001]) {
    Object.assign(a.profile, { bpm: 180, confidence: 0.75 })
    Object.assign(b.profile, { bpm: 90, confidence: 0.75 })
    a.weight = 65 * scale
    b.weight = 80 * scale
    assert.equal(blendReferences([a, b]).bpm, 90)
  }
})

test('Continuous ostinatos score identically at every pickup in simple and compound bars', () => {
  for (const ticks of [12, 16]) {
    for (let length = 2; length <= 12; length++) {
      for (const period of [ticks / 2, ticks]) {
        const run = (offset: number, varied: boolean) =>
          Array.from({ length: 8 }, (_, j) =>
            Array.from({ length }, (_, i) => {
              const at = offset + j * period + (i * (period - 2)) / length
              const pitch = varied ? 56 + ((i * 7 + j * j + i * j * 3) % 15) : 60 + ((i * 5) % 8) + (j % 4)
              return { bar: Math.floor(at / ticks), at, pitch, length: 0.5 }
            }),
          ).flat()
        const repeat = phraseRepetition(run(0, false), ticks)
        const varied = phraseRepetition(run(0, true), ticks)
        assert(repeat >= 0.45 && repeat > varied)
        for (let shift = 0; shift < ticks; shift++) {
          for (const change of [false, true]) {
            const score = phraseRepetition(run(shift + 0.125, change), ticks)
            assert(Math.abs(score - (change ? varied : repeat)) < 1e-8)
          }
        }
      }
    }
  }
})

test('The phase of an isolated intro cannot change a later dense loop score', () => {
  for (const ticks of [12, 16]) {
    const score = (shift: number) =>
      phraseRepetition(
        [
          { at: 0, bar: 0, length: 1, pitch: 53 },
          ...Array.from({ length: 16 }, (_, i) => {
            const at = 2 * ticks + shift + (Math.floor(i / 2) * ticks) / 2 + 3 * (i % 2)
            return {
              at,
              bar: Math.floor(at / ticks),
              pitch: 60 + 5 * (i % 2) + (Math.floor(i / 2) % 4),
              length: 1,
            }
          }),
        ],
        ticks,
      )
    const base = score(0)
    assert(base > 0.4)
    for (let shift = 1; shift < ticks; shift++) assert.equal(score(shift), base)
  }
})

test('Sub-step downbeat jitter and gradual drift preserve recurrence without moving played notes', () => {
  for (const ticks of [12, 16])
    for (const size of [2, 4, 8, 12]) {
      const rate = (drift: number, jitter: number) => {
        const notes = Array.from({ length: 8 }, (_, j) =>
          Array.from({ length: size }, (_, i) => {
            const at = 2 * ticks + j * (ticks + drift) + (i * (ticks - 1)) / size + (j % 2 ? jitter : -jitter)
            return { at, pitch: 60 + ((i * 5) % 8) + (j % 4), bar: Math.floor(at / ticks), length: 0.5 }
          }),
        ).flat()
        const before = notes.map((n) => n.at)
        const score = phraseRepetition(notes, ticks)
        assert.deepEqual(
          notes.map((n) => n.at),
          before,
        )
        return score
      }
      const fixed = rate(0, 0)
      assert(fixed > 0.6)
      for (const delta of [-0.05, -0.001, 0.001, 0.05]) {
        assert(Math.abs(rate(0, delta) - fixed) < 0.01)
        assert(Math.abs(rate(delta, 0) - fixed) < 0.01)
      }
    }
})
test('A fractional pickup and alternating grace notes cannot disguise a repeated two-note turn', () => {
  for (const ticks of [12, 16]) {
    const score = (start: number, grace: boolean, count = 6) =>
      phraseRepetition(
        Array.from({ length: count }, (_, j) => {
          const at = start + j * ticks
          const pitch = 58 + (j % 3)
          const last = at + (ticks - 1.5) / 2
          return [
            { at, bar: j, pitch, length: 0.5 },
            ...(grace && j % 2 ? [{ at: last - 0.125, bar: j, pitch: 65 + j, length: 0.1 }] : []),
            { at: last, bar: j, pitch: pitch + 5, length: 0.5 },
          ]
        }).flat(),
        ticks,
      )
    const base = score(0, false)
    assert(base > 0.6)
    assert(Math.abs(base - score(7.1, false)) < 1e-6)
    assert(Math.abs(base - score(7.1, true)) < 1e-6)
    assert.equal(score(0, true, 2), 0)
  }
})

test('Two and three note turns separated by rests survive all bar offsets', () => {
  for (const n of [2, 3]) {
    const score = (shift: number, loops: number) =>
      phraseRepetition(
        Array.from({ length: loops }, (_, s) =>
          Array.from({ length: n }, (_, i) => {
            const at = shift + s * 48 + i * 5
            return { at, bar: Math.floor(at / 16), pitch: 64 + s + 3 * i, length: 1 }
          }),
        ).flat(),
      )
    for (let shift = 0; shift < 16; shift++) {
      assert.equal(score(shift, 2), 0)
      assert(score(shift, 8) > 0.7)
      assert.equal(score(shift, 8), score(0, 8))
    }
  }
})

test('A sustained high wind entry stays above hammer accompaniment, even after an instrumental intro', () => {
  const [s] = band()
  const p = s.profile
  const d = p.detail!
  Object.assign(d.palette, { synth: 0.5, strings: 0.58 })
  Object.assign(d.expression!, { vibrato: 0.2, separation: 0.3 })
  d.color!.brilliance = 0.5
  for (const part of d.backing!)
    Object.assign(part, { hammer: 0.7, reed: 0.3, bow: 0.12, reply: 0.43, layers: 0.67, sustain: 0.54 })
  d.lines = d.backing!.map(() => ({ ...d.phrasing!, center: 0.4 }))
  const play = () => chooseVoices(p, d, 'balanced', p.rhythm!)
  d.lines[2].center = 0.65
  assert.equal(play().lead, 'feltkeys')
  for (const line of d.lines.slice(3, 7)) line.center = 0.65
  assert.equal(voiceFamily(d), 'reed')
  assert.deepEqual([play().lead, play().pad], ['winds', 'feltkeys'])
  assert(
    melodyParts(referenceSketch(p, 296, 'balanced', 16)).some((v) => v.source === 'winds' && v.notes > 0),
  )
  Object.assign(d.palette, { keys: 0.66, sustain: 0.44 })
  d.expression!.vibrato = 0.93
  assert.deepEqual([play().lead, play().pad], ['winds', 'feltkeys'])
  Object.assign(d.palette, { keys: 0.82, sustain: 0.6 })
  d.expression!.vibrato = 0.2
  for (const line of d.lines) line.short = 0.8
  assert.equal(play().lead, 'feltkeys')
  for (const line of d.lines) line.short = 0.3
  for (const part of d.backing!) part.bow = 0.55
  assert.equal(play().lead, 'feltkeys')
})

test('A bass-heavy ensemble keeps independent lead, backing and reply evidence', () => {
  const [s] = band(),
    p = s.profile,
    d = p.detail!
  for (const b of d.backing!) Object.assign(b, { reply: 0.52, hammer: 0.42, sustain: 0.6, layers: 0.58 })
  d.color!.brilliance = 0.34
  const v = () => chooseVoices(p, d, 'balanced', p.rhythm!)
  assert.deepEqual([v().lead, v().pad, v().answer, v().bass], ['strings', 'feltkeys', 'harp', 'bass'])
  Object.assign(d.expression!, { vibrato: 0, separation: 0.28 })
  d.color!.brilliance = 0.65
  for (const b of d.backing!) Object.assign(b, { layers: 0.76, kit: 0.73, hammer: 0.72 })
  assert.deepEqual([v().lead, v().pad, v().answer, v().bass], ['lead', 'guzheng', 'trumpet', 'bass'])
  for (const b of d.backing!) b.sustain = 0.25
  assert.deepEqual([v().lead, v().pad], ['lead', 'pad'])
})
test('A unique tone source makes the same choices as a pin despite competing phrasing', () => {
  for (const a of band())
    for (const b of band()) {
      if (a.id === b.id) continue
      a.weight = 100
      b.weight = 5
      a.weights = { tone: 0 }
      b.weights = { tone: 100 }
      const roles = (p: typeof base) => chooseVoices(p, p.detail!, 'balanced', p.rhythm!)
      assert.deepEqual(
        roles(blendReferences([a, b])),
        roles(blendReferences([a, b], { ...automatic, tone: b.id })),
      )
    }
})
test('A close octave contest holds pulse, meter and duration through five-point moves', () => {
  const [a, b] = band()
  a.profile.bpm = 90
  b.profile.bpm = 180
  Object.assign(a.profile.rhythm!, { meter: '3/4', certainty: 0.55 })
  Object.assign(b.profile.rhythm!, { meter: '4/4', certainty: 0.52 })
  for (const w of [45, 50, 55]) {
    a.weight = w
    b.weight = 100 - w
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      const p = blendReferences(order)
      assert.equal(p.bpm, 90)
      assert.equal(p.rhythm!.alternative, 180)
      assert.equal(p.rhythm!.meter, '3/4')
      const project = applyEdits(demoProject(), referenceSketch(p, 296, 'balanced', 16).edits)
      const windows = previewWindows(project)
      assert.equal(windows.at(-1)!.start + windows.at(-1)!.frames, 32 * 48000)
      assert.equal(blendReferences(order, { ...automatic, groove: b.id }).bpm, 180)
    }
  }
})
test('Motifs retain recurrence after edits, ornaments and empty bars without punishing a first reprise', () => {
  for (let n = 5; n <= 12; n++) {
    function cell(mode: string, times = 8) {
      return phraseRepetition(
        Array.from({ length: times }, (_, s) => {
          const bar = mode === 'space' ? s * 3 : s
          const notes = Array.from({ length: n }, (_, i) => ({
            bar,
            at: bar * 16 + i,
            pitch:
              60 +
              ((i * 5) % 8) +
              s +
              (mode === 'edit' && i === 2 ? s : mode === 'random' ? (i * s * 7 + s * 13) % 11 : 0),
            length: 0.71,
          }))
          if (mode === 'grace' && s % 2)
            notes.splice(2, 0, { bar, at: bar * 16 + 1.8, pitch: 76 - s, length: 0.15 })
          return notes
        }).flat(),
      )
    }
    assert(cell('edit') > 0.55)
    assert(cell('grace') > 0.55)
    assert(cell('random') < 0.35)
    assert(Math.abs(cell('space') - cell('shift')) < 0.11)
    assert(cell('shift', 2) < 0.2)
  }
})
test('Only a timed reference votes on a meter unless the user chooses one', () => {
  const [a, b] = band()
  a.weight = 40
  b.weight = 60
  Object.assign(a.profile.rhythm!, { meter: '3/4', certainty: 0.74 })
  Object.assign(b.profile.rhythm!, { meter: '4/4', certainty: 0 })
  assert.equal(blendReferences([a, b]).rhythm!.meter, '3/4')
  b.profile.rhythm!.manualMeter = true
  assert.equal(blendReferences([a, b]).rhythm!.meter, '4/4')
})
test('Tempo aliases are compared after alignment and remain distinct in literal mode', () => {
  const [a, b] = band()
  a.weight = 51
  b.weight = 49
  Object.assign(a.profile, { bpm: 96, confidence: 0.58 })
  Object.assign(b.profile, { bpm: 192, confidence: 0.55 })
  const aligned = blendReferences([a, b])
  assert.equal(aligned.bpm, 96)
  assert(Math.abs(aligned.confidence - 0.5653) < 0.001)
  assert.equal(aligned.rhythm!.alternative, 192)
  assert(blendReferences([a, b], undefined, false).confidence < 0.5)
  const sk = referenceSketch(b.profile, 296, 'balanced', 16)
  assert.equal(applyEdits(demoProject(), sk.edits).bpm, 192)
})
test('Near-tie piano evidence and blended roles survive a small change of vibrato or weight', () => {
  const [a, b] = band()
  const lead = (v: number) => {
    a.weight = 100 - v
    b.weight = v
    return blendReferences([a, b]).detail!.identity!
  }
  const first = lead(31),
    second = lead(32)
  assert.equal(first.parts.lead, 'lead')
  assert.equal(second.parts.lead, first.parts.lead)
  assert(second.support! > first.support!)
  for (const v of [0.42, 0.551]) {
    b.profile.detail!.expression!.vibrato = v
    assert.equal(voiceFamily(b.profile.detail!), 'keys')
    assert.deepEqual(leadOptions(b.profile, 'piano'), ['piano', 'strings'])
  }
})
test('Sustained reed and string passages can hand off the lead. Explicit pins take precedence', () => {
  const [, b, c] = band()
  const d = c.profile.detail!
  d.backing!.forEach((v, i) => Object.assign(v, { bow: i < 2 ? 0.14 : 0.65, reed: i < 2 ? 0.61 : 0.16 }))
  assert.equal(sectionalVoice(d, 0), 'winds')
  assert.equal(sectionalVoice(d, 3), 'strings')
  const pin = blendReferences([b, c], { tone: b.id, groove: '', mood: '' })
  assert.equal(sectionalVoice(pin.detail!, 3), undefined)
})
test('Separated two-note turns permit a first reprise but flag a third transposed copy', () => {
  const cells = [12, 20, 28].flatMap((bar, i) =>
    [0, 3].map((n) => ({ bar, at: bar * 16 + n, pitch: 60 + i + n })),
  )
  assert.equal(phraseRepetition(cells.slice(0, 4)), 0)
  assert(phraseRepetition(cells) > 0)
  cells[5].pitch += 2
  assert.equal(phraseRepetition(cells), 0)
})
test('Concurrent listening windows share only in-flight decodes in the same audition', async () => {
  const controller = new AbortController()
  const first = sampleSession(controller.signal)
  const second = sampleSession()
  let attempts = 0
  const decode = sharedDecode(async (key: string) => {
    attempts++
    if (key === 'missing') throw Error('unavailable')
    return { key }
  })
  const [a, b, c] = await Promise.all([
    decode('piano', first),
    decode('piano', first),
    decode('piano', second),
  ])
  assert.equal(attempts, 2)
  assert.equal(a, b)
  assert.notEqual(a, c)
  await assert.rejects(decode('missing', first))
  await assert.rejects(decode('missing', first))
  assert.equal(attempts, 4)
  controller.abort()
  assert.throws(() => decode('piano', first))
  assert.deepEqual(await decode('piano', second), { key: 'piano' })
})
test('Preview intervals stay on the conductor across meter, tempo and preroll', () => {
  const [a] = band()
  for (const meter of ['4/4', '3/4', '6/8'] as const) {
    Object.assign(a.profile.rhythm!, { meter, manualMeter: true })
    const sk = referenceSketch(a.profile, 296, 'balanced', 32)
    const song = applyEdits(demoProject(), sk.edits)
    const parts = previewWindows(song)
    assert.equal(parts[0].start, 0)
    assert.equal(parts[0].warm, 0)
    assert.equal(parts[0].frames, 48000 * (meter === '6/8' ? 2 : meter === '3/4' ? 3 : 4))
    parts.forEach((x, i) => {
      if (!i) return
      assert.equal(parts[i - 1].start + parts[i - 1].frames - x.start, Math.round(seam * 48000))
      assert(x.warm > 0 && x.start >= x.warm)
    })
  }
})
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
test('Saved multi-source roles reopen note for note, including every player and one bounded master trim', () => {
  const style = blendReferences(band())
  const s = referenceSketch(style, 8121, 'balanced', 32)
  const restored = restoreTake(openStyle(styleFile(style, 32, s.seed)), 'balanced')
  const map = (take: typeof s) => {
    const song = validateProject(applyEdits(demoProject(), take.edits))
    const voices = song.production!.timeline!.lanes.filter((l) => l.musicalRole === 'melody')
    assert.deepEqual(voices.map((l) => l.source).sort(), ['lead', 'piano', 'strings'])
    const trim = song.production!.master.filter((f) => f.kind === 'trim')
    assert.equal(trim.length, 1)
    assert(trim[0].gain! > 0 && trim[0].gain! <= 11)
    const notes = voices
      .flatMap((l) =>
        l.clips.flatMap((c) => sourceNotes(song, l, c).map((n) => [c.at + n.step, n.pitch, l.source])),
      )
      .sort((a, b) => Number(a[0]) - Number(b[0]))
    for (const role of ['strings', 'piano', 'lead']) assert(notes.some((n) => n[2] === role))
    assert(new Set(melodyParts(take).flatMap((x) => x.entries)).size >= 4)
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
test('A guest preserves local winds, gradual keyboard shares, and explicit pins', () => {
  const [a, b, c] = band()
  c.profile.detail!.backing!.forEach((v, i) =>
    Object.assign(v, { bow: i < 2 ? 0.14 : 0.65, reed: i < 2 ? 0.61 : 0.16 }),
  )
  const take = (refs: Reference[], pin = '') =>
    referenceSketch(blendReferences(refs, { tone: pin, groove: '', mood: '' }), 296, 'balanced', 32)
  for (const w of [0, 1, 5, 10]) {
    c.weight = 100 - w
    b.weight = w
    const parts = melodyParts(take([b, c]))
    assert(parts.some((v) => v.source === 'winds' && v.notes > 0))
    if (w < 3) assert(!parts.some((v) => v.source === 'piano'))
    assert.deepEqual(
      melodyParts(take([b, c], c.id)).map((v) => v.source),
      ['strings'],
    )
  }
  a.weight = 1
  b.weight = 99
  assert(leadOptions(blendReferences([a, b]), 'piano').includes('strings'))
  assert.deepEqual(leadOptions(blendReferences([a, b], { tone: b.id, mood: '', groove: '' }), 'piano'), [
    'piano',
  ])
  let last = 0
  for (const weight of [41, 49, 50, 51, 55, 56, 57, 58, 59, 60, 61]) {
    a.weight = weight
    b.weight = 100 - weight
    const t = take([a, b])
    const song = validateProject(applyEdits(demoProject(), t.edits))
    const parts = melodyParts(t)
    assert.equal(parts.length, 2)
    const lead = parts.find((p) => p.source === 'lead')!
    const share = lead.notes / parts.reduce((n, v) => n + v.notes, 0)
    assert(Math.abs(share - weight / 100) < 0.19)
    if (last) assert(Math.abs(share - last) < 0.19)
    last = share
    const lane = song.production!.timeline!.lanes.find((l) => l.source === 'lead')!
    for (const clip of lane.clips) assert.deepEqual(playedPattern(lane, clip)?.lead, clip.notes)
    assert.deepEqual(
      melodyParts(restoreTake(openStyle(styleFile(blendReferences([a, b]), 32, t.seed)), 'balanced')),
      parts,
    )
    const fast = previewScore(song)
    assert.deepEqual(
      fast.production!.timeline!.lanes.map((l) => l.clips),
      song.production!.timeline!.lanes.map((l) => l.clips),
    )
    assert(!fast.production!.timeline!.lanes.some((l) => l.source === 'piano'))
    assert(song.production!.timeline!.lanes.some((l) => l.source === 'piano'))
  }
})
test('Onset drift retains cell recurrence, and unrelated pitches reduce theme fit', () => {
  const shape = [0, 4, 8, 12].flatMap((bar, j) =>
    [0, 2, 1].map((d, i) => ({ bar, at: bar * 16 + i * 4 + (i === 1 ? j * 0.38 : 0), pitch: 62 + j + d })),
  )
  assert.equal(phraseRepetition(shape.slice(0, 6)), 0)
  assert(phraseRepetition(shape) > 0.3)
  const style = blendReferences(band())
  const original = referenceSketch(style, 296, 'balanced', 32)
  const change = (pitch: boolean) => {
    const t = structuredClone(original)
    let k = 0
    for (const l of t.edits
      .find((e) => e.op === 'production')!
      .value!.timeline!.lanes.filter((l) => l.musicalRole === 'melody'))
      for (const c of l.clips)
        for (const n of c.notes) {
          k++
          if (pitch) n.pitch = 55 + ((13 * k) % 25)
          else n.step += 0.03 * (k % 3)
        }
    return writing(t, style)
  }
  const a = writing(original, style),
    b = change(false),
    c = change(true)
  assert(Math.abs(a.reprise - b.reprise) < 0.06)
  assert.equal(a.structure, c.structure)
  assert(a.reprise + 0.05 < c.reprise)
})
test('A transient error retries a single slice, a missing zone permits fallback and cancellation stops early', async (t) => {
  let calls = 0
  const url = '/takes/local/piano-2.ogg'
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async (s: string) => {
    assert.equal(s, url)
    ++calls
    if (calls === 4) controller.abort()
    return new Response(new Uint8Array([1, 2, 3]), { status: [503, 200, 404, 503][calls - 1] })
  })
  assert.equal((await requestSample(url, sampleSession())).byteLength, 3)
  assert.equal(calls, 2)
  await assert.rejects(requestSample(url, sampleSession()), MissingTake)
  await assert.rejects(requestSample(url, sampleSession(controller.signal)), { name: 'AbortError' })
  assert.equal(calls, 4)
})
test('A stalled disk cache cannot block a live sample transfer', { timeout: 4000 }, async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  let opens = 0
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      open: () => {
        opens++
        return new Promise(() => {})
      },
    },
  })
  try {
    const s = sampleSession()
    t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([2, 4])))
    const packets = await Promise.all(['one', 'two'].map((key) => requestSample('/takes/test/' + key, s)))
    assert.equal(opens, 1)
    assert.equal(s.progress.networkBytes, 4)
    assert(packets.every((b) => b.byteLength === 2))
  } finally {
    if (old) Object.defineProperty(globalThis, 'caches', old)
    else Reflect.deleteProperty(globalThis, 'caches')
  }
})
test('Hosted slices keep streaming past 12s but a stalled reader still retries once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const attempts: AbortSignal[] = []
  let feed: ReadableStreamDefaultController<Uint8Array>
  t.mock.method(globalThis, 'fetch', async (_: string, { signal }: RequestInit) => {
    attempts.push(signal!)
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          feed = controller
          signal!.addEventListener('abort', () => controller.error(signal!.reason), { once: true })
        },
      }),
    )
  })
  const url = '/takes/slow/feltkeys-16.ogg'
  const loading = requestSample(url, sampleSession())
  await flush()
  for (const n of [1, 2, 3]) {
    t.mock.timers.tick(8000)
    await flush()
    assert.equal(attempts[0].aborted, false)
    feed!.enqueue(Uint8Array.of(n))
    await flush()
  }
  feed!.close()
  assert.deepEqual([...new Uint8Array(await loading)], [1, 2, 3])
  assert.equal(attempts.length, 1)
  const failed = assert.rejects(requestSample(url, sampleSession()), /Sample timed out/)
  await flush()
  t.mock.timers.tick(12001)
  await flush()
  assert.equal(attempts[1].aborted, true)
  t.mock.timers.tick(121)
  await flush()
  assert.equal(attempts.length, 3)
  t.mock.timers.tick(24001)
  await failed
  assert.equal(attempts[2].aborted, true)
  assert.equal(attempts.length, 3)
})

test('Explicit zeroes, manual pins and inherited role weights resolve identically in the editor and composer', () => {
  for (const role of [
    'groove',
    'tone',
    'mood',
    'bass',
    'drums',
    'harmony',
    'phrasing',
    'structure',
    'mix',
  ] as const) {
    const [a, b] = band()
    a.weight = 50
    b.weight = 0
    a.weights = { [role]: 0 }
    assert.equal(unassigned([a, b]), role)
    assert.throws(() => referenceBlend([a, b]), /weights/)
    const pin = { groove: '', tone: '', mood: '', [role]: b.id }
    assert.equal(unassigned([a, b], pin), undefined)
    assert.equal(referenceBlend([a, b], pin).leads[role], b.id)
  }
  const [a, b] = band()
  a.weight = b.weight = 0
  a.weights = { groove: 100, tone: 100, mood: 100 }
  assert.equal(unassigned([a, b]), undefined)
  assert.deepEqual(Object.values(referenceBlend([a, b]).leads), Array(9).fill(a.id))
})
test('A saved minor source cannot lock the meter. Following and pinning the same groove agree on drums', () => {
  const [a, b] = band()
  a.weight = 100
  b.weight = 5
  Object.assign(a.profile.rhythm!, { meter: '4/4', certainty: 0.87 })
  Object.assign(b.profile.rhythm!, { meter: '3/4', manualMeter: true, certainty: 0.95 })
  assert.equal(blendReferences([a, b]).rhythm!.meter, '4/4')
  const pin = { groove: a.id, tone: b.id, mood: b.id }
  const tone = (drums: string) => blendReferences([a, b], { ...pin, drums }).detail!.identity!.parts.drums
  assert.equal(tone(''), tone(a.id))
  assert.equal(blendReferences([a, b], { ...pin, groove: b.id }).rhythm!.meter, '3/4')
})
test('Five to twelve note cells retain their recurrence at a rounding boundary with 7.5 ms drift', () => {
  for (let n = 5; n <= 12; n++) {
    const score = (j: number) =>
      phraseRepetition(
        Array.from({ length: 8 }, (_, bar) =>
          Array.from({ length: n }, (_, i) => ({
            bar,
            at: bar * 24 + 0.4 + i * 1.75 + ((i % 2 ? 1 : -1) * (bar - 3.5) * j) / 3.5,
            length: 1,
            pitch: 61 + ((i * 5) % 8),
          })),
        ).flat(),
      )
    assert(score(0) > 0.6)
    assert(Math.abs(score(0) - score(0.06)) < 0.1)
  }
})
test('Wind, brass and string quick previews retain their own voices and leave the take unchanged', () => {
  const project = applyEdits(
    demoProject(),
    referenceSketch(blendReferences(band()), 296, 'balanced', 16).edits,
  )
  const tl = project.production!.timeline!
  tl.lanes = (['strings', 'violin', 'cello', 'winds', 'clarinet', 'trumpet', 'harp'] as const).map(
    (source, i) => ({ ...tl.lanes[0], id: String(i), source }),
  )
  const fast = previewScore(project).production!.timeline!
  assert.deepEqual(
    fast.lanes.map((l) => l.source),
    tl.lanes.map((l) => l.source),
  )
  assert(fast.lanes.every((l) => 'previewModel' in l && l.previewModel))
  assert(!tl.lanes.some((l) => 'previewModel' in l))
})

test('Meter belongs to the tempo family even with a saved manual meter and a third fader', () => {
  const [fast, slow, third] = band()
  for (const [item, bpm, meter] of [
    [fast, 180, '4/4'],
    [slow, 90, '3/4'],
    [third, 120, '4/4'],
  ] as const) {
    item.profile.bpm = bpm
    item.profile.confidence = 0.75
    Object.assign(item.profile.rhythm!, { meter, certainty: 0.9, manualMeter: item === fast })
  }
  let previous = 180
  for (let w = 0; w <= 100; w += 5) {
    slow.weight = w
    const pair = referenceBlend([fast, slow])
    assert(pair.profile.bpm! <= previous && previous - pair.profile.bpm! <= 14)
    previous = pair.profile.bpm!
    if (w <= 5)
      assert.deepEqual([previous, pair.profile.rhythm!.meter, pair.meterSource], [180, '4/4', fast.id])
    if (w >= 40)
      assert.deepEqual(
        [previous, pair.profile.rhythm!.meter, pair.leads.groove, pair.meterSource],
        [90, '3/4', slow.id, slow.id],
      )
    slow.weight = 50
    third.weight = w
    for (const refs of [
      [third, slow, fast],
      [fast, third, slow],
    ]) {
      const mix = referenceBlend(refs)
      assert.equal(mix.profile.bpm, Math.round((9000 + 120 * w) / (100 + w)))
      assert.equal(mix.profile.rhythm!.meter, '3/4')
      assert.equal(mix.meterSource, slow.id)
    }
  }
  const manual = referenceBlend([slow, fast], { ...automatic, groove: fast.id })
  assert.equal(manual.profile.rhythm!.meter, '4/4')
  assert.equal(manual.profile.bpm, 180)
  assert.equal(referenceBlend([fast, slow], automatic, false).profile.bpm, 135)
})
test('Common synth leads retain layered support. Unclassified voices keep their positive share', () => {
  const [s, k] = band(),
    d = s.profile.detail!
  Object.assign(d.expression!, { vibrato: 0, separation: 0.28 })
  d.color!.brilliance = 0.65
  for (const b of d.backing!)
    Object.assign(b, { layers: 0.76, kit: 0.73, hammer: 0.72, sustain: 0.6, reply: 0.52 })
  const other = structuredClone(s)
  other.id = 'chip'
  other.profile.detail!.color!.hollow = 0.62
  other.profile.detail!.color!.brilliance = 0.4
  other.profile.detail!.tone!.sub = 0.02
  const duet = blendReferences([s, other])
  const parts = duet.detail!.identity!.parts
  assert.deepEqual(
    [parts.lead, parts.pad, parts.answer, parts.texture],
    ['lead', 'guzheng', 'trumpet', 'feltkeys'],
  )
  const dry = source('Dry')
  delete dry.profile.detail!.color
  dry.weight = 100
  k.weight = s.weight = 5
  const v = chooseVoices(dry.profile, dry.profile.detail!, 'balanced', dry.profile.rhythm!)
  const mixed = blendReferences([dry, s, k])
  assert(mixed.detail!.identity!.players!.some((x) => x.voice === v.lead && x.share >= 100 / 110))
  assert.equal(openStyle(styleFile(mixed, 16, 296)).profile.detail!.identity!.parts.lead, v.lead)
})
test('Short cells survive all 16 bar offsets, substitutions with ornaments and a final note', () => {
  for (let n = 4; n <= 12; n++) {
    const run = (shift: number, loops: number) =>
      phraseRepetition(
        Array.from({ length: loops }, (_, s) => {
          const line = Array.from({ length: n }, (_, i) => {
            const at = s * 48 + shift + (14 * i) / n
            return {
              bar: Math.floor(at / 16),
              at,
              pitch: 56 + ((i * 5) % 8) + s + (i === Math.floor(n / 2) ? s : 0),
              length: 0.5,
            }
          })
          if (s % 2) line.splice(1, 0, { ...line[1], at: line[1].at - 0.17, pitch: 68 - s, length: 0.1 })
          return line
        }).flat(),
      )
    const scores = Array.from({ length: 16 }, (_, shift) => run(shift, 8))
    assert(Math.min(...scores) > 0.53)
    assert(Math.max(...scores) - Math.min(...scores) < 0.1)
    assert(run(3, 2) < 0.2)
  }
  const ostinato = Array.from({ length: 16 }, (_, i) => ({
    pitch: 54 + [0, 3, 5, 7][i % 4],
    bar: 0,
    at: i,
    length: 0.65,
  }))
  const a = phraseRepetition(ostinato),
    b = phraseRepetition([...ostinato, { pitch: 69, bar: 1, at: 16, length: 1 }])
  assert(a >= 0.45 && Math.abs(a - b) < 0.1)
})
test('Measured local trim changes only audible onsets in one role. No new pitches or velocity layers', () => {
  const [s] = band()
  const t = referenceSketch(s.profile, 296, 'balanced', 16)
  const orig = structuredClone(t)
  const adjusted = trimPassage(t, 'bass', 2, { start: 0, seconds: 5 })!
  assert(adjusted)
  assert.deepEqual(t, orig)
  const read = (x: typeof t) => applyEdits(demoProject(), x.edits).production!.timeline!.lanes
  const low = read(adjusted).find((l) => l.from === 'bass')!
  assert(low.clips[0].notes.some((n) => n.trimDb === 2))
  assert(!low.clips.slice(1).some((c) => c.notes.some((n) => n.trimDb)))
  assert.deepEqual(
    read(t).filter((l) => l.from !== 'bass'),
    read(adjusted).filter((l) => l.from !== 'bass'),
  )
  const errors = roleErrors({
    target: s.profile,
    measured: { ...s.profile, bass: 0.5 },
    stems: { lead: null, drums: null, harmony: null, bass: -32 },
  })
  assert.equal(errors.bass, 0.2)
  assert.equal(errors.lead, null)
})

test('Splitting one performance into two equal contributions leaves its clock and lead unchanged', () => {
  const [a, b, c] = band()
  a.weight = 65
  b.weight = 80
  c.weight = 5
  Object.assign(a.profile, { bpm: 120, confidence: 0.85 })
  Object.assign(b.profile, { bpm: 90, confidence: 0.68 })
  Object.assign(b.profile.rhythm!, { meter: '3/4', certainty: 0.92 })
  Object.assign(c.profile, { bpm: 180, confidence: 0.75 })
  const half = { ...b, weight: 40 }
  const copy = structuredClone({ ...half, id: 'separate', name: 'other' })
  const read = (rs: Reference[], align = true) => {
    const p = referenceBlend(rs, automatic, align).profile
    return [p.bpm, p.rhythm!.meter, p.detail!.identity!.parts.lead]
  }
  for (const align of [true, false]) {
    assert.deepEqual(read([a, b, c], align), read([a, copy, c, half], align))
    assert.deepEqual(read([a, b], align), read([a, half, copy], align))
  }
})
test('A trace of a half-speed waltz cannot retime two unrelated straight references', () => {
  const [a, b, c] = band()
  for (const [item, bpm, weight, meter] of [
    [a, 180, 100, '4/4'],
    [b, 90, 0, '3/4'],
    [c, 120, 80, '4/4'],
  ] as const) {
    Object.assign(item.profile, { bpm, confidence: 0.75 })
    item.weight = weight
    Object.assign(item.profile.rhythm!, { meter, certainty: 0.9 })
  }
  const p = blendReferences([a, b, c])
  b.weight = 5
  const q = blendReferences([a, b, c])
  assert(Math.abs(p.bpm! - q.bpm!) <= 5)
  assert.equal(q.rhythm!.meter, p.rhythm!.meter)
  assert.equal(blendReferences([a, b, c], { ...automatic, groove: b.id }).bpm, 90)
})
test('A saved three-player blend survives a pin and a small new contribution in the played score', () => {
  const refs = band()
  const saved = { ...source('saved'), profile: openStyle(styleFile(blendReferences(refs), 16, 296)).profile }
  const guest = { ...refs[0], weight: 5 }
  const voices = (p: typeof base) =>
    melodyParts(referenceSketch(p, 296, 'balanced', 32))
      .filter((x) => x.notes > 0)
      .map((x) => x.source)
      .sort()
  const expected = voices(saved.profile)
  assert.equal(new Set(expected).size, 3)
  for (const pin of ['', saved.id]) {
    const p = blendReferences([saved, guest], { ...automatic, tone: pin })
    assert.deepEqual(voices(p), expected)
    const players = p.detail!.identity!.players!
    assert(Math.abs(players.reduce((s, x) => s + x.share, 0) - 1) < 1e-6)
  }
})
test('Short alternating phrases and a single leftover note cannot dominate recurrence', () => {
  for (const n of [4, 5, 6, 8, 10, 12])
    for (let shift = 0; shift < 16; shift++) {
      const line = [0, 32, 96, 128, 192, 224, 288, 320].flatMap((start, s) => {
        const notes = Array.from({ length: n }, (_, i) => {
          const at = start + shift + (14 * i) / n
          return {
            at,
            bar: Math.floor(at / 16),
            length: 0.5,
            pitch: 56 + ((i * 5) % 8) + s + (i === Math.floor(n / 2) ? s : 0),
          }
        })
        if (s % 2) {
          const at = notes[1].at - 0.17
          notes.splice(1, 0, { at, bar: Math.floor(at / 16), length: 0.1, pitch: 68 - s })
        }
        return notes
      })
      const score = phraseRepetition(line)
      assert(
        Math.abs(score - phraseRepetition([...line, { at: 400, bar: 25, length: 0.5, pitch: 72 }])) < 0.1,
      )
    }
  const short = Array.from({ length: 5 }, (_, i) => ({
    at: i * 2,
    bar: 0,
    length: 0.5,
    pitch: 62 + 3 * (i % 2),
  }))
  assert(phraseRepetition(short) < 0.25)
})
test('A deadline estimates cumulative congestion with observed packet sizes, excluding bytes already paid for', () => {
  const p = sampleSession().progress
  const e = (at: number, deadline: number, bytes: number) => ({
    at,
    deadline,
    bytes,
    id: 'sample',
    slot: 0,
    seconds: 1,
  })
  assert.equal(startupDebt([e(0, 0, 100000)], p), 0)
  Object.assign(p, { networkMs: 2000, networkBytes: 100000 })
  assert.equal(startupDebt([e(0, 0, 100000), e(8, 2, 150000), e(14, 12, 20000)], p), 1)
  assert.equal(startupDebt([e(0, 0, 100000), e(8, 4, 150000)], p), 0)
})

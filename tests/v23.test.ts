import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { scoreMap } from '../src/score-map.ts'
import { makeLane, makeClip, type Processor } from '../src/production.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { strategies } from '../src/develop.ts'
import { advise, ordered } from '../src/committee.ts'
import { alignment, latencyFrames } from '../src/latency.ts'
import { localPrints, printInputs, directSong } from '../src/live-song.ts'
import { makeStage } from '../src/stage-dsp.ts'
import { clockStage } from '../src/stage-clock.ts'
import { conductor } from '../src/conductor.ts'
import { phrased, allocate } from '../src/players.ts'
import { plan } from '../src/packs.ts'
import { playability } from '../src/playability.ts'
import { distance, profileDelta, soundProfile } from '../src/hearing.ts'
import { evidence } from '../src/music-critic.ts'
import { tasteModel, type Vote } from '../src/preference.ts'
import { inspectSignal, processEffect } from '../src/production-fx.ts'

function pcm(data: Float32Array, rate = 48000) {
  const right = data.slice()
  return {
    getChannelData: (ch: number) => (ch ? right : data),
    length: data.length,
    sampleRate: rate,
    duration: data.length / rate,
    numberOfChannels: 2,
  } as AudioBuffer
}
const perf = (pitch: number, step = 0, length = 2) => ({ pitch, step, length, velocity: 0.67 })

test('A partial score abstains on an opaque frozen lane. A transposed return preserves its phrase link', () => {
  const p = demoProject(),
    l = makeLane('choir')
  l.clips = [
    {
      ...makeClip(0, 128),
      notes: Array.from({ length: 32 }, (_, i) => perf(52 + (i % 4) + (i >= 16 ? 5 : 0), i * 4)),
    },
  ]
  p.production = { timeline: { lanes: [l], bars: 8 }, master: [] }
  const a = scoreMap(p)
  assert(a.music.phrases.some((f) => f.returnsTo === 1 && f.transpose === 5))
  l.frozen = 'private'
  assert.equal(scoreMap(p).music.arrangement[0].label, 'unknown')
})
test('The boundary sweep keeps borrowed passing chords, gaps and changing meter', () => {
  const p = demoProject(),
    l = makeLane('choir')
  l.clips = [
    {
      ...makeClip(0, 32),
      notes: [
        [60, 64, 67],
        [58, 62, 65],
        [60, 64, 67],
      ].flatMap((a, i) => a.map((n) => perf(n, [0, 5.5, 12][i], [5.5, 1, 12][i]))),
    },
  ]
  p.production = {
    timeline: { bars: 2, lanes: [l], changes: [{ bar: 1, beats: 3, unit: 4, bpm: 105 }] },
    master: [],
  }
  assert.deepEqual(
    scoreMap(p).music.changes.map((c) => [c.start, c.end, c.chord]),
    [
      [0, 5.5, 'C'],
      [5.5, 6.5, 'B♭'],
      [12, 16, 'C'],
      [16, 24, 'C'],
    ],
  )
})
for (const strategy of strategies)
  test(strategy + ' is reproducible, scoped, locked and pitch-gated', async () => {
    const p = demoProject()
    p.tracks.find((t) => t.id === 'lead')!.locked = strategy !== 'develop_motif'
    const options = { strategy, goal: 'natural' as const, from: 64, to: 128, allowPitch: true, seed: 7 }
    const plans = ordered(await advise(p, scoreMap(p), options))
    assert(plans.length)
    assert.deepEqual(plans, ordered(await advise(p, scoreMap(p), options)))
    for (const q of plans) {
      const edited = applyEdits(p, q.edits)
      for (const [i, t] of p.tracks.entries()) {
        if (t.locked) assert.deepEqual(edited.tracks[i], t)
        assert.deepEqual(
          edited.tracks[i].notes.filter((n) => n.step < 64),
          t.notes.filter((n) => n.step < 64),
        )
      }
    }
    if (strategy === 'reharmonize')
      assert.equal(ordered(await advise(p, scoreMap(p), { ...options, allowPitch: false })).length, 0)
    if (strategy === 'create_variations') assert.equal(plans.length, 3)
  })
test('Orchestration voices and 144 short regions go through the same lock validation', async () => {
  const p = demoProject(),
    l = makeLane('guitar')
  l.clips = Array.from({ length: 144 }, (_, i) => ({ ...makeClip(i * 4, 4), notes: [perf(66 + (i % 3))] }))
  p.production = { timeline: { bars: 36, lanes: [l] }, master: [] }
  for (const strategy of ['orchestrate', 'humanize_performance'] as const) {
    const [plan] = ordered(await advise(p, scoreMap(p), { strategy, goal: 'natural' }))
    const t = applyEdits(p, plan.edits).production!.timeline!.lanes[0]
    if (strategy === 'orchestrate') assert.notEqual(t.source, l.source)
    else assert(t.clips.every((c) => c.notes[0].velocity !== 0.67))
  }
})
test('Acoustic evidence separates real simultaneous tones from repeated single tones, gaps, silence and noise', () => {
  const rate = 48000
  for (const [notes, chord] of [
    [[60, 64, 67], 'C'],
    [[55, 59, 62], 'G'],
    [[60, 64, 67, 71], 'Cmaj7'],
    [[60], null],
    [[], null],
  ] as const) {
    const input = pcm(
      Float32Array.from(
        { length: rate * 3 },
        (_, i) =>
          notes.reduce<number>(
            (s, n) => s + 0.16 * Math.sin((i * 2 * Math.PI * 440 * 2 ** ((n - 69) / 12)) / rate),
            0,
          ) * +(i % 24000 < 19000),
      ),
    )
    const a = evidence(input, 1)
    assert.equal(a.harmonicHints[0].estimate?.name ?? null, chord)
    assert.equal(a.pulse?.bpm ?? null, notes.length ? 120 : null)
    assert.equal(a.onsets.length, notes.length ? 6 : 0)
    if (!chord) assert.equal(a.audioKey, null)
  }
  let seed = 9145
  const noise = pcm(
    Float32Array.from(
      { length: rate },
      () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648) * 0.3,
    ),
  )
  assert.equal(evidence(noise, 1).audioKey, null)
})
test('Performance planning connects the same string and resets at breath and bow boundaries', () => {
  const line = [perf(60, 0), perf(62, 2), perf(65, 4), perf(64, 12)]
  const l = makeLane('guitar')
  l.style = 'hammer'
  const hands = phrased(line, l, 0.125)
  assert(hands[1].connected)
  assert.equal(hands[0].position?.string, hands[1].position?.string)
  assert(!hands[3].connected)
  const wind = makeLane('winds')
  wind.style = 'legato'
  wind.breathSeconds = 1
  assert.deepEqual(
    phrased(line, wind, 0.125).map((h) => h.inhale),
    [true, false, false, true],
  )
  const violin = makeLane('violin')
  assert.deepEqual(
    phrased(line, violin, 0.125).map((h) => h.bowDown),
    [true, false, true, false],
  )
  wind.pack = 'tenorSax'
  wind.clips = [{ ...makeClip(0, 32), notes: [...line, perf(104, 20)] }]
  const p = demoProject()
  p.production = { timeline: { bars: 2, lanes: [wind] }, master: [] }
  const report = playability(p)
  assert(report.transitions.modeled >= 2 && report.transitions.recorded === 0)
  assert(report.warnings.some((w) => w.pitch === 104))
})
test('Continuous hats use adjacent kit families and rotate close and room layers together', () => {
  const l = makeLane('drumRoom')
  l.openness = 0.32
  const h = phrased([perf(46)], l, 0.1)[0]
  const a = plan('virtuosity', l, h, 0),
    b = plan('virtuosity', l, h, 1)
  assert.deepEqual([...new Set(a.map((x) => x.z.root))], [42, 44])
  assert.notDeepEqual(
    a.map((x) => x.z.file[1]),
    b.map((x) => x.z.file[1]),
  )
})
test('Voices rotate, remap, reuse and release with bounded polyphony', () => {
  const xs = [60, 63, 60, 65].map((pitch, t) => ({ t, pitch, length: 6, v: 0.8 }))
  assert.deepEqual(
    allocate(xs, 2, 'rotate', [0, 12]).map((h) => h.pitch),
    [60, 75, 60, 77],
  )
  assert.equal(allocate(xs, 4, 'reuse')[0].length, 2)
  assert.equal(allocate(xs, 4, 'mono')[0].length, 1)
})
test('Fixed latency propagates through parallel feeds, detector taps, nested sends and master', () => {
  const a = makeLane('guitar'),
    b = makeLane('winds'),
    g = makeLane('group'),
    d = makeLane('group')
  const drive: Processor = { kind: 'studioDrive', amount: 0.5 }
  a.chain = [drive, drive]
  b.chain = [drive, { kind: 'bandComp', amount: 1, key: a.id }]
  a.send = g.id
  b.parent = g.id
  g.chain = [drive]
  g.parent = d.id
  const graph = alignment([d, b, g, a], [drive])
  assert.equal(graph.strips.get(b.id)?.input, 4)
  assert.equal(graph.strips.get(g.id)?.output, 12)
  assert.equal(graph.master.output, 16)
  assert.equal(latencyFrames({ ...drive, bypass: true }), 0)
  assert.equal(latencyFrames({ kind: 'grainDelay', amount: 1, at: 0.5 }), 0)
})
test('Offline bus collects only dependencies while unrelated strips remain live', () => {
  const p = demoProject(),
    a = makeLane('choir'),
    b = makeLane('winds'),
    c = makeLane('piano'),
    g = makeLane('group')
  a.send = g.id
  g.chain = [
    { kind: 'bandComp', amount: 0.5, key: b.id },
    { kind: 'deClick', amount: 1 },
    { kind: 'studioDrive', amount: 0.9 },
  ]
  const lanes = [c, b, a, g]
  p.production = { timeline: { bars: 18, lanes }, master: [] }
  validateProject(p)
  assert(directSong(p))
  assert.deepEqual(localPrints(p)[0].inputs, [b.id, a.id, g.id])
  assert.equal(printInputs(lanes, g).at(-1)?.chain.length, 2)
  p.production.master = [{ kind: 'linearEq', amount: 0.3 }]
  assert(!directSong(p))
})
test('Tempo ramps, DJ center, external band detector and a bounded de-click repair', () => {
  const clock = conductor({ bars: 4, changes: [{ bar: 2, bpm: 80, beats: 4, unit: 4 }] }, 120)
  const fx = clockStage({ kind: 'grainDelay', amount: 0.7, syncBeats: 1 }, clock)
  assert(
    fx.periods && Math.abs(fx.periods[64] - 0.5) < 0.0001 && Math.abs(fx.periods.at(-1)! - 0.75) < 0.0001,
  )
  const x = new Float32Array(4800).fill(0.15)
  makeStage(48000, { kind: 'djFilter', amount: 1, sweep: 0, q: 6 })(x, x.slice(), x.length)
  assert(x.every((v) => Math.abs(v - 0.15) < 1e-6))
  const input = pcm(x)
  processEffect(
    input,
    { kind: 'bandComp', threshold: -30, ratio: 8, amount: 1, key: 'lead' },
    pcm(new Float32Array(4800).fill(0.8)),
  )
  assert(x.at(-1)! < 0.03)
  const glitch = pcm(Float32Array.from({ length: 1024 }, (_, i) => (i >= 300 && i < 305 ? 0.9 : 0)))
  assert.equal(inspectSignal('a', glitch).jumps[0].frame, 300)
  processEffect(glitch, { kind: 'deClick', amount: 1, jump: 0.2, rampMs: 1 })
  assert(Math.abs(glitch.getChannelData(0)[301]) < 0.01)
})
test('Oversampled drive suppresses a folded third harmonic at 44.1, 48 and 96 kHz', () => {
  for (const rate of [44100, 48000, 96000]) {
    const n = rate / 10
    const x = Float32Array.from({ length: n }, (_, i) => 0.7 * Math.sin(i * 2 * Math.PI * 0.3))
    const y = x.map((a) => Math.tanh(a * 10 ** 0.9 + 0.06) - Math.tanh(0.06))
    makeStage(rate, { kind: 'studioDrive', amount: 1, gain: 18 })(x, x.slice(), n)
    const bin = (a: Float32Array, f: number) => {
      let c = 0,
        s = 0
      for (let i = 100; i < n; i++) {
        c += a[i] * Math.cos(2 * Math.PI * i * f)
        s += a[i] * Math.sin(2 * Math.PI * i * f)
      }
      return Math.hypot(c, s)
    }
    const alias = (a: Float32Array) => 20 * Math.log10(bin(a, 0.1) / bin(a, 0.3))
    assert(alias(x) < alias(y) - 10)
  }
})
test('Local reference distance is gain invariant and preference learning follows votes with context decay', () => {
  const profile = (gain: number, hz: number) =>
    soundProfile(
      pcm(Float32Array.from({ length: 48000 }, (_, i) => gain * Math.sin((i * 2 * Math.PI * hz) / 48000))),
    )
  const a = profile(0.2, 250),
    b = profile(0.1, 4200)
  assert.equal(distance(a, profile(0.1, 250)), 0)
  assert(distance(a, b) > 1)
  const vote: Vote = {
    choice: 'draft',
    at: 1,
    id: 'one',
    goal: 'punch',
    role: 'Performer',
    original: [3, 3, 3, 3, 3],
    draft: [3, 4, 4, 3, 3],
    context: 'solo',
    matchLufs: -18,
    note: '',
    profileDelta: profileDelta(a, b),
  }
  assert(
    tasteModel([vote], 'punch', 'solo').direction[1] > tasteModel([vote], 'punch', 'ensemble').direction[1],
  )
  assert.deepEqual(tasteModel([vote], 'warm').direction, [0, 0, 0, 0, 0])
})

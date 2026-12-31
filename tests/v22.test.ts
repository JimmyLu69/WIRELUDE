import { allocate, dampers, fingering } from '../src/players.ts'
import { advise } from '../src/committee.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { describePack } from '../src/packs.ts'
import { segments } from '../src/rack-route.ts'
import { hint, probeSignal, delayEstimate } from '../src/latency-probe.ts'
import { panel, tasteModel, type Vote } from '../src/preference.ts'
import { makeStage, stageKinds } from '../src/stage-dsp.ts'
import { pulseGrid } from '../src/develop.ts'
import type { Processor } from '../src/production.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { challenge, challenges } from '../src/challenges.ts'
import { scoreMap } from '../src/score-map.ts'
import { makeLane } from '../src/production.ts'
import { directSong } from '../src/live-song.ts'
import { splitInserts } from '../src/live-rack.ts'
import { plan } from '../src/packs.ts'
import { validateProject } from '../src/core.ts'
test('1. Preserve both changes and their order inside one bar', () => {
  const c = [60, 64, 67],
    g = [55, 59, 62]
  for (const [a, b, expected] of [
    [c, g, ['C', 'G']],
    [g, c, ['G', 'C']],
    [c, c, ['C']],
    [g, g, ['G']],
  ] as const) {
    const { project: p } = challenge(challenges[0])
    p.production!.timeline!.lanes[0].clips[0].notes = [a, b].flatMap((ch, i) =>
      ch.map((pitch) => ({ pitch, step: i * 8, length: 8, velocity: 0.7 })),
    )
    validateProject(p)
    const m = scoreMap(p).music
    assert.deepEqual(
      m.changes.map((e) => e.chord),
      expected,
    )
  }
})
test('3. validated 32-lane three minute song keeps separate strips', () => {
  const { project: p } = challenge(challenges[0])
  const t = p.production!.timeline!
  p.bpm = 120
  t.lanes = Array.from({ length: 32 }, (_, i) => {
    const l = structuredClone(t.lanes[0])
    l.id = 'lane' + i
    l.clips[0].id = 'clip' + i
    return l
  })
  for (const bars of [8, 13, 14, 16, 90]) {
    t.bars = bars
    validateProject(p)
    assert.equal(directSong(p), true)
  }
})
test('4. sax breath and legato have distinct plans', () => {
  const l = makeLane('winds')
  const hit = { pitch: 60, v: 0.7, t: 0, length: 0.45, expression: undefined }
  assert.notDeepEqual(
    plan('tenorSax', l, { ...hit, style: 'breath' }, 0),
    plan('tenorSax', l, { ...hit, style: 'legato' }, 0),
  )
})
test('5. local impulse does not print the upstream compressor', () => {
  const l = makeLane('guitar')
  l.chain = [
    { kind: 'compressor', amount: 1 },
    { kind: 'hall', amount: 0.3, ir: 'local' },
    { kind: 'tube', amount: 0.4 },
  ]
  assert.deepEqual(splitInserts(l).live, l.chain)
  assert.deepEqual(
    segments(l.chain).map((b) => b.fx.map((f) => f.kind)),
    [['compressor', 'hall'], ['tube']],
  )
  assert.deepEqual(
    segments([
      { kind: 'sidechain', key: 'a', amount: 1 },
      { kind: 'dynamicEq', key: 'b', amount: 1 },
    ]).map((b) => b.key),
    ['a', 'b'],
  )
})
test('2. real arrangement and motif edits keep locks and boundaries, pitch opt-in', async () => {
  const p = demoProject()
  p.tracks.find((t) => t.id === 'pad')!.locked = true
  for (const allowPitch of [false, true]) {
    const roles = await advise(p, scoreMap(p), {
      goal: 'natural',
      from: 64,
      to: 128,
      allowPitch,
      development: true,
    })
    assert.equal(roles.filter((r) => r.edits.length).length, 3)
    for (const r of roles.filter((r) => r.edits.length)) {
      const next = applyEdits(p, r.edits)
      for (const [i, t] of next.tracks.entries()) {
        const before = p.tracks[i].notes
        assert.deepEqual(
          t.notes.filter((n) => t.locked || n.step < 64),
          before.filter((n) => t.locked || n.step < 64),
        )
        if (t.id === 'lead' && r.role === 'Composer') {
          assert.equal(
            JSON.stringify(before.map((n) => n.pitch)) !== JSON.stringify(t.notes.map((n) => n.pitch)),
            allowPitch,
          )
        }
      }
    }
  }
})
test('4. virtual fingers, repedalling and explicit recording fallback', () => {
  const l = makeLane('piano')
  l.pedal = 0
  const notes = [55, 59, 62].map((pitch) => ({ pitch, step: 0, length: 4, velocity: 0.64 }))
  assert.equal(new Set(fingering(notes, false).map((n) => n?.string)).size, 3)
  l.pedalCurve = [
    { step: 4.5, value: 1 },
    { step: 6, value: 0 },
  ]
  assert.equal(dampers(l, 4, 0.1), 0.2)
  assert.equal(dampers(l, 3, 0.1), 0)
  assert.equal(describePack('grand', l, 60, 'slide').method, 'fallback')
  assert.equal(describePack('grand', l, 60).layers.length, 16)
})
test('5. stage processors are block-invariant at all three rates', () => {
  for (const rate of [44100, 48000, 96000])
    for (const kind of stageKinds) {
      const p = { kind: kind as Processor['kind'], amount: 0.83, at: 0.02, threshold: -35 }
      const x = Float32Array.from(
        { length: 12031 },
        (_, i) => 0.5 * Math.sin(i * 0.41) + 0.16 * Math.sin(i * 0.017),
      )
      const a = x.slice(),
        b = x.slice(),
        c = x.slice(),
        d = x.slice()
      makeStage(rate, p)(a, b, x.length)
      const blocks = makeStage(rate, p)
      for (let i = 0; i < x.length; i += 128)
        blocks(c.subarray(i, i + 128), d.subarray(i, i + 128), Math.min(128, x.length - i))
      assert.ok(a.every((v, i) => Number.isFinite(v) && v === c[i] && b[i] === d[i]))
      assert.ok(a.some((v, i) => Math.abs(v - x[i]) > 0.0001))
    }
})
test('6. protected phrases can abstain even when development is requested', async () => {
  const p = demoProject()
  for (const t of p.tracks) t.locked = true
  const tasks = await advise(p, scoreMap(p), { goal: 'punch', development: true, allowPitch: true })
  assert.ok(tasks.every((r) => !r.edits.length))
})
test('7. listener panel counts only labelled decisive votes', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: String(i),
    piece: 'w' + Math.floor(i / 3),
    listener: 'l' + (i % 3),
    choice: i < 8 ? 'draft' : 'original',
  })) as Vote[]
  assert.equal(panel([]).interval, null)
  assert.equal(panel(rows).listeners, 3)
  assert.equal(panel(rows).pieces, 4)
  assert.deepEqual(panel(rows).interval, panel(rows).interval)
  assert.ok(panel(rows).interval)
})
test('8. even pulses and voice stealing with a bounded release', () => {
  assert.equal(pulseGrid(16, 5, 3).filter(Boolean).length, 5)
  const events = allocate(
    [
      { t: 0, length: 1, v: 0.4, pitch: 60 },
      { t: 0.2, length: 1, v: 0.7, pitch: 64 },
    ],
    1,
  )
  assert.equal(events[0].length, 0.2)
})
test('9. loopback rejects silence and ambiguous returns and recovers signed delays', () => {
  const sr = 48000,
    x = probeSignal(sr),
    y = new Float32Array(5100)
  assert.equal(delayEstimate(x, y, sr), null)
  y.set(
    x.map((s) => -s * 0.25),
    2301,
  )
  assert.equal(delayEstimate(x, y, sr)?.frames, 2301)
  y.set(x, 400)
  assert.equal(delayEstimate(x, y, sr), null)
  assert.equal(hint(32, 'auto'), 0.04)
  assert.equal(hint(32, 'live'), 'interactive')
  assert.equal(hint(95, 'auto'), 0.04)
  assert.equal(hint(96, 'auto'), 0.08)
  assert.equal(hint(128, 'auto'), 0.08)
  assert.equal(hint(128, 'studio'), 0.04)
  assert.equal(hint(128, 'live'), 'interactive')
})
test('10. recent rejection reduces priority, goals stay isolated, no vote inflation', () => {
  const v = {
    id: 'a',
    at: 1,
    role: 'Performer',
    goal: 'warm',
    choice: 'draft',
    draft: [5, 4, 3, 2, 3],
    original: [2, 2, 2, 2, 2],
  } as Vote
  assert.equal(tasteModel([v, v], 'warm').count, 1)
  assert.equal(tasteModel([v], 'clear').count, 0)
  const m = tasteModel(
    [v, { ...v, id: 'b', at: 2, choice: 'original', draft: v.original, original: v.draft }],
    'warm',
  )
  assert.ok(m.priorities.Performer < 0)
})

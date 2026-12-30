import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { scoreMap } from '../src/score-map.ts'
import { makeLane, styles, processorNames } from '../src/production.ts'
import { directSong } from '../src/live-song.ts'
test('1 · music evidence includes phrases, function and pulse', () => {
  const m = scoreMap(demoProject()).music
  assert.ok(m.melody.length && m.harmony.length === 8 && m.arrangement.length && m.groove.kicks)
})
test('2 · level-only moves never win a balanced comparison', async () => {
  const { wins } = await import('../src/committee.ts')
  assert.equal(wins(true, 3, 1, 0), false)
  assert.equal(wins(false, 3, 1, 1), false)
  assert.equal(wins(true, 3, 1, 0.2), true)
})
test('3 · sidechain, tempo and VCA automation plus master EQ stay live', () => {
  const p = demoProject(),
    a = makeLane('drums'),
    b = makeLane('bass')
  b.chain = [{ kind: 'sidechain', key: a.id, amount: 0.45 }]
  b.automation = [
    { step: 0, value: 0.4 },
    { step: 8, value: 1 },
  ]
  p.production = {
    timeline: { lanes: [a, b], bars: 4, changes: [{ bar: 1, bpm: 96, beats: 3, unit: 4 }] },
    master: [{ kind: 'dynamicEq', amount: 1 }],
  }
  assert.ok(directSong(p))
})
test('4 · articulation coverage', () => {
  for (const s of ['pop', 'ghost', 'spiccato', 'tremolo', 'finger'])
    assert.ok(styles.some((a) => String(a) === s))
})
test('5 · hum, spectral restoration, formants and multiband mastering', () => {
  for (const s of ['deHum', 'spectralRepair', 'formant', 'multiband'])
    assert.ok(processorNames.some((a) => String(a) === s))
})
test('6 · independent council, scopes and provenance', async () => {
  const { advise } = await import('../src/committee.ts')
  const p = demoProject()
  p.tracks.forEach((t) => (t.locked = true))
  const a = await advise(p, scoreMap(p), { goal: 'balanced' })
  assert.equal(new Set(a.map((x) => x.role)).size, 8)
  assert.ok(a.every((x) => !x.edits.length))
})
test('7 · opt-in taste memory and blind ballots', async () => {
  const { summarizeVotes } = await import('../src/preference.ts')
  assert.equal(summarizeVotes([]).preference, null)
  assert.equal(summarizeVotes(['draft', 'original', 'draft', 'tie']).preference, 2 / 3)
})
test('8 · fixed benchmark suite with 100 unique task IDs', async () => {
  const { challenges } = await import('../src/challenges.ts')
  assert.equal(new Set(challenges.map((c) => c.id)).size, 100)
})

test('compensation cannot erase timeline expression edits', async () => {
  const { challenge, challenges } = await import('../src/challenges.ts')
  const { applyEdits } = await import('../src/core.ts')
  const { hasMusicalChange } = await import('../src/music-critic.ts')
  const { advise } = await import('../src/committee.ts')
  const { project } = challenge(challenges.find((t) => t.id === 'balanced-stereo')!)
  const performer = (await advise(project, scoreMap(project), { goal: 'balanced' })).find(
    (t) => t.role === 'Performer',
  )!
  assert.equal(performer.edits[0].op, 'region')
  const trim = {
    op: 'production',
    value: { ...project.production, master: [{ kind: 'trim', gain: -1, amount: 1 }] },
  }
  assert.ok(!hasMusicalChange(project, applyEdits(project, [trim])))
  assert.ok(hasMusicalChange(project, applyEdits(project, [trim, ...performer.edits])))
  assert.ok(!hasMusicalChange(project, applyEdits(project, [...performer.edits, trim])))
})

test('2.0 compressor gain stays a threshold and trim stays a gain', async () => {
  const { coefficients } = await import('../src/kernel.ts')
  const [compressor, override, trim] = [
    { kind: 'compressor', amount: 1, gain: -15 },
    { kind: 'compressor', amount: 1, gain: -15, threshold: -30 },
    { kind: 'trim', amount: 1, gain: -6 },
  ] as const
  const c = coefficients([compressor, override, trim], 48000)
  assert.equal(c[2], 1)
  assert.ok(Math.abs(c[5] - 10 ** (-15 / 20)) < 1e-6)
  assert.equal(c[18], 1)
  assert.ok(Math.abs(c[21] - 10 ** (-30 / 20)) < 1e-6)
  assert.ok(Math.abs(c[34] - 10 ** (-6 / 20)) < 1e-6)
})

test('locked lanes keep their detector, VCA, return and bus protected', async () => {
  const { scoped, advise } = await import('../src/committee.ts')
  const p = demoProject(),
    a = makeLane('piano'),
    key = makeLane('drums'),
    open = makeLane('guitar')
  const bus = makeLane('group'),
    send = makeLane('group'),
    vca = makeLane('group')
  Object.assign(a, {
    locked: true,
    parent: bus.id,
    send: send.id,
    vca: vca.id,
    chain: [{ kind: 'sidechain', amount: 1, key: key.id }],
  })
  p.production = { timeline: { bars: 1, lanes: [key, a, open, bus, send, vca] }, master: [] }
  assert.equal(scoped(p, {}).global, false)
  assert.deepEqual(
    scoped(p, {}).lanes.map((l) => l.id),
    [open.id],
  )
  const roles = await advise(p, scoreMap(p), { goal: 'clear', only: [key.id, bus.id, send.id, vca.id] })
  assert.ok(roles.every((r) => !r.edits.length))
})

test('a muted bus or VCA cannot become the target of a local proposal', async () => {
  const { scoped } = await import('../src/committee.ts')
  const { challenge, challenges } = await import('../src/challenges.ts')
  const { project: p } = challenge(challenges[3])
  const bus = makeLane('group')
  bus.mute = true
  const lanes = p.production!.timeline!.lanes
  lanes.push(bus)
  lanes[0].parent = bus.id
  lanes[1].vca = bus.id
  for (const l of lanes.slice(0, 2)) {
    assert.equal(
      scoped(p, {}).lanes.some((t) => t.id === l.id),
      false,
    )
    assert.equal(
      scoreMap(p).parts.some((t) => t.id === l.id),
      false,
    )
  }
})

test('listening reports exclude ties, deduplicate exports, and omit private notes', async () => {
  const { voteSchema, summarizeBallots } = await import('../src/preference.ts')
  const v = voteSchema.parse({
    id: 'one',
    role: 'Arranger',
    at: 0,
    goal: 'natural',
    choice: 'draft',
    original: [2, 2, 2, 2, 2],
    draft: [3, 3, 3, 3, 3],
    matchLufs: -17,
    note: 'private ballot',
  })
  const tie = voteSchema.parse({ ...v, id: 'two', choice: 'tie' })
  const out = summarizeBallots([v, tie, v])
  assert.equal(out.duplicates, 1)
  assert.equal(out.overall.count, 2)
  assert.equal(out.byGoal.natural.preference, 1)
  assert.equal(out.byRole.Arranger.ties, 1)
  assert.equal(out.overall.meanDraftMinusOriginal.expression, 1)
  assert.ok(!JSON.stringify(out).includes('private ballot'))
  assert.equal(summarizeBallots([tie]).overall.preference, null)
  assert.equal(summarizeBallots([]).overall.meanDraftMinusOriginal.melody, null)
  assert.equal(voteSchema.safeParse({ ...v, role: v.note }).success, false)
})

test('only exact positive k-rate block boundaries need rounding protection', async () => {
  const { setParameterStep } = await import('../src/effects.ts')
  const times: number[] = []
  for (const [rate, frame] of [
    ['k-rate', 0],
    ['k-rate', 128],
    ['k-rate', 128.1],
    ['k-rate', 127],
    ['a-rate', 128],
  ] as const) {
    const p = {
      automationRate: rate,
      setValueAtTime(_value: number, time: number) {
        times.push(time * 96000)
      },
    } as unknown as AudioParam
    setParameterStep(p, 0.4, frame / 96000, 96000)
  }
  assert.deepEqual(
    times.map((t) => +t.toFixed(5)),
    [0, 127.5, 128.1, 127, 128],
  )
})

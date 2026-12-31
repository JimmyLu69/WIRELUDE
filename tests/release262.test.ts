import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { makeClip, makeLane, initialSong, acousticBand } from '../src/production.ts'
import { validateProject, applyEdits } from '../src/core.ts'
import { auditPlan, branchSet, previewPlan } from '../src/arrange.ts'
import { noteView, changes } from '../src/cherry.ts'
import { ducking } from '../src/fx-review.ts'
import { scoreMap } from '../src/score-map.ts'
import { musicalReading } from '../src/direction-review.ts'
import { features } from '../src/taste.ts'
import { kernel, coefficients } from '../src/kernel.ts'
import { combineBanks, coverage, expressive } from '../src/sample-layers.ts'
import { region } from '../src/voices-regions.ts'
import { zoneSelector } from '../src/zone-select.ts'
import { phrased } from '../src/players.ts'
const x = demoProject()
x.production = { master: [], timeline: initialSong(x) }
const p = validateProject(x)
const make = (s: string) => branchSet([], p, 0, 'QA', 'scope', s)
test('Independent audition catches injected edits to protected bars and parts', () => {
  const plan = previewPlan(p, '从第9小节开始不要改动，鼓密一点')
  const q = make('第10小节鼓密一点').tree[1].project
  const rows = noteView(p, changes(p, q))
  assert.ok(rows.length > 0)
  assert.equal(auditPlan(p, plan, rows).protectedChanges, rows.length)
  assert.equal(
    auditPlan(p, previewPlan(p, 'Keep drums in the first 12 bars, lower bass by 2 dB'), rows)
      .protectedChanges,
    rows.length,
  )
  for (const text of ['第8小节军鼓加混响', 'Add delay to bar 2 snare']) {
    const t = make(text).tree[1].project
    assert.deepEqual(t.production!.timeline!.lanes[0].clips, p.production!.timeline!.lanes[0].clips)
    assert.deepEqual(t.production!.timeline!.lanes[0].moves?.[0].keys, [38])
  }
  assert.throws(() => make('Compress the bass with a compressor'), /effects lane/)
})
test('Multilingual closed intervals override open starts. Reject contradictory scopes', () => {
  const output = [
    'Lower bass by 3 dB from bar 5 to bar 8',
    '从第5小节开始到第8小节，贝斯降低3 dB',
    '第5至8小节贝斯 -3dB',
  ].map((s) => make(s).tree[1].project)
  assert.deepEqual(output[0], output[1])
  assert.deepEqual(output[1], output[2])
  assert.equal(previewPlan(p, '第九小节之前鼓点渐密')[0].lastBar, 8)
  assert.throws(() => make('Do not change anything from bar 4 onward, denser drums in bar 5'))
  assert.throws(() => make('Lower bass by 3 dB from bar 8 to bar 5'))
  assert.equal(previewPlan(p, 'Keep the first 8 bars restrained, introduce strings from bar 9')[0].gainDb, -2)
})
test('Second pass, counterpoint, buildup and cadence preserve original theme and pitch locks', () => {
  const v = make(
    '保留前八小节的主题旋律，第二遍出现时增加弦乐对位，鼓点逐渐密集，但不要抢主旋律，最后两小节自然收束',
  )
  assert.equal(v.tree.length, 4)
  for (const q of v.tree.slice(1)) {
    const d = noteView(p, changes(p, q.project))
    assert.ok(d.every((r) => r.track !== 'lead'))
    assert.ok(d.some((r) => r.track === 'pad' && r.step! >= 128 && r.movement?.count === 1))
    assert.ok(d.some((r) => r.track === 'drums' && r.movement?.count === 1))
  }
  for (const idea of ['鼓点增加推进感', '弦乐制造紧张感', '鼓留白', '弦乐放松一点', '最后两小节自然收束'])
    assert.ok(make(idea).tree.length > 1)
  assert.ok(musicalReading(scoreMap(p)).phrases.every((f) => f.cue && f.density >= 0))
})
test('Preference keys discriminate source, action and direction on mix clips', () => {
  const ids = ['鼓密一点', '鼓稀一点', '贝斯降低 3dB', '贝斯增加 3dB'].map((s) =>
    features(p, make(s).tree[1].project),
  )
  assert.equal(new Set(ids.flat()).size, 4)
})
test('Muted VCA segments do not imply heard chords. Rising automation survives.', () => {
  const song = structuredClone(p)
  const l = makeLane('piano'),
    control = makeLane('group')
  l.vca = control.id
  l.clips = [
    {
      ...makeClip(0, 32),
      localNotes: true,
      notes: [0, 16].flatMap((step) =>
        [60, 64, 67].map((pitch) => ({ pitch, step, velocity: 0.7, length: 8 })),
      ),
    },
  ]
  control.automation = [
    { step: 0, value: 0 },
    { step: 16, value: 0 },
    { step: 24, value: 1 },
  ]
  song.production!.timeline!.lanes = [l, control]
  const m = scoreMap(validateProject(song))
  assert.equal(m.sections[0].chord, null)
  assert.equal(m.sections[1].chord?.name, 'C')
  assert.ok(m.silentAutomation.includes(l.id))
})
test('Separate drums and lead key low and midrange, no circular or duplicate routes', () => {
  const q = { ...p, production: { timeline: acousticBand(p), master: [] } }
  const routes = ducking(q)
  assert.equal(routes.routes.length, 2)
  const r = applyEdits(q, routes.edits)
  assert.throws(() => ducking(r))
  assert.equal(r.production!.timeline!.lanes[1].chain[0].key, q.production.timeline.lanes[0].id)
})
test('Independent WebAssembly state across 260 strips, released slots start clean', () => {
  const strips = Array.from({ length: 260 }, () => kernel())
  const v = coefficients([{ kind: 'trim', gain: -6, amount: 1 }], 48000)
  for (const [i, k] of strips.entries()) {
    k.args.set(v)
    k.io.fill((i + 1) / 260)
  }
  for (const [i, k] of strips.entries()) {
    k.run(128, 1, 0)
    assert.ok(Math.abs(k.io[0] - ((i + 1) / 260) * 10 ** -0.3) < 1e-5)
    k.release()
  }
  const clean = kernel()
  assert.ok(clean.io.every((x) => x === 0))
  clean.release()
})
test('Velocity boundaries, alternating takes, interval-specific recorded joins and release controls', () => {
  const a = { name: 'A', zones: [region('a')] },
    b = { name: 'B', zones: [region('b')] }
  const rr = combineBanks(a, b, 'alternate')
  const pick = zoneSelector(rr.zones)
  assert.deepEqual(
    [0, 1, 2].map(() => pick(60, 100).sustain[0].sample),
    ['a', 'b', 'a'],
  )
  const slur = combineBanks(a, { ...b, zones: [{ ...b.zones[0], legato: true, previous: 58 }] }, 'transition')
  const link = zoneSelector(slur.zones)
  assert.equal(link(60, 80, 58).sustain[0].sample, 'b')
  assert.equal(link(60, 80, 55).sustain[0].sample, 'a')
  const notes = [{ step: 0, pitch: 60, velocity: 0.8, length: 8 }]
  assert.equal(coverage(combineBanks(a, b, 'layers'), notes).layers, 2)
  assert.equal(phrased(notes, { ...makeLane('dizi'), doubleTongue: true }, 0.125).length, 2)
  assert.equal(
    phrased(
      notes.map((n) => expressive(n, 'roll')),
      makeLane('pipa'),
      0.125,
    ).length,
    14,
  )
  assert.equal(expressive(notes[0], 'bend').expression!.at(-1)!.bend, 0)
})

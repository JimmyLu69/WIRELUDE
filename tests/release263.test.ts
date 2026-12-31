import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { initialSong, makeLane, makeClip } from '../src/production.ts'
import { validateProject, applyEdits } from '../src/core.ts'
import { branchSet } from '../src/arrange.ts'
import { noteView, changes, selectedEdits } from '../src/cherry.ts'
import { combineBanks, coverage } from '../src/sample-layers.ts'
import { region } from '../src/voices-regions.ts'
import { zoneSelector } from '../src/zone-select.ts'
import { phrased, acousticTrace, recordingIndex } from '../src/players.ts'
import { makeStage } from '../src/stage-dsp.ts'
const demo = demoProject()
demo.production = { master: [], timeline: initialSong(demo) }
const p = validateProject(demo)
function takes(text: string, q = p) {
  return branchSet([], q, 1, 'QA', 'test', text)
    .tree.slice(1)
    .map((t) => ({ project: t.project, rows: noteView(q, changes(q, t.project)) }))
}
test('01 · attach gain to the named time and part', () => {
  for (const text of ['只改第5-8小节的贝斯，降低3 dB', 'Only bass in bars 5-8, lower by 3 dB']) {
    const [t] = takes(text)
    assert.equal(t.rows.length, 26)
    assert(
      t.rows.every((r) => r.track === 'bass' && r.step! >= 64 && r.step! < 128 && r.movement?.trim === -3),
    )
  }
})
test('02 · complement protects the original bars', () => {
  for (const [text, fn] of [
    ['Make drums denser except bar 2', (i: number) => i !== 2],
    ['除了第4小节，鼓密一点', (i: number) => i !== 4],
    ['Do not change anything after bar 8, denser drums', (i: number) => i <= 8],
    ['第9小节之后把鼓加密', (i: number) => i > 9],
  ] as const)
    for (const { rows } of takes(text))
      assert(rows.length && rows.every((x) => x.track === 'drums' && fn(1 + Math.floor(x.step! / 16))))
})
test('03 · unresolved instruments cannot expand to the entire score', () => {
  for (const text of [
    '把第3小节的大提琴降低3 dB',
    'Turn down the guitar by 3 dB',
    'Raise oboe by 2 dB',
    '第4小节钢琴降低2分贝',
  ])
    assert.throws(() => takes(text))
})
test('04 · scoped mixing does not edit MIDI or other tracks', () => {
  for (const text of ['Only pan the lead to the left', '只给贝斯加一点饱和', '只给第8小节的军鼓加一点混响']) {
    const [t] = takes(text)
    assert.deepEqual(t.project.tracks, p.tracks)
    assert.deepEqual(t.project.production!.timeline!.lanes[0].clips, p.production!.timeline!.lanes[0].clips)
    assert.equal(t.rows.length, 1)
    assert.deepEqual(applyEdits(p, selectedEdits(p, t.rows)), t.project)
  }
})
test('05 · drum family directions stay independent', () => {
  for (const s of ['Make the kick denser and the hi-hat sparser', '底鼓密一点，踩镲稀一点'])
    for (const { rows } of takes(s)) {
      const net = (keys: number[]) =>
        rows.reduce((k, r) => k + (keys.includes(r.pitch!) ? (r.movement?.count ?? 0) : 0), 0)
      assert(net([36]) > 0 && net([42, 46]) < 0 && !rows.some((r) => r.pitch === 38))
    }
})
test('06 · preserve crossing notes and draw a bounded silence', () => {
  const l = makeLane('violin')
  l.from = 'lead'
  l.clips = [
    { ...makeClip(0, 32), localNotes: true, notes: [{ step: 12, pitch: 69, length: 17, velocity: 0.72 }] },
  ]
  const q = validateProject({ ...p, production: { master: [], timeline: { bars: 2, lanes: [l] } } })
  for (const s of ['Mute the lead in bar 2', 'Protect bar 2, lower lead by 6 dB in bar 1']) {
    const [t] = takes(s, q)
    assert.deepEqual(t.project.production!.timeline!.lanes[0].clips, l.clips)
  }
})
test('08 · shared layer boundaries are quantized once', () => {
  const a = {
    name: 'split',
    zones: [
      { ...region('a'), velHi: 64 },
      { ...region('b'), velLo: 65 },
    ],
  }
  const b = { name: 'upper', zones: [region('c')] }
  for (const split of [8, 42, 69, 82, 88, 119]) {
    const bank = combineBanks(a, b, 'layers', split)
    const select = zoneSelector(bank.zones)
    for (let v = 1; v <= 127; v++) {
      assert.equal(bank.zones.filter((z) => v >= z.velLo && v <= z.velHi).length, 1)
      assert(Math.abs([...select(60, v).levels.values()].reduce((s, a) => s + a * a, 0) - 1) < 1e-6)
    }
  }
})
test('09 · tongue attacks inherit the remaining bend', () => {
  const h = phrased(
    [
      {
        step: 0,
        pitch: 72,
        velocity: 0.6,
        length: 8,
        expression: [
          { at: 0, bend: 4, pressure: 0.5, tone: 0.5 },
          { at: 3, bend: 0, pressure: 0.5, tone: 0.5 },
        ],
      },
    ],
    { ...makeLane('dizi'), doubleTongue: true },
    0.125,
  )
  assert.equal(h[1].expression![0].bend, 0)
})
test('10 · unspecified crosstalk means zero', () => {
  for (const kind of ['oxide', 'transformer', 'valve'] as const) {
    const left = new Float32Array(128).fill(0.2),
      r = new Float32Array(128)
    makeStage(48000, { kind, amount: 0.45 })(left, r, 128)
    assert(!r.some(Boolean))
  }
})
test('07 · acoustic layers and stroke order are visible to the performer', () => {
  const notes = [0, 142, 154].map((step) => ({ step, pitch: 69, velocity: 0.8, length: 2 }))
  const l = { ...makeLane('violin'), style: 'spiccato' as const, human: 0 }
  const hits = acousticTrace(notes, l, 0.125)
  assert.equal(hits.length, 3)
  assert.equal(hits[0].attack[0].id, 'violinshort')
  assert.notEqual(hits[1].attack[0].slot, hits[0].attack[0].slot)
  assert.deepEqual(acousticTrace(notes, l, 0.125, [notes[1]]), [hits[1]])
  assert.equal(recordingIndex('violin', 'pizzicato'), 11)
  assert.equal(recordingIndex('cello', 'tremolo'), 15)
})
test('A protected theme can answer across an empty cello clip without touching its source', () => {
  const a = makeLane('piano'),
    b = makeLane('cello')
  a.clips = [{ ...makeClip(0, 64), localNotes: true, notes: p.tracks[2].notes.filter((n) => n.step < 64) }]
  b.clips = [{ ...makeClip(0, 64), localNotes: true, notes: [] }]
  const q = validateProject({ ...p, production: { master: [], timeline: { bars: 4, lanes: [a, b] } } })
  const versions = takes('保留钢琴的主题旋律，第二遍由大提琴回应，保留终止式', q)
  assert.equal(versions.length, 3)
  for (const { project, rows } of versions) {
    assert.deepEqual(project.production!.timeline!.lanes[0], q.production!.timeline!.lanes[0])
    assert(
      rows.length > 1 &&
        rows.every(
          (x) => x.lane === b.id && x.step! >= 32 && x.step! < 60 && x.pitch! >= 36 && x.pitch! <= 60,
        ),
    )
  }
  assert.throws(() => takes('保护大提琴，把大提琴降低3 dB', q))
})
test('Ambiguity requires a lane choice. The wet amount addresses exactly one insert', () => {
  const a = makeLane('violin'),
    b = makeLane('violin')
  for (const l of [a, b]) {
    l.clips = [
      { ...makeClip(0, 32), localNotes: true, notes: [{ step: 17, pitch: 69, length: 5, velocity: 0.72 }] },
    ]
    l.chain = [{ kind: 'transformer', amount: 0.4 }]
  }
  const q = validateProject({ ...p, production: { master: [], timeline: { bars: 2, lanes: [a, b] } } })
  assert.throws(() => takes('Violin slot 1 wet 60% in bar 2', q))
  const [t] = takes('@[' + b.id + '] Violin slot 1 wet 60% in bar 2', q)
  assert.deepEqual(
    t.rows.map((x) => [x.mixMove?.slot, x.mixMove?.amount, x.lane, x.step]),
    [[0, 0.6, b.id, 16]],
  )
  assert.deepEqual(t.project.production!.timeline!.lanes[0], q.production!.timeline!.lanes[0])
  assert.throws(() => takes('@[' + a.id + '] Violin slot 2 wet 70%', q))
})
test('Exclusions and half-bar breaks follow meter changes', () => {
  const q = structuredClone(p)
  q.production!.timeline!.changes = [{ bar: 1, beats: 3, unit: 4, bpm: 92 }]
  q.production!.timeline!.lanes[0].clips = [makeClip(0, 16 + 8 * 12)]
  const [t] = takes('第3小节前给贝斯留半小节空白', validateProject(q))
  assert.equal(t.rows.length, 1)
  assert.deepEqual([t.rows[0].mixMove?.from, t.rows[0].mixMove?.to], [22, 28])
  for (const { rows } of takes('Denser drums except bar 2', validateProject(q)))
    assert(rows.every((x) => x.step! < 16 || x.step! >= 28))
})

test('11 · mapped notes must match velocity too', () => {
  const v = { name: 'soft', zones: [{ ...region('test'), velHi: 64 }] }
  const n = { step: 0, length: 1, pitch: 62, velocity: 0.9 }
  assert.equal(coverage(v, [n]).unassigned, 1)
  assert.equal(coverage(v, [{ ...n, velocity: 0.2 }]).maxShift, 2)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { applyEdits, validateProject, parseEdits } from '../src/core.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { previewPlan, branchSet, auditPlan } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'
import { briefHelp } from '../src/plain-brief.ts'
import { referenceSketch, songLengths, directions } from '../src/reference-sketch.ts'
import { scoreMap } from '../src/score-map.ts'

function fixture() {
  const p = demoProject()
  const sources = ['drumRoom', 'electricBass', 'piano', 'strings'] as const
  const lanes = p.tracks.map((t, i) => {
    const l = makeLane(sources[i], ['Kit', 'Bass', 'Keys', 'Strings'][i])
    l.from = t.id
    if (i === 2) l.musicalRole = 'melody'
    if (i === 3) l.musicalRole = 'accompaniment'
    l.clips = Array.from({ length: 5 }, (_, i) => makeClip(128 * i, i === 4 ? 32 : 128))
    return l
  })
  p.production = { timeline: { lanes, bars: 34 }, master: [] }
  return validateProject(p)
}
const cases = [
  ['保留主旋律，把伴奏写得更稀', 1, 34, 3, 'sparser'],
  ['第9到16小节让鼓更密，其他不动', 9, 16, 0, 'denser'],
  ['重写第17到24小节的主旋律', 17, 24, 2, 'rewrite'],
  ['弦乐的混响少一点', 1, 34, 3, 'room'],
  ['把主旋律换成单簧管', 1, 34, 2, 'source'],
  ['这个鼓融入不进去', 1, 34, 0, 'trim'],
  ['后面太吵了', 31, 34, -1, 'trim'],
] as const
for (const [brief, from, to, index, action] of cases)
  test('Director · ' + brief, () => {
    const p = fixture()
    const source = structuredClone(p)
    const [intent] = previewPlan(p, brief)
    assert.deepEqual([intent.firstBar, intent.lastBar], [from, to])
    if (action === 'trim') {
      assert(intent.inferred)
      assert.equal(intent.gainDb, -2)
    }
    const result = branchSet([], p, 0, 'Studio', 'Review', brief)
    const versions = result.tree.slice(1)
    assert.equal(versions.length, ['denser', 'rewrite', 'sparser'].includes(action) ? 3 : 1)
    assert.equal(new Set(versions.map((v) => JSON.stringify(v.project))).size, versions.length)
    assert.deepEqual(p, source)
    for (const { project: q } of versions) {
      const rows = noteView(p, changes(p, q))
      const lanes = p.production!.timeline!.lanes
      assert.equal(auditPlan(p, result.plan, rows).protectedChanges, 0)
      if (action === 'source' || action === 'room') {
        const expected = structuredClone(p)
        const lane = expected.production!.timeline!.lanes[index]
        if (action === 'source') lane.source = 'clarinet'
        else lane.room = 0.15
        assert.deepEqual(q, expected)
        const tampered = structuredClone(q)
        tampered.production!.timeline!.lanes[0].volume = 0.31
        assert(auditPlan(p, result.plan, noteView(p, changes(p, tampered))).protectedChanges > 0)
      } else {
        assert(rows.length > 0)
        assert(
          rows.every(
            (r) =>
              r.step != null &&
              r.step >= (from - 1) * 16 &&
              r.step < to * 16 &&
              (index < 0 || r.lane === lanes[index].id),
          ),
        )
        if (action === 'trim') assert(rows.every((r) => r.movement?.trim === -2))
        if (action === 'rewrite')
          assert.equal(
            rows.reduce((v, r) => v + (r.movement?.count ?? 0), 0),
            0,
          )
        if (action === 'denser' || action === 'sparser')
          assert(result.feedback.every((f) => (action === 'denser' ? f.notesDelta > 0 : f.notesDelta < 0)))
      }
    }
  })
test('Director rejects unresolved time boundaries and never broadens a local request', () => {
  const p = fixture()
  const strings = p.production!.timeline!.lanes[3]
  for (const cmd of [
    '结尾加一点留白，别动弦乐',
    '开头的鼓更密',
    '中段贝斯降低2dB',
    '16 17秒开始的旋律不好听',
    '在后半段让鼓留白',
    'more space at the end',
  ]) {
    assert.throws(() => branchSet([], p, 0, 'Verify', 'Test', cmd), /时间范围|bar range/)
  }
  const [plan] = previewPlan(p, '最后四小节加一点留白，别动弦乐')
  assert.deepEqual([plan.firstBar, plan.lastBar], [31, 34])
  assert(plan.heldLanes?.includes(strings.id))
  assert.equal(previewPlan(p, '把鼓去掉听听')[0].mixer?.kind, 'mute')
})
test('Director distinguishes room sends, native ambience and active room inserts', () => {
  const p = fixture(),
    l = p.production!.timeline!.lanes[3]
  l.chain = [
    { kind: 'equalizer', amount: 0.3 },
    { kind: 'earlyRoom', amount: 0.45 },
  ]
  assert.throws(() => previewPlan(p, '弦乐的混响少一点'), /两处/)
  assert.deepEqual(previewPlan(p, '弦乐的插入混响少一点')[0].setting, { room: 0.3375, slot: 1 })
  assert.deepEqual(previewPlan(p, '弦乐的自带混响少一点')[0].setting, { room: 0.15 })
  l.chain[1].bypass = true
  assert.deepEqual(previewPlan(p, '弦乐的混响少一点')[0].setting, { room: 0.15 })
})
test('Rewrite checks the accompaniment under offbeat notes, including held tones', () => {
  const p = fixture(),
    lanes = p.production!.timeline!.lanes
  const lead = lanes[2].clips[0],
    pad = lanes[3].clips[0]
  lead.localNotes = pad.localNotes = true
  lead.notes = [64, 67, 72, 67, 64, 67, 72, 67].map((pitch, i) => ({
    pitch,
    step: 1 + 2 * i,
    velocity: 0.7,
    length: 1,
  }))
  pad.notes = [60, 64, 67].map((pitch) => ({ pitch, step: 0, velocity: 0.6, length: 16 }))
  const result = branchSet([], validateProject(p), 0, 'Verify', 'Test', '重写第1小节的主旋律')
  assert.equal(result.tree.length, 4)
  for (const item of result.tree.slice(1)) {
    const notes = item.project.production!.timeline!.lanes[2].clips[0].notes
    assert.deepEqual(
      notes.map((n) => n.step),
      lead.notes.map((n) => n.step),
    )
    assert(notes.every((n) => pad.notes.every((p) => Math.abs(n.pitch - p.pitch) !== 1)))
  }
})
test('Exact instrument, relative room, ambiguous matches, multiple slots and locks', () => {
  const p = fixture()
  const lanes = p.production!.timeline!.lanes
  const extra = makeLane('strings', 'Plucks')
  extra.musicalRole = 'accompaniment'
  lanes.push(extra)
  const [plan] = previewPlan(p, '弦乐的混响减少30%')
  assert.equal(plan.targetLane, lanes[3].id)
  assert.deepEqual(plan.setting, { room: 0.14 })
  lanes[3].name = 'Pads'
  assert.throws(() => previewPlan(p, '弦乐的混响少一点'))
  const explicit = '@[' + lanes[3].id + ']混响少一点'
  assert.equal(previewPlan(p, explicit)[0].targetLane, lanes[3].id)
  lanes[3].room = 0
  lanes[3].chain = [{ kind: 'reverb', amount: 0.4 }]
  assert.deepEqual(previewPlan(p, explicit)[0].setting, { room: 0.3, slot: 0 })
  lanes[3].chain.push({ kind: 'reverb', amount: 0.3 })
  assert.throws(() => previewPlan(p, explicit))
  lanes[2].locked = true
  assert.throws(() => previewPlan(p, '把主旋律换成单簧管'))
  for (const s of ['其他不动', '第3到5小节把主旋律换成钢琴', '把主旋律换成未知设备', '弦乐的混响减少120%'])
    assert.throws(() => previewPlan(p, s))
  assert.throws(() => parseEdits([{ op: 'tempo', bpm: 120 }]), /"op":"project","bpm":120/)
  assert.throws(() => parseEdits([{ op: 'projec', bpm: 120 }]), /Did you mean project/)
  assert.equal(briefHelp('Specify a supported musical action', true).match(/「/g)?.length, 3)
})
test('Swapping a pattern instrument retains clip-specific performance overrides', () => {
  const p = fixture()
  const l = p.production!.timeline!.lanes[2]
  l.source = 'lead'
  delete l.from
  const notes = [{ pitch: 66, step: 0, velocity: 0.6, length: 5 }]
  l.clips[0].patternNotes = { lead: notes }
  l.clips[1].patternNotes = { lead: [] }
  const q = branchSet([], p, 0, 'Studio', 'Tone', '把主旋律换成单簧管').tree[1].project
  const next = q.production!.timeline!.lanes[2]
  assert.equal(next.from, 'lead')
  assert.deepEqual(next.clips[0].notes, notes)
  assert(next.clips[1].localNotes)
  assert(!next.clips[2].localNotes)
})
test('Harmony uses a sustained foundation under passing notes and detects a returning ensemble', () => {
  const p = fixture()
  const lead = makeLane('piano'),
    chord = makeLane('strings'),
    kit = makeLane('drumRoom'),
    bass = makeLane('electricBass')
  lead.musicalRole = 'melody'
  chord.musicalRole = 'accompaniment'
  const n = (step: number, pitch: number, length = 1) => ({ step, pitch, length, velocity: 0.7 })
  for (let i = 0; i < 34; i++) {
    const add = (l: typeof lead, notes: ReturnType<typeof n>[]) =>
      l.clips.push({ ...makeClip(i * 16, 16), notes, localNotes: true })
    add(
      chord,
      [48, 52, 55].map((q) => n(0, q, 16)),
    )
    add(lead, [n(0, 69, 4), n(4, 71, 4), n(8, 72, 4), n(12, 74, 4)])
    add(bass, [n(0, 36, 10)])
    if (i < 24 || i >= 32)
      add(
        kit,
        Array.from({ length: 12 }, (_, k) => n(k, 42)),
      )
  }
  p.production!.timeline!.lanes = [lead, chord, kit, bass]
  const report = scoreMap(validateProject(p)).music
  assert.equal(report.changes.length, 34)
  assert(report.changes.every((c) => c.chord === 'C'))
  assert(report.form.some((f) => f.from === 33 && f.description === 'Ensemble return'))
})
for (const bars of songLengths)
  test('Reference arrangements · ' + bars + ' bars', () => {
    const input = {
      bpm: 114,
      confidence: 0.7,
      activity: 0.63,
      syncopation: 0.4,
      bass: 0.4,
      bright: 0.53,
      width: 0.2,
      contrast: 0.51,
      minor: 0.25,
      energy: [0.2, 0.4, 0.6, 0.8, 0.4, 0.6, 0.95, 0.5],
    }
    for (const d of directions) {
      const sketch = referenceSketch(input, 57, d, bars)
      const p = applyEdits(demoProject(), sketch.edits)
      const song = p.production!.timeline!
      assert.equal(song.bars, bars)
      assert.equal(song.lanes.length, 4)
      for (const lane of song.lanes) {
        assert.equal(lane.clips.length, bars / 8)
        for (const [i, c] of lane.clips.entries()) {
          assert.equal(c.at, 128 * i)
          if (i) assert(c.localNotes && c.notes.length && c.notes.every((n) => n.step + n.length <= 128))
        }
      }
      if (bars > 8) assert.notDeepEqual(song.lanes[2].clips[1].notes, p.tracks[2].notes)
      assert.equal(scoreMap(p).sections.length, bars)
    }
  })

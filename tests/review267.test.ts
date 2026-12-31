import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { validateProject } from '../src/core.ts'
import { initialSong, makeLane, makeClip, type PerformanceNote, type Lane } from '../src/production.ts'
import { branchSet } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'
import { auditWords } from '../src/intent-check.ts'
import { scoreMap } from '../src/score-map.ts'
import { playability } from '../src/feasibility.ts'
import { phrased } from '../src/players.ts'
import type { Project } from '../src/types.ts'

const clip = (at: number, length: number, notes: PerformanceNote[]) => ({
  ...makeClip(at, length),
  notes,
  localNotes: true,
})
const n = (step: number, pitch = 69, length = 2, velocity = 0.72) => ({ pitch, step, length, velocity })
const lane = (type: Lane['source'], clips: Lane['clips']): Lane => ({ ...makeLane(type), room: 0, clips })
const given = (bars: number, lanes?: Lane[]) => {
  const p = demoProject()
  p.bpm = 120
  p.production = { master: [], timeline: lanes ? { bars, lanes } : initialSong(p, bars) }
  return validateProject(p)
}
const run = (p: Project, s: string) =>
  branchSet([], p, 1, 'qa', 'qa', s)
    .tree.slice(1)
    .map((x) => x.project)
import { parseSettings } from '../src/slot-parameters.ts'
import { mixRequest } from '../src/brief-rules.ts'
function group() {
  const a = lane('piano', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(i * 4, 60 + (i % 6))),
    ),
  ])
  a.from = 'lead'
  a.chain = [{ kind: 'equalizer', amount: 0.65, gain: 3, frequency: 800, q: 1 }]
  const c = lane('cello', [clip(0, 64, [n(0, 48), n(16, 50), n(32, 53), n(56, 60), n(60, 62)])])
  c.from = 'pad'
  return given(4, [a, c])
}
test('267.01 an inaudible source must never displace the theme', () => {
  const hi = lane('strings', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(4 * i, 68 + (i % 6))),
    ),
  ])
  const low = lane('cello', [
    clip(
      0,
      64,
      Array.from({ length: 32 }, (_, i) => n(2 * i, 48 + (i % 5))),
    ),
  ])
  for (const silent of [
    makeLane('lead'),
    { ...makeLane('mix'), mute: true, clips: [makeClip(0, 64)] },
    { ...makeLane('violin'), musicalRole: 'melody' as const },
  ]) {
    const p = given(4, [low, hi, silent])
    assert.equal(scoreMap(p).parts.find((x) => x.id === hi.id)?.role, 'melody')
    for (const q of run(p, '保留主旋律，伴奏更稀'))
      assert.deepEqual(q.production!.timeline!.lanes[1], p.production!.timeline!.lanes[1])
  }
})
test('267.02,04 do not touch and leave empty have opposite contracts', () => {
  const p = group(),
    tail = (q: Project) => q.production!.timeline!.lanes[1].clips[0].notes.filter((n) => n.step >= 56)
  for (const sign of ['，', '。', '；'])
    for (const action of ['不动', '留白']) {
      const s = '最后两小节让大提琴回应钢琴' + sign + '最后两拍' + action
      const qs = run(p, s)
      assert.ok(qs.length)
      for (const q of qs) assert.deepEqual(tail(q), action === '不动' ? tail(p) : [])
    }
})
test('267.05–07 units, incomplete fields, relative width and restoring an insert', () => {
  assert.deepEqual(parseSettings('frequency 2 kHz gain -3 dB Q1.2'), { frequency: 2000, gain: -3, q: 1.2 })
  assert.deepEqual(parseSettings('ratio 4:2 attack 0.02 s release 150 ms'), {
    ratio: 2,
    attack: 20,
    release: 150,
  })
  assert.throws(() => parseSettings('frequency 2 kHz gain -3'))
  assert.throws(() => parseSettings('ratio 4:0'))
  assert.equal(mixRequest('Make lead stereo width narrower by 30%')?.amount, -0.3)
  const q = run(group(), 'Set piano slot 1 to 40%')[0]
  const changed = run(q, 'Set piano slot 1 gain -4 dB')[0]
  const m = run(changed, 'Set piano slot 1 to 65%')[0].production!.timeline!.lanes[0].moves![0]
  assert.equal(m.amount, 0.65)
  assert.equal(m.settings?.gain, -4)
})

import { conductorPhrase } from '../src/song-render.ts'
import { conductor } from '../src/conductor.ts'
test('267.08 performance and diagnostic breathe in conductor time, even across a held note', () => {
  for (const bpm of [60, 180]) {
    const c = clip(
      0,
      64,
      Array.from({ length: 8 }, (_, i) => n(i * 8, 71, 8)),
    )
    const l = lane('winds', [c])
    l.breathSeconds = 6
    const p = given(4, [l])
    p.production!.timeline!.changes = [{ bar: 0, bpm, unit: 4, beats: 4 }]
    const { notes } = conductorPhrase(l, c, c.notes, 0.125, conductor(p.production!.timeline!, 120))
    assert.deepEqual(
      phrased(notes, l, 0.125)
        .filter((h) => h.inhale && h.t > 0)
        .map((h) => h.t),
      bpm === 60 ? [6, 12] : [],
    )
    assert.equal(playability(p)[0].breath, bpm === 60 ? 2 : 0)
  }
  const h = lane('winds', [clip(0, 160, [n(0, 71, 160)])])
  h.breathSeconds = 6
  assert.deepEqual(
    phrased(h.clips[0].notes, h, 0.125)
      .filter((x) => x.inhale)
      .map((x) => x.t),
    [0, 6, 12, 18],
  )
  assert.equal(playability(given(10, [h]))[0].breath, 3)
})
test('267 independent evaluator rejects deleting a protected note', () => {
  const p = group(),
    q = run(p, '最后两小节让大提琴回应钢琴，最后两拍留白')[0]
  assert.ok(
    auditWords(p, '最后两小节让大提琴回应钢琴，最后两拍不动', noteView(p, changes(p, q))).violations.length,
  )
})
test('A transposed theme passing to a second part is protected in the answer bar', () => {
  const lead = lane('piano', [clip(0, 48, [n(0, 62), n(4, 65), n(8, 64), n(12, 70)])])
  lead.musicalRole = 'melody'
  const answer = lane('strings', [clip(0, 48, [n(16, 50), n(20, 53), n(24, 52), n(28, 58)])])
  const p = given(3, [lead, answer]),
    m = scoreMap(p).music
  assert.equal(m.themeTransfers[0].from, lead.id)
  assert.equal(m.themeTransfers[0].to, answer.id)
  assert.equal(m.themeTransfers[0].transpose, -12)
  assert.deepEqual(m.leadByBar[1], [answer.id])
  assert.ok(m.form.every((f) => f.peakBar >= f.from && f.peakBar <= f.to))
  answer.musicalRole = 'accompaniment'
  assert.equal(scoreMap(given(3, [lead, answer])).music.themeTransfers.length, 0)
})
test('Guitar fingering checks the direction of a hammer-on and a pull-off', () => {
  const g = (pitch: number, style: 'hammer' | 'pull') =>
    playability(
      given(1, [
        lane('guitar', [
          clip(0, 16, [
            { ...n(0, 67), stringNo: 6 },
            { ...n(2, pitch), style, stringNo: 6 },
          ]),
        ]),
      ]),
    )[0].technique
  assert.equal(g(64, 'hammer'), 1)
  assert.equal(g(69, 'pull'), 1)
  assert.equal(g(69, 'hammer'), 0)
})

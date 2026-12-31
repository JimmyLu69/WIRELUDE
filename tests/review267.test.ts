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
    { ...makeLane('lead'), clips: [{ ...makeClip(0, 32), patternNotes: { lead: [] } }] },
    {
      ...makeLane('lead'),
      clips: [makeClip(0, 32)],
      automation: [
        { step: 0, value: 0 },
        { step: 32, value: 0 },
      ],
    },
    {
      ...lane('violin', [clip(0, 32, [n(0, 76)])]),
      musicalRole: 'melody' as const,
      automation: [{ step: 0, value: 0 }],
    },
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
  const held = structuredClone(lead)
  held.clips[0].notes[3].length = 20
  const sustained = scoreMap(given(3, [held, answer])).music
  assert.deepEqual(sustained.leadByBar[1], [held.id])
  assert.deepEqual(sustained.themeTransfers, [])
  answer.musicalRole = 'accompaniment'
  assert.equal(scoreMap(given(3, [lead, answer])).music.themeTransfers.length, 0)
})
test('268 empty source patterns and closed group automation cannot displace a melodic part', () => {
  const hi = lane('strings', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(4 * i, 69 + (i % 6))),
    ),
  ])
  const lo = lane('cello', [
    clip(
      0,
      64,
      Array.from({ length: 32 }, (_, i) => n(2 * i, 48 + (i % 5))),
    ),
  ])
  const l = lane('lead', [makeClip(0, 32)])
  const p = given(4, [hi, lo, l])
  p.tracks.find((t) => t.id === 'lead')!.notes = []
  assert.deepEqual(scoreMap(p).melodySelection?.ids, [hi.id])
  const bus = makeLane('group')
  bus.automation = [
    { step: 0, value: 0 },
    { step: 32, value: 0 },
  ]
  l.parent = bus.id
  assert.deepEqual(scoreMap(given(4, [bus, hi, lo, l])).melodySelection?.ids, [hi.id])
  bus.automation[1].value = 1
  assert.equal(scoreMap(given(4, [bus, hi, lo, l])).melodySelection, undefined)
})

test('muting a group or reassigning a muted instrument cannot steal the melody', () => {
  const upper = lane('strings', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(i * 4, 70 + (i % 6))),
    ),
  ])
  const lower = lane('cello', [
    clip(
      0,
      64,
      Array.from({ length: 32 }, (_, i) => n(i * 2, 48 + (i % 6), 1)),
    ),
  ])
  const bus = makeLane('group')
  const muted = lane('violin', [clip(0, 64, [n(8, 74), n(20, 78)])])
  muted.parent = bus.id
  muted.musicalRole = 'melody'
  const check = () => scoreMap(given(4, [bus, upper, lower, muted])).melodySelection?.ids
  assert.deepEqual(check(), [muted.id])
  const move = { kind: 'mute', amount: 1, part: 'pad', from: 0, to: 64 } as const
  muted.moves = [move]
  assert.deepEqual(check(), [upper.id])
  muted.moves = []
  bus.moves = [move]
  assert.deepEqual(check(), [upper.id])
  bus.moves = [{ ...move, to: 16 }]
  assert.deepEqual(check(), [muted.id])
})

test('268 insert fields survive punctuation and omitted leading zeroes, and omissions fail review', () => {
  const request = 'Set piano slot 1 frequency: 2 kHz gain -3 dB Q: 1.2'
  assert.deepEqual(parseSettings(request), { frequency: 2000, gain: -3, q: 1.2 })
  assert.deepEqual(parseSettings('ratio: 4:2 attack .02 s release：150 ms'), {
    attack: 20,
    release: 150,
    ratio: 2,
  })
  assert.throws(() => parseSettings('Q 1.2 gain -3 dB gain +6'))
  assert.throws(() => parseSettings('gain -3 dB Q1.2.8'))
  assert.throws(() => parseSettings('gain -3 dB frequency:'))
  assert.throws(() => parseSettings('gain -3 dB Q:'))
  const p = group()
  for (const missing of ['frequency: 2 kHz', 'Q: 1.2']) {
    const q = run(p, request.replace(missing, ''))[0]
    const rows = noteView(p, changes(p, q))
    assert.ok(auditWords(p, request, rows).violations.length)
    assert.ok(auditWords(p, request.replace(' Q:', ', Q:'), rows).violations.length)
  }
})

test('independent review rejects missing insert controls and accepts equivalent units', () => {
  for (const [kind, request, drop] of [
    ['equalizer', 'gain -3 dB Q: 1.2 frequency 2 kHz', 'gain -3 dB'],
    ['compressor', 'threshold -26 dB ratio 4:2 attack 20 ms release 150 ms', 'threshold -26 dB'],
    ['compressor', 'threshold -26 dB ratio 4:2 attack 20 ms release 150 ms', 'ratio 4:2'],
    ['tapDelay', 'delay time 500 ms feedback 40%', 'feedback 40%'],
    ['tapDelay', 'delay time 500 ms feedback 40%', 'delay time 500 ms'],
    ['fdn', 'decay 1.5 s frequency 2 kHz', 'decay 1.5 s'],
  ] as const) {
    const p = group()
    p.production!.timeline!.lanes[0].chain = [{ kind, amount: 0.65 }]
    const text = 'Set piano slot 1 ' + request
    const check = (value: string) => auditWords(p, text, noteView(p, changes(p, run(p, value)[0]))).violations
    assert.deepEqual(check(text.replace('500 ms', '0.5 s').replace('4:2', '2:1')), [], text)
    assert.ok(check(text.replace(drop, '')).length, drop)
  }
})

test('268 breath cuts interpolate pitch, tone and pressure on both sides', () => {
  const note = {
    ...n(0, 69, 96),
    expression: [
      { at: 0, bend: 0, pressure: 0, tone: 1 },
      { at: 96, bend: 4, pressure: 1, tone: 0 },
    ],
  }
  const wind = lane('winds', [clip(0, 96, [note])])
  wind.breathSeconds = 6
  const hits = phrased([note], wind, 0.125)
  const middle = { bend: 2, pressure: 0.5, tone: 0.5 }
  assert.deepEqual(hits[0].expression?.at(-1), { at: 6, ...middle })
  assert.deepEqual(hits[1].expression?.[0], { at: 0, ...middle })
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

import { advise } from '../src/committee.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { applyEdits, parseEdits, validateProject } from '../src/core.ts'
import {
  initialSong,
  makeLane,
  makeClip,
  performanceClips,
  type PerformanceNote,
  type Lane,
} from '../src/production.ts'
import { directorPlan, branchSet } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'
import { auditWords } from '../src/intent-check.ts'
import { scoreMap } from '../src/score-map.ts'
import { qualityCard } from '../src/music-quality.ts'
import { playability } from '../src/feasibility.ts'
import { phrased } from '../src/players.ts'
import { transientCounter } from '../src/output-safety.ts'
import { thematicContext } from '../src/music-context.ts'
import { stereoAdvice } from '../src/stereo-advice.ts'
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
test('265.01–04 recheck written bounds, conjunctive parts, missing and negated targets', () => {
  const p = given(4)
  for (const s of [
    'Do not change anything before bar three, denser drums',
    '最后两小节让底鼓更密，踩镲更稀',
  ]) {
    const options = run(p, s)
    assert.equal(options.length, 3)
    for (const v of options) {
      const rows = noteView(p, changes(p, v))
      assert(rows.length > 0 && rows.every((r) => r.step != null && r.step >= 32 && r.track === 'drums'))
      assert.deepEqual(auditWords(p, s, rows).violations, [])
      assert(auditWords(p, s, [{ ...rows[0], step: 4 }]).violations.length)
    }
  }
  const long = given(16)
  assert(
    directorPlan(long, 'Do not change anything before bar eight, denser drums').every(
      (x) => x.protectedBars?.length === 7,
    ),
  )
  for (const s of ['Give the theremin more variation', 'No saturation on the bass'])
    assert.throws(() => run(p, s))
})
test('265.05–07 absolute automation replaces in place, selected inserts retain wet level', () => {
  const lead = lane('piano', [clip(0, 64, [n(0), n(9)])])
  lead.from = 'lead'
  lead.chain = [{ kind: 'equalizer', amount: 0.65, gain: 3, frequency: 800, q: 1 }]
  const p = given(4, [lead])
  const x = 'Set the lead low-pass to 2 kHz'
  const a = run(p, x)[0]
  assert.throws(() => run(a, x), /Already set/)
  const b = run(a, '把主旋律的低通从2kHz调到8kHz')[0]
  const moves = b.production!.timeline!.lanes[0].moves!
  assert.equal(moves.length, 1)
  assert.equal(moves[0].frequency, 8000)
  assert(Math.abs(directorPlan(p, 'Set lead stereo width to 70%')[0].mixer!.amount + 0.3) < 1e-8)
  const slot = 'Set piano slot 1 frequency 2 kHz gain -3 dB Q 1.2'
  const q = run(p, slot)[0],
    m = q.production!.timeline!.lanes[0].moves![0]
  assert.deepEqual(m.settings, { frequency: 2000, gain: -3, q: 1.2 })
  assert.equal(m.amount, 0.65)
  assert.throws(() => run(q, slot), /Already set/)
  const next = run(q, 'Set piano slot 1 gain -5 dB')[0].production!.timeline!.lanes[0].moves!
  assert.equal(next.length, 1)
  assert.deepEqual(next[0].settings, { frequency: 2000, gain: -5, q: 1.2 })
  assert.throws(() => run(p, 'Set piano slot 1 attack 5 ms'))
})
test('265.09–11 automation gaps, shared breath threshold and visible register limits', () => {
  const l = lane('violin', [clip(0, 48, [n(8, 60, 36), n(8, 64, 36), n(8, 67, 36)])])
  l.automation = [
    { step: 0, value: 1 },
    { step: 15.99, value: 1 },
    { step: 16, value: 0 },
    { step: 32, value: 0 },
    { step: 32.01, value: 1 },
  ]
  const h = scoreMap(given(3, [l])).music.harmony
  assert(h[0].chord && !h[1].chord && h[2].chord)
  for (const g of [1, 1.25, 1.5]) {
    const notes = Array.from({ length: 12 }, (_, i) => n(i * 8, 71, [3, 7].includes(i) ? 8 - g : 8))
    const wind = lane('winds', [clip(0, 96, notes)])
    wind.breathSeconds = 6
    wind.style = 'legato'
    assert.equal(playability(given(6, [wind]))[0].breath, g < 1.5 ? 1 : 0)
    assert.equal(
      phrased(notes, wind, 0.125).some((x) => x.inhale && x.t === 6),
      g < 1.5,
    )
  }
  for (const type of ['winds', 'pipe'] as const) {
    const result = playability(given(1, [lane(type, [clip(0, 16, [n(0, 21), n(8, 108)])])]))[0]
    assert(result.rangeChecked && result.range === 2)
  }
})
test('theme scoring sees added notes and a response preserves caller and drums', () => {
  const lead = lane('piano', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(i * 4, [60, 64, 67, 65][i % 4], 2)),
    ),
  ])
  lead.from = 'lead'
  lead.chain = [{ kind: 'equalizer', amount: 0.65, gain: 3, frequency: 800, q: 1 }]
  const cello = lane('cello', [clip(0, 64, [n(0, 48, 2), n(16, 50, 2), n(32, 53, 2)])])
  cello.from = 'pad'
  const drums = lane('rustykit', [clip(0, 64, [n(0, 36, 1), n(8, 38, 1)])])
  const band = given(4, [lead, cello, drums])
  const answer = '最后两小节让大提琴回应钢琴，保留原来的旋律动机，鼓不要动，最后两拍留白'

  const versions = run(band, answer)
  assert.equal(versions.length, 3)
  for (const v of versions) {
    const out = v.production!.timeline!.lanes
    assert.deepEqual(out[0], band.production!.timeline!.lanes[0])
    assert.deepEqual(out[2], band.production!.timeline!.lanes[2])
    assert(out[1].clips[0].notes.every((a) => a.step + a.length <= 56))
  }
  assert(run(band, 'auto').length > 0)
  const notes = [60, 64, 67, 62, 65, 69, 67, 60].map((q, i) => n(i * 4, q))
  const piano = lane('piano', [clip(0, 32, notes)])
  piano.from = 'lead'
  const p = given(2, [piano]),
    q = structuredClone(p)
  for (const a of notes) q.production!.timeline!.lanes[0].clips[0].notes.push(n(a.step + 2, 96, 1))
  const theme = qualityCard(q, scoreMap(p), scoreMap(q), 100, 100).melody.themes[0]
  assert.equal(theme.precisionPct, 50)
  assert.equal(theme.recallPct, 100)
  assert.equal(theme.noteF1Pct, 67)
  assert.equal(theme.intervalPct, 0)
  assert(thematicContext(scoreMap(band)).repeats > 0)
})
test('restrike, phrase continuity and cross-block impulse diagnostics', () => {
  const l = lane('feltkeys', [clip(0, 16, [n(12)]), clip(16, 16, [n(0)])])
  l.touch = 0.7
  l.pedal = 1
  l.continuePhrase = true
  const [c] = performanceClips(l)
  const hits = phrased(c.notes, l, 0.125)
  assert.equal(hits[1].t, 2)
  assert((hits[0].damper ?? 1) < 0.3)
  assert.equal(l.clips[0].notes.length, 1)
  l.clips[1].fadeIn = 1
  assert.equal(performanceClips(l).length, 2)
  const detect = transientCounter()
  assert.equal(detect(Float32Array.of(0, 0.9), 0), 0)
  assert.equal(detect(Float32Array.of(0.01, 0), 0), 1)
})
test('moving upper line or assigned solo is protected independently of instrument family', async () => {
  const low = lane('cello', [
    clip(
      0,
      192,
      Array.from({ length: 96 }, (_, i) => n(i * 2, 47 + (i % 3), 2)),
    ),
  ])
  const high = lane('strings', [
    clip(
      0,
      192,
      Array.from({ length: 40 }, (_, i) => n(i * 4, 72 + (i % 6), 2)),
    ),
  ])
  const drums = lane('drumRoom', [
    clip(
      0,
      192,
      Array.from({ length: 24 }, (_, i) => n(i * 8, 36, 1)),
    ),
  ])
  const p = given(12, [low, high, drums])
  const s = scoreMap(p)
  assert.deepEqual(
    s.music.melody.map((v) => v.id),
    [high.id],
  )
  const versions = run(p, '保留主旋律，伴奏更稀')
  assert(versions.length > 0)
  for (const v of versions)
    assert.deepEqual(v.production!.timeline!.lanes[1], p.production!.timeline!.lanes[1])
  const manual = structuredClone(p)
  manual.production!.timeline!.lanes[0].from = 'pad'
  manual.production!.timeline!.lanes[1].from = 'lead'
  manual.production!.timeline!.lanes[0].musicalRole = 'melody'
  assert.deepEqual(
    scoreMap(validateProject(manual)).music.melody.map((v) => v.id),
    [low.id],
  )
  const hits = Array.from({ length: 5 }, (_, i) => n(144 + i * 4, 61))
  const lines = [
    lane('guitar', [clip(0, 192, hits)]),
    lane('piano', [clip(0, 192, hits)]),
    lane('drumRoom', [clip(0, 192, [...hits.map((v) => ({ ...v, pitch: 36 })), n(168, 42)])]),
  ]
  const stop = given(12, lines)
  const info = scoreMap(stop)
  assert.equal(info.music.ending?.hits, 5)
  assert.equal(info.music.ending?.laterOnsets, 1)
  const advice = await advise(stop, info, { goal: 'natural' })
  assert(advice.some((v) => v.evidence.includes('5 shared hits')))
})
test('fractional tempo, correction hints and advisory stereo positioning', () => {
  assert.equal(applyEdits(demoProject(), parseEdits([{ op: 'project', bpm: 93.75 }])).bpm, 93.75)
  assert.throws(() => parseEdits([{ op: 'project', set: { bpm: 90 } }]), /Allowed fields.*Example.*bpm/)
  assert.throws(
    () => parseEdits([{ op: 'track', track: 'lead', set: { volumee: 0.5 } }]),
    /Did you mean volume/,
  )
  const p = given(2, [lane('archtop', [clip(0, 32, [n(3)])]), lane('guitar', [clip(0, 32, [n(3)])])])
  assert.equal(stereoAdvice(p, 0.96).length, 1)
  assert.equal(stereoAdvice(p, 0.55).length, 0)
})

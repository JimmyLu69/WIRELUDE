import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { initialSong, makeLane, makeClip } from '../src/production.ts'
import { branchSet } from '../src/arrange.ts'
import { advise, ordered } from '../src/committee.ts'
import { scoreMap } from '../src/score-map.ts'
import { changes, selectedEdits, noteView } from '../src/cherry.ts'
import { mergeVersion } from '../src/versions.ts'
import { playability } from '../src/playability.ts'
import { region } from '../src/voices-regions.ts'
import { zoneSelector } from '../src/zone-select.ts'
import { inspectBank } from '../src/voices-bank-files.ts'
import { makeStage } from '../src/stage-dsp.ts'
import { audibleDifference } from '../src/audible.ts'
import { PatternCache } from '../src/song-render.ts'

test('Detailed arrangement reviews preserve untouched notes and group selected edits by bar', () => {
  const p = demoProject()
  const e = { op: 'transpose' as const, track: 'lead' as const, from: 0, to: 16, semitones: 1 }
  const next = applyEdits(p, [e])
  const bars = changes(p, next)
  const rows = noteView(p, bars)
  assert.equal(bars.length, 1)
  assert(rows.length > 2)
  assert.deepEqual(applyEdits(p, selectedEdits(p, rows)), next)
  const one = applyEdits(p, selectedEdits(p, [rows[0]]))
  assert.equal(noteView(p, changes(p, one)).length, 1)
})
function session() {
  const p = demoProject()
  p.production = { master: [], timeline: initialSong(p) }
  return validateProject(p)
}
test('Form, chorus occurrence, bars and parts intersect without changing the melody', async () => {
  const p = session(),
    s = scoreMap(p)
  const params = {
    strategy: 'create_variations',
    goal: 'natural',
    section: 'chorus',
    lastBar: 12,
    parts: ['drums', 'lead'],
    preserveMelody: true,
  } as const
  const plans = ordered(await advise(p, s, { ...params, parts: ['drums', 'lead'] }))
  assert.equal(plans.length, 3)
  const after = applyEdits(p, plans[0].edits)
  const rows = changes(p, after)
  assert(
    rows.length > 5 && rows.every((r) => r.track === 'drums' && r.clip && r.step! >= 128 && r.step! < 192),
  )
  assert.deepEqual(applyEdits(p, selectedEdits(p, rows)), after)
  const one = applyEdits(p, selectedEdits(p, [rows[0]]))
  assert.equal(changes(p, one).length, 1)
  await assert.rejects(advise(p, s, { ...params, parts: ['drums'], occurrence: 8 }), /matching section/)
})
test('Local arrangement requests save siblings and merge independent voices in one clip', () => {
  const p = session()
  const make = (brief: string) => branchSet([], p, 3, 'Agent', 'Edit', brief)
  const a = make('保留主旋律，给最后四小节的鼓做三个版本')
  const en = make('Keep the melody, redo the last four bars of drums')
  assert.deepEqual(
    en.tree.slice(1).map((v) => v.project),
    a.tree.slice(1).map((v) => v.project),
  )
  assert.throws(() => make('Vary the last seventeen bars of drums'))
  const b = make('Keep the melody. Vary bass in bars 13-16')
  assert.equal(a.branches.length, 3)
  assert.equal(new Set(a.branches.map((v) => v.parent)).size, 1)
  for (const v of a.tree.slice(1)) {
    const picks = changes(p, v.project)
    assert(picks.length && picks.every((x) => x.step! >= 192 && x.track === 'drums'))
  }
  const base = a.tree[1].project
  const merged = mergeVersion(p, b.tree[1].project, base)
  assert.equal(merged.conflicts.length, 0)
  assert.deepEqual(
    new Set(changes(p, applyEdits(base, merged.edits)).map((r) => r.track)),
    new Set(['drums', 'bass']),
  )
  assert(mergeVersion(p, a.tree[2].project, base).conflicts.length)
  p.tracks[0].locked = true
  assert.throws(() => make('Vary drums in bars 13-16'))
})
test('WAV layers, release, round robin and previous-key legato selection', async () => {
  const files = ['C4_v1_rr1', 'C4_v1_rr2', 'C4_v2', 'C4_rel', 'D4', 'D4_from60'].map(
    (k) => new File(['x'], k + '.wav'),
  )
  const { map } = await (await inspectBank(files)).load(0)
  const select = zoneSelector(map.zones)
  assert.equal(select(60, 25).sustain[0].order, 1)
  assert.equal(select(60, 25).sustain[0].order, 2)
  const mix = select(60, 64)
  assert.equal(mix.sustain.length, 2)
  assert(Math.abs([...mix.levels.values()].reduce((s, x) => s + x * x, 0) - 1) < 1e-6)
  assert.equal(mix.released.length, 1)
  assert.equal(select(62, 100, 60).recorded, true)
  assert.equal(select(62, 100, 64).recorded, false)
  const p = session(),
    l = makeLane('sample')
  l.bank = map
  l.style = 'legato'
  l.clips = [
    {
      ...makeClip(0, 16),
      notes: [60, 62].map((pitch, i) => ({ step: i * 4, length: 4, pitch, velocity: 0.8 })),
    },
  ]
  p.production!.timeline!.lanes = [l]
  assert.equal(playability(validateProject(p)).transitions.recorded, 1)
  assert.equal(zoneSelector([region('one')])(60, 50).recorded, false)
})
test('Stereo adaptive resonance reduces a persistent peak, preserving the stereo ratio', () => {
  const x = Float32Array.from({ length: 24000 }, (_, i) => 0.45 * Math.sin((2 * Math.PI * i * 1200) / 48000))
  const y = x.map((n) => n * 0.5)
  makeStage(48000, { kind: 'adaptiveNotch', amount: 1, frequency: 1200 })(x, y, x.length)
  assert(x.every((n, i) => Math.abs(n - 2 * y[i]) < 1e-6))
  assert(Math.max(...x.slice(-4800)) < 0.29)
})
test('A level-only render is excluded, a changed tail is located', () => {
  const signal = (gain: number, change = 0) => ({
    length: 96000,
    sampleRate: 48000,
    duration: 2,
    numberOfChannels: 1,
    getChannelData: () =>
      Float32Array.from({ length: 96000 }, (_, i) => gain * Math.sin(i * 0.04) + (i > 80000 ? change : 0)),
  })
  assert(!audibleDifference(signal(0.1), signal(0.2)).changed)
  assert(audibleDifference(signal(0.1), signal(0.1, 0.07)).changed)
})
test('Playback coalesces parallel work, evicts cold buffers and retries rejected loads', async () => {
  const cache = new PatternCache(64)
  let calls = 0
  const render = async () => {
    calls++
    return { length: 8, numberOfChannels: 2 } as AudioBuffer
  }
  await Promise.all([cache.get('a', render), cache.get('a', render)])
  assert.equal(calls, 1)
  await cache.get('b', render)
  await cache.get('a', render)
  assert.equal(calls, 3)
  await assert.rejects(
    cache.get('bad', async () => {
      throw Error('bad')
    }),
  )
  await cache.get('bad', render)
  assert.equal(calls, 4)
})

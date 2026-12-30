import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExtraPanel } from '../src/ExtraPanel.tsx'
import {
  activeBars,
  coefficients,
  editPlan,
  extraAudioSpecs,
  leaderFor,
  stemPlan,
} from '../src/extra-events.ts'
import { eventSpecs, processEvents } from '../src/events.ts'
import type { Patch, PatchNode } from '../src/patchTypes.ts'
import type { Project } from '../src/types.ts'

function make(kind: string, overrides: Record<string, number> = {}, text = ''): PatchNode {
  const spec = extraAudioSpecs[kind] ?? eventSpecs[kind]
  const initial = Object.fromEntries(Object.entries(spec.params).map(([key, p]) => [key, p.initial]))
  return { id: kind, kind, x: 0, y: 0, params: { ...initial, ...overrides }, text }
}

test('Diatonic degree sections interpret relative inversions, durations and rests', () => {
  const chord = make('chaosEngine', { spacing: 2, gate: 1 }, 'I/1*2 . V\nVI')
  const ctx = { steps: 8, tracks: [], cycle: 0, bpm: 120, side: [] }
  const run = () => processEvents(chord, [], ctx)
  assert.deepEqual(
    run().map((n) => [n.step, n.pitch, n.length]),
    [
      [0, 60, 4],
      [0, 52, 4],
      [0, 55, 4],
      [6, 55, 2],
      [6, 59, 2],
      [6, 62, 2],
    ],
  )
  chord.params.section = 1
  assert.deepEqual(
    run()
      .slice(0, 3)
      .map((n) => n.pitch),
    [57, 60, 64],
  )
  chord.params.section = 2
  assert.deepEqual(run(), [])
  chord.params.section = 0
  chord.params.chaos = 1
  assert.notEqual(run()[0].pitch, 60)
  assert.deepEqual(run(), run())
  chord.text = 'invalid . 42'
  assert.deepEqual(run(), [])
})

test('Producer measures the selection in project meter and skips only requested bars', () => {
  const n = make('producer', { start: 0.25, length: 1, bars: 4 }, '2 4 9 invalid 4')
  const plan = editPlan(n, { nodes: [], cables: [], beats: 6, beatUnit: 8 }, 8, 96)
  assert.equal(plan.start, 2)
  assert.equal(plan.sourceBar, 1.5)
  assert.equal(plan.tempo, 120)
  assert.equal(plan.rate, 0.8)
  assert.deepEqual(plan.bars, [1, 3])
  assert.deepEqual(activeBars({ ...n, text: '1 2 3 4' }), [])
  n.params.fit = 0
  assert.equal(editPlan(n, { nodes: [], cables: [] }, 8, 60).rate, 1)
})

test('Stem followers share phase, speed, group controls and transport seeks, with local mute and trim', () => {
  const master = make('controllingSong', {
    group: 2,
    from: 2,
    bars: 2,
    sourceBpm: 60,
    speed: 0.5,
    groupLevel: 0.4,
    loop: 1,
  })
  const child = make('followingSong', { group: 2, trim: 20 })
  const patch: Patch = { nodes: [child, make('controllingSong'), master], cables: [], beats: 3, beatUnit: 4 }
  assert.equal(leaderFor(child, patch), master)
  const lead = stemPlan(master, patch, 120, 56)!
  const follow = stemPlan(child, patch, 120, 56)!
  assert.deepEqual(lead, { start: 3, seconds: 6, speed: 1, phase: 1, gain: 0.4, loop: true })
  assert.deepEqual(follow, { ...lead, start: 3.02 })
  child.params.mute = 1
  assert.equal(stemPlan(child, patch, 120, 56), undefined)
  assert.deepEqual(stemPlan(master, patch, 120, 56), lead)
  child.params.mute = 0
  master.params.loop = 0
  assert.equal(stemPlan(child, patch, 120, 56), undefined)
  master.params.play = 0
  assert.equal(stemPlan(child, patch, 120, 0), undefined)
  master.bypass = true
  assert.equal(leaderFor(child, patch), undefined)
})

test('Harmonic bank bounds energy, responds to narrow peaks, and honors manual mutes', () => {
  const n = make('razor', { partials: 320, even: -0.3, peak1: 5, gain1: 12, width1: 0.1 }, '0 1 1 0')
  const c = coefficients(n)
  assert.equal(c.length, 321)
  assert.equal(c[1], 0)
  assert.ok(c[2] < 0)
  assert.equal(Math.abs(c[4]), 0)
  assert.ok(c[5] > c[3])
  assert.ok(Math.abs(c.reduce((s, f) => s + Math.abs(f), 0) - 1) < 1e-6)
  const muted = coefficients(make('razor', { partials: 2 }, '0 0'))
  assert.ok(muted.every((v) => v === 0))
})

test('Inspector renders without an audio context until a recording is chosen', () => {
  const render = (node: PatchNode) =>
    renderToStaticMarkup(
      createElement(ExtraPanel, {
        node,
        set: () => {},
        patch: { nodes: [node], cables: [] },
        project: { bpm: 120 } as Project,
      }),
    )
  assert.equal(render(make('razor')).match(/aria-label="Partial /g)?.length, 16)
  assert.match(render(make('followingSong')), /No active stem leader/)
  assert.match(render(make('producer')), /Choose a recording/)
  assert.match(render(make('chaosEngine')), /Section A/)
  assert.equal(render(make('noteGrid')), '')
})

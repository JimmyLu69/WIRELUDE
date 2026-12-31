import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { audibleLanes, initialSong, makeLane } from '../src/production.ts'
import { branchSet } from '../src/arrange.ts'
import { changes } from '../src/cherry.ts'
import { partDiff, pickParts } from '../src/history-parts.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { mergeVersion } from '../src/versions.ts'
import { makeStage } from '../src/stage-dsp.ts'
import { cutScore } from '../src/cuts.ts'
import { theme, variation } from '../src/taste.ts'
import { playability } from '../src/feasibility.ts'
import { wasm, scalarWasm } from '../src/kernel-wasm.ts'
const x = demoProject()
x.production = { master: [], timeline: initialSong(x) }
const p = validateProject(x)
const variants = (text: string) =>
  branchSet([], p, 0, 'A', 'test', text)
    .tree.slice(1)
    .map((t) => t.project)
test('Negative ranges subtract from every take, prohibited actions never invert', () => {
  for (const instruction of ['不要动第 2 小节，鼓密一点', 'Do not change bar 2, more drums']) {
    for (const q of variants(instruction)) {
      const rows = changes(p, q)
      assert(rows.length > 0)
      assert(rows.every((r) => r.track === 'drums' && (r.step! < 16 || r.step! >= 32)))
    }
  }
  for (const instruction of ['贝斯不要调低 3 dB', '不要改鼓', 'Do not raise the bass'])
    assert.throws(() => variants(instruction))
})
test('Starting at a bar is scope, with no implicit fade, truncation or entrance', () => {
  for (const text of ['从第9小节开始把贝斯降低3 dB', 'Lower bass by 3 dB starting at bar 9']) {
    for (const q of variants(text)) {
      const rows = changes(p, q)
      assert(rows.length)
      assert(rows.every((r) => r.track === 'bass' && r.step! >= 128))
      assert.equal(new Set(rows.map((r) => Math.floor(r.step! / 16))).size, 8)
      const lane = q.production!.timeline!.lanes[0]
      assert(lane.clips.slice(1).every((c) => c.patternNotes!.bass!.every((n) => n.trimDb === -3)))
    }
  }
})
test('Audible stems respect muted and solo ancestor groups and VCA', () => {
  const all = [makeLane('drums'), makeLane('bass'), makeLane('group'), makeLane('group')]
  const [d, b, g, h] = all
  d.parent = g.id
  g.parent = h.id
  h.mute = true
  assert.deepEqual(audibleLanes(all), [b])
  h.mute = false
  h.solo = true
  assert.deepEqual(audibleLanes(all), [d])
  h.solo = false
  b.mute = true
  d.vca = b.id
  assert.deepEqual(audibleLanes(all), [])
})
test('Selective recall preserves routing, source, and offsets', () => {
  const base = structuredClone(p),
    lanes = base.production!.timeline!.lanes
  lanes.push(makeLane('group'), makeLane('group'), makeLane('group'))
  const remote = structuredClone(base)
  Object.assign(remote.production!.timeline!.lanes[0], {
    parent: lanes[1].id,
    send: lanes[2].id,
    vca: lanes[3].id,
    from: 'lead',
    voiceOffsets: [0, 7],
  })
  const rows = partDiff(base, remote)
  assert.deepEqual(rows.map((r) => r.kind).sort(), ['Routing', 'Tone'])
  const result = applyEdits(base, pickParts(base, rows))
  assert.deepEqual(result.production, remote.production)
})
test('Automation points merge by step and reject overlaps atomically', () => {
  const local = structuredClone(p),
    target = structuredClone(p)
  const points = (q: typeof p) => q.production!.timeline!.lanes[0].automation
  points(local).push({ step: 3, value: 0.5 })
  points(target).push({ step: 8, value: 0.1 })
  const m = mergeVersion(p, target, local)
  assert.deepEqual(m.conflicts, [])
  assert.deepEqual(points(applyEdits(local, m.edits)), [...points(local), ...points(target)])
  points(target).push({ step: 3, value: 0.1 })
  const c = mergeVersion(p, target, local)
  assert.equal(c.edits.length, 0)
  assert(c.conflicts[0].endsWith('automation@3'))
  for (const side of ['local', 'remote'] as const) {
    const m = mergeVersion(p, target, local, { [c.conflicts[0]]: side })
    assert.deepEqual(m.conflicts, [])
    const result = points(applyEdits(local, m.edits))
    assert.equal(result.length, 2)
    assert.equal(result[0].value, side === 'local' ? 0.5 : 0.1)
  }
})
test('Sidechain match responds independently to depth and band offsets', () => {
  const x = Float32Array.from({ length: 8192 }, (_, i) => 0.2 * Math.sin(0.13 * i)),
    key = x.map((v) => v * 0.1)
  function measure(depth: number, gain: number) {
    const y = x.slice()
    makeStage(48000, { kind: 'spectralMatch', key: 'ref', amount: 1, depth, bands: Array(8).fill(gain) })!(
      y,
      x.slice(),
      y.length,
      key,
      key,
    )
    return y.slice(-2048).reduce((a, v) => a + v * v, 0)
  }
  assert(measure(1, 0) < measure(0, 0) * 0.5)
  assert(measure(0.7, 5) > measure(0.7, 0) * 2)
})
test('Character variations keep the source and add three distinct parts', () => {
  const line = theme(p, 'Captain')
  const takes = ([0, 1, 2] as const).map((i) =>
    applyEdits(p, variation(p, line, i)).production!.timeline!.lanes.at(-1)!,
  )
  assert.equal(new Set(takes.map((v) => v.source)).size, 3)
  assert.equal(p.production!.timeline!.lanes.length, 1)
  assert(takes.every((v) => v.clips[0].notes.length > 0))
})
test('Feasibility reports range, string collisions and running out of breath', () => {
  const q = structuredClone(p),
    l = makeLane('guitar'),
    b = makeLane('winds')
  const clip = {
    ...q.production!.timeline!.lanes[0].clips[0],
    localNotes: true,
    notes: [21, 50, 52].map((pitch) => ({ step: 0, velocity: 0.6, pitch, stringNo: 1, length: 24 })),
  }
  l.clips = [clip]
  b.clips = [{ ...clip, notes: clip.notes.slice(1) }]
  b.breathSeconds = 1
  q.production!.timeline!.lanes = [l, b]
  const rows = playability(q)
  assert(rows[0].range && rows[0].hands && rows[1].breath && rows[1].technique)
})
test('SIMD and scalar kernels match through an odd-sized block', () => {
  const output = (s: string) => {
    const mod = new WebAssembly.Instance(
      new WebAssembly.Module(Uint8Array.from(atob(s), (v) => v.charCodeAt(0))),
    ).exports as any
    const io = new Float32Array(mod.memory.buffer, mod.samples(), 256)
    io.set(Float32Array.from(io, (_, i) => Math.sin(i)))
    const p = new Float32Array(mod.memory.buffer, mod.params(), 32)
    p.set([1, 0.86, 0.72])
    p.set([12, 0.71, 1.33], 16)
    mod.process(123, 2, 0, 0)
    return io.slice()
  }
  assert.deepEqual(output(wasm), output(scalarWasm))
})
test('Video analysis distinguishes a hard color cut from identical frames', () => {
  const x = new Uint8ClampedArray(48),
    y = x.map(() => 255)
  assert.equal(cutScore(x, x).distance, 0)
  assert.equal(cutScore(x, y).distance, 1)
})

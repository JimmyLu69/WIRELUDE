import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { initialSong } from '../src/production.ts'
import { branchSet, directorPlan } from '../src/arrange.ts'
import { changes } from '../src/cherry.ts'
import { transcribeVoice, withMelody, harmonize } from '../src/hum.ts'
import { partDiff, pickParts, treeRows } from '../src/history-parts.ts'
import { zones } from '../src/packs.ts'
import { applyEdits, validateProject } from '../src/core.ts'
const x = demoProject()
x.production = { master: [], timeline: initialSong(x) }
const p = validateProject(x)
const make = (text: string) => branchSet([], p, 1, 'studio', 'Plan', text)
test('Different parts keep their own instruction, with no implicit global gain', () => {
  const b = make('鼓密一点，贝斯降低 3 dB')
  assert.equal(b.plan.length, 2)
  for (const v of b.tree.slice(1)) {
    const c = v.project.production!.timeline!.lanes[0].clips[0].patternNotes!
    assert(c.drums!.length > p.tracks[0].notes.length)
    assert(c.drums!.every((n) => n.trimDb === undefined))
    assert(c.bass!.every((n) => n.trimDb === -3))
  }
  assert.throws(() => make('鼓和贝斯分别调低 3 dB 和 1 dB'))
})
test('A noncontiguous bar request touches both specified bars and no others', () => {
  for (const s of [
    '只改第 2 小节和第 8 小节的军鼓',
    '只改第2和第8小节的军鼓',
    'Vary the snare in bars 2 and 8',
  ]) {
    const b = make(s)
    for (const v of b.tree.slice(1)) {
      const rows = changes(p, v.project)
      assert.deepEqual(new Set(rows.map((r) => Math.floor(r.step! / 16) + 1)), new Set([2, 8]))
      assert(rows.every((r) => r.pitch === 38 && r.track === 'drums'))
    }
  }
})
test('Plan global protections, local edits and a delayed part entrance atomically', () => {
  const text = '前八小节保持克制，第九小节开始加入弦乐，最后两小节突然安静下来。不要改变主旋律'
  assert.equal(directorPlan(p, text).length, 4)
  const layered = make(
    '前八小节保持克制，第九小节开始加入弦乐，副歌增加冲击力，最后两小节突然安静下来。不要改变主旋律',
  )
  assert.equal(layered.plan.length, 5)
  assert(layered.tree.slice(1).every((t) => changes(p, t.project).every((r) => r.track !== 'lead')))
  const b = make(text)
  const next = b.tree[1].project
  assert(changes(p, next).every((r) => r.track !== 'lead'))
  assert.deepEqual(next.production!.timeline!.lanes[0].clips[0].patternNotes!.pad, [])
  assert.throws(() => make('保留贝斯，鼓密一点，贝斯 -3 dB'))
})
test('Local transcription, editable MIDI and three distinct arrangements preserve source lanes', () => {
  const line = transcribeVoice(
    Float32Array.from({ length: 36000 }, (_, i) =>
      i > 2500 && i < 31200 ? 0.4 * Math.sin((2 * Math.PI * i * 440) / 24000) : 0,
    ),
    24000,
    120,
  )
  assert.equal(line[0].pitch, 69)
  assert(harmonize(line).chords.length)
  assert.throws(() => transcribeVoice(new Float32Array(8000), 24000, 120))
  const names = [0, 1, 2].map((i) => {
    const result = withMelody(p, line, i).project.production!.timeline!.lanes
    assert.deepEqual(result.slice(0, -4), p.production!.timeline!.lanes)
    assert.deepEqual(result.at(-2)?.clips[0].notes, line)
    return result.at(-2)?.source
  })
  assert.equal(new Set(names).size, 3)
})
test('Select individual version FX and curve points independently of note edits', () => {
  const other = make('只改第2小节的军鼓').tree[1].project
  other.production!.master.push({ kind: 'tapeDeck', amount: 0.5 })
  other.production!.timeline!.lanes[0].automation = [
    { step: 4, value: 0.75 },
    { step: 8, value: 0.9 },
  ]
  const all = partDiff(p, other)
  const one = all.find((r) => r.kind === 'Automation')!
  const fx = all.find((r) => r.kind === 'FX')!
  const chosen = applyEdits(p, pickParts(p, [one, fx]))
  assert.deepEqual(chosen.production!.master, other.production!.master)
  assert.deepEqual(chosen.production!.timeline!.lanes[0].automation, [{ step: 4, value: 0.75 }])
  assert.deepEqual(chosen.production!.timeline!.lanes[0].clips, p.production!.timeline!.lanes[0].clips)
  assert(all.some((v) => v.kind === 'Notes'))
  const tree = make('鼓密一点').tree
  assert.deepEqual(
    treeRows(tree).map((x) => x.depth),
    [0, 1, 1, 1],
  )
})
test('Erhu map has checked tuning and recorded articulations', () => {
  const samples = zones('erhuCC0')
  assert.equal(samples.length, 170)
  assert(samples.some((s) => s.root === 69))
  assert(new Set(samples.map((s) => s.role)).size >= 2)
})

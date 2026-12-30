import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { advise, ordered, type Scope } from '../src/committee.ts'
import { strategies, type Strategy } from '../src/develop.ts'
import { initialSong, makeClip, makeLane, splitClip, clipTrackNotes } from '../src/production.ts'
import { scoreMap } from '../src/score-map.ts'
import type { Project } from '../src/types.ts'

function fixture(mode: 'mix' | 'parts' | 'voices') {
  const p = demoProject()
  const timeline = initialSong(p)
  if (mode !== 'mix')
    timeline.lanes = p.tracks.map((t, i) => ({
      ...makeLane(mode === 'parts' ? t.id : (['rustykit', 'pickedbass', 'feltkeys', 'strings'] as const)[i]),
      from: t.id,
      clips: [makeClip(0, 128), makeClip(128, 128)],
    }))
  p.production = { timeline, master: [] }
  return p
}
async function proposals(p: Project, strategy: Strategy, extra: Scope = {}) {
  return ordered(
    await advise(p, scoreMap(p), {
      strategy,
      goal: 'natural',
      from: 128,
      to: 256,
      allowPitch: true,
      seed: 7,
      ...extra,
    }),
  )
}
for (const strategy of strategies) {
  test(strategy + ' works on the current mix, isolated stems and non-destructive cuts', async () => {
    for (const mode of ['mix', 'parts', 'voices'] as const) {
      const p = fixture(mode)
      const lanes = p.production!.timeline!.lanes
      if (mode === 'mix') assert((await proposals(p, strategy)).length > 0)
      for (const l of lanes) {
        const [head, rest] = splitClip(l.clips[1], 179.5)
        l.clips.splice(1, 1, head, ...splitClip(rest, 210))
      }
      const before = structuredClone(p)
      const plans = await proposals(p, strategy)
      assert.equal(plans.length, ['reharmonize', 'create_variations'].includes(strategy) ? 3 : 1, mode)
      for (const { edits } of plans) {
        const result = applyEdits(p, edits)
        const changed = result.production!.timeline!.lanes
        assert.deepEqual(result.tracks, p.tracks)
        assert.notDeepEqual(result.production, p.production)
        assert.deepEqual(validateProject(JSON.parse(JSON.stringify(result))), result)
        for (const [i, l] of changed.entries()) {
          assert.deepEqual(l.clips[0], lanes[i].clips[0])
          for (const [k, c] of l.clips.entries()) {
            const original = lanes[i].clips[k]
            assert.equal(c.offset, original.offset)
            assert.equal(c.trimHead, original.trimHead)
            assert.equal(c.trimTail, original.trimTail)
            const outside = (n: { step: number }) =>
              n.step < c.offset || n.step >= c.offset + c.length / c.stretch
            for (const track of p.tracks) {
              if (c.patternNotes?.[track.id])
                assert.deepEqual(clipTrackNotes(track, c).filter(outside), track.notes.filter(outside))
            }
          }
        }
      }
      assert.deepEqual(p, before)
      if (strategy === 'reharmonize')
        assert.deepEqual(await proposals(p, strategy, { allowPitch: false }), [])
    }
  })
}
test('A stretched cut uses source offsets exactly once and preserves the original envelope', async () => {
  const p = fixture('voices')
  const lane = p.production!.timeline!.lanes[2]
  const c = { ...makeClip(0, 216), stretch: 2, offset: 8, fadeIn: 13, fadeOut: 17 }
  lane.clips = splitClip(c, 56)
  const [plan] = await proposals(p, 'humanize_performance', { from: 77, to: 137, only: [lane.id] })
  assert.equal(plan.edits.length, 1)
  const edit = plan.edits[0]
  assert(edit.op === 'region')
  assert.deepEqual([edit.clip, edit.from, edit.to], [lane.clips[1].id, 46.5, 76.5])
  assert(edit.notes.every((n) => n.step >= 46.5 && n.step < 76.5))
  const after = applyEdits(p, plan.edits).production!.timeline!.lanes[2].clips
  assert.deepEqual(after[0], lane.clips[0])
  assert.deepEqual([after[1].offset, after[1].fadeIn, after[1].fadeOut], [36, 13, 17])
})
test('A clip-local rest is scored, persists across edits and respects source locks', async () => {
  const p = fixture('mix')
  const song = p.production!.timeline!
  const lane = song.lanes[0]
  lane.clips[1].patternNotes = { lead: [] }
  const id = lane.id + '/lead'
  const count = scoreMap(p).parts.find((x) => x.id === id)!.notes
  assert.equal(count, p.tracks[2].notes.length)
  assert.deepEqual(await proposals(p, 'develop_motif'), [])
  const [plan] = await proposals(p, 'create_variations')
  const updated = applyEdits(p, plan.edits)
  assert.deepEqual(updated.production!.timeline!.lanes[0].clips[1].patternNotes!.lead, [])
  assert.equal(scoreMap(updated).parts.find((x) => x.id === id)!.notes, count)
  p.tracks[1].locked = true
  assert.deepEqual(await proposals(p, 'create_variations'), [])
  assert.throws(() => applyEdits(p, plan.edits), /locked/)
  p.tracks[1].locked = false
  const note = { step: 0, length: 1, pitch: 36, velocity: 0.7 }
  for (const bad of [
    [note, note],
    [{ ...note, pitch: 37 }],
    [{ ...note, step: 0.2 }],
    [{ ...note, step: 127, length: 2 }],
  ]) {
    lane.clips[1].patternNotes = { drums: bad }
    assert.throws(() => validateProject(p))
  }
})
test('Frozen, reversed, sampled, muted and locked mix clips cannot generate a scoped variation', async () => {
  for (const mode of ['frozen', 'reverse', 'samples', 'mute', 'locked', 'zeroGain', 'excluded']) {
    const p = fixture('mix')
    const lane = p.production!.timeline!.lanes[0],
      c = lane.clips[1]
    if (mode === 'frozen') lane.frozen = 'print'
    if (mode === 'reverse') c.reverse = true
    if (mode === 'samples') c.samples = ['recording']
    if (mode === 'zeroGain') c.gain = 0
    if (mode === 'mute' || mode === 'locked') lane[mode] = true
    assert.deepEqual(
      await proposals(p, 'create_variations', mode === 'excluded' ? { only: ['other'] } : {}),
      [],
      mode,
    )
  }
})

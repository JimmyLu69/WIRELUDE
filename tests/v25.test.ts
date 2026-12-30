import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { initialSong, acousticBand } from '../src/production.ts'
import { validateProject, applyEdits } from '../src/core.ts'
import { branchSet, previewBrief } from '../src/arrange.ts'
import { changes } from '../src/cherry.ts'
import { mergeVersion } from '../src/versions.ts'
const demo = demoProject()
demo.production = { master: [], timeline: initialSong(demo) }
const p = validateProject(demo)
const versions = (text: string, source = p) =>
  branchSet([], source, 1, 'Session', 'Test', text)
    .tree.slice(1)
    .map((v) => v.project)
const diff = (text: string) => versions(text).flatMap((v) => changes(p, v))
test('Brief excludes protected parts in Chinese and English', () => {
  for (const s of [
    '贝斯不要动，只改最后四小节的鼓',
    'Keep the bass, vary drums in the last four bars',
    '贝斯和主旋律都别动，只改最后四小节的鼓',
    'Keep the bass and the lead, vary drums in the last four bars',
  ])
    assert(diff(s).every((r) => r.track === 'drums' && r.step! >= 192))
  assert.throws(() => versions('贝斯不要动，只改贝斯'))
})
test('Brief bounds are inclusive and fail closed', () => {
  for (const s of ['只改第九到十二小节的鼓', '只改第9到12小节的鼓', 'Vary drums in bars 9-12'])
    assert(diff(s).every((r) => r.step! >= 128 && r.step! < 192))
  assert(diff('Vary drums in the first four bars').every((r) => r.step! < 64))
  assert.throws(() => versions('Vary drums in bars 22-25'))
  assert.throws(() => versions('Vary drums in the last forty bars'))
})
test('Kit edits respect individual instruments', () => {
  for (const s of ['只改最后四小节的军鼓', 'Vary snare in bars 9-11'])
    assert(diff(s).every((r) => r.pitch === 38))
  assert(diff('Vary the bass drum').every((r) => r.pitch === 36 && r.track === 'drums'))
  assert(diff('Keep the kick, vary drums').every((r) => r.pitch !== 36))
})
test('Opposed requests have opposite note counts', () => {
  for (const direction of ['密', '稀']) {
    for (const v of versions('把最后四小节的鼓打' + direction + '一点')) {
      const c = v.production!.timeline!.lanes[0].clips[1]
      assert((c.patternNotes!.drums!.length - p.tracks[0].notes.length) * (direction === '密' ? 1 : -1) > 0)
    }
  }
})
test('Gain is an independent note trim, never a velocity rewrite', () => {
  for (const n of [-3, 3]) {
    const [v] = versions('把最后四小节的鼓音量' + (n < 0 ? '减小' : '增加') + '3 dB')
    const c = v.production!.timeline!.lanes[0].clips[1]
    assert.deepEqual(
      c.patternNotes!.drums,
      p.tracks[0].notes.map((e) => (e.step >= 64 ? { ...e, trimDb: n } : e)),
    )
  }
  assert.throws(() => previewBrief(p, '把鼓调3 dB'))
})
test('Merge independent bars and individual hits of the same clip', () => {
  for (const timeline of [initialSong(p), acousticBand(p)]) {
    const base = validateProject({ ...p, production: { master: [], timeline } })
    const [a] = versions('军鼓第9小节 +2 dB', base)
    for (const s of ['鼓第16小节 +3 dB', '底鼓第9小节 +3 dB']) {
      const [b] = versions(s, base)
      const result = mergeVersion(base, b, a)
      assert.deepEqual(result.conflicts, [])
      const merged = applyEdits(a, result.edits)
      assert.equal(changes(base, merged).length, changes(base, a).length + changes(base, b).length)
    }
    assert(mergeVersion(base, versions('鼓第9小节 -3 dB', base)[0], a).conflicts.length)
  }
})

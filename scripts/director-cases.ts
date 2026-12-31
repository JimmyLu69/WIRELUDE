import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { demoProject } from '../src/demo.ts'
import { initialSong } from '../src/production.ts'
import { validateProject } from '../src/core.ts'
import { branchSet } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'

// Human-authored oracle. Do not derive expected ranges, gains or targets from
// the parser, noteView, the Director score, or the generated plan.
const base = demoProject()
base.production = { master: [], timeline: initialSong(base) }
const project = validateProject(base)
type Case = [string, string, number, number, number?, number?, number?]
const cases: Case[] = [
  ['把第3至7小节的贝斯，调低2分贝', 'bass', 3, 7, -2],
  ['Only the pad in bars 2 through 4, lower by 1.5 dB', 'pad', 2, 4, -1.5],
  ['只改第6到第9小节的主旋律，降低1 dB', 'lead', 6, 9, -1],
  ['Turn down the bass in bars 8-10, by 3 dB', 'bass', 8, 10, -3],
  ['Raise bass by 2 dB except bars 3-6', 'bass', 1, 16, 2, 3, 6],
  ['Denser drums except bar 1', 'drums', 2, 16],
  ['除了第16小节以外，鼓密一点', 'drums', 1, 15],
  ['Make the drums busier except bars 5 to 7', 'drums', 1, 16, undefined, 5, 7],
  ['第4小节之前不动，鼓密一点', 'drums', 4, 16],
  ['Do not touch anything before bar 5, make drums denser', 'drums', 5, 16],
  ['Do not change anything after bar 7, denser drums', 'drums', 1, 7],
  ['第7小节之后不要改动，鼓密一点', 'drums', 1, 7],
  ['Keep bars 7-10, denser drums in bars 5-12', 'drums', 5, 12, undefined, 7, 10],
  ['保护第3到6小节，把第2到8小节的鼓打密', 'drums', 2, 8, undefined, 3, 6],
  ['Lower the lead in bar 8 by 2 dB', 'lead', 8, 8, -2],
  ['仅第12小节的铺底，提高2 dB', 'pad', 12, 12, 2],
]
const blocked = [
  '第3小节的大提琴调低2分贝',
  'Raise the oboe 3 dB',
  'Make the mandolin denser',
  'Please lower the theremin 4 dB',
  '只改第4小节的大提琴，密一点',
  'Lower flute in bar 9 by 4 dB',
  '把吉他调低2分贝',
  '第2小节的贝斯加压缩器',
  'Only EQ the lead',
  'Mute the lead and pan right',
  'Do not change bass, lower bass 2 dB',
  'Keep bar 7, raise bass in bar 7 by 1 dB',
  'Make drums denser after bar 16',
  'Only pan the lead',
  'Protect all of bar 8',
  '第19小节贝斯降低2 dB',
]
const actions: [string, string, string, number, number, number[]?][] = [
  ['只给第7小节的军鼓加混响', 'drums', 'room', 7, 7, [38]],
  ['Pan the lead to the right in bars 1-4', 'lead', 'pan', 1, 4],
  ['第2至8小节只给贝斯加一点饱和', 'bass', 'saturation', 2, 8],
  ['Mute pad from bar 9 through bar 12', 'pad', 'mute', 9, 12],
]
const failures: string[] = []
let proposals = 0,
  rejected = 0
for (const [s, part, lo, hi, gain, x, y] of cases) {
  try {
    const { tree } = branchSet([], project, 1, 'QA', 'take', s)
    for (const { project: q } of tree.slice(1)) {
      proposals++
      const observed = new Set<number>()
      for (const row of noteView(project, changes(project, q))) {
        const a = 1 + Math.floor(row.step! / 16)
        assert(a >= lo && a <= hi && (!x || a < x || a > y!), s)
        if (row.mixMove) {
          assert.equal(row.mixMove.part, part)
          assert.equal(row.mixMove.kind, 'gain')
          assert.equal(row.mixMove.amount, gain)
          for (let bar = a; bar <= row.mixMove.to / 16; bar++) observed.add(bar)
        } else {
          assert.equal(row.track, part)
          observed.add(a)
          if (gain) assert.equal(row.movement?.trim, gain)
        }
      }
      const wanted = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter(
        (i) => !x || i < x || i > y!,
      )
      assert.deepEqual(
        [...observed].sort((a, b) => a - b),
        wanted,
      )
    }
  } catch (e) {
    failures.push(s + ' · ' + String(e).slice(0, 110))
  }
}
for (const s of blocked) {
  try {
    branchSet([], project, 1, 'QA', 'take', s)
    failures.push(s + ' · unexpected fallback')
  } catch {
    rejected++
  }
}
for (const [s, part, kind, from, to, keys] of actions) {
  try {
    const { tree } = branchSet([], project, 1, 'QA', 'take', s)
    for (const { project: q } of tree.slice(1)) {
      proposals++
      const original = project.production!.timeline!.lanes[0],
        out = q.production!.timeline!.lanes[0]
      assert.deepEqual(q.tracks, project.tracks)
      assert.deepEqual(out.clips, original.clips)
      assert.equal(out.moves?.length, 1)
      const m = out.moves![0]
      assert.deepEqual([m.part, m.kind, m.from, m.to, m.keys], [part, kind, (from - 1) * 16, to * 16, keys])
    }
  } catch (e) {
    failures.push(s + ' · ' + String(e).slice(0, 110))
  }
}
const total = cases.length + blocked.length + actions.length
const report = { passed: total - failures.length, total, rejected, proposals, failures }
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/director-cases.json', JSON.stringify(report, null, 2))
console.log(report)
assert.equal(failures.length, 0)

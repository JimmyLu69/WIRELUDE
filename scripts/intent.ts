import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { initialSong, acousticBand } from '../src/production.ts'
import { branchSet, previewPlan } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'
import { validateProject } from '../src/core.ts'
import { playability } from '../src/feasibility.ts'
import { scoreMap } from '../src/score-map.ts'
const demo = demoProject()
demo.production = { master: [], timeline: initialSong(demo) }
const p = validateProject(demo)
const cases: [string, string, number, number, number?][] = []
for (const i of [1, 2, 5, 9, 14]) {
  cases.push(
    ['从第' + i + '小节开始把贝斯降低3 dB', 'bass', i, 16],
    ['Lower bass by 3 dB starting at bar ' + i, 'bass', i, 16],
    ['不要动第' + i + '小节，鼓密一点', 'drums', 1, 16, i],
    ['Do not change bar ' + i + ', denser drums', 'drums', 1, 16, i],
  )
}
cases.push(
  ['保留主旋律，鼓密一点', 'drums', 1, 16],
  ['Keep the melody, denser drums', 'drums', 1, 16],
  ['仅第2小节的贝斯降低3 dB', 'bass', 2, 2],
  ['Lower bass by 3 dB in bar 5', 'bass', 5, 5],
)
for (const i of [2, 4, 6, 9, 11, 14]) {
  const stop = i + 2
  cases.push(
    ['从第' + i + '小节开始不要改动，鼓密一点', 'drums', 1, i - 1],
    ['Do not change anything from bar ' + i + ' onward, denser drums', 'drums', 1, i - 1],
    ['Lower bass by 3 dB from bar ' + i + ' to bar ' + stop, 'bass', i, stop],
    ['从第' + i + '小节开始到第' + stop + '小节，贝斯降低3 dB', 'bass', i, stop],
    ['From bar ' + i + ' through ' + stop + ' lower bass by 3 dB', 'bass', i, stop],
    ['第' + i + '至第' + stop + '小节贝斯降低3 dB', 'bass', i, stop],
  )
}
let hits = 0,
  violations = 0,
  takes = 0
const errors: string[] = []
for (const [text, track, from, to, excluded] of cases) {
  try {
    const plan = previewPlan(p, text)
    const tree = branchSet([], p, 1, 'Quality', 'intent', text).tree.slice(1)
    let hit = !!tree.length && plan[0].parts?.includes(track as 'drums' | 'bass')
    for (const t of tree) {
      takes++
      const rows = noteView(p, changes(p, t.project))
      const bars = new Set(rows.map((r) => Math.floor((r.step ?? -16) / 16) + 1))
      const broken = rows.filter((r) => {
        const n = Math.floor((r.step ?? -16) / 16) + 1
        return r.track !== track || n === excluded || n < from || n > to
      })
      violations += broken.length
      if (
        !rows.length ||
        broken.length ||
        (track === 'bass' && (bars.size !== to - from + 1 || plan[0].gainDb !== -3))
      )
        hit = false
    }
    if (hit) hits++
    else errors.push(text)
  } catch {
    errors.push(text)
  }
}
const external = process.argv.slice(2).map((file) => {
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  return validateProject(raw.project ?? raw)
})
const projects = [p, { ...p, production: { master: [], timeline: acousticBand(p) } }, ...external].map(
  (p, i) => {
    const m = scoreMap(p)
    const warnings = playability(p)
    return {
      index: i,
      bars: m.sections.length,
      events: m.sections.reduce((n, r) => n + r.notes, 0),
      warnings: warnings.reduce((n, r) => n + r.range + r.hands + r.breath + r.technique, 0),
    }
  },
)
const summary = { hits, total: cases.length, takes, violations, errors, projects }
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/intent.json', JSON.stringify(summary, null, 2))
console.log(JSON.stringify(summary))
assert.equal(violations, 0)
assert(hits / cases.length >= 0.98)

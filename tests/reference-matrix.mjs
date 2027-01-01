import { planar, describeReference, blendReferences } from '../src/reference-style.ts'
import { referenceSketch, styleFile, openStyle } from '../src/reference-sketch.ts'
import { selectTakes, leadIndex, conflicts, writing, screen } from '../src/reference-selection.ts'
import { restoreTake } from '../src/reference-sketch.ts'
import { demoProject } from '../src/demo.ts'
import { applyEdits } from '../src/core.ts'
import { inspectScore } from '../src/reference-review.ts'
import { exercise, suite } from './reference-exercises.js'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
globalThis.AudioBuffer = class {
  constructor({ numberOfChannels, length, sampleRate }) {
    return planar(
      Array.from({ length: numberOfChannels }, () => new Float32Array(length)),
      sampleRate,
    )
  }
}
const rows = [],
  examples = []
for (const spec of suite) {
  for (let i = 0; i < 10; i++) {
    const bpm = spec.bpm + (i - 5) * 2
    const meter = spec.triple ? '6/8' : spec.meter === 3 ? '3/4' : '4/4'
    const variant = {
      ...spec,
      bpm,
      key: 196 * 2 ** ((i - 5) / 12),
      width: spec.width * (0.74 + 0.04 * i),
      hz: spec.hz * (0.94 + i * 0.013),
      levels:
        i === 2
          ? [0.66, 0.68, 0.74, 0.85, 0.93, 0.94, 0.97, 0.86]
          : i === 7
            ? [0.82, 0.85, 0.86, 0.49, 0.53, 0.81, 0.85, 0.9]
            : undefined,
    }
    const { profile: style, guard } = describeReference(exercise(variant))
    if (!i) examples.push(style)
    const seed = 2800 + i
    const guards = guard?.exact.size ? [guard] : []
    const takes = selectTakes(style, 8, seed, guards)
    assert.equal(takes.length, 3, spec.id + ' ' + i)
    const [sketch, sparse, driving] = takes
    const saved = openStyle(
      styleFile(
        { ...style, bpm: sketch.bpm },
        8,
        sketch.seed,
        {
          sparse: sparse.seed,
          driving: driving.seed,
        },
        { balanced: sketch.repairs, sparse: sparse.repairs, driving: driving.repairs },
      ),
    )
    let screened = 0
    for (const take of takes) {
      const replay = restoreTake(saved, take.direction)
      assert.deepEqual(take.phrases, replay.phrases)
      if (guards.length && leadIndex(replay).exact.size) {
        assert(!conflicts(replay, guards), spec.id + ' ' + i + ' ' + take.direction)
        screened++
      }
    }
    const p = applyEdits(demoProject(), sketch.edits)
    const audit = inspectScore(p, style)
    assert.ok(audit.notes > 0)
    rows.push({
      style: spec.id,
      case: i,
      bpm,
      meter,
      observed: style.bpm,
      detected: style.rhythm.meter,
      confidence: style.confidence,
      tempo: style.bpm != null && Math.abs(style.bpm - bpm) <= 2,
      correct: style.rhythm.meter === meter,
      sections: style.detail.sections.length,
      screened,
      independence: screen(sketch, guards).independence,
      musicality: writing(sketch, style).musicality,
      repairs: takes.filter((t) => t.repairs).length,
      ...audit,
    })
  }
}
let pairs = 0
for (const a of examples)
  for (const b of examples)
    if (a !== b) {
      const refs = [
        { profile: a, id: 'a', weight: 1 },
        { profile: b, id: 'b', weight: 1 },
      ]
      assert.deepEqual(
        blendReferences(refs),
        blendReferences([...refs].reverse()),
        'unlocked blend changed on reorder',
      )
      const build = (mix) =>
        referenceSketch(
          blendReferences(refs, {
            groove: 'a',
            tone: 'a',
            mood: 'a',
            bass: 'a',
            harmony: 'a',
            structure: 'a',
            drums: 'a',
            mix,
          }),
          281,
          'balanced',
        )
      const x = build('a'),
        y = build('b')
      const music = (s) =>
        s.edits.at(-1).value.timeline.lanes.map((l) => [l.source, l.clips.map((c) => c.notes)])
      assert.deepEqual(music(x), music(y))
      assert.deepEqual(x.phrases, y.phrases)
      pairs++
    }
const summary = {
  styles: examples.length,
  count: rows.length,
  tempo: rows.filter((r) => r.tempo).length,
  meter: rows.filter((r) => r.correct).length,
  pairs,
  restored: rows.length * 3,
  locallyRewritten: rows.reduce((a, r) => a + r.repairs, 0),
  screened: rows.reduce((sum, r) => sum + r.screened, 0),
}
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/reference-matrix.json', JSON.stringify({ summary, rows }, null, 2))
console.log(summary)
console.table(
  rows.filter((r) => !r.tempo || !r.correct).map((r) => [r.style, r.bpm, r.observed, r.meter, r.detected]),
)
assert.ok(summary.tempo >= 0.95 * summary.count && summary.meter >= 0.95 * summary.count)
assert.equal(summary.count, 120)
assert.equal(summary.pairs, 132)
// Some synthetic probes are nearly stationary. Do not silently stop
// checking the rest if analysis loses its ability to extract usable lines.
assert(summary.screened >= 0.85 * summary.restored)

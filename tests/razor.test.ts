import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeNode, patchSchema } from '../src/patch.ts'
import {
  coefficients,
  manualPartials,
  partialDetunes,
  writeHarmonics,
  profile,
  spectrumBin,
} from '../src/razor.ts'

test('all 320 signed levels and tunings survive a project save and a tuning-only reset', () => {
  const node = makeNode('razor', 'bank', 0, 0, { partials: 320, manual: 1 })
  const levels = Array.from({ length: 320 }, (_, i) => ((i % 201) - 100) / 100)
  const cents = levels.map((_, i) => (i % 200) - 100 + 0.125)
  node.text = writeHarmonics(levels, cents)
  const saved = patchSchema.parse(JSON.parse(JSON.stringify({ nodes: [node], cables: [] }))).nodes[0]
  assert.deepEqual(manualPartials(saved.text), levels)
  assert.deepEqual(partialDetunes(saved.text), cents)
  const mix = coefficients(saved)
  const norm = levels.reduce((a, b) => a + Math.abs(b), 0)
  levels.forEach((v, i) => assert.ok(Math.abs(mix[i + 1] - v / norm) < 1e-7))
  const reset = writeHarmonics(levels, [])
  assert.deepEqual(manualPartials(reset), levels)
  assert.ok(partialDetunes(reset).every((n) => n === 0))
})

test('legacy banks default to unmodified upper harmonics and remain compact', () => {
  const text = '0 .25 .5 .75 ' + '1 '.repeat(12) + '20 -30'
  const levels = manualPartials(text, 320),
    tuning = partialDetunes(text, 320)
  assert.deepEqual(levels.slice(0, 4), [0, 0.25, 0.5, 0.75])
  assert.ok(levels.slice(4).every((v) => v === 1))
  assert.deepEqual(tuning.slice(0, 3), [20, -30, 0])
  assert.equal(writeHarmonics(levels, tuning).split(' ').length, 32)
  assert.equal(writeHarmonics(levels, []).split(' ').length, 16)
})

test('harmonic selectors retain the root, inverted bins keep their sign and ultrasonic bins stay empty', () => {
  const node = makeNode('razor', 'bank', 0, 0, { partials: 16, even: 1 })
  const series = (id: number) => {
    node.params.series = id
    return [...coefficients(node)].flatMap((w, i) => (w ? [i] : []))
  }
  assert.deepEqual(series(1), [1, 2, 4, 8, 16])
  assert.deepEqual(series(2), [1, 2, 3, 5, 7, 11, 13])
  assert.deepEqual(series(4), [1, 4, 7, 10, 13, 16])
  node.params.invertEvery = 3
  const bins = profile(node, 4000, 24000)
  assert.ok(bins[spectrumBin(4000, 24000, 1000)] < 0)
  assert.ok(bins[spectrumBin(16000, 24000, 1000)] < 0)
  assert.equal(bins.filter(Boolean).length, 2)
})
test('fixed peak and HF taper default off, lock to Hz across pitches and follow the context sample rate', () => {
  const node = makeNode('razor', 'tone', 0, 0, { partials: 8, rolloff: 1, even: 1, gain2: 0, gain3: 0 })
  const old = structuredClone(node)
  for (const key of ['peakHz1', 'peakHz2', 'peakHz3', 'harshnessCut']) delete old.params[key]
  assert.deepEqual(coefficients(node, 440), coefficients(old, 220))
  Object.assign(node.params, { peakHz1: 1760, width1: 0.2, gain1: 1 })
  const boost = 1 / (1 + Math.exp(-Math.PI))
  for (const k of [1, 2, 4, 8]) {
    const mix = coefficients(node, 1760 / k)
    const expected = (1 / k + boost) / (1 / 3)
    assert.ok(Math.abs(mix[k] / mix[3] - expected) < 1e-5)
  }
  const before = coefficients(node, 2000, 22050)
  node.params.harshnessCut = 16000
  const after = coefficients(node, 2000, 22050)
  assert.equal(after[3], before[3])
  assert.ok(Math.abs(after[8] / before[8] - 6050 / 16000) < 1e-6)
})

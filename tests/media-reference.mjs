// Optional cross-check against unmodified Bespoke Synth v1.3.0 sources. Pass
// the path to Source as argv[2] or use the local review cache. No downloads.
// Reads numeric settings only. Does not compile or execute the upstream code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'
const base = resolve(process.argv[2] ?? '.wirelude/reference/Source')
const source = (name) => readFileSync(resolve(base, name + '.cpp'), 'utf8')
const { cues } = await tsImport('../src/media-kit.ts', import.meta.url)
const { detectEvents } = await tsImport('../src/detection.ts', import.meta.url)
const { makeNode } = await tsImport('../src/patch.ts', import.meta.url)
const { scaleBank } = await tsImport('../src/scaleBank.ts', import.meta.url)

// Verify all uncapped band centres and recover Q from each filter coefficient.
// The reference supplies octave bounds, filter spacing and attack velocity.
const singer = source('NoteSinger')
const octaves = Number(singer.match(/MIN\(TheScale->NumTonesInScale\(\) \* (\d+)/)?.[1])
const first = Number(singer.match(/bucket \+ TheScale->NumTonesInScale\(\) \* (\d+)/)?.[1])
const velocity = Number(singer.match(/PlayNoteOutput\(gTime, pitch, (\d+)/)?.[1])
const [, baseQ, spanQ, stepQ] =
  singer.match(/SetFilterParams\(f, (\d+) \+ mNumBuckets \* (\d+) - i \* (\d+)/) ?? []
const p = makeNode('noteSinger', 'lead', 0, 0, { analysis: 1, root: 2, scale: 1 }).params
const bank = scaleBank(48000, p)
const intervals = [0, 2, 4, 5, 7, 9, 11]
assert.equal(bank.bins.length, octaves * intervals.length)
for (const [i, b] of bank.bins.entries()) {
  const midi = (first + Math.floor(i / 7)) * 12 + 2 + intervals[i % 7]
  assert.equal(b.pitch, midi)
  const omega = (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / 12000
  const recovered = (Math.sin(omega) * (1 - b.k)) / (2 * b.k)
  assert.ok(Math.abs(recovered - (+baseQ + bank.bins.length * Number(spanQ) - i * Number(stepQ))) < 1e-6)
}
const tone = Float32Array.from({ length: 24000 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / 48000))
assert.equal(detectEvents('noteSinger', tone, 48000, 120, p)[0].velocity, velocity / 127)
console.log('NoteSinger', { octaves, first, bands: bank.bins.length, velocity })

// 1. AudioToPulse. Choose two gaps either side of the time required to
// release a peak that was twice the threshold. Check the actual onset list.
const pulse = source('AudioToPulse')
const attack = Number(pulse.match(/kAttackTimeMs\s*=\s*([\d.]+)/)?.[1])
const halfSeconds = Number(pulse.match(/decayTime\s*=\s*([\d.]+)/)?.[1])
const boundary = Number(pulse.match(/oldEnvelope\s*<\s*([\d.]+)/)?.[1])
assert.ok(attack > 0 && halfSeconds > 0 && boundary > 0 && boundary < 1)
const rate = 48000,
  release = 50
const effectiveGap = halfSeconds * 1000 + release * (1 - boundary)
const ms = rate / 1000
const width = Math.ceil(attack * 3 * ms)
const near = width + Math.round((effectiveGap - 4) * ms)
const far = near + width + Math.round((effectiveGap + 4) * ms)
const signal = new Float32Array(far + 2 * width)
for (const frame of [0, near, far]) signal.fill(0.8, frame, frame + width)
const detected = detectEvents('audioToPulse', signal, rate, 120, { threshold: 0.4, release })
const onset = detected.map((n) => Math.round((n.step * rate) / 8))
assert.deepEqual(onset, [0, far])
console.log('AudioToPulse', {
  attackMs: attack,
  peakHalfLifeMs: halfSeconds * 1000,
  boundary,
  effectiveGapMs: effectiveGap,
  inputFrames: [0, near, far],
  acceptedFrames: onset,
})

// 2. SamplePlayer. The exposed equal-cut controls determine the test cases.
// Compare every source-frame boundary, including the end of the last cue.
const player = source('SamplePlayer')
const counts = [...new Set(Array.from(player.matchAll(/\bAutoSlice\(\s*(\d+)\s*\)/g), (m) => Number(m[1])))]
assert.deepEqual(counts, [4, 8, 16, 32])
const fileFrames = rate * 8
let checks = 0
for (const count of counts) {
  const cuts = cues(makeNode('samplePlayer', 'source', 0, 0, { cues: count }))
  assert.equal(cuts.length, count)
  for (const [i, cut] of cuts.entries()) {
    assert.equal(cut.start * fileFrames, i * (fileFrames / count))
    assert.equal(cut.length * fileFrames, fileFrames / count)
    assert.equal(cut.speed, 1)
    checks++
  }
}
console.log('SamplePlayer', { counts, sourceFrames: fileFrames, cuesChecked: checks })

// 3. DebugAudioSource. Compare two full PCM channels, using the target
// output channel and constant from the tagged implementation as expected data.
const debug = source('DebugAudioSource')
const channel = Number(debug.match(/GetChannel\(\s*(\d+)\s*\)/)?.[1])
const constant = Number(debug.match(/\bsample\s*=\s*([\d.]+)/)?.[1])
assert.ok(Number.isFinite(constant) && Number.isInteger(channel))
const bundle = await build({
  stdin: {
    contents: "import {sliceUnit} from './src/slices.ts';window.sliceUnit=sliceUnit",
    resolveDir: process.cwd(),
  },
  platform: 'browser',
  bundle: true,
  write: false,
  format: 'iife',
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ offline: true })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mismatch = await page.evaluate(
    async ({ node, channel, constant }) => {
      const ctx = new OfflineAudioContext(2, 8192, 48000)
      const u = window.sliceUnit(ctx, node, undefined, 120, 0, 0, 4)
      u.output.connect(ctx.destination)
      const data = await ctx.startRendering()
      u.dispose()
      return [0, 1].map(
        (i) => data.getChannelData(i).filter((value) => value !== (i === channel ? constant : 0)).length,
      )
    },
    { node: makeNode('debugAudioSource', 'dc', 0, 0, { level: 1, pattern: 4 }), channel, constant },
  )
  assert.deepEqual(mismatch, [0, 0])
  console.log('DebugAudioSource', { channel, constant, frames: 8192, mismatchedSamples: mismatch })
} finally {
  await browser.close()
}

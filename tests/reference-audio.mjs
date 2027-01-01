import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const bundle = await build({
  entryPoints: ['tests/reference-fixtures.js'],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#reference')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const onset = await page.evaluate(() => window.checkPerformedSynth())
  assert(onset >= 2.56 && onset < 2.72, 'Synth handoff or local onset mismatch ' + onset)
  const results = await page.evaluate(() => window.checkReference())
  console.log(JSON.stringify(results))
  const { saved, center, straight, swing, fast, mixed, bands } = results
  assert.equal(saved, true)
  assert.equal(center, 120)
  assert.equal(straight.bpm, 120)
  assert(straight.sync < 0.15)
  assert(Math.abs(swing.bpm - 120) <= 1 && swing.swing > 0.59)
  assert(
    fast[0].bpm >= 179 &&
      Math.abs(fast[1].bpm - 181) <= 1 &&
      fast[1].bpm >= fast[0].bpm &&
      fast[1].sync < 0.15,
  )
  assert([80, 160].includes(mixed.bpm) && mixed.confidence < 0.8)
  assert(bands[0] > bands[2] && bands[1] > bands[2])
} finally {
  await browser.close()
}

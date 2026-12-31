import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const bundle = await build({
  entryPoints: ['tests/audio-fixtures265.js'],
  platform: 'browser',
  bundle: true,
  write: false,
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#production')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const results = await page.evaluate(() => window.runChecks())
  if (process.argv.includes('--json')) console.log(JSON.stringify(results))

  for (const [name, x] of Object.entries(results)) assert(!x.error, name + ' ' + x.error)
  const { response2, response8, held, batched, strip, master, fdn, auto, slot, loop } = results
  for (const x of [response2, response8]) {
    assert.equal(x.twice.moves, 1)
    assert(Math.abs(x.once.db + 3.01) < 0.04 && Math.abs(x.twice.db - x.once.db) < 0.01)
  }
  assert(Math.abs(results['Set lead stereo width to 70%'].width - 0.7) < 0.001)
  assert(results['把主旋律的低通从2kHz调到8kHz'].vs8.residualDB < -75)
  assert(auto.length > 0 && auto.every((x) => x.brief && !x.changes))
  assert(slot.moves.length && slot.moves.every(Boolean) && slot.residualDB < -55)
  for (const result of [strip, master, fdn, results.sum]) assert(result.pass, JSON.stringify(result))
  assert(held.rms > 0.001 && held.residualDB < -55 && held.seconds > 0 && held.seconds < 11)
  assert(batched.residualDB < -75)
  assert(
    loop.intro === 0 &&
      loop.length === 96000 &&
      Math.abs(loop.left - 0.2) < 1e-6 &&
      Math.abs(loop.right + 0.1) < 1e-6,
  )
  console.log(
    'PASS 2.6.5 · calibrated FX, automatic trials, processed seek, sustained cello, batched voices and game loops',
  )
} finally {
  await browser.close()
}

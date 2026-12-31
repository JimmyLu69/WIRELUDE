import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const bundle = await build({
  entryPoints: ['tests/audio-fixtures267.js'],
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

  for (const k of ['tapDelay', 'masterDelay']) {
    const x = results[k]
    assert(x.stream && x.refRMS > 0.001)
    assert.ok(x.pre.peak < 0.0001 && x.post.peak < 0.0001, JSON.stringify(x))
  }
  assert.equal(results.intro.inGame, 0)
  assert.equal(results.intro.repeat, results.intro.fromEnd)
  assert.equal(results.keyed.calls, 2)
  assert.equal(results.keyed.vsMinimal.peak, 0)
  for (const k of ['solo', 'muted']) assert.equal(results[k].calls, 1)
  assert.equal(results.q.vsIntended.peak, 0)
  assert.ok(results.q.vsAbsent.peak > 0)
  for (const x of results.width) assert.ok(Math.abs(x.relativeSide - 0.7) < 0.001)
  for (const [k, x] of Object.entries(results))
    if (k.startsWith('最后两小节')) {
      assert.ok(x.after?.length, k)
      for (const a of x.after) assert.deepEqual(a.tail, k.endsWith('不动') ? x.before : [])
    }
  assert.deepEqual(results.role.gains, [0.55, 0])
  assert.equal(results.role.frames, 192000)
  assert.ok(
    results.cut.matched && results.cut.signal.peak > 1e-7 && results.cut.max > 0 && results.cut.seconds === 4,
  )
  assert.deepEqual(results.wet, { peak: 0, compliance: 100 })
  assert.ok(results.continuous.peak < 0.00001)
  for (const [key, entry] of Object.entries(results))
    if (key.startsWith('play_')) assert.ok(entry.peak > 0 && entry.rms > 0.00001, key)
  for (const k of ['winds', 'cello']) assert.ok(results[k].max < 11 && results[k].peak < 1e-4, k)
  console.log('267 performance, timing, mix, game and intent assertions passed')
} finally {
  await browser.close()
}

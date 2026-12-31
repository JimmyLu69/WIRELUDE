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

  for (const k of [
    'tapDelay',
    'masterDelay',
    'compressorDelay',
    'masterCompressor',
    'grainDelay',
    'bandComp',
    'nyBus',
    'deRoom',
  ]) {
    const x = results[k]
    assert(x.stream && x.refRMS > (k === 'masterCompressor' ? 0.00001 : 0.001), k + ' reference ' + x.refRMS)
    assert.ok(x.pre.peak < 0.0001 && x.post.peak < 0.0001, JSON.stringify(x))
  }
  assert.ok(results.wideSeam.pass, JSON.stringify(results.wideSeam))
  assert.ok(results.pedalHistory.rms > 0.001 && results.pedalHistory.peak < 0.0001)
  for (const key of ['pedalReturn', 'narrowBell', 'streamBlend']) {
    const x = results[key]
    assert(x.rms > 1e-5 && x.peak < 1e-5, key + ' ' + JSON.stringify(x))
  }
  assert(results.pedalReturn.max < 10)
  assert.equal(results.liveGates.unchanged, 0)
  assert.deepEqual(results.liveGates.muted, [0, 0])
  assert.deepEqual(results.liveGates.transitions, [0, 0, 1, 1])
  assert.deepEqual(results.liveGates.stopped, [0, 0, 0, 0])
  assert.ok(results.liveGates.quiet < 1e-6 && results.liveGates.audible > 1e-4)
  for (const key of ['postGroup', 'postMix']) {
    const x = results[key]
    assert.ok(
      x.unchanged &&
        x.processed &&
        x.count === (key === 'postGroup' ? 2 : 4) &&
        x.peak > 0.001 &&
        x.peak < 0.841 &&
        x.errorPeak < 1e-5,
      key + ' ' + JSON.stringify(x),
    )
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
  for (const key of [
    'split_winds',
    'split_violin',
    'split_piano',
    'fadeCrop',
    'tail_guitar',
    'tail_archtop',
    'tail_piano',
  ]) {
    const x = results[key]
    assert(x.rms > 1e-5 && x.peak < 1e-5, key + ' ' + JSON.stringify(x))
    if (key.startsWith('tail_')) assert(x.max < 11)
    if (['tail_archtop', 'tail_piano'].includes(key)) assert(x.release > 1e-5)
  }
  for (const scope of ['master', 'sum']) assert.equal(results['wide_' + scope].pass, true)
  console.log('267–270 performance, timing, mix, game and intent assertions passed')
} finally {
  await browser.close()
}

import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const bundle = await build({
  entryPoints: ['tests/audio-fixtures264.js'],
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
  const { scope, ear, mix, held, tails, players, single, budget, controls } = results
  const reject = /theremin|班卓琴|Remove the reverb|饱和关掉|Reduce reverb|取消贝斯静音|cancelAudition/
  for (const group of Object.values(results))
    for (const [k, x] of Object.entries(group)) {
      if (reject.test(k)) assert.match(x.error ?? '', /Unknown target|existing automation|absolute mix/, k)
      else assert.ok(!x.error, k + ' ' + x.error)
    }
  const passed = (id, topic) => console.log('PASS', id, topic)
  for (const [s, r] of Object.entries(scope)) {
    if (/之后|after bar/.test(s)) {
      assert.deepEqual(r.protectedBars, [9, 10, 11, 12, 13, 14, 15, 16])
      assert.ok(
        r.bars.MIDI36.length > 0 &&
          Object.values(r.bars)
            .flat()
            .every((b) => b <= 8),
      )
    }
    if (/底鼓|kick/.test(s)) {
      assert.deepEqual(Object.keys(r.bars).sort(), ['MIDI36', 'MIDI42', 'MIDI46'])
      assert.ok(
        Object.values(r.bars)
          .flat()
          .every((b) => b >= 5 && b <= 8),
      )
    }
  }
  for (const s of [
    '第二小节之后不要改动，鼓密一点',
    'In bars 1 through 2 make the kick denser and the hi-hat sparser',
  ]) {
    assert.ok(ear[s].length > 0)
    for (const t of ear[s]) assert.equal(t.changedAfterBarTwo, 0)
  }
  assert.deepEqual(controls['第1小节后不要动，鼓密一点'].changedBars, [1])
  passed(1, 'Spoken and numeric protected ranges')
  passed(2, 'Parallel kick and hat instructions use the same range')
  assert.match(scope['Make the theremin denser'].error, /Unknown target/)
  assert.match(ear['Make the theremin denser'].error, /Unknown target/)
  passed(3, 'Unknown instruments produce no takes')
  assert.ok(Math.abs(controls.width.ratio - 0.7) < 0.002)
  assert.match(controls.cancelAudition.error, /existing automation/)
  passed(4, 'No inverted operations, narrowing measures 70% of original sides')
  for (const rows of Object.values(mix)) {
    for (const r of rows.slice(0, 4)) {
      assert.ok(r.dry > 1e-4 && r.actual < 1e-6 && Math.abs(r.relative) < 1e-4, r.s)
      assert.ok(r.unaffected < 1e-6)
    }
    assert.ok(rows[4].trials?.length)
  }
  passed(5, 'Drum and snare mute in both orders, next bar null test')
  assert.equal(Object.keys(single).length, 6)
  for (const t of Object.values(single)) assert.ok(t.dry > 1e-5 && Math.abs(t.actual - t.expected) < 1e-6)
  passed(6, 'Snare isolation after a kick across three kits and two touch settings')
  for (const r of Object.values(tails)) {
    assert.ok(r.bar2.pass)
    assert.ok(r.rawDiff.residualDB < -55 && r.rawDiff.peak < 0.002)
  }
  passed(7, 'Window boundaries vs continuous playback with four processors')
  for (const k of [2, 8]) {
    assert.equal(scope['Set the lead low-pass to ' + k + ' kHz'].moves[0].frequency, k * 1000)
    assert.ok(Math.abs(controls['response' + k * 1000] + 3.0103) < 0.02)
  }
  assert.ok(controls.filter.twoVsEight.peak > 0.001)
  passed(8, 'Cutoff in Hz and kHz with measured -3 dB response')
  const h = held.muteCarry
  assert.ok(h.before > 0.001 && h.after < 1e-6)
  assert.equal(h.bar2.chord, null)
  assert.ok(h.bar3.chord && !h.bar3.notes)
  passed(9, 'Muted sustain excluded from harmony, no extra attack on reopening')
  for (const k of [60, 77, 84, 88]) {
    const t = players['cello' + k]
    assert.ok(t.late > 1e-4 && t.end > 1e-4)
  }
  for (const x of players.ensembles) assert.deepEqual(x.layers, players.ensembles[0].layers)
  passed(10, 'Cello tremolo reaches gate end, ensemble preserves velocity layer')
  assert.equal(players.windSplit.original.breath, 1)
  assert.equal(players.windSplit.split.breath, 1)
  passed(11, 'Wind breath budget crosses clip boundaries')
  for (const t of budget.keys) {
    assert.ok(t.renders.length > 0 && t.renders.every((r) => r.seconds < 11))
  }
  passed(12, '120 s drum clip uses bounded windows')
  const t = held.melodyTail.themes[0]
  assert.deepEqual(
    [t.checked, t.coveragePct, t.retained, t.rhythmPct, t.intervalPct],
    [160, 100, 80, 100, 99],
  )
  assert.equal(held.melodyTail.compact.retained, null)
  assert.equal(held.melodyTail.compact.partial, true)
  console.log(
    'Theme coverage',
    t.checked,
    t.retained,
    'Cutoff dB',
    controls.response2000,
    controls.response8000,
  )
} finally {
  await browser.close()
}

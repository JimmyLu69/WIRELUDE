import { summarize } from '../scripts/reference-ratings.mjs'
import { randomInt } from 'node:crypto'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { pathToFileURL } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const bundle = await build({
  entryPoints: ['tests/reference-corpus.js'],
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
  const results = [],
    blind = process.argv.includes('--listen'),
    rounds = []
  for (const name of await page.evaluate(() => window.referenceCases)) {
    const { clips, ...result } = await page.evaluate(
      ([name, blind]) => window.referenceBench(name, blind),
      [name, blind],
    )
    if (blind) {
      const flip = randomInt(2)
      rounds.push({
        id: name,
        order: flip ? [version, 'legacy'] : ['legacy', version],
        audio: flip ? [clips[0], clips[2], clips[1]] : clips,
      })
    }
    results.push(result)
    console.log(
      result.id,
      result.bpm,
      result.meter,
      result.lanes + ' lanes',
      result.events + ' notes',
      'peak',
      result.signal.peak.toFixed(3),
    )
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/reference-quality.json', JSON.stringify(results, null, 2))
  const [jazz, electronic, rock, orchestra, lofi, game] = results
  for (const [i, c] of results.entries()) {
    const bpm = [120, 128, 120, 100, 84, 120][i],
      meter = ['4/4', '4/4', '4/4', '3/4', '4/4', '6/8'][i]
    const q = c.quality
    assert.equal(q.conflicts, 0)
    assert(q.signal.rms > 0.0005 && q.signal.peak < 0.985, c.id + ' selected mix')
    assert(q.coverage > 0 && q.style > 0 && q.style <= 100)
    for (const value of [q.independence, q.musicality, q.confidence])
      assert(value === null || (value >= 0 && value <= 100))
    assert(c.stable && c.events > 15 && c.lanes >= 4 && c.lanes <= 8, c.id + ' score')
    assert(
      c.signal.rms > 0.0005 && c.signal.peak < 0.985 && c.signal.zc > 10 && c.signal.side > 0,
      c.id + ' audio',
    )
    assert(Math.abs(c.bpm - bpm) <= 1, c.id + ' tempo')
    assert.equal(c.meter, meter, c.id + ' meter')
    assert(Math.abs(c.duration - (8 * (i === 3 ? 3 : i === 5 ? 2 : 4) * 60) / bpm) < 0.25, c.id + ' clock')
  }
  assert(jazz.swing > 0.61 && jazz.seventh > 0.45 && jazz.first >= 4 && jazz.grid[1] > 2.4 && jazz.lanes > 4)
  assert(jazz.report.after.score >= jazz.report.before.score && jazz.report.attempts.length > 0)
  assert(jazz.report.attempts.some((a) => a.kind === 'candidate'))
  assert(jazz.report.after.quality.style >= jazz.report.before.quality.style)
  assert(
    electronic.voices.includes('membrane') &&
      electronic.sub > 0.24 &&
      electronic.energy[4] < electronic.energy[3] * 0.7 &&
      electronic.swing < 0.54,
  )
  assert(rock.voices.includes('guitar') && rock.guitar > lofi.guitar && rock.fx.includes('saturation'))
  assert(orchestra.energy[7] > orchestra.energy[0] * 2 && orchestra.voices.includes('strings'))
  assert(
    lofi.voices.includes('feltkeys') &&
      lofi.swing > 0.55 &&
      lofi.swing < 0.64 &&
      lofi.fx.includes('tapeDeck'),
  )
  assert(game.triplet > 0.6 && game.grid[1] === 2 && game.grid[2] === 4)
  if (blind) {
    const template = await (
      await import('node:fs/promises')
    ).readFile('tests/reference-listening.html', 'utf8')
    const path = 'artifacts/reference-listening.html'
    await writeFile(
      path,
      template.replace('/*ROUNDS*/[]', () => JSON.stringify(rounds)),
    )
    await page.goto(pathToFileURL(path).href)
    assert.equal(await page.locator('audio').count(), 18)
    await page.locator('select').evaluateAll((list) => list.forEach((s) => (s.selectedIndex = 1)))
    await page.getByRole('button', { name: '查看结果' }).click()
    assert((await page.locator('output').innerText()).includes(version))
    const ratings = await page.evaluate(
      async () => await (await fetch(document.querySelector('output a').href)).json(),
    )
    const report = summarize([ratings])
    assert.equal(report.length, 12)
    assert.throws(() => summarize([ratings, ratings]), /Duplicate/)
    assert.throws(() => summarize([ratings.slice(1)]), /Incomplete/)
    const skipped = summarize([ratings.map((r) => ({ ...r, style: null, difference: 5, pass: true }))])
    assert(skipped.every((r) => !r.targetMet && !r.pass && r.uncertain === 1))
    console.log(path)
  }
  console.log('Six reference exercises passed')
} finally {
  await browser.close()
}

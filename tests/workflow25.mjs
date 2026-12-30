import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const b = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
const page = await b.newPage({ offline: true, locale: 'en-US', viewport: { width: 1350, height: 910 } })
page.setDefaultTimeout(9000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const ui = page.locator('.wl-production')
const btn = (name) => ui.getByRole('button', { name, exact: true }).first()
const click = async (name) => {
  await btn(name).click()
  await ui.locator('progress').waitFor({ state: 'hidden', timeout: 25000 })
  const error = await ui.locator('[role=alert]').allTextContents()
  assert.equal(error.join(''), '')
}
try {
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#production')
  await click('Use current mix')
  await click('Versions')
  await ui.locator('input[maxlength="400"]').fill('保留贝斯，只改最后四小节的军鼓')
  await click('Create variations × 3')
  await ui.locator('summary').filter({ hasText: 'A / B / C' }).click()
  for (const [id, index] of [
    ['B', 1],
    ['C', 2],
  ])
    await ui.getByLabel('Take ' + id, { exact: true }).selectOption({ index })
  await click('Matched loop')
  await click('B')
  await click('C')
  await ui.getByLabel('Part drums/38', { exact: true }).selectOption('1')
  await click('Review combination')
  await page.locator('.agent .changes input').first().waitFor()
  await page.locator('.agent').getByRole('button', { name: 'Discard', exact: true }).click()
  await page.locator('.agent .changes input').first().waitFor({ state: 'detached' })
  console.log('Portable matched switching and drum combination OK')
  await page.goto('about:blank')
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#production')
  await click('Live')
  await click('Start jam')
  const jam = ui.locator('.wl-deck').first()
  await jam.getByText(/\d+ \/ 16 · Next bar · \d+ · Drums/).waitFor()
  console.log('Ensemble', (await jam.innerText()).slice(0, 280))
  assert(await jam.getByText(/Next bar ·/).count())
  await jam.locator('input[type=checkbox]').uncheck()
  await jam.getByRole('button', { name: 'Undo', exact: true }).click()
  await jam.getByText(/\/ 16 · Undo/).waitFor({ timeout: 2100 })
  if (await btn('Original').isEnabled()) await click('Original')
  else await click('Stop')
  await click('Play layers')
  await ui.getByLabel('Cue', { exact: true }).fill('探索，进入战斗增加打击乐和弦乐，战斗结束后回到探索')
  await click('Cue')
  await click('Combat')
  await click('Boss')
  assert((await ui.locator('.wl-deck').last().innerText()).includes('Boss ·'))
  const dl = page.waitForEvent('download', { timeout: 25000 })
  await click('Unity + Godot · ZIP')
  const zip = await dl,
    bytes = readFileSync(await zip.path())
  assert.equal(bytes.readUInt32LE(0), 0x04034b50)
  const files = new Map()
  for (let p = 0; bytes.readUInt32LE(p) === 0x04034b50;) {
    const name = bytes.readUInt16LE(p + 26),
      length = bytes.readUInt32LE(p + 18)
    const begin = p + 30 + name + bytes.readUInt16LE(p + 28)
    files.set(bytes.subarray(p + 30, p + 30 + name).toString(), bytes.subarray(begin, begin + length))
    p = begin + length
  }
  const manifest = JSON.parse(files.get('manifest.json'))
  assert.deepEqual(manifest.cues, [0, 2, 0])
  assert(manifest.gains[2][3] > 0.55)
  assert.equal(manifest.states.length, 5)
  assert.equal(manifest.layers.length, 4)
  for (const l of manifest.layers) {
    const x = files.get(l.file)
    assert.equal(x.toString('ascii', 0, 4), 'RIFF')
    assert.equal(x.length, 44 + manifest.frames * 6)
    assert(x.subarray(44).some((n) => n > 0))
  }
  assert(files.get('WireludeScore.cs').toString().includes('PlayScheduled'))
  assert(files.get('wirelude_score.gd').toString().includes('set_cue'))
  console.log('Game ZIP', files.size, 'entries, frames', manifest.frames)
  await click('Master effects')
  await ui.getByLabel('Effect', { exact: true }).selectOption('console')
  await click('Add')
  await click('A/B · LUFS')
  await click('B')
  await click('A')
  await click('■')
  console.log('Loudness-matched insert switching OK')
  assert.deepEqual(errors, [])
} catch (e) {
  console.error(errors, (await ui.innerText().catch(() => '')).slice(0, 900))
  throw e
} finally {
  await b.close()
}

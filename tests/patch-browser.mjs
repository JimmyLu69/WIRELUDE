// Exercise the actual production studio and the standalone review artifact without a model.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

const work = await mkdtemp(join(tmpdir(), 'wirelude-browser-'))
const portProbe = createServer().listen(0, '127.0.0.1')
await once(portProbe, 'listening')
const port = portProbe.address().port
await new Promise((r) => portProbe.close(r))
const base = 'http://127.0.0.1:' + port
const studio = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--prod'], {
  env: { ...process.env, WIRELUDE_PORT: String(port), WIRELUDE_DATA_DIR: work },
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
const issues = []
async function fresh(offline = false) {
  const ctx = await browser.newContext({
    locale: 'en-US',
    offline,
    acceptDownloads: true,
    viewport: { width: 1366, height: 768 },
  })
  const p = await ctx.newPage()
  p.setDefaultTimeout(6500)
  p.on('pageerror', (e) => issues.push(e.message))
  if (offline)
    p.on('request', (r) => {
      if (/^https?:/.test(r.url())) issues.push('offline request to ' + r.url())
    })
  return p
}
async function ready(p, url) {
  await p.goto(url)
  await p.waitForSelector('.lanes')
  await p.evaluate(() => document.fonts.ready)
}
const button = (p, name) => p.getByRole('button', { name, exact: true })
const download = async (p, trigger, name) => {
  // A WAV download starts after the complete patch has rendered offline.
  // Keep the normal UI deadline for the click, and time the export separately.
  const started = Date.now()
  const [item] = await Promise.all([p.waitForEvent('download', { timeout: 45000 }), trigger.click()])
  const path = join(work, name)
  await item.saveAs(path)
  console.log('Export', name, Date.now() - started, 'ms')
  return path
}
async function session() {
  return (await fetch(base + '/api/session')).json()
}
async function eventually(check, description) {
  for (let i = 0; i < 70; i++) {
    if (await check()) return
    await wait(70)
  }
  assert.fail(description)
}
async function action(p, click) {
  const old = await session()
  await click()
  await eventually(async () => (await session()).revision > old.revision, 'expected a session update')
  await p.waitForTimeout(60)
  return session()
}
try {
  await Promise.race([
    once(studio.stdout, 'data'),
    once(studio, 'exit').then(() => {
      throw Error('Studio exited')
    }),
  ])
  browser = await chromium.launch({
    channel: process.env.BROWSER || 'chrome',
    headless: true,
    args: ['--mute-audio'],
  })

  const p = await fresh()
  p.on('pageerror', (e) => console.log(e.message))
  p.on('console', (s) => {
    if (s.type() === 'error') console.log(s.text().slice(0, 100))
  })
  await ready(p, base)
  if (process.env.PATCH_SHOTS) {
    await p.evaluate(() => document.fonts.ready)
    await p.screenshot({ path: resolve('artifacts/Arrangement.png') })
  }
  await button(p, 'Patch').click()
  const screenshot = async (name) => {
    if (process.env.PATCH_SHOTS) await p.screenshot({ path: resolve('artifacts/' + name + '.png') })
  }
  const snap = async () =>
    console.log('revision', (await session()).revision, 'toast', await p.locator('.toast').allTextContents())
  await screenshot('initial')
  await action(p, () => button(p, 'Enable routing').click())
  await p.keyboard.press('Escape')
  await action(p, () => p.getByLabel('Patch scale', { exact: true }).selectOption('Dorian'))
  await action(p, () => p.getByRole('button', { name: 'Set tonic D', exact: true }).click())
  assert.deepEqual((await session()).project.patch.harmony, { root: 2, mode: 'Dorian' })
  await screenshot('Patch-scale')
  await action(p, () => p.getByLabel('Patch scale', { exact: true }).selectOption(''))
  assert.equal((await session()).project.patch.harmony, undefined)
  await button(p, 'Play').click()
  await p.waitForTimeout(1250)
  await snap()
  await screenshot('graph')
  await button(p, 'Stop').click()
  await button(p, 'Patches').click()
  await action(p, () => button(p, 'Scale lab · Lead + chords').click())
  assert.equal(await p.getByLabel('Patch scale', { exact: true }).inputValue(), 'Minor')
  await p.getByText('3 linked', { exact: true }).waitFor()
  await p.getByText('F# · G# · A · B · C# · D · E', { exact: true }).waitFor()
  await p.locator('[data-node="snap"]').getByText('Minor', { exact: true }).waitFor()
  await button(p, 'Play').click()
  await p.waitForTimeout(600)
  await screenshot('Scale-lab')
  await p.locator('[data-node="harmonics"]').click()
  await p.getByLabel('Freeze spectrum history').click()
  await screenshot('Harmonics')
  await p.getByLabel('Freeze spectrum history').click()
  await button(p, 'Patches').click()
  await action(p, () => button(p, 'Keys + lead → Synth → Reverb').click())
  await p.waitForTimeout(850)
  await snap()
  await screenshot('synth')
  const render = async (name) => {
    await button(p, 'Export').click()
    const file = await download(p, p.getByRole('button', { name: /Stereo WAV/ }), name + '.wav')
    const data = await readFile(file)
    let peak = 0
    for (let i = 44; i < data.length; i += 2) peak = Math.max(peak, Math.abs(data.readInt16LE(i)))
    console.log(name, 'peak', peak)
    return peak
  }
  assert.ok((await render('synth')) > 100)
  await button(p, 'Stop').click()
  await action(p, () => button(p, 'Bypass voice').click())
  assert.ok((await render('silent')) < 2)
  await action(p, () => button(p, 'Undo').click())
  await p.locator('[data-node=voice]').click()
  await p.waitForTimeout(250)
  await screenshot('inspect')
  await p.getByLabel('Find module').fill('biquad')
  await action(p, () => button(p, 'Add Biquad').click())
  const graph = (await session()).project.patch
  const id = graph.nodes.at(-1).id
  await action(p, () => button(p, 'voice output').dragTo(button(p, id + ' input audio')))
  assert.ok((await session()).project.patch.cables.some((c) => c.from === 'voice' && c.to === id))
  await action(p, () => button(p, 'Disconnect').click())
  await action(p, () => button(p, 'voice output').dragTo(button(p, id + ' input audio')))
  await action(p, () => button(p, id + ' output').dragTo(button(p, 'master input audio')))
  await p.reload()
  await button(p, 'Patch').click()
  assert.equal(await p.locator('[data-kind=biquad]').count(), 1)
  await button(p, 'Play').click()
  await p.waitForTimeout(500)
  await screenshot('patched')
  await button(p, 'Share').click()
  const file = await download(p, p.getByText('Download playable HTML'), 'patch.html')
  const standalone = await fresh(true)
  await standalone.goto(pathToFileURL(file).href)
  await standalone.waitForSelector('.pt-stage')
  await button(standalone, 'Play').click()
  await standalone.waitForTimeout(600)
  assert.equal(await standalone.locator('[data-kind=biquad]').count(), 1)
  assert.deepEqual(await standalone.locator('.toast').allTextContents(), [])

  await p.keyboard.press('Escape')
  if (await p.locator('[role=dialog]:visible').count())
    await p.getByRole('button', { name: /Close/ }).filter({ visible: true }).first().click()
  await button(p, 'Stop').click()
  await p.getByLabel('Find module').fill('Python script')
  await action(p, () => button(p, 'Add Python script').click())
  await p
    .getByLabel('Python code')
    .fill('for i in range(0, steps, 8):\\n    play(i, 64, 2, .7)'.replace('\\n', '\n'))
  await button(p, 'Run Python').click()
  await p
    .waitForFunction(
      () => document.querySelector('.pt-settings pre')?.textContent?.includes('compiled'),
      null,
      { timeout: 20000 },
    )
    .catch(async (e) => {
      console.log(await p.locator('.pt-settings pre').allTextContents())
      throw e
    })
  assert.equal((await session()).project.patch.nodes.find((n) => n.kind === 'script').pattern.length, 16)
  await p.getByLabel('Find module').fill('Grid')
  await action(p, () => button(p, 'Add Grid').click())
  const afterGrid = (await session()).project.patch
  const gridId = afterGrid.nodes.find((n) => n.kind === 'grid').id
  const scriptId = afterGrid.nodes.find((n) => n.kind === 'script').id
  await p.locator('[data-node="' + scriptId + '"]').click()
  await p
    .getByLabel('Python code')
    .fill(
      [
        'hits = 0',
        'bank = grid("' + gridId + '")',
        'bank.set(2,3,.75)',
        'assert bank.get(2,3)==.75 and bank.get_cols()==8',
        'def on_pulse():',
        '    global hits',
        '    hits += 1',
        '    me.play_note(67, 90, .125)',
        'me.set("master","gain",.45,.25)',
      ].join('\n'),
    )
  const initialRev = (await session()).revision
  await button(p, 'Run + listen').click()
  await p.getByLabel('Python variables').filter({ hasText: 'hits = 32' }).waitFor({ timeout: 22000 })
  await eventually(async () => (await session()).revision > initialRev, 'atomic grid and callback result')
  const result = (await session()).project.patch.nodes
  const script = result.find((n) => n.id === scriptId)
  assert.equal(script.pattern.length, 32)
  assert.equal(script.pattern[1].step, 4)
  assert.equal(script.pattern[1].length, 2)
  assert.equal(script.cues[0].step, 4)
  assert.deepEqual(result.find((n) => n.id === gridId).pattern, [
    { step: 2, pitch: 63, velocity: 0.75, length: 1 },
  ])
  await p.getByLabel('Find module').fill('Script monitor')
  await action(p, () => button(p, 'Add Script monitor').click())
  await button(p, 'Fire Python pulse').click()
  await p.getByLabel('Python variables').filter({ hasText: 'hits = 33' }).waitFor()
  await button(p, 'Reset Python').click()
  await p.getByLabel('Python variables').waitFor({ state: 'detached' })
  console.log('Script callbacks, atomic grid editing, timed controls, Python scope and reset passed')
  await button(p, 'Patches').click()
  await action(p, () => button(p, 'Modular band · 4 tracks').click())
  await button(p, 'Play').click()
  await p.waitForTimeout(800)
  await screenshot('Modular-band')
  assert.ok((await render('Modular-band')) > 1000)
  await button(p, 'Stop').click()
  if (process.env.PATCH_SHOTS) {
    await button(p, 'Share').click()
    const example = await download(p, p.getByText('Download playable HTML'), 'band.html')
    const { copyFile } = await import('node:fs/promises')
    await copyFile(example, resolve('artifacts/Modular-band.html'))
    await copyFile(join(work, 'Modular-band.wav'), resolve('artifacts/Modular-band.wav'))
    const offline = await fresh(true)
    await offline.goto(pathToFileURL(example).href)
    await offline.waitForSelector('.pt-stage')
    await button(offline, 'Play').click()
    await offline.waitForTimeout(800)
    assert.equal(await offline.locator('[data-kind=drumSynth]').count(), 1)
    assert.deepEqual(await offline.locator('.toast').allTextContents(), [])
  }
  if (await p.locator('dialog[open]').count()) await button(p, 'Close').click()
  await button(p, 'Patches').click()
  await action(p, () => button(p, 'Empty patch').click())
  await p.getByLabel('Find module').fill('Beat blocks')
  await action(p, () => button(p, 'Add Beat blocks').click())
  const remixId = (await session()).project.patch.nodes.at(-1).id
  await action(p, () =>
    p.locator('input[type=file][accept="audio/*"]').setInputFiles(join(work, 'synth.wav')),
  )
  await p.locator('.pt-slices').waitFor()
  await action(p, () => p.locator('.pt-slices button').first().click())
  await action(p, () =>
    p
      .locator('.pt-slices button')
      .last()
      .click({ modifiers: ['Shift'] }),
  )
  assert.equal((await session()).project.patch.nodes.at(-1).text, '1 -8')
  await action(p, () => p.getByLabel('Connect output').selectOption('master:audio'))
  assert.ok((await render('remix')) > 100)
  await button(p, 'Share').click()
  const sampled = await download(p, p.getByText('Download playable HTML'), 'samples.html')
  const sampledTab = await fresh(true)
  await sampledTab.goto(pathToFileURL(sampled).href)
  await sampledTab.waitForSelector('.pt-stage')
  await button(sampledTab, 'Play').click()
  await sampledTab.waitForTimeout(800)
  assert.deepEqual(await sampledTab.locator('.toast').allTextContents(), [])
  assert.equal(await sampledTab.locator('[data-node="' + remixId + '"]').count(), 1)
  assert.deepEqual(issues, [])
  console.log('Patch checks passed in', browser.version())
} finally {
  await browser?.close()
  if (studio.exitCode === null) {
    const stop = once(studio, 'exit')
    studio.kill()
    await stop
  }
  await rm(work, { recursive: true, force: true })
}

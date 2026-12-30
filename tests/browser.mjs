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
  const event = p.waitForEvent('download', { timeout: 45000 })
  await trigger.click()
  const item = await event
  const path = join(work, name)
  await item.saveAs(path)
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
  const p = await fresh(),
    peer = await fresh()
  await ready(p, base)
  await ready(peer, base)
  const original = (await session()).project
  assert.equal(await p.locator('.lane').count(), 4)
  await button(p, 'Play').click()
  await eventually(
    async () => (await p.locator('.clock').textContent()) !== '01.01.01',
    'transport must advance',
  )
  await button(p, 'Stop').click()
  await button(p, 'Export').click()
  const wav = await readFile(await download(p, p.getByText('Stereo WAV'), 'test.wav'))
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 48000)
  assert.equal(wav.length, 16 * 48000 * 4 + 44)
  let peak = 0
  for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)))
  assert(peak > 1000 && peak < 32767)
  console.log('Audio: 16s / 48 kHz / stereo, peak', peak)
  const proposed = await action(p, () => p.getByText('Rework the ending').click())
  assert(proposed.draft)
  await peer.waitForSelector('.changes')
  await button(p, 'Clear all').click()
  await p.locator('.changes input').first().check()
  await button(p, 'B · Selected').click()
  assert.equal(
    await p.getByRole('slider', { name: 'Cutoff' }).getAttribute('aria-valuenow'),
    String(original.tracks[1].cutoff),
  )
  await button(p, 'A · Original').click()
  await button(p, 'Stop').click()
  await button(p, 'Share').click()
  const review = await download(p, button(p, 'Download review HTML'), 'Review.html')
  await button(p, 'Close').click()
  const offline = await fresh(true)
  await ready(offline, pathToFileURL(review).href)
  assert.equal(await offline.locator('.changes input:checked').count(), 1)
  assert((await offline.locator('.changes input').count()) > 2)
  await button(offline, 'B · Selected').click()
  await button(offline, 'Keep 1').click()
  await button(offline, 'Stop').click()
  await button(offline, 'Share').click()
  const copy = await download(offline, button(offline, 'Download playable HTML'), 'Copy.html')
  const other = await fresh(true)
  await ready(other, pathToFileURL(copy).href)
  await button(other, 'Export').click()
  const saved = JSON.parse(
    await readFile(await download(other, other.getByText('Project JSON'), 'copy.json'), 'utf8'),
  )
  assert.deepEqual(saved.tracks.slice(1), original.tracks.slice(1))
  assert.deepEqual(saved.tracks[0].notes, proposed.draft.project.tracks[0].notes)
  assert.deepEqual((await session()).project, original)
  console.log('Offline review: both versions, partial selection, re-export, no network')
  const accepted = await action(p, () => button(p, 'Keep 1').click())
  assert.deepEqual(accepted.project, saved)
  await peer.waitForSelector('.changes', { state: 'detached' })
  await action(p, () => button(p, 'Undo').click())
  assert.deepEqual((await session()).project, original)
  await action(p, () => button(p, 'Redo').click())
  assert.deepEqual((await session()).project, saved)
  await action(p, () => button(p, 'Lock bass').click())
  const lockV = await session()
  const invalid = await fetch(base + '/api/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'propose',
      revision: lockV.revision,
      edits: [{ op: 'track', track: 'bass', set: { volume: 0 } }],
    }),
  })
  assert(!invalid.ok)
  await action(p, () => button(p, 'Unlock bass').click())
  await action(p, () => button(p, 'Patch LFO').dragTo(button(p, 'Route LFO to amplitude')))
  assert.equal(await p.getByLabel('LFO routing').inputValue(), 'volume')
  await action(p, () => p.getByRole('slider', { name: 'Cutoff' }).press('ArrowRight'))
  await action(p, async () => {
    await p.getByLabel('Tempo', { exact: true }).fill('106')
    await p.getByLabel('Tempo', { exact: true }).press('Enter')
  })
  await eventually(
    async () => (await peer.getByLabel('Tempo', { exact: true }).inputValue()) === '106',
    'peer tempo update',
  )
  await p.reload()
  await p.waitForSelector('.lanes')
  assert.equal(await p.getByLabel('Tempo', { exact: true }).inputValue(), '106')
  assert.equal(await p.getByLabel('LFO routing').inputValue(), 'volume')
  console.log('Shared state: undo, redo, lock, modulation, parameters, tempo, refresh')
  await button(p, 'Select Drums').click()
  await button(p, 'Notes').click()
  await action(p, () => button(p, 'Kick step 1').click())
  assert.equal(await button(p, 'Kick step 1').getAttribute('aria-pressed'), 'false')
  await button(p, 'Mixer').click()
  await action(p, () => p.getByRole('slider', { name: 'Bass delay' }).press('ArrowRight'))
  await button(p, 'Project menu').click()
  await button(p, 'New project').click()
  await p.getByLabel('Project name').fill('Browser test')
  const blank = await action(p, () => button(p, 'Create project').click())
  assert(blank.project.tracks.every((t) => !t.notes.length))
  await button(p, 'Undo').click()
  await p.setViewportSize({ width: 390, height: 844 })
  const width = await p.locator('.lanes').evaluate((el) => el.getBoundingClientRect().width)
  assert(width <= 390)
  await button(p, 'Open agent').click()
  await p.waitForSelector('.agent-head')
  await button(p, 'Hide agent').click()
  await p.waitForSelector('.agent-head', { state: 'hidden' })
  const player = await fresh(true)
  await ready(player, pathToFileURL(resolve('dist/Wirelude.html')).href)
  await button(player, 'Play').click()
  await eventually(
    async () => (await player.locator('.clock').textContent()) !== '01.01.01',
    'portable audio must play',
  )
  assert.deepEqual(issues, [])
  console.log('Passed UI, mobile layout and offline tests in', browser.version())
} finally {
  await browser?.close()
  if (studio.exitCode === null) {
    const done = once(studio, 'exit')
    studio.kill()
    await done
  }
  await rm(work, { recursive: true, force: true })
}

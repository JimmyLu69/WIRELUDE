import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright'
import { mkdtemp, readFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHandler } from '../server/api.ts'

const dir = await mkdtemp(join(tmpdir(), 'wirelude-reference-'))
await mkdir('artifacts', { recursive: true })
const server = createServer(
  createHandler(dir, async (req, res) => {
    const name = req.url === '/' ? 'index.html' : req.url.slice(1)
    if (!/^[a-zA-Z0-9.\/_-]+$/.test(name) || name.includes('..')) return res.writeHead(404).end()
    try {
      const bytes = await readFile(join('dist', name))
      res.setHeader(
        'Content-Type',
        name.endsWith('.js')
          ? 'text/javascript'
          : name.endsWith('.css')
            ? 'text/css'
            : name.endsWith('.html')
              ? 'text/html'
              : 'application/octet-stream',
      )
      res.end(bytes)
    } catch {
      res.writeHead(404).end()
    }
  }),
).listen(0, '127.0.0.1')
await once(server, 'listening')
const root = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1260, height: 812 } })
await page.addInitScript(() => {
  window.audioDecodes = 0
  window.workerMeasurements = 0
  const post = Worker.prototype.postMessage
  Worker.prototype.postMessage = function (...args) {
    if (args[0]?.region === 'whole' && args[0].channels)
      this.addEventListener(
        'message',
        (event) => {
          if (event.data?.measurement) window.workerMeasurements++
        },
        { once: true },
      )
    return post.apply(this, args)
  }
  const decode = BaseAudioContext.prototype.decodeAudioData
  BaseAudioContext.prototype.decodeAudioData = function (...args) {
    window.audioDecodes++
    return decode.apply(this, args)
  }
})
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(process.env.CI ? 18000 : 7000)
// Test pulses have deliberately different spectra, rates and channel energy.
function audio(name, bpm, hz, seconds = 8, activeSeconds = seconds) {
  const rate = 24000,
    frames = seconds * rate,
    b = Buffer.alloc(44 + 2 * frames)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(2 * rate, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(2 * frames, 40)
  for (let i = 0; i < activeSeconds * rate; i++) {
    const t = (i % Math.round((rate * 60) / bpm)) / rate
    b.writeInt16LE(Math.round(18000 * Math.sin(t * hz * Math.PI * 2) * Math.exp(-t * 19)), 44 + 2 * i)
  }
  return { name, mimeType: 'audio/wav', buffer: b }
}
const get = async () => fetch(root + '/api/session').then((r) => r.json())
try {
  const original = await get()
  await page.goto(root)
  await page.locator('.wl-song-link').click()
  const studio = page.locator('.ref-page')
  await studio.waitFor({ state: 'visible' })
  const file = studio.locator('input[type=file]')
  const add = async (files) => {
    await file.setInputFiles(files)
    await studio.locator('.ref-drop:enabled').waitFor()
  }
  const btn = (name) => studio.getByRole('button', { name, exact: true })
  const quiet = audio('steady.wav', 120, 440)
  for (let i = 0; i < (quiet.buffer.length - 44) / 2; i++)
    quiet.buffer.writeInt16LE(Math.round(327.67 * Math.sin((2 * Math.PI * 440 * i) / 24000)), 44 + i * 2)
  await add([quiet])
  await studio.locator('.ref-create').click()
  const [steady] = await Promise.all([page.waitForEvent('download'), btn('Save style').click()])
  const saved = await readFile(await steady.path(), 'utf8')
  assert(JSON.parse(saved).profile.energy.every((v) => v <= 1))
  await btn('Remove steady.wav').click()
  await add([{ name: 'steady.json', mimeType: 'application/json', buffer: Buffer.from(saved) }])
  await studio.locator('.ref-take').nth(2).waitFor()
  await btn('Remove Saved style').click()
  await add([audio('sparse.wav', 120, 245, 96, 3)])
  await studio.locator('.ref-file').first().waitFor()
  assert(
    await page.evaluate(() => window.workerMeasurements > 0),
    'analysis must complete in a worker when available',
  )
  const decodeCount = await page.evaluate(() => window.audioDecodes)
  await btn('Listen to source sparse.wav').click()
  await btn('Stop source sparse.wav').click()
  const range = studio.getByLabel('Analyze sparse.wav', { exact: true })
  await range.selectOption('ending')
  await studio.locator('[role=alert]').waitFor()
  assert.equal(await range.inputValue(), 'whole')
  await range.selectOption('opening')
  await studio.locator('.ref-drop:enabled').waitFor()
  assert.equal(await range.inputValue(), 'opening')
  assert.equal(
    await page.evaluate(() => window.audioDecodes),
    decodeCount,
    'changing regions must reuse decoded PCM',
  )
  await btn('Remove sparse.wav').click()
  await add([audio('silent.wav', 90, 0), audio('low.wav', 90, 95)])
  await studio.locator('.ref-file').first().waitFor()
  assert.match(await studio.locator('[role=alert]').innerText(), /silent/)
  assert.equal(await page.locator('#ref-bpm').inputValue(), '90')
  console.log('one', await studio.locator('.ref-tags').allTextContents())
  await studio.locator('.ref-create').click()
  await studio.locator('.ref-take').nth(2).waitFor()
  assert.equal(await studio.locator('.ref-take').count(), 3)
  await add([audio('top.wav', 144, 3200)])
  await studio.locator('.ref-file').nth(1).waitFor()
  assert.equal(await studio.locator('.ref-take').count(), 0)
  assert.equal(await page.locator('#ref-bpm').inputValue(), '117')
  const grooveWeight = studio.getByRole('slider', { name: 'Groove · Weight A', includeHidden: true })
  const roleMix = studio.locator('.ref-settings .ref-blend').first()
  await roleMix.locator('summary').click()
  await grooveWeight.press('Home')
  assert.equal(await page.locator('#ref-bpm').inputValue(), '144')
  await roleMix.getByRole('button', { name: 'Auto blend' }).click()
  assert.equal(await page.locator('#ref-bpm').inputValue(), '117')
  const weights = studio.locator('.ref-file input[type=range]')
  await weights.first().press('Home')
  assert.equal(await page.locator('#ref-bpm').inputValue(), '144')
  await weights.last().press('Home')
  assert.match(await studio.locator('[role=alert]').innerText(), /weight/)
  await btn('Remove top.wav').click()
  assert.equal(await page.locator('#ref-bpm').inputValue(), '90')
  await add([audio('top.wav', 144, 3200)])
  await studio.locator('.ref-file').nth(1).waitFor()
  console.log(
    'blend',
    await studio.locator('.ref-tags').allTextContents(),
    await page.locator('#ref-bpm').inputValue(),
  )
  await page.locator('#ref-bpm').press('End')
  await weights.first().press('ArrowLeft')
  await studio.getByLabel('Groove', { exact: true }).selectOption({ index: 2 })
  assert.equal(await page.locator('#ref-bpm').inputValue(), '200')
  await btn('Auto').click()
  assert.equal(await page.locator('#ref-bpm').inputValue(), '144')
  await studio.getByLabel('Instruments', { exact: true }).selectOption({ index: 1 })
  await studio.locator('.ref-create').click()
  await studio.locator('.ref-take').nth(2).waitFor()
  assert.equal(await page.locator('#ref-bpm').inputValue(), '144')
  await page.screenshot({ path: 'artifacts/reference.png' })
  console.log(
    'pinned',
    await page.locator('#ref-bpm').inputValue(),
    await studio.locator('.ref-output').innerText(),
  )
  for (const title of ['Balanced', 'Stripped back', 'More drive']) {
    await btn('Listen ' + title).click()
    await btn('Stop ' + title).waitFor()
    await btn('Stop ' + title).click()
  }
  await studio.locator('.ref-check').first().click()
  await studio.locator('.ref-score').first().waitFor()
  const scoreText = await studio.locator('.ref-score').innerText()
  for (const label of [
    'Match',
    'Style match',
    'Melody independence',
    'Musicality',
    'Evidence coverage',
    'Analysis confidence',
  ])
    assert(scoreText.includes(label), label)
  assert.deepEqual(await get(), original)
  const [wav] = await Promise.all([page.waitForEvent('download'), btn('WAV More drive').click()])
  const bytes = await readFile(await wav.path())
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(bytes.length, 44 + 4 * Math.round(((8 * 4 * 60) / 144) * 48000))
  let peak = 0
  for (let i = 44; i < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)))
  assert(peak > 128 && peak < 32767, 'signal peak ' + peak)
  assert.deepEqual(await get(), original)
  await page.locator('#ref-bars').selectOption('32')
  assert.equal(await studio.locator('.ref-take').count(), 0)
  await studio.locator('.ref-create').click()
  await studio.locator('.ref-take').nth(2).waitFor()
  const view = () => studio.locator('.ref-pattern').evaluateAll((nodes) => nodes.map((n) => n.innerHTML))
  const before = await view()
  assert.equal(await studio.locator('.ref-pattern').first().getAttribute('data-bars'), '32')
  await btn('25–32').click()
  assert.equal(await studio.locator('.ref-pattern').first().getAttribute('data-bars'), '8')
  await btn('Listen Balanced').click()
  await btn('Stop Balanced').waitFor()
  await btn('Full song').click()
  assert.deepEqual(await view(), before)
  const [style] = await Promise.all([page.waitForEvent('download'), btn('Save style').click()])
  const profile = await readFile(await style.path())
  assert(!profile.toString().includes('.wav'))
  assert.equal(JSON.parse(profile.toString()).bars, 32)
  assert.equal(JSON.parse(profile.toString()).format, 'wirelude-style-2')
  const rpc = new Client({ name: 'reference-check', version: '1' })
  try {
    await rpc.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', 'server/mcp.ts'],
        env: {
          WIRELUDE_PORT: String(server.address().port),
          WIRELUDE_DATA_DIR: dir,
          BROWSER: process.env.BROWSER || 'chrome',
        },
      }),
    )
    const request = {
      name: 'wirelude_music',
      arguments: {
        revision: original.revision,
        referenceStyle: profile.toString(),
        variation: 'sparse',
        passes: 1,
      },
    }
    const response = await rpc.callTool(request, undefined, { timeout: 16000 })
    assert(!response.isError, response.content[0].text.slice(0, 240))
    const proposal = JSON.parse(response.content[0].text)
    assert.equal(proposal.bars, 32)
    assert.equal(proposal.edits.at(-1).value.timeline.bars, 32)
    assert(proposal.report.after.score >= proposal.report.before.score)
    const q = proposal.report.after.quality
    assert.equal(q.independence, null)
    assert.equal(q.stems.length, proposal.report.windows.length)
    assert(q.stems.some((w) => Object.values(w).some(Number.isFinite)))
    assert.equal(q.roleErrors.length, q.stems.length)
    for (const [i, window] of proposal.report.windows.entries()) {
      assert.deepEqual(window.after, q.stems[i])
      assert.deepEqual(window.before, proposal.report.before.quality.stems[i])
      assert.deepEqual(window.roleErrors, q.roleErrors[i])
    }
    for (const attempt of proposal.report.attempts) {
      assert(attempt.reason)
      if (attempt.kept) assert(attempt.reason === 'improved' && attempt.paired.every((d) => d >= -3))
    }
    assert(q.coverage > 0 && q.coverage <= 100 && q.style <= 100 && q.references === 0)
    assert.deepEqual(await get(), original)
    const rejected = await rpc.callTool({ ...request, arguments: { ...request.arguments, passes: 4 } })
    assert(rejected.isError)
    console.log('MCP reference proposal verified', proposal.report.before.score, proposal.report.after.score)
  } finally {
    await rpc.close()
  }
  await btn('Remove low.wav').click()
  await btn('Remove top.wav').click()
  await add([{ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"seed":-1}') }])
  assert.match(await studio.locator('[role=alert]').innerText(), /style file/)
  await add([{ name: 'demo.json', mimeType: 'application/json', buffer: profile }])
  await studio.locator('.ref-take').nth(2).waitFor()
  assert.deepEqual(await view(), before)
  assert.equal(await page.locator('#ref-bars').inputValue(), '32')
  await btn('Use as draft Stripped back').click()
  await studio.waitFor({ state: 'hidden' })
  const after = await get()
  assert.deepEqual(after.project, original.project)
  const p = after.draft.project
  assert.equal(p.bpm, 144)
  assert.equal(p.production.timeline.bars, 32)
  assert(
    p.production.timeline.lanes.every(
      (l) => l.clips.length === 4 && l.clips.slice(1).every((c) => c.localNotes && c.notes.length),
    ),
  )
  assert.equal(p.production.timeline.lanes.length, 4)
  assert(p.tracks.every((t) => t.notes.length))
  assert(!JSON.stringify(after).includes('low.wav'))
  const res = await fetch(root + '/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: after.revision, type: 'reject' }),
  })
  assert(res.ok)
  const restored = await get()
  assert.deepEqual(restored.project, original.project)
  assert(!restored.draft)
  const zh = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 } })
  zh.on('pageerror', (e) => errors.push(e.message))
  zh.setDefaultTimeout(5500)
  await zh.goto(root + '/#reference')
  const panel = zh.locator('.ref-page')
  await panel.waitFor({ state: 'visible' })
  await panel
    .locator('input[type=file]')
    .setInputFiles([audio('节奏.wav', 90, 97), audio('色彩.wav', 144, 3100)])
  await panel.locator('.ref-file').nth(1).waitFor()
  await panel.locator('.ref-create').click()
  await panel.locator('.ref-take').nth(2).waitFor()
  await zh.screenshot({ path: 'artifacts/reference-zh.png' })
  assert.equal(await panel.locator('.ref-take').count(), 3)
  assert.match(await panel.innerText(), /参考曲/)
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), 'horizontal overflow')
  await zh.close()
  const load = await fetch(root + '/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision: restored.revision,
      type: 'apply',
      label: 'Long project',
      edits: [{ op: 'production', value: p.production }],
    }),
  })
  assert(load.ok, await load.text())
  await page.goto(root + '/')
  await page.reload()
  const scroll = page.locator('.wl-scroll')
  await scroll.waitFor()
  const checkWidth = async () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.wl-scroll')
      return el && el.clientWidth > 200 && el.scrollWidth <= el.clientWidth + 2
    })
  await checkWidth()
  assert.equal(await scroll.locator('.wl-ruler button').count(), 32)
  assert.match(await page.locator('.wl-details').innerText(), /Bar 1/)
  await page.getByRole('slider', { name: 'Zoom', exact: true }).press('End')
  await page.waitForFunction(() => document.querySelector('.wl-scroll').scrollWidth > 4000)
  await page.getByRole('button', { name: 'Fit song' }).click()
  await checkWidth()
  await page.setViewportSize({ width: 980, height: 740 })
  await checkWidth()
  assert.deepEqual(errors, [])
  console.log('ok', p.bpm, p.key, bytes.length)
} catch (e) {
  console.error(
    (await page.locator('body').innerText()).slice(-680),
    await page.locator('.danger').allTextContents(),
    errors,
  )
  await page.screenshot({ path: 'artifacts/ref-fail.png' })
  throw e
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
}

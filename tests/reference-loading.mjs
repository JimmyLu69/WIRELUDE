import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
const root =
  process.argv[2] || execFileSync(process.execPath, ['scripts/web.mjs'], { encoding: 'utf8' }).trim()
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio'],
})
const stats = []
try {
  for (const mode of ['cold', 'full', 'cancel']) {
    const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' })
    page.setDefaultTimeout(5600)
    const sent = [],
      errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    let finish = 0,
      zero = Date.now(),
      first
    await page.addInitScript(() => {
      const random = crypto.getRandomValues.bind(crypto)
      crypto.getRandomValues = (a) =>
        a instanceof Uint32Array && a.length === 1 ? ((a[0] = 281), a) : random(a)
    })
    const hit = new Promise((r) => (first = r))
    await page.route('https://reference.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      const file = join(root, path === '/' ? 'index.html' : path)
      if (!file.startsWith(root) || !existsSync(file)) return route.abort()
      let item
      if (path.endsWith('.ogg')) {
        item = { path, size: statSync(file).size, at: Date.now() - zero }
        sent.push(item)
        first()
        finish = Math.max(Date.now() + 35, finish) + item.size / 2500
        await delay(mode === 'cold' ? Math.max(0, finish - Date.now()) : 1550)
        item.sent = Date.now() - zero
      }
      try {
        await route.fulfill({ path: file })
      } catch {
        if (item) item.stopped = true
      }
    })
    await page.goto('https://reference.test/#reference')
    if (mode === 'full') await page.locator('#wl-takes').evaluate((node) => node.remove())
    const panel = page.locator('.ref-page')
    await panel.locator('input[type=file]').setInputFiles([audio('a.wav', 90, 90), audio('b.wav', 144, 1950)])
    await panel.locator('.ref-file').nth(1).waitFor()
    await page.locator('#ref-bars').selectOption('16')
    const create = panel.locator('.ref-create')
    await create.click()
    const check = panel.locator('.ref-check').first()
    const score = panel.locator('.ref-score').first()
    await check.waitFor()
    zero = Date.now()
    await check.click()
    await Promise.race([hit, delay(2500)])
    let record = { mode, sent, errors }
    if (mode === 'full') {
      await score.waitFor()
      assert.equal(await score.locator('strong').innerText(), stats[0].score)
      assert.ok(sent.every((e) => e.path.startsWith('/instruments/')))
      assert.deepEqual(errors, [])
      console.log('Full and selective render scores agree')
      await page.close()
      continue
    }
    if (mode === 'cold') {
      await score.waitFor()
      record.ms = Date.now() - zero
      record.score = await score.locator('strong').innerText()
      record.requestsOnFirst = sent.length
      await create.click()
      zero = Date.now()
      await check.click()
      await score.waitFor()
      record.warm = Date.now() - zero
      assert.equal(sent.length, record.requestsOnFirst)
      await page.reload()
      await panel
        .locator('input[type=file]')
        .setInputFiles([audio('a.wav', 90, 90), audio('b.wav', 144, 1950)])
      await panel.locator('.ref-file').nth(1).waitFor()
      await page.locator('#ref-bars').selectOption('16')
      await create.click()
      await check.click()
      await score.waitFor()
      assert.equal(sent.length, record.requestsOnFirst, 'CacheStorage avoids a second transfer on reload')
      assert.equal(await score.locator('strong').innerText(), record.score)
    } else {
      const cancelled = Date.now()
      await check.click()

      await panel.locator('.ref-create:enabled').waitFor()
      record.cancelWait = Date.now() - cancelled
      await delay(1600)
      record.scores = await score.count()
    }
    stats.push(record)
    const bytes = sent.slice(0, record.requestsOnFirst).reduce((s, e) => s + e.size, 0)
    console.log({ ...record, sent: sent.length, bytes })
    assert.deepEqual(errors, [])
    assert.ok(sent.length && sent.every((e) => e.path.startsWith('/takes/')))
    if (mode === 'cold') {
      assert.ok(bytes <= 3000000)
      assert.ok(record.ms < 5500 && record.warm < 2800)
    } else {
      assert.equal(record.scores, 0)
      assert.ok(record.cancelWait < 300)
    }
    await page.close()
  }
} finally {
  await browser.close()
}
function audio(name, bpm, hz) {
  const rate = 24000,
    frames = 8 * rate,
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
  for (let i = 0; i < frames; i++) {
    const t = (i % Math.round((rate * 60) / bpm)) / rate
    b.writeInt16LE(Math.round(18000 * Math.sin(t * hz * Math.PI * 2) * Math.exp(-t * 19)), 44 + 2 * i)
  }
  return { name, mimeType: 'audio/wav', buffer: b }
}

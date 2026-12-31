// Build with npm run build:web, then pass the generated folder, or a public URL for a read-only smoke test.
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import assert from 'node:assert/strict'
const input = process.argv[2]
const external = /^https:\/\//.test(input)
let server,
  version = 1
let url = input
if (!external) {
  assert(existsSync(join(input, 'sw.js')))
  const current = JSON.parse(readFileSync(join(input, 'version.json'))).build
  const next = '1122334455667788'
  server = createServer((req, res) => {
    const path = req.url.split('?')[0].slice(1) || 'index.html'
    if (!/^[a-zA-Z0-9_-]+(?:\/[\w-]+)?(?:\.[\w]+)?$/.test(path) || !existsSync(join(input, path))) {
      res.writeHead(404).end()
      return
    }
    const types = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
      '.json': 'application/json',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ogg': 'audio/ogg',
    }
    let data = readFileSync(join(input, path))
    if (version === 2 && ['index.html', 'sw.js', 'version.json'].includes(path))
      data = Buffer.from(data.toString().replaceAll(current, next))
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/)
    if (path === 'review-template.bin' && range) {
      const a = Number(range[1]),
        b = Number(range[2])
      res
        .writeHead(206, {
          'Content-Range': 'bytes ' + a + '-' + b + '/' + data.length,
          'Content-Type': 'application/octet-stream',
        })
        .end(data.subarray(a, b + 1))
      return
    }
    res
      .writeHead(200, {
        'Content-Type': types[extname(path)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      })
      .end(data)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  url = 'http://127.0.0.1:' + server.address().port
}
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, locale: 'en-US' })
  const page = await ctx.newPage()
  const errors = [],
    requests = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log('page error', e.message.slice(0, 140))
  })
  page.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname)
  })
  page.setDefaultTimeout(external ? 32000 : 9500)
  const nav = await page.goto(url, { waitUntil: 'domcontentloaded' })
  console.log('public shell', nav.status(), page.url(), await page.title())
  assert(nav.ok())
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  const check = async (message) => {
    await click('Project menu')
    await page.locator('.update-entry').click()
    const status = page.locator('.update-header strong')
    await status.waitFor()
    await page.waitForFunction(
      () => !document.querySelector('.update-header strong')?.textContent?.includes('Checking'),
    )
    console.log('updates', await page.locator('.update-header').innerText())
    assert.equal(await status.innerText(), message)
  }
  await click('Play')
  await page.locator('[aria-label="Pause"]').waitFor()
  await page.waitForTimeout(650)
  await click('Stop')
  await check('Up to date')
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller))
  await page.keyboard.press('Escape')
  if (!(await page.locator('.quick button').first().isVisible())) await click('Open agent')
  await page.locator('.quick button').first().click()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('wirelude.portable.v1:/') || '{}').draft)
  const snapshot = () => page.evaluate(() => localStorage.getItem('wirelude.portable.v1:/'))
  const before = await snapshot()
  console.log('draft', JSON.parse(before).draft.label)
  if (!external) {
    version = 2
    await check('Update ready')
    await Promise.all([page.waitForEvent('load'), click('Reload to apply')])
    await page.locator('[aria-label="Play"]').waitFor()
    assert.equal(
      await page.locator('meta[name="wirelude-build"]').getAttribute('content'),
      '1122334455667788',
    )
  } else await page.reload()
  await page.locator('[aria-label="Play"]').waitFor()
  assert.equal(await snapshot(), before)
  console.log('restored draft', JSON.parse(before).revision)
  const bank = await page.evaluate(async () => {
    const r = await fetch('/instruments/violinshort.ogg')
    const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await r.arrayBuffer())
    return [b.numberOfChannels, b.duration]
  })
  assert(bank[0] === 2 && bank[1] > 1)
  console.log('recorded violin', bank)
  if (!external || process.argv.includes('--export')) {
    await click('Share')
    const started = Date.now()
    await page.locator('dialog').evaluate((dialog) => {
      let last = ''
      new MutationObserver(() => {
        const status = dialog.querySelector('small.mint')?.textContent
        if (status && status !== last) {
          last = status
          console.log('Export status', status)
        }
      }).observe(dialog, { subtree: true, childList: true, characterData: true })
    })
    page.on('console', (m) => {
      if (m.text().startsWith('Export status') || m.type() === 'error') console.log(m.text().slice(0, 155))
    })
    let parts = 0
    page.on('response', (r) => {
      if (r.url().endsWith('review-template.bin') && ++parts % 5 === 1)
        console.log('template', parts, r.status(), r.headers()['content-range'], Date.now() - started)
    })
    page.on('requestfailed', (r) => {
      if (r.url().endsWith('review-template.bin')) console.log(r.failure())
    })
    const [dl] = await Promise.all([
      Promise.race([
        page.waitForEvent('download', { timeout: 200000 }),
        page
          .locator('dialog small.mint')
          .filter({ hasText: /failed|unexpected|incomplete|invalid|reload|error|timed out/i })
          .waitFor({ timeout: 200000 })
          .then(async () => {
            throw Error(await page.locator('dialog small.mint').innerText())
          }),
      ]),
      click('Download review HTML'),
    ])
    const path = await dl.path()
    const source = readFileSync(path, 'utf8')
    assert(
      source.includes('<meta name="wirelude-snapshot"') &&
        source.includes('id="instrument-violinshort"') &&
        !source.includes('<meta name="wirelude-build"'),
    )
    const dir = mkdtempSync(join(tmpdir(), 'wirelude-export-check-'))
    const file = join(dir, 'draft.html')
    const offline = await browser.newPage({ offline: true, locale: 'en-US' })
    try {
      await dl.saveAs(file)
      await offline.goto(pathToFileURL(file).href)
      await offline.locator('[aria-label="Play"]').waitFor()
      assert(
        await offline.evaluate(
          () =>
            !!document.querySelector('meta[name="wirelude-snapshot"]') &&
            !document.querySelector('meta[name="wirelude-build"]') &&
            window.__WIRELUDE_PORTABLE__,
        ),
      )
    } finally {
      await offline.close()
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('export bytes', source.length)
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
  console.log('No studio API calls or uncaught errors')
} finally {
  await browser.close()
  server?.close()
}

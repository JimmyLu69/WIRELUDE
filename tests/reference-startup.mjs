import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { once } from 'node:events'
import { brotliCompressSync, constants } from 'node:zlib'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { exercise, suite } from './reference-exercises.js'
const root = resolve(process.argv[2])
const recording = process.argv.slice(3)
const dataCache = new Map()
function dataFor(path) {
  if (!dataCache.has(path)) {
    const bytes = readFileSync(path)
    const compress = /\.(js|html|css|json|svg)$/.test(path)
    dataCache.set(path, {
      compress,
      bytes: compress
        ? brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
        : bytes,
    })
  }
  return dataCache.get(path)
}
function fixture(spec) {
  globalThis.AudioBuffer ??= class {
    constructor({ length, sampleRate, numberOfChannels }) {
      this.length = length
      this.sampleRate = sampleRate
      this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
    }
    getChannelData(i) {
      return this.data[i]
    }
  }
  const clip = exercise(spec),
    frames = clip.length,
    rate = clip.sampleRate
  const b = Buffer.alloc(44 + frames * 4)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(2, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 4, 28)
  b.writeUInt16LE(4, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(frames * 4, 40)
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < frames; i++)
      b.writeInt16LE(
        Math.round(32767 * Math.min(1, Math.max(-1, clip.getChannelData(c)[i]))),
        44 + i * 4 + c * 2,
      )
  return { name: spec.id + '.wav', mimeType: 'audio/wav', buffer: b }
}
const types = {
  '.js': 'application/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}
const t0 = Date.now(),
  ms = () => Date.now() - t0,
  files = []
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const f = resolve(root, '.' + (path === '/' ? '/index.html' : path))
  if (!f.startsWith(root + sep) || !existsSync(f) || !types[extname(f)] || req.method !== 'GET') {
    res.writeHead(404).end()
    return
  }
  const { bytes, compress } = dataFor(f)
  files.push({ path, t: ms(), size: bytes.length, cache: req.headers['cache-control'] })
  res.writeHead(200, {
    'Content-Type': types[extname(f)],
    ...(compress ? { 'Content-Encoding': 'br' } : {}),
    'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
  })
  res.end(bytes)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] })
let page
try {
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1460, height: 1040 } })
  const url = 'http://127.0.0.1:' + server.address().port + '/#reference'
  await page.addInitScript(() => {
    const random = crypto.getRandomValues.bind(crypto)
    crypto.getRandomValues = (a) =>
      a instanceof Uint32Array && a.length === 1 ? ((a[0] = 296), a) : random(a)
  })
  page.on('pageerror', (e) => console.log('error', e.message.slice(0, 200)))
  page.setDefaultTimeout(23000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 80,
    downloadThroughput: 1250000,
    uploadThroughput: 1250000,
  })
  await page.addInitScript(() => {
    const raw = AudioBufferSourceNode.prototype.start
    window.started = []
    AudioBufferSourceNode.prototype.start = function (...a) {
      if (this.context instanceof AudioContext && this.buffer?.duration > 0.25) {
        window.started.push({
          wall: performance.now(),
          now: this.context.currentTime,
          at: a[0],
          duration: this.buffer.duration,
        })
      }
      return raw.apply(this, a)
    }
  })
  const start = ms()
  await page.goto(url)
  const studio = page.locator('.ref-page')
  await studio.waitFor()
  const ready = ms() - start
  console.log('ready', ready)
  const input = studio.locator('input[type=file]')
  const now = ms()
  await input.setInputFiles(recording.length ? recording : suite.slice(0, 3).map(fixture))
  await studio
    .locator('.ref-file')
    .nth((recording.length || 3) - 1)
    .waitFor()
  const analyzed = ms() - now
  console.log('WAVs processed', analyzed, await page.locator('#ref-bpm').inputValue())
  await page.locator('#ref-bars').selectOption('32')
  const make = ms()
  await studio.locator('.ref-create').click()
  const first = studio.locator('.ref-take').first()
  await first.waitFor()
  const generated = ms() - make
  console.log('generation', generated, 'ms', await studio.locator('.ref-take').count())
  const initial = ms()
  const btn = (name) => studio.getByRole('button', { name, exact: true })
  const listen = btn('Listen Balanced'),
    stop = btn('Stop Balanced')
  const click = await page.evaluate(() => performance.now())
  await listen.click()
  await stop.waitFor()
  await page.waitForFunction(() => window.started.length > 0)
  const complete = ms()
  console.log('audition ready', complete - initial, 'ms')
  const scheduled = await page.evaluate(() => window.started[0])
  const latency = Math.round(scheduled.wall - click + 1000 * (scheduled.at - scheduled.now))
  console.log('scheduled audio', latency)
  await page.waitForFunction(() => window.started.length >= 2, undefined, { timeout: 12000 })
  const streams = await page.evaluate(() => window.started)
  const gap = streams[1].at - (streams[0].at + streams[0].duration)
  console.log('seam', gap)
  await stop.click()
  await listen.waitFor()
  const perf = { ready, analyzed, generated, latency, streams, gap, files }
  mkdirSync('artifacts', { recursive: true })
  writeFileSync('artifacts/reference-startup.json', JSON.stringify(perf, null, 2))
  assert.ok(gap <= 0.005 && gap >= -0.03, 'opening seam')
  assert.equal(files.filter((f) => /^\/assets\/index-.*js$/.test(f.path)).length, 1)
  if (process.env.WIRELUDE_PERF_GATE === '1') {
    assert(
      ready <= 3000 && analyzed <= 1500 && generated <= 3000 && latency <= 2000,
      'reference startup budget',
    )
  }
  for (const [tag, a, b] of [
    ['listen', initial, complete],
    ['after', complete, ms()],
  ]) {
    const sample = files.filter((f) => f.path.endsWith('.ogg') && f.t >= a && f.t <= b)
    console.log(tag, {
      requests: sample.length,
      bytes: sample.reduce((s, r) => s + r.size, 0),
      groups: [...new Set(sample.map((o) => o.path.split('/').at(-1).split('-')[0]))],
    })
  }
  console.log(
    'js',
    files.filter((f) => f.path.endsWith('.js')),
  )
  console.log('sw', await page.evaluate(() => navigator.serviceWorker.controller?.state))
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
}

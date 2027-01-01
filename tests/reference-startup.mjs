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
const weak = process.argv.includes('--weak'),
  recovery = process.argv.includes('--recovery')
const full = recovery || process.argv.includes('--full')
const early = process.argv.includes('--early')
const pulses = process.argv.includes('--pulses')
const recording = process.argv.slice(3).filter((s) => !s.startsWith('--'))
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
  '.bin': 'application/octet-stream',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}
const t0 = Date.now(),
  ms = () => Date.now() - t0,
  files = []
const handoff = process.argv.includes('--handoff')
let allowIntake, allowEditor
const intakeGate = new Promise((r) => (allowIntake = r))
const editorGate = new Promise((r) => (allowEditor = r))
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const f = resolve(root, '.' + (path === '/' ? '/index.html' : path))
  if (!f.startsWith(root + sep) || !existsSync(f) || !types[extname(f)] || req.method !== 'GET') {
    res.writeHead(404).end()
    return
  }
  if (handoff && path.startsWith('/assets/index-') && path.endsWith('.js')) await intakeGate
  if (handoff && path.startsWith('/assets/main-') && path.endsWith('.js')) await editorGate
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
  await page.addInitScript(
    (seed) => {
      const random = crypto.getRandomValues.bind(crypto)
      crypto.getRandomValues = (a) =>
        a instanceof Uint32Array && a.length === 1 ? ((a[0] = seed), a) : random(a)
    },
    pulses ? 281 : 296,
  )
  page.on('pageerror', (e) => console.log('error', e.message.slice(0, 200)))
  page.setDefaultTimeout(weak ? 60000 : 23000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 80,
    downloadThroughput: weak ? 43750 : 1250000,
    uploadThroughput: 1250000,
  })
  await page.addInitScript(() => {
    const raw = AudioBufferSourceNode.prototype.start
    window.started = []
    AudioBufferSourceNode.prototype.start = function (...a) {
      if (this.context instanceof AudioContext && this.buffer?.duration > 0.25) {
        window.started.push({
          wall: performance.now(),
          firstSample: this.buffer.getChannelData(0).findIndex((v) => Math.abs(v) > 0.0001),
          rate: this.buffer.sampleRate,
          now: this.context.currentTime,
          at: a[0],
          duration: this.buffer.duration,
        })
      }
      return raw.apply(this, a)
    }
  })
  if (recovery)
    await page.addInitScript(() => {
      const fetchZone = window.fetch
      window.retry = null
      window.delayed = null
      window.retried = false
      window.fetch = async (url, options) => {
        if (typeof url === 'string' && url.startsWith('/takes/')) {
          if (!window.retry) {
            window.retry = url
            return new Response(null, { status: 503 })
          }
          if (url === window.retry) window.retried = true
          if (window.started.length && !window.delayed) {
            window.delayed = url
            await new Promise((r) => setTimeout(r, 5300))
          }
        }
        return fetchZone(url, options)
      }
    })
  const start = ms()
  await page.goto(url, { waitUntil: 'commit' })
  const intake = page.locator('.wl-intake input[type=file]')
  await intake.waitFor({ state: 'attached' })
  const ready = ms() - start
  const introBytes = files
    .filter((f) => !/^\/assets\/(main-|.*worker-)/.test(f.path))
    .reduce((n, f) => n + f.size, 0)
  const payload = recording.length
    ? recording
    : pulses
      ? [audio('a.wav', 90, 90), audio('b.wav', 144, 1950)]
      : suite.slice(0, 3).map(fixture)
  if (handoff) {
    await intake.setInputFiles(payload[0])
    allowIntake()
    await page.locator('.wl-intake input[type=range]').first().press('Home')
    await intake.setInputFiles(payload[1] ?? payload[0])
    await page.locator('.wl-queue article button').nth(1).click()
    assert.equal(await page.locator('.wl-queue article').count(), 1)
    allowEditor()
    const studio = page.locator('.ref-page')
    const slider = studio.locator('.ref-file input[type=range]')
    await slider.waitFor()
    assert.equal(await slider.inputValue(), '0')
    assert.equal(await studio.locator('.ref-create').count(), 0)
    await slider.press('End')
    await studio.locator('.ref-create').waitFor()
    assert.equal(await studio.locator('.ref-file').count(), 1)
    console.log('Entry handoff, removal and single zero recovery passed')
    await page.close()
  } else {
    if (early) await intake.setInputFiles(payload)
    const studio = page.locator('.ref-page')
    await studio.waitFor({ timeout: 45000 })
    const editor = ms() - start
    console.log({ ready, editor })
    const input = studio.locator('input[type=file]')
    const now = ms()
    if (!early) await input.setInputFiles(payload)
    await studio
      .locator('.ref-file')
      .nth(payload.length - 1)
      .waitFor()
    const analyzed = ms() - now
    console.log('WAVs processed', analyzed, await page.locator('#ref-bpm').inputValue())
    await page.locator('#ref-bars').selectOption(pulses ? '16' : '32')
    const make = ms()
    await studio.locator('.ref-create').click()
    const first = studio.locator('.ref-take').first()
    await first.waitFor()
    const generated = ms() - make
    console.log('generation', generated, 'ms', await studio.locator('.ref-take').count())
    if (weak)
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 80,
        downloadThroughput: 43750,
        uploadThroughput: 43750,
      })
    const initial = ms()
    const switchAt = await page.evaluate(() => performance.now())
    if (full) await studio.getByRole('button', { name: /Full quality/ }).click()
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
    const cutoff = initial + scheduled.wall - switchAt
    const cold = Math.round(latency + click - switchAt)
    const bytes = files.filter((f) => f.t >= initial && f.t <= cutoff).reduce((sum, f) => sum + f.size, 0)
    const audible =
      scheduled.firstSample < 0 ? null : Math.round(latency + (scheduled.firstSample * 1000) / scheduled.rate)
    console.log({ weak, bytes, audible, cold, introBytes })
    if (!full) assert(bytes <= 60000, 'preview transferred too much at startup')
    if (!full) assert(latency <= (weak ? 3000 : 1500), 'scheduled playback over budget')
    await page.waitForFunction(
      (cover) =>
        window.started.length >= 2 &&
        (!cover || window.started.at(-1).at + window.started.at(-1).duration - window.started[0].at >= 30),
      weak || full,
      { timeout: 30000 },
    )
    const streams = await page.evaluate(() => window.started)
    const gap = streams[1].at - (streams[0].at + streams[0].duration)
    const seams = streams.slice(1).map((s, i) => s.at - streams[i].at - streams[i].duration)
    console.log('seams', seams)
    if (weak && full)
      console.log(
        'minimum queued audio (ms)',
        Math.round(1000 * Math.min(...streams.slice(1).map((s) => s.at - s.now))),
      )
    if (weak && full) {
      // Preserve the failure trace before an assertion closes the browser.
      mkdirSync('artifacts', { recursive: true })
      const transfers = await page.evaluate(
        (at) =>
          performance
            .getEntriesByType('resource')
            .filter((e) => e.name.includes('/takes/'))
            .map((e) => [
              new URL(e.name).pathname.split('/').pop(),
              Math.round(e.startTime - at),
              Math.round(e.responseEnd - at),
              e.encodedBodySize,
            ]),
        switchAt,
      )
      writeFileSync(
        'artifacts/reference-deadlines.json',
        JSON.stringify({ cold, bytes, switchAt, streams, seams, transfers }, null, 2),
      )
    }

    if (seams.some((x) => x > 0.005 || x < -0.03)) await stop.click({ timeout: 2500 }).catch(() => {})
    assert(
      seams.every((x) => x <= 0.005 && x >= -0.03),
      'gap or excessive overlap',
    )
    assert(
      streams.some((s) => s.firstSample >= 0),
      'silent preview',
    )
    if (recovery) {
      const injected = await page.evaluate(() => ({ retried: window.retried, delayed: window.delayed }))
      console.log('recovery', injected)
      assert(injected.retried && injected.delayed, 'use a score with new zones in the second window')
      assert(!files.some((f) => f.path.startsWith('/instruments/')), 'unexpected bank fallback')
    } else if (!full)
      assert(
        !files.some((f) => f.path.startsWith('/takes/') || f.path.startsWith('/instruments/')),
        'quick mode fetched samples',
      )
    await stop.click()
    await listen.waitFor()
    const replayClick = await page.evaluate(() => performance.now())
    await listen.click()
    await page.waitForFunction((n) => window.started.length > n, streams.length)
    const replay = await page.evaluate((t) => window.started.at(-1).wall - t, replayClick)
    await stop.click()
    console.log('replay', replay)
    const phases = await page.evaluate(() =>
      Object.fromEntries(
        performance
          .getEntriesByType('mark')
          .filter((m) => m.name.startsWith('wirelude-'))
          .map((m) => [m.name, Math.round(m.startTime)]),
      ),
    )
    const perf = {
      phases,
      fixture: recording.length ? 'recordings' : pulses ? 'two pulses' : 'exercises',
      ready,
      editor,
      introBytes,
      analyzed,
      generated,
      cold,
      latency,
      audible,
      bytes,
      replay,
      streams,
      gap,
      seams,
      files,
    }
    mkdirSync('artifacts', { recursive: true })
    writeFileSync(
      full && !recovery
        ? weak
          ? 'artifacts/reference-startup-weak-full.json'
          : 'artifacts/reference-startup-full.json'
        : recovery
          ? 'artifacts/reference-startup-recovery.json'
          : weak
            ? 'artifacts/reference-startup-weak.json'
            : 'artifacts/reference-startup.json',
      JSON.stringify(perf, null, 2),
    )
    assert.ok(gap <= 0.005 && gap >= -0.03, 'opening seam')
    assert.equal(files.filter((f) => /^\/assets\/index-.*js$/.test(f.path)).length, 1)
    if (process.env.WIRELUDE_PERF_GATE === '1') {
      assert(
        ready <= (weak ? 8000 : 3000) &&
          introBytes <= 250000 &&
          analyzed <= (weak ? 10000 : 1500) &&
          generated <= (weak ? 10000 : 3000) &&
          (recovery ||
            (audible != null &&
              (full ? cold <= (weak ? 10000 : 5000) && bytes <= 300000 : audible <= (weak ? 1500 : 1000)))),
        'reference startup budget',
      )
    }
    for (const [tag, a, b] of [
      ['listen', initial, complete],
      ['after', complete, ms()],
    ]) {
      const sample = files.filter((f) => f.path.startsWith('/takes/') && f.t >= a && f.t <= b)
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
  }
} finally {
  allowIntake()
  allowEditor()
  await browser.close()
  server.closeAllConnections()
  server.close()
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

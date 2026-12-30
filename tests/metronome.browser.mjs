import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client'
      import { ClickTrack } from './src/ClickTrack.tsx'
      import { MonitorClick } from './src/metronome.ts'
      import { Engine, exportWav } from './src/audio.ts'
      import { demoProject } from './src/demo.ts'
      window.demoProject=demoProject
      const engine = new Engine()
      Object.assign(window, { engine, MonitorClick, exportWav })
      createRoot(document.body.appendChild(document.createElement('div'))).render(<ClickTrack engine={engine}/>)
    `,
  },
  outdir: 'memory',
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  headless: true,
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    else await page.addScriptTag({ content: file.text })
  }
  const pcm = await page.evaluate(async () => {
    const rate = 24000
    const render = async (schedule) => {
      const ctx = new OfflineAudioContext(1, rate * 2, rate)
      schedule(new window.MonitorClick(ctx.destination))
      const samples = (await ctx.startRendering()).getChannelData(0)
      const hits = []
      for (let i = 0; i < samples.length; i++) {
        if (Math.abs(samples[i]) < 0.02) continue
        const peak = Math.max(...samples.subarray(i, i + 500).map(Math.abs))
        hits.push({ time: Math.round((i * 1000) / rate), peak })
        i += Math.floor(rate * 0.042)
      }
      return hits
    }
    const meter = { bpm: 120, beats: 3, unit: 8 }
    const seek = await render((click) => click.sync(meter, 0, 3, true, 0.8))
    const changes = await render((click) => {
      click.sync({ bpm: 120, beats: 4, unit: 4 }, 0, 0, true, 0.8)
      click.sync({ bpm: 120, beats: 4, unit: 4 }, 0.2, 1.6, true, 0.8)
      click.sync({ bpm: 150, beats: 3, unit: 8 }, 0.75, 6, false, 0.4, 12)
    })
    const cancelled = await render((click) => {
      click.sync(meter, 0.06, 0, true, 1)
      click.stop()
    })
    return { seek, changes, cancelled }
  })
  assert.deepEqual(pcm.cancelled, [], 'stopping during startup cannot leak a delayed click')
  assert.deepEqual(
    pcm.seek.map((x) => x.time),
    [125, 375, 625, 875, 1125, 1375, 1625, 1875],
  )
  assert.ok(pcm.seek[1].peak > pcm.seek[0].peak * 1.25)
  assert.deepEqual(
    pcm.changes.map((x) => x.time),
    [0, 500, 750, 950, 1150],
  )
  assert.ok(Math.abs(pcm.changes[1].peak / pcm.changes[2].peak - 2) < 0.01)
  const toggle = page.getByRole('button', { name: 'Metronome', exact: true })
  const settings = page.getByRole('button', { name: 'Metronome settings' })
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  await page.evaluate(async () => {
    window.doc = {
      name: 'Quiet',
      bpm: 120,
      key: 'C',
      tracks: [],
      patch: { nodes: [], cables: [], bars: 2, beats: 3, beatUnit: 8 },
    }
    // Observe real AudioBufferSource timing without changing its signal path.
    window.starts = []
    const native = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (time, offset, ...rest) {
      if (this.loop && this.buffer.numberOfChannels === 1) {
        const voice = { time, offset, duration: this.buffer.duration, ended: false }
        this.addEventListener('ended', () => (voice.ended = true))
        window.starts.push(voice)
      }
      return native.call(this, time, offset, ...rest)
    }
    await window.engine.play(window.doc)
  })
  assert.equal(await page.evaluate(() => window.starts.length), 0)
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  await settings.click()
  await page.getByRole('slider', { name: 'Metronome level' }).press('Home')
  await page.getByRole('slider', { name: 'Metronome level' }).press('ArrowRight')
  await page.getByRole('checkbox', { name: 'Accent first beat' }).uncheck()
  await page.keyboard.press('Escape')
  assert.equal(await settings.getAttribute('aria-expanded'), 'false')
  assert.ok(await settings.evaluate((button) => document.activeElement === button))
  assert.deepEqual(await page.evaluate(() => window.engine.getMetronome()), {
    enabled: true,
    accent: false,
    level: 0.01,
  })
  const seek = await page.evaluate(async () => {
    const e = window.engine
    await e.play(window.doc, 7)
    return window.starts.at(-1)
  })
  assert.equal(seek.offset, 0.125)
  assert.equal(seek.duration, 0.75)
  const silent = await page.evaluate(async () => {
    const e = window.engine
    e.setMetronome({ level: 1 })
    e.setMaster(1)
    const wav = new Uint8Array(await (await window.exportWav(window.doc)).arrayBuffer())
    return wav.length > 44 && wav.subarray(44).every((x) => x === 0)
  })
  assert.equal(silent, true, 'click must never reach WAV')
  await page.evaluate(() => {
    const doc = window.doc
    // Same cycle duration, different span and BPM.
    window.engine.update({ ...doc, bpm: 160, patch: { ...doc.patch, beats: 2, beatUnit: 4 } })
  })
  await page.waitForFunction(() => window.starts.length >= 4, null, { timeout: 2000 })
  await page.evaluate(() => window.engine.setClickEnd(16))
  await toggle.click()
  await page.waitForFunction(() => window.starts.every((x) => x.ended), null, { timeout: 2000 })
  await toggle.click()
  await page.evaluate(() => window.engine.stop())
  await page.waitForFunction(() => window.starts.every((x) => x.ended), null, { timeout: 2000 })
  // Listen to real source scheduling, without using a paint loop to restart audio.
  await page.evaluate(async () => {
    const engine = window.engine
    const start = AudioBufferSourceNode.prototype.start
    window.loops = []
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop && this.buffer.numberOfChannels === 2) window.loops.push([this.loopStart, this.loopEnd])
      return start.apply(this, args)
    }
    engine.setClickEnd()
    await engine.play(window.demoProject(), 0)
    engine.setArrangementLoop([64, 80])
  })
  await page.waitForFunction(() => window.engine.getStep() >= 64 && window.loops.length >= 8, null, {
    timeout: 3000,
  })
  assert.deepEqual(await page.evaluate(() => window.loops.slice(-4)), Array(4).fill([8, 10]))
  await page.waitForFunction(() => window.engine.getStep() > 72, null, { timeout: 3000 })
  await page.waitForFunction(() => window.engine.getStep() < 72 && window.engine.getStep() >= 64, null, {
    timeout: 3000,
  })
  assert.equal(await page.evaluate(() => window.starts.at(-1).ended), false)
  await page.evaluate(() => window.engine.setArrangementLoop())
  await page.waitForFunction(() => window.loops.length >= 12)
  assert.deepEqual(await page.evaluate(() => window.loops.slice(-4)), Array(4).fill([0, 0]))
  await page.evaluate(() => window.engine.stop())
  assert.deepEqual(errors, [])
  console.log(
    'Metronome · PCM timing, live controls, seek, loop, tempo, silent WAV and stop · ' + browser.version(),
  )
} finally {
  await browser.close()
}

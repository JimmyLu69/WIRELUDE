import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { checkExtraEffects } from './effects-extra.mjs'

// Browser-only DSP and worklet tests. No server, sound files or audio hardware.
const result = await build({
  stdin: { contents: "import * as fx from './src/effects.ts'; window.fx = fx", resolveDir: process.cwd() },
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  minify: true,
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('console', (event) => {
    if (event.type() === 'error') errors.push(event.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('http://localhost/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html></html>' }),
  )
  await page.goto('http://localhost/effects')
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const stats = await page.evaluate(async () => {
    const { createEffect, effectSpecs, prepareEffects } = window.fx
    const rate = 32000
    const initial = (kind, params = {}) => ({
      kind,
      id: 'test',
      x: 0,
      y: 0,
      params: {
        ...Object.fromEntries(Object.entries(effectSpecs[kind].params).map(([key, p]) => [key, p.initial])),
        ...params,
      },
    })
    async function render(kind, params = {}, side = true) {
      const ctx = new OfflineAudioContext(2, rate * 1.45, rate)
      await Promise.all([prepareEffects(ctx), prepareEffects(ctx)])
      const u = createEffect(ctx, initial(kind, params), 120)
      if (!u?.output || !u.input) throw Error(kind + ' lacks I/O')
      for (const key of effectSpecs[kind].modulatable) {
        if (!(u.params[key] instanceof AudioParam)) throw Error(kind + ' lacks modulation for ' + key)
      }
      if (effectSpecs[kind].inputs.includes('side') !== !!u.side) throw Error(kind + ' side port mismatch')
      if (effectSpecs[kind].inputs.includes('events') !== !!u.trigger)
        throw Error(kind + ' event port mismatch')
      const audio = ctx.createBuffer(2, ctx.length, rate)
      const l = audio.getChannelData(0),
        r = audio.getChannelData(1)
      for (let i = 0; i < ctx.length; i++) {
        const t = i / rate
        const g = (t < 0.15 ? 0.002 : 0.26) * (0.64 + 0.36 * Math.sin(t * 17))
        l[i] = g * (Math.cos(2 * Math.PI * t * (170 + 110 * t)) + 0.3 * Math.sin(2 * Math.PI * t * 1040))
        r[i] = g * (Math.sin(2 * Math.PI * t * 314) + 0.33 * Math.cos(2 * Math.PI * t * 3200))
      }
      const src = ctx.createBufferSource()
      src.buffer = audio
      src.connect(u.input)
      src.start()
      if (side && u.side) {
        const carrier = ctx.createOscillator()
        carrier.type = 'sawtooth'
        carrier.frequency.value = 211
        carrier.connect(u.side)
        carrier.start()
      }
      if (u.trigger) u.trigger(0.24, 0.18, 60, 0.55)
      let failure
      if (u.output instanceof AudioWorkletNode)
        u.output.onprocessorerror = () => {
          failure = 'processor error'
        }
      u.output.connect(ctx.destination)
      const buffer = await ctx.startRendering()
      if (failure) throw Error(kind + ': ' + failure)
      const x = buffer.getChannelData(0),
        y = buffer.getChannelData(1)
      let peak = 0,
        power = 0,
        delta = 0
      for (let i = 0; i < ctx.length; i++) {
        peak = Math.max(peak, Math.abs(x[i]), Math.abs(y[i]))
        power += x[i] ** 2 + y[i] ** 2
        delta += (x[i] - l[i]) ** 2 + (y[i] - r[i]) ** 2
      }
      u.dispose?.()
      return { peak, rms: Math.sqrt(power / (2 * ctx.length)), delta: Math.sqrt(delta / (2 * ctx.length)), x }
    }
    const stats = {}
    for (const kind of Object.keys(effectSpecs)) {
      const { peak, rms, delta } = await render(kind, kind === 'signalClamp' ? { high: 0.1, low: -0.1 } : {})
      if (!(peak < 20 && rms > 1e-5)) throw Error(kind + ' silent/nonfinite: ' + peak + ' / ' + rms)
      if (delta < 1e-4 && !['gain', 'muter'].includes(kind)) throw Error(kind + ' unchanged: ' + delta)
      stats[kind] = { peak, rms, delta }
    }
    for (const kind of [
      'gate',
      'vocoder',
      'fftVocoder',
      'sidechain',
      'bufferShuffler',
      'stutter',
      'granulator',
      'pitchShift',
      'bitcrush',
    ]) {
      const { rms, peak } = await render(kind, effectSpecs[kind].params.mix ? { mix: 1 } : {})
      if (!(peak < 20 && rms > 1e-5)) throw Error(kind + ' wet test failed')
    }
    for (const kind of ['fftVocoder', 'vocoder', 'looperRewriter', 'sidechain']) {
      const x = (await render(kind)).x,
        y = (await render(kind, {}, false)).x
      if (!x.some((v, i) => Math.abs(v - y[i]) > 0.001)) throw Error(kind + ' ignores its side input')
    }
    // Use a zero-energy signal for the real-time lifecycle test.
    const live = new AudioContext()
    await prepareEffects(live)
    await live.resume()
    const nodes = Object.keys(effectSpecs).map((kind) => createEffect(live, initial(kind), 118))
    const silent = live.createGain()
    silent.gain.value = 0
    silent.connect(live.destination)
    for (const unit of nodes) unit.output.connect(silent)
    await new Promise((resolve) => setTimeout(resolve, 125))
    for (const unit of nodes) unit.dispose?.()
    await live.close()
    return stats
  })
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const offline = await page.evaluate(checkExtraEffects)
  assert.deepEqual(errors, [])
  console.log(
    'Offline DSP · ' + JSON.stringify(offline, (_, v) => (typeof v === 'number' ? +v.toPrecision(5) : v)),
  )
  console.log(
    'Passed ' +
      Object.keys(stats).length +
      ' effects, wet kernels, side inputs, live lifecycle · ' +
      browser.version(),
  )
} finally {
  await browser.close()
}

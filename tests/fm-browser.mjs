import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'

const src = await build({
  stdin: {
    contents: `
  import {createVoice,voiceSpecs} from './src/voices.ts'
  import {gain,gate,oscillator,hz} from './src/voices-tools.ts'
  window.api={createVoice,voiceSpecs,gain,gate,oscillator,hz}
`,
    resolveDir: process.cwd(),
  },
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
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addScriptTag({ content: src.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { voiceSpecs, createVoice, gate, gain, oscillator, hz } = window.api
    const defaults = Object.fromEntries(
      Object.entries(voiceSpecs.fmSynth.params).map(([key, p]) => [key, p.initial]),
    )
    const sr = 24000
    const check = (v, message) => {
      if (!v) throw Error(message)
    }
    function rms(x, from = 0, to = x.length / sr, rate = sr) {
      const start = Math.round(from * rate),
        end = Math.round(to * rate)
      let sum = 0
      for (let i = start; i < end; i++) sum += x[i] * x[i]
      return Math.sqrt(sum / (end - start))
    }
    function difference(x, y) {
      return rms(x.map((v, i) => v - y[i]))
    }
    function make(ctx, p = {}) {
      const u = createVoice(ctx, { kind: 'fmSynth', id: 'fm', x: 0, y: 0, params: { ...defaults, ...p } })
      for (const key of voiceSpecs.fmSynth.modulatable) {
        check(u.params[key] instanceof AudioParam, 'Missing modulation target ' + key)
      }
      return u
    }
    async function render(p = {}, setup) {
      const ctx = new OfflineAudioContext(1, sr * 2, sr)
      const u = make(ctx, p)
      u.output.connect(ctx.destination)
      u.trigger(0.05, 1.1, 57, 0.7)
      setup?.(u, ctx)
      const audio = (await ctx.startRendering()).getChannelData(0)
      check(audio.every(Number.isFinite) && rms(audio, 0.05, 1) > 0.01, 'Invalid audio')
      check(rms(audio, 0, 0.04) === 0 && rms(audio, 1.8, 2) < 1e-6, 'Note outside gate')
      u.dispose()
      return audio
    }
    // Reference the pre-existing two-sine signal path and its exponential index envelope.
    async function reference() {
      const ctx = new OfflineAudioContext(1, sr * 2, sr)
      const p = defaults,
        f = hz(57),
        a = oscillator(ctx, f),
        b = oscillator(ctx, f * p.ratio)
      const decay = gain(ctx, f * p.ratio)
      decay.gain.setTargetAtTime(0, 0.05, p.fall / 3)
      b.connect(gain(ctx, p.index)).connect(decay).connect(a.frequency)
      const filter = ctx.createBiquadFilter()
      filter.frequency.value = p.cutoff
      filter.Q.value = 0
      a.connect(gain(ctx, 0.88))
        .connect(gate(ctx, 0.05, 1.1, 0.7, p.attack, p.release, p.decay, p.sustain))
        .connect(filter)
        .connect(gain(ctx, p.level))
        .connect(ctx.destination)
      for (const src of [a, b]) {
        src.start(0.05)
        src.stop(1.15 + p.release)
      }
      return (await ctx.startRendering()).getChannelData(0)
    }
    const modes = []
    for (let algorithm = 0; algorithm < 5; algorithm++) modes.push(await render({ algorithm }))
    const ref = difference(modes[0], await reference())
    check(ref < 0.0001, 'Classic differs from reference ' + ref)
    let least = Infinity
    for (let i = 0; i < modes.length; i++)
      for (let j = 0; j < i; j++) least = Math.min(least, difference(modes[i], modes[j]))
    check(least > 0.003, 'Indistinguishable routing ' + least)
    for (const p of [
      { bAttack: 0.4 },
      { cAttack: 0.35 },
      { bSweep: 900 },
      { cSweep: -800 },
      { phaseA: 90 },
      { phaseB: 90 },
      { phaseC: 90 },
    ]) {
      check(
        difference(modes[2], await render({ algorithm: 2, ...p })) > 0.0001,
        'Inactive ' + Object.keys(p)[0],
      )
    }
    const mod = await render({ algorithm: 3 }, (u) => {
      u.params.index.setValueAtTime(0, 0.4)
      u.params.ratio2.setValueAtTime(3.45, 0.4)
    })
    const delta = modes[3].map((v, i) => v - mod[i])
    check(
      rms(delta, 0, 0.39) < 1e-6 && rms(delta, 0.55, 1) > 0.001,
      'Timing of modulation ' + [rms(delta, 0, 0.39), rms(delta, 0.55, 1)],
    )
    const held = new OfflineAudioContext(1, 8000 * 62, 8000)
    const u = make(held, { algorithm: 4, release: 0.65, bRelease: 0.6 })
    u.output.connect(held.destination)
    const off = u.perform({ pitch: 60, velocity: 0.8, step: 0, length: 1, vibrato: 0.08 })
    const pause = held.suspend(61)
    const done = held.startRendering()
    await pause
    const time = held.currentTime
    off()
    off()
    await held.resume()
    const x = (await done).getChannelData(0)
    const before = rms(x, 60.5, 60.9, 8000),
      during = rms(x, time + 0.2, time + 0.3, 8000),
      after = rms(x, 61.8, 61.97, 8000)
    check(before > 0.01 && during > 0.001 && after < 1e-6, 'Long-key release ' + [before, during, after])
    u.dispose()
    const chord = new OfflineAudioContext(1, sr, sr)
    const poly = make(chord, { algorithm: 3, attack: 0.2, release: 0.23 })
    poly.output.connect(chord.destination)
    const short = poly.perform({ pitch: 55, velocity: 0.6, length: 1, step: 0 })
    const long = poly.perform({ pitch: 64, velocity: 0.5, length: 1, step: 0 })
    const first = chord.suspend(0.03),
      second = chord.suspend(0.55)
    const polyRender = chord.startRendering()
    await first
    short()
    await chord.resume()
    await second
    long()
    await chord.resume()
    const polyAudio = (await polyRender).getChannelData(0)
    check(
      polyAudio.every(Number.isFinite) &&
        rms(polyAudio, 0.4, 0.5) > 0.003 &&
        rms(polyAudio, 0.92, 0.99) < 1e-6,
      'A short key-up interrupted the other held note or left a stuck voice',
    )
    poly.dispose()
    const live = new AudioContext()
    await live.resume()
    const synth = make(live, { algorithm: 2, release: 0.07 })
    const meter = live.createAnalyser()
    synth.output.connect(meter).connect(gain(live, 0)).connect(live.destination)
    const release = synth.perform({ pitch: 56, velocity: 0.65, length: 1, step: 0 })
    synth.params.index2.setTargetAtTime(4, live.currentTime, 0.008)
    synth.expression(0.4, 0.25, 0.3)
    const read = async () => {
      await new Promise((resolve) => setTimeout(resolve, 220))
      const data = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(data)
      return Math.max(...data)
    }
    const on = await read()
    release()
    const silent = await read()
    check(on > 0.001 && silent < 1e-6, 'Live release ' + [on, silent])
    synth.dispose()
    await live.close()
    return { ref, least, before, during, after, on, silent }
  })
  assert.deepEqual(errors, [])
  console.log(
    'FM routing, classic compatibility, ADSR, modulation and key-up passed · ' + browser.version(),
    result,
  )
} finally {
  await browser.close()
}

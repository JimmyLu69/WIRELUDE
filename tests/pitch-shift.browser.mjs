// In-memory stereo DSP checks, synthetic tones only. The worklet runs from file://.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import {effectSpecs, createEffect, prepareEffects} from './src/effects.ts'
    window.api = {effectSpecs, createEffect, prepareEffects}`,
  },
  write: false,
  bundle: true,
  minify: true,
  platform: 'browser',
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const data = await page.evaluate(async () => {
    const { effectSpecs, createEffect, prepareEffects } = window.api
    const report = []
    for (const rate of [24000, 44100, 48000, 96000]) {
      const tau = Math.PI * 2
      const render = async (ratio, tones, opts = {}) => {
        const chorus = !!opts.notes
        const kind = chorus ? 'pitchChorus' : 'pitchShift'
        const ctx = new OfflineAudioContext(2, Math.floor(1.25 * rate), rate)
        await prepareEffects(ctx)
        const params = Object.fromEntries(
          Object.entries(effectSpecs[kind].params).map(([k, v]) => [k, v.initial]),
        )
        if (chorus) {
          params.pass = 1
          params.polyphony = opts.notes.length > 5 ? 1 : 0
        } else params.ratio = ratio
        if (opts.old) params.engine = 1
        if (opts.imported) delete params.engine
        params.mix = 1
        const u = createEffect(ctx, { kind, params, id: 'test', x: 0, y: 0 }, 120)
        const src = ctx.createBufferSource()
        src.buffer = ctx.createBuffer(2, ctx.length, rate)
        for (let c = 0; c < 2; c++) {
          const x = src.buffer.getChannelData(c)
          for (const f of (c && opts.right) || tones)
            for (let i = 0; i < x.length; i++)
              x[i] += Math.sin((i * tau * f) / rate) * 0.12 * (c && opts.invert ? -1 : 1)
        }
        src.connect(u.input)
        u.output.connect(ctx.destination)
        src.start()
        if (chorus) for (const note of opts.notes) u.trigger(0.03, 0.94, note, 1)
        if (opts.move) u.params.ratio.setValueAtTime(opts.move, 0.56)
        const start = performance.now()
        const buffer = await ctx.startRendering()
        const time = performance.now() - start
        u.dispose()
        const x = buffer.getChannelData(0),
          y = buffer.getChannelData(1)
        if (!x.every(Number.isFinite) || !y.every(Number.isFinite)) throw Error('Non-finite sample')
        return { x, y, time }
      }
      const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length)
      const amp = (x, f, from = 0.22, to = 0.92) => {
        const i0 = Math.round(from * rate),
          size = Math.round((to - from) * rate)
        let re = 0,
          im = 0
        for (let i = 0; i < size; i++) {
          const phase = (tau * i * f) / rate
          const value = x[i0 + i] * (1 - Math.cos((tau * i) / size))
          re += value * Math.cos(phase)
          im += value * Math.sin(phase)
        }
        return (Math.hypot(re, im) * 2) / size
      }
      const error = (x, f) => {
        let lo = f - 1.25,
          hi = f + 1.25
        for (let i = 0; i < 22; i++) {
          const a = (lo * 2 + hi) / 3,
            b = (lo + hi * 2) / 3
          if (amp(x, a) > amp(x, b)) hi = b
          else lo = a
        }
        return 1200 * Math.log2((hi + lo) / (2 * f))
      }
      const pitch = []
      for (const [ratio, f] of [
        [0.25, 493.88],
        [0.5, 233.08],
        [1.5, 185],
        [2, 443.5],
        [3.95, 277.18],
      ]) {
        const { x, y } = await render(ratio, [f], { invert: true })
        pitch.push([error(x, f * ratio), amp(x, f * ratio), rms(x.map((v, i) => v + y[i]))])
      }
      const tones = [217.1, 523.25, 829.9]
      const r = 1.817
      const stereo = await render(r, tones, { right: [1261.6] })
      const chord = tones.map((f) => amp(stereo.x, f * r))
      const close = [218, 276, 329.2]
      const near = await render(1.5, close)
      const triad = close.map((f) => amp(near.x, f * 1.5))
      const channels = [amp(stereo.y, 1261.6 * r), amp(stereo.x, 1261.6 * r), amp(stereo.y, tones[0] * r)]
      const legacy = await render(r, tones, { old: true })
      const imported = await render(r, tones, { imported: true })
      const old = tones.map((f) => amp(legacy.x, f * r))
      const fallback = rms(legacy.x.map((v, i) => v - imported.x[i]))
      const oldChorus = await render(0, [223.5], { old: true, notes: [51, 72] })
      const earlierChorus = await render(0, [223.5], { imported: true, notes: [51, 72] })
      const fallbackChorus = rms(oldChorus.x.map((v, i) => v - earlierChorus.x[i]))
      const harmony = await render(0, [217.1, 632.9], { notes: [48, 67, 79] })
      const harmonics = [48, 67, 79].flatMap((n) =>
        [217.1, 632.9].map((f) => amp(harmony.x, f * 2 ** ((n - 60) / 12))),
      )
      const tail = rms(harmony.x.slice(Math.round(rate * 1.19)))
      const performance8 = await render(0, tones, { notes: [47, 49, 52, 55, 61, 65, 68, 72] })
      const eighth = amp(performance8.x, tones[2] * 2, 0.44, 0.91)
      const moved = (await render(0.75, [331], { move: 2.5 })).x
      const cv = [amp(moved, 0.75 * 331, 0.16, 0.5), amp(moved, 2.5 * 331, 0.72, 1.2)]
      const folded = await render(3, [rate * 0.213])
      const alias = rms(folded.x.slice(Math.round(rate * 0.2)))
      report.push({
        rate,
        pitch,
        chord,
        triad,
        channels,
        old,
        fallback,
        fallbackChorus,
        harmonics,
        eighth,
        tail,
        cv,
        alias,
        elapsed: performance8.time,
      })
    }
    return report
  })
  for (const row of data) {
    const {
      rate,
      pitch,
      chord,
      triad,
      channels,
      old,
      fallback,
      fallbackChorus,
      harmonics,
      eighth,
      tail,
      cv,
      alias,
      elapsed,
    } = row
    const check = (ok, label) => assert.ok(ok, rate + ' ' + label + ' ' + JSON.stringify(row))
    check(
      pitch.every(
        ([error, level, residual]) =>
          Math.abs(error) < 0.05 && level > 0.11 && level < 0.13 && residual < 1e-6,
      ),
      'pitch, level and opposite stereo polarity',
    )
    check(
      chord.every((v, i) => v > 0.11 && v > old[i] * 10),
      'nonperiodic chord vs delay windows',
    )
    check(
      triad.every((v) => v > 0.075),
      'adjacent chord tones',
    )
    check(channels[0] > 0.11 && channels[1] < 1e-5 && channels[2] < 1e-5, 'stereo isolation')
    check(fallback === 0 && fallbackChorus === 0, 'old patches retain the previous engine')
    check(
      harmonics.every((v) => v > 0.11) && eighth > 0.023 && tail < 1e-6,
      'polyphonic harmony, extended mode and release',
    )
    check(
      cv.every((v) => v > 0.11),
      'ratio automation',
    )
    check(alias < 1e-5, 'out-of-band partial did not fold into the audible range')
    console.log(
      rate + ' Hz',
      'max error',
      Math.max(...pitch.map((x) => Math.abs(x[0]))).toFixed(4),
      'ct, close chord amplitudes',
      triad.map((x) => x.toFixed(3)),
      '1.25s / 8 voices offline',
      elapsed.toFixed(1),
      'ms',
    )
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

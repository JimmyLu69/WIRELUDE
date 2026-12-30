import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { tsImport } from 'tsx/esm/api'
import { impulse, withRoom } from './room-fixture.mjs'

const { referenceFilterDb } = await tsImport('../src/effects-filters.ts', import.meta.url)
const rate = 48000
const data = impulse(rate)
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + ' vs ' + expected)

function db(pcm, hz) {
  let x = 0,
    y = 0
  for (let i = 0; i < rate; ++i) {
    x += pcm[i] * Math.cos((2 * Math.PI * hz * i) / rate)
    y += pcm[i] * Math.sin((2 * Math.PI * hz * i) / rate)
  }
  return 20 * Math.log10(Math.hypot(x, y))
}

function delta(a, b) {
  let max = 0
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]))
  return max
}

const filters = [
  ['basicEq', { band1: -2, band2: 1, band4: 3.5, band5: -2, band8: 4 }],
  ...Array.from({ length: 8 }, (_, type) => [
    'biquad',
    { type, frequency: type === 0 ? 3425 : 1370, q: 1.1, gain: type % 2 ? -8 : 7 },
  ]),
  ['butterworth', { type: 0, cutoff: 1830, q: 0.39 }],
  ['butterworth', { type: 0, cutoff: 3500, q: 0 }],
  ['butterworth', { type: 1, cutoff: 1440, q: 0.15 }],
]
const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client'
    import {flushSync} from 'react-dom'
    import {FilterResponse} from './src/SampleLab.tsx'
    window.points = async node => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      flushSync(()=>root.render(<FilterResponse node={node}/>))
      for(let i=0;i<20&&!host.querySelector('polyline').getAttribute('points');i++)
        await new Promise(requestAnimationFrame)
      const points = host.querySelector('polyline').getAttribute('points')
      root.unmount()
      host.remove()
      return points
    }
  `,
  },
  jsx: 'automatic',
  format: 'iife',
  bundle: true,
  minify: true,
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
})

await withRoom(async (render, page) => {
  await page.addScriptTag({ content: script.outputFiles[0].text })
  let worst = 0
  for (const [kind, options] of filters) {
    const params = { mode: 1, ...options }
    const pcm = await render(rate, data, params, { kind })
    const node = { kind, params }
    const path = await page.evaluate((node) => window.points(node), node)
    const points = path.split(' ').map((pair) => Number(pair.split(',')[1]))
    assert.equal(points.length, 224)
    for (const i of [10, 58, 90, 117, 136, 152, 157, 173, 205]) {
      const hz = Math.fround(20 * 1000 ** (i / 223))
      const measured = db(pcm, hz)
      const expected = referenceFilterDb(node, hz, rate)
      near(10 ** (measured / 20), 10 ** (expected / 20), 0.000005)
      if (expected > -42) {
        worst = Math.max(worst, Math.abs(measured - expected))
        near(measured, expected, 0.002)
      }
      near(points[i], Math.max(0, Math.min(95, 32 - measured * 1.5)), 0.003)
    }
  }
  console.log('Reference plots vs impulse magnitude, max visible dB error', worst)
  for (let k = 1; k <= 8; ++k) {
    const band = await render(rate, data, { mode: 1, ['band' + k]: 6 }, { kind: 'basicEq' })
    near(db(band, 40 * 2.2 ** (k - 1)), 6, 0.001)
  }
  const flat = await render(rate, data, { mode: 1 }, { kind: 'basicEq' })
  assert.ok(delta(flat, data) < 1e-7)
  for (const kind of ['biquad', 'butterworth']) {
    const raw = await render(
      rate,
      data,
      { mode: 1, [kind === 'biquad' ? 'frequency' : 'cutoff']: 4000 },
      { kind },
    )
    assert.equal(delta(raw, data), 0)
  }

  const kind = 'multiTapDelay'
  const pulse = new Float32Array(2 * rate)
  pulse[0] = pulse[rate] = 0.4
  const params = {
    mode: 1,
    gain1: 0,
    gain2: 0,
    gain3: 0,
    gain4: 0.5,
    time4: 0.03125,
    pan4: 1,
    feedback4: 0.5,
    mix: 1,
    dry: 0,
  }
  const shared = await render(rate, pulse, params, { kind })
  const onset = 1500 - 128
  assert.equal(
    shared.findIndex((x) => x !== 0),
    onset,
  )
  for (const ch of [0, rate]) near(shared[onset + ch], 0.2, 1e-7)
  assert.equal(shared[2 * onset], 0)
  near(shared[rate + 2 * onset], 0.1, 1e-7)
  const pair = await render(rate, pulse, { ...params, pan4: 0, gain1: 0.25, time1: 0.0625 }, { kind })
  near(pair[onset + 3000 - 128], 0.025, 1e-7)
  const classic = await render(rate, pulse, { ...params, mode: 0 }, { kind })
  near(classic[1500], 0, 1e-6)
  near(classic[rate + 1500], 0.4, 1e-6)
  // Chromium adds a render quantum to a native feedback cycle.
  assert.ok(classic.subarray(rate + 3000, rate + 3129).some((v) => v > 0.05))
  const hot = await render(rate, pulse, { ...params, time4: 0.005, gain4: 1, feedback4: 1 }, { kind })
  assert.ok(hot.every((v) => Math.abs(v) <= 3))
  console.log('Four taps, return-only pan, shared recirculation, Classic pan, bounded feedback')

  for (const [kind, settings, change, key] of [
    ['basicEq', { band4: 5 }, { band4: -8 }, 'band4'],
    ['biquad', { type: 4, frequency: 1330, gain: 8 }, { gain: -11, frequency: 900 }, 'gain'],
    ['butterworth', { cutoff: 1950 }, { q: 0.22 }, 'q'],
    ['multiTapDelay', params, { time4: 0.0625, pan4: -1 }, 'time4'],
  ]) {
    const signal = impulse(12288)
    signal[4608] = 1
    const options = { mode: 1, ...settings }
    const initial = await render(rate, signal, options, { kind })
    const events = [[3584, change]]
    const result = await render(rate, signal, options, { kind, events })
    const live = await render(rate, signal, options, { kind, events, live: true })
    assert.ok(delta(initial, result) > 0.001, kind + ' ignores ' + key)
    assert.ok(delta(result, live) < 1e-6, kind + ' live and offline differ')
    console.log(kind, key, 'automation, live/offline max error', delta(result, live))
  }
})

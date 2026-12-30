import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'

const bundle = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
  import {createRoot} from 'react-dom/client'
  import {FormulaPanel} from './src/FormulaPanel.tsx'
  import {prepareEffects,createEffect,effectSpecs} from './src/effects.ts'
  import {modUnit,modSpecs} from './src/voices-cv.ts'
  function node(kind,text,params={}) {
    const spec=(effectSpecs[kind]??modSpecs[kind])
    return {id:'math',kind,x:0,y:0,text,params:{
      ...Object.fromEntries(Object.entries(spec.params).map(([k,v])=>[k,v.initial])),...params}}
  }
  window.api={prepareEffects,node,createEffect,modUnit}
  const root=createRoot(document.body.appendChild(document.createElement('main')))
  root.render(<FormulaPanel node={node('expression')} set={data=>window.applied=data}/>)
  `,
  },
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  bundle: true,
  write: false,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const field = page.getByLabel('Transfer formula')
  const apply = page.getByRole('button', { name: 'Apply formula' })
  await field.fill('unknown(x)')
  await page.getByRole('alert').waitFor()
  assert.ok(await apply.isDisabled())
  await field.fill('x*a+sin(tau*t)')
  await apply.click()
  const edit = await page.evaluate(() => window.applied)
  assert.equal(edit.params.fn, 7)
  assert.equal(edit.text, 'x*a+sin(tau*t)')
  const result = await page.evaluate(async () => {
    const { node, prepareEffects, createEffect, modUnit } = window.api
    const sr = 48000
    const check = (actual, expected, message) => {
      if (!(Math.abs(actual - expected) < 1e-5)) throw Error(message + ' ' + actual + ' vs ' + expected)
    }
    async function test(kind, text, params, setup) {
      const ctx = new OfflineAudioContext(2, sr / 2, sr)
      await prepareEffects(ctx)
      const wave = kind === 'waveShaper'
      const n = node(kind, text, {
        ...(wave ? { shape: 5, drive: 1, level: 1, mix: 1 } : { fn: 7 }),
        ...params,
      })
      const u = wave ? createEffect(ctx, n) : modUnit(ctx, n, 120, 0, 0)
      setup?.(ctx, u)
      u.output.connect(ctx.destination)
      const buf = await ctx.startRendering()
      u.dispose()
      return [buf.getChannelData(0), buf.getChannelData(1)]
    }
    const [left, right] = await test('waveShaper', 'x+0.5*y1', {}, (ctx, u) => {
      const b = ctx.createBuffer(2, 1024, sr)
      b.getChannelData(0)[0] = 0.5
      b.getChannelData(1)[0] = -0.25
      const s = ctx.createBufferSource()
      s.buffer = b
      s.connect(u.input)
      s.start()
    })
    for (let i = 0; i < 8; i++) {
      check(left[i], 0.5 ** (i + 1), 'left history')
      check(right[i], -0.25 * 0.5 ** i, 'right history')
    }
    const [cv] = await test(
      'expression',
      'sin(t*tau)*a+b+c*d-e',
      { a: 0.25, b: 0.2, c: 0.25, d: 0.4, e: 0.2 },
      (ctx, u) => {
        u.params.a.setValueAtTime(0.5, 0.2)
      },
    )
    for (const t of [0.1, 0.25, 0.4])
      check(
        cv[Math.round(sr * t)],
        0.1 + Math.sin(t * Math.PI * 2) * (t < 0.2 ? 0.25 : 0.5),
        'CV time and automation',
      )
    const [math] = await test('expression', '1/0+sqrt(-1)+pow(10,999)+mix(0.4,0.8,0.5)-0.1')
    check(math[512], 0.5, 'bounded math')
    const [mod] = await test('waveShaper', 'x*a', { a: 0.5, drive: 2, mix: 0.8, level: 0.5 }, (ctx, u) => {
      const source = ctx.createConstantSource()
      source.offset.value = 0.25
      source.connect(u.input)
      source.connect(u.params.a)
      source.start()
    })
    check(mod[1300], 0.2, 'audio-rate modulation')
    const live = new AudioContext({ sampleRate: sr })
    await prepareEffects(live)
    await live.resume()
    const wave = createEffect(
      live,
      node('waveShaper', 'x*a', { shape: 5, mix: 1, level: 1, drive: 1, a: 0.5 }),
    )
    const control = modUnit(live, node('expression', 'b', { fn: 7, b: 0.35 }), 120, 0, 0)
    const meter = live.createAnalyser(),
      mute = live.createGain()
    mute.gain.value = 0
    control.output.connect(wave.input)
    wave.output.connect(meter).connect(mute).connect(live.destination)
    const read = async () => {
      await new Promise((resolve) => setTimeout(resolve, 180))
      const data = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(data)
      return data.at(-1)
    }
    const first = await read()
    check(first, 0.175, 'live signal')
    wave.params.a.setValueAtTime(-1, live.currentTime)
    const second = await read()
    check(second, -0.35, 'live knob change')
    wave.dispose()
    control.dispose()
    await live.close()
    return { first, second }
  })
  assert.deepEqual(errors, [])
  console.log(
    'Passed formula editor, stereo sample history, time, CV and live audio · ' + browser.version(),
    result,
  )
} finally {
  await browser.close()
}

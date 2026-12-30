import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// No speaker test or real microphone. The modulation cable drives a gain in
// an offline graph. The second graph only runs the live inspector and meters.
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import {createRoot} from 'react-dom/client'
      import {ControlStudio} from './src/ControlStudio.tsx'
      import {makeNode, patchSchema} from './src/patch.ts'
      import {buildGraph, prepareGraph} from './src/patchAudio.ts'
      import {decks} from './src/vinyl.ts'
      import {demoProject} from './src/demo.ts'
      Object.assign(window,{buildGraph,prepareGraph,makeNode,patchSchema,decks,demoProject})
      const root = createRoot(document.body.appendChild(document.createElement('main')))
      let ctx, graph
      window.openDeck=async()=>{
        ctx=new AudioContext({sampleRate:48000})
        await ctx.resume()
        const render=async node=>{
          const project={...demoProject(),patch:patchSchema.parse({nodes:[node],cables:[]})}
          const samples=await prepareGraph(ctx,project)
          graph?.stop(ctx.currentTime)
          graph=buildGraph(ctx,project,ctx.destination,samples,ctx.currentTime,0)
          window.pending=node
          const set=edit=>render({...node,...edit})
          root.render(<ControlStudio {...{node,playing:true,set}}/>)
        }
        await render(makeNode('vinylControl','deck',0,0))
      }
      window.leaveDeck=()=>root.unmount()
      window.finishDeck=async()=>{
        graph.stop(ctx.currentTime)
        await new Promise(resolve=>setTimeout(resolve,160))
        await ctx.close()
      }
    `,
  },
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  jsx: 'automatic',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  headless: true,
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const readings = await page.evaluate(async () => {
    const { patchSchema, makeNode, prepareGraph, buildGraph, demoProject } = window
    async function render(mode, params = {}, rate = 48000) {
      const node = (kind, id, p = {}) => makeNode(kind, id, 0, 0, p)
      const project = {
        ...demoProject(),
        patch: patchSchema.parse({
          nodes: [
            node('trackIn', 'stereo'),
            node('trackIn', 'source', { track: 1 }),
            node('vinylControl', 'deck', { deck: 4, depth: 0.5, ...params }),
            node('bus', 'destination', { gain: 0 }),
            node('output', 'out'),
          ],
          cables: [
            { from: 'stereo', to: 'deck', port: 'audio' },
            { from: 'source', to: 'destination', port: 'audio' },
            { from: 'deck', to: 'destination', port: '@gain', amount: 1 },
            { from: 'destination', to: 'out', port: 'audio' },
          ],
        }),
      }
      const ctx = new OfflineAudioContext(2, 2 * rate, rate)
      const graph = buildGraph(ctx, project, ctx.destination, await prepareGraph(ctx, project), 0, 0, true)
      const src = ctx.createBufferSource()
      src.buffer = ctx.createBuffer(mode === 'mono' ? 1 : 2, ctx.length, rate)
      const l = src.buffer.getChannelData(0)
      const r = mode === 'mono' ? null : src.buffer.getChannelData(1)
      let phase = 0
      for (let i = 0; i < ctx.length; i++) {
        const t = i / rate
        const hz = t < 0.5 ? 1000 : t < 1 ? 1250 : t < 1.5 ? -1000 : 0
        const scale = mode === 'low' ? 0.002 : 0.38
        l[i] = hz ? Math.sin(phase) * scale : 0
        if (r) r[i] = mode === 'duplicate' ? l[i] : hz ? Math.cos(phase) * scale * 0.7 : 0
        phase += (2 * Math.PI * hz) / rate
      }
      src.connect(graph.tracks[0])
      src.start()
      const dc = ctx.createConstantSource()
      dc.offset.value = 0.4
      dc.connect(graph.tracks[1])
      dc.start()
      const out = (await ctx.startRendering()).getChannelData(0)
      if (!out.every(Number.isFinite)) throw Error('nonfinite vinyl control signal')
      graph.stop(ctx.currentTime)
      return [0.4, 0.9, 1.4, 1.9].map((t) => {
        const a = out.subarray(Math.floor(t * rate), Math.floor((t + 0.05) * rate))
        return a.reduce((x, y) => x + y, 0) / a.length
      })
    }
    return {
      normal: await render('normal'),
      reverseReference: await render('normal', { polarity: 1, reference: 1250 }, 44100),
      learn: await render('normal', { deck: 3 }),
      missingChannel: await render('mono'),
      inPhase: await render('duplicate'),
      belowGate: await render('low'),
    }
  })
  function near(actual, expected) {
    assert.ok(
      actual.every((v, i) => Math.abs(v - expected[i]) < 0.00004),
      JSON.stringify(actual),
    )
  }
  near(readings.normal, [0.2, 0.25, -0.2, 0.00002])
  near(readings.reverseReference, [-0.16, -0.2, 0.16, 0.00002])
  near(readings.learn, [0.2, 0.2, 0.2, 0.2])
  for (const data of [readings.missingChannel, readings.inPhase, readings.belowGate])
    near(data, Array(4).fill(0.00002))
  assert.equal(await page.evaluate(() => window.decks.size), 0)
  console.log(
    'Stereo to depth to gain',
    JSON.stringify(readings, (_, v) => (typeof v === 'number' ? +v.toFixed(6) : v)),
  )

  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.evaluate(() => window.openDeck())
  await button('Use DVS timecode').click()
  const control = page.getByRole('checkbox', { name: 'Control' })
  await control.waitFor()
  assert.ok(await control.isDisabled())
  const waitFor = async (hz, ratio, mode) => {
    await page.waitForFunction(
      ({ hz, ratio, mode }) => {
        const d = window.decks.get('deck')
        return (
          d &&
          window.pending.params.deck === mode &&
          d.test === hz &&
          (hz ? d.ready && Math.abs(d.speed - hz) < 1 : !d.signal) &&
          Math.abs(d.ratio - ratio) < 0.002
        )
      },
      { hz, ratio, mode },
      { timeout: 4000 },
    )
  }
  await button('1.25×').click()
  await waitFor(1250, 1, 3)
  await control.check()
  await waitFor(1250, 1, 4)
  const saved = await page.evaluate(() => window.pending)
  assert.ok(Math.abs(saved.params.reference - 1250) < 1)
  assert.ok(!Object.hasOwn(saved.params, 'test'))
  await button('½×').click()
  await waitFor(500, 0.4, 4)
  await button('Reverse').click()
  await waitFor(-1000, -0.8, 4)
  await button('Stop platter').click()
  await waitFor(0, 0.0001, 4)
  await control.uncheck()
  await waitFor(0, 1, 3)
  assert.ok(await control.isDisabled())
  await button('Reverse').click()
  await waitFor(-1000, 1, 3)
  await button('Lock measured speed').click()
  await waitFor(-1000, 1, 4)
  assert.equal(await page.evaluate(() => window.pending.params.polarity), 1)
  await button('1×').click()
  await waitFor(1000, -1, 4)
  await button('Use live input').click()
  await waitFor(null, 0.0001, 4)
  await button('½×').click()
  await waitFor(500, -0.5, 4)
  await page.evaluate(() => window.leaveDeck())
  await waitFor(null, 0.0001, 4)
  await page.evaluate(() => window.finishDeck())
  assert.equal(await page.evaluate(() => window.decks.size), 0)
  assert.deepEqual(errors, [])
  console.log(
    'DVS · stereo capture, sign, stop, calibration, live inspector and cleanup · ' + browser.version(),
  )
} finally {
  await browser.close()
}

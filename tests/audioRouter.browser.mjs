import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client'
    import {EffectChainPanel} from './src/EffectChainPanel.tsx'
    import {makeNode,patchSchema} from './src/patch.ts'
    import {buildGraph,prepareGraph} from './src/patchAudio.ts'
    import {demoProject} from './src/demo.ts'
    const root=createRoot(document.body.appendChild(document.createElement('main')))
    const node=(kind,id,params={})=>makeNode(kind,id,0,0,params)
    const wire=(from,to,tap)=>({from,to,port:'audio',...(tap?{tap}:{})})
    Object.assign(window,{node,wire,patchSchema,buildGraph,prepareGraph,demoProject})
    function show(patch,id,preview=false) {
      window.patch=patchSchema.parse(patch)
      window.selected=id
      const current=window.patch.nodes.find(n=>n.id===id)
      const save=(next,reason)=>{window.historyEntries.push(reason);show(next,id)}
      const pick=to=>show(window.patch,to,preview)
      const notify=message=>{throw Error(message)}
      root.render(<EffectChainPanel key={id} patch={window.patch} node={current} {...{save,pick,preview,notify}}/>)
    }
    window.startPanel=()=>{
      window.historyEntries=[]
      show({nodes:[node('trackIn','src'),node('audioRouter','routes'),node('gain','vol',{gain:.5}),
        node('dcOffset','bias',{offset:.125}),node('output','out'),node('bus','spare')],
        cables:[wire('src','routes'),wire('routes','vol'),wire('vol','bias'),wire('bias','out')]},'routes')
    }
    window.previewPanel=()=>show(window.patch,window.selected,true)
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
const browser = await chromium.launch({ headless: true, channel: process.env.WIRELUDE_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const results = await page.evaluate(async () => {
    const { node, wire, patchSchema, buildGraph, prepareGraph, demoProject } = window
    const check = (yes, msg) => {
      if (!yes) throw Error(msg)
    }
    async function setup(patch, rate = 48000, channels = 6) {
      const ctx = new OfflineAudioContext(channels, rate, rate)
      const project = { ...demoProject(), bpm: 120, patch: patchSchema.parse(patch) }
      const graph = buildGraph(ctx, project, ctx.destination, await prepareGraph(ctx, project), 0, 0, true)
      const src = ctx.createBufferSource()
      src.buffer = ctx.createBuffer(2, rate, rate)
      src.buffer.getChannelData(0).fill(0.5)
      src.buffer.getChannelData(1).fill(-0.25)
      src.connect(graph.tracks[0])
      src.start()
      return { ctx, graph }
    }
    window.measurePatch = async () => {
      const { ctx, graph } = await setup(window.patch, 24000, 2)
      const out = await ctx.startRendering()
      graph.stop(0)
      return [out.getChannelData(0)[2048], out.getChannelData(1)[2048]]
    }
    async function route(mode, rate) {
      const router = node('audioRouter', 'router')
      const targets = ['a', 'b', 'c']
      const patch = {
        nodes: [node('trackIn', 'src'), router, ...targets.map((t) => node('bus', t))],
        cables: [
          wire('src', 'router'),
          wire('router', 'a'),
          wire('router', 'b', '2'),
          wire('router', 'c', '99'),
        ],
      }
      if (mode === 'schedule')
        router.automation = {
          route: [
            { step: 2, value: 99 },
            { step: 4, value: 1 },
            { step: 4.2, value: 99 },
            { step: 6, value: 8 },
          ],
        }
      if (mode === 'disabled') router.bypass = true
      if (mode === 'gated') {
        router.bypass = true
        router.params.route = 99
        patch.nodes.push({
          ...node('eventCanvas', 'timeline'),
          cues: [
            { step: 2, key: '$enabled', target: 'router', value: 1 },
            { step: 4, key: '$enabled', target: 'router', value: 0 },
          ],
        })
      }
      if (mode === 'cv') {
        patch.nodes.push(node('audioToCV', 'cv', { offset: 1 }))
        patch.cables.push({ from: 'cv', to: 'router', port: '@route', amount: 98 })
      }
      if (mode === 'all') {
        for (let i = 3; i < 99; i++) patch.cables.push(wire('router', 'a', String(i)))
        router.params.route = 98
      }
      if (mode === 'live') router.params.fade = 0
      const { ctx, graph } = await setup(patch, rate)
      const merge = ctx.createChannelMerger(6)
      targets.forEach((id, i) => {
        const split = ctx.createChannelSplitter(2)
        graph.outputs.get(id).connect(split)
        split.connect(merge, 0, i * 2)
        split.connect(merge, 1, i * 2 + 1)
      })
      merge.connect(ctx.destination)
      let edit
      if (mode === 'live') {
        edit = ctx.suspend(0.25).then(async () => {
          graph.set('router', 'route', 99)
          await ctx.resume()
          await ctx.suspend(0.5)
          graph.refresh({
            ...patch,
            nodes: patch.nodes.map((n) =>
              n.id === 'router' ? { ...n, params: { ...n.params, route: 2 } } : n,
            ),
          })
          await ctx.resume()
        })
      }
      const buffer = await ctx.startRendering()
      await edit
      graph.stop(0)
      const [a, ar, b, br, c, cr] = Array.from({ length: 6 }, (_, i) => buffer.getChannelData(i))
      const at = (v, t) => v[Math.round(t * rate)]
      for (let i = 0; i < rate; i++) {
        check(ar[i] === -a[i] / 2 && br[i] === -b[i] / 2 && cr[i] === -c[i] / 2, 'stereo changed')
        if (mode === 'schedule') {
          check(!b[i], 'intermediate route leaked')
          if (i < 0.75 * rate) check(Math.abs(a[i] + c[i] - 0.5) < 1e-6, 'lost level at ' + i)
          if (i > 0) check(Math.abs(c[i] - c[i - 1]) < 0.001, 'abrupt switch at ' + i)
        } else if (mode === 'disabled') check(!a[i] && !b[i] && !c[i], 'disabled node leaked')
        else if (mode === 'cv') check(!a[i] && !b[i] && c[i] === 0.5, 'CV route')
        else if (mode === 'all') check(a[i] === 0.5 && !b[i] && !c[i], '99-way router')
        else if (mode === 'live')
          check(a[i] + b[i] + c[i] === 0.5 && (!b[i] || i >= 0.49 * rate), 'manual switch leaked')
      }
      if (mode === 'schedule') {
        check(at(a, 0.24) === 0.5 && at(a, 0.36) === 0 && at(c, 0.36) === 0.5, 'discrete automation')
        check(Math.abs(at(c, 0.3) - 0.25) < 0.001, 'halfway gain')
        check(Math.abs(at(a, 0.525) - 0.125) < 0.001 && at(a, 0.63) === 0, 'interrupted fade')
        check(at(c, 0.86) === 0 && at(a, 0.86) === 0, 'unwired route')
      }
      if (mode === 'gated')
        check(at(c, 0.1) === 0 && at(c, 0.3) === 0.5 && at(c, 0.6) === 0, 'scheduled gate')
      if (mode === 'live')
        check(at(a, 0.1) === 0.5 && at(c, 0.4) === 0.5 && at(b, 0.6) === 0.5, 'manual edit')
      return mode + '@' + rate
    }
    const done = []
    for (const rate of [44100, 48000, 96000]) done.push(await route('schedule', rate))
    for (const mode of ['disabled', 'gated', 'cv', 'all', 'live']) done.push(await route(mode, 48000))
    return done
  })
  await page.evaluate(() => window.startPanel())
  const button = (name) => page.getByRole('button', { name, exact: true })
  const measure = () => page.evaluate(() => window.measurePatch())
  assert.deepEqual(await measure(), [0.375, 0])
  await button('Move bias up').click()
  assert.deepEqual(await measure(), [0.3125, -0.0625])
  await button('Move bias down').click()
  assert.deepEqual(await measure(), [0.375, 0])
  await button('Bypass bias').click()
  assert.deepEqual(await measure(), [0.25, -0.125])
  await button('Remove bias from chain').click()
  await page.getByLabel('Insert effect').selectOption('inverter')
  await button('Add effect').click()
  assert.deepEqual(await measure(), [-0.25, 0.125])
  await button('2 · Unwired').click()
  assert.ok((await measure()).every((sample) => sample === 0))
  await page.getByLabel('Connect selected route').selectOption('spare')
  await page.waitForSelector('select[aria-label="Chain path"] option:checked:text("routes · 2 → spare")', {
    state: 'attached',
  })
  assert.deepEqual(await page.evaluate(() => window.patch.cables.at(-1)), {
    from: 'routes',
    to: 'spare',
    port: 'audio',
    tap: '2',
  })
  await button('1 · vol').click()
  await button('Edit inverter1').click()
  assert.equal(await page.evaluate(() => window.selected), 'inverter1')
  await button('Remove inverter1 from chain').click()
  assert.equal(await page.evaluate(() => window.selected), 'routes')
  assert.deepEqual(await measure(), [0.25, -0.125])
  assert.equal(await page.evaluate(() => window.historyEntries.length), 9)
  await page.evaluate(() => window.previewPanel())
  await page.waitForSelector('button[disabled][aria-label="Bypass vol"]')
  assert.ok(await button('Add effect').isDisabled())
  assert.deepEqual(errors, [])
  console.log('Offline stereo router and inspector chain verified', browser.version(), results)
} finally {
  await browser.close()
}

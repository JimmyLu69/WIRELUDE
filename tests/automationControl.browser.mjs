// Real Inspector with a controllable transport. No project session or network is opened.
import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const entry = 'virtual:inspector-test'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'inspector-test',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id !== '\0' + entry) return
        return `
      import {createElement} from 'react'
      import {createRoot} from 'react-dom/client'
      import {PatchView} from '/src/PatchView.tsx'
      import {makeNode} from '/src/patch.ts'
      import {demoProject} from '/src/demo.ts'
      const root=createRoot(document.getElementById('app'))
      const voice=makeNode('oscillator','mix',0,0)
      voice.automation={cutoff:[{step:16,value:120},{step:47,value:200},{step:78,value:3500}],level:[{step:10,value:.8}]}
      let project={...demoProject(),patch:{nodes:[voice],cables:[]}}
      let revision=1
      window.playhead=46
      window.writes=[]
      window.updates=[]
      window.notifications=[]
      const engine={getStep:()=>window.playhead,setParam:(...args)=>window.updates.push(args)}
      const commit=(patch,label)=>{
        window.writes.push({patch,label})
        project={...project,patch}
        revision++
        render(true)
      }
      const render=window.render=(playing,preview=false)=>root.render(createElement(PatchView,{
        s:{project,revision,canUndo:false,canRedo:false},project,engine,step:0,playing,preview,
        region:[1,3],commit,notify:m=>window.notifications.push(m)}))
      render(false)
      `
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'InspectorTest', formats: ['iife'] } },
})
const output = [bundles].flat()[0].output
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1420, height: 950 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4800)
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div style="display:flex;height:930px" id="app"></div>',
    }),
  )
  await page.goto('https://wirelude.test/')
  for (const asset of output.filter((f) => f.type === 'asset' && f.fileName.endsWith('.css')))
    await page.addStyleTag({ content: asset.source })
  await page.addScriptTag({ content: output.find((f) => f.type === 'chunk').code })
  const arm = page.getByRole('button', { name: 'Record Cutoff automation' })
  assert.equal(await arm.isEnabled(), false)
  assert.equal(await page.getByRole('button', { name: 'Record Attack automation' }).count(), 0)
  await page.evaluate(() => window.render(true))
  await arm.click()
  const slider = page.getByRole('slider', { name: 'Cutoff', exact: true })
  const rect = await slider.boundingBox()
  const move = (frac) => page.mouse.move(rect.x + rect.width * frac, rect.y + rect.height / 2, { steps: 4 })
  await move(0.25)
  await page.mouse.down()
  for (const [at, x] of [
    [47, 0.7],
    [16, 0.85],
    [18, 0.35],
  ]) {
    await page.evaluate((v) => (window.playhead = v), at)
    await move(x)
  }
  assert.equal(await page.evaluate(() => window.writes.length), 0)
  await page.mouse.up()
  const { writes, updates } = await page.evaluate(() => ({ writes: window.writes, updates: window.updates }))
  assert.ok(updates.some(([id, key, value]) => id === 'mix' && key === 'cutoff' && value > 10000))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].label, 'Record Cutoff automation')
  const node = writes[0].patch.nodes[0]
  assert.equal(node.params.cutoff, 3700)
  assert.deepEqual(node.automation.level, [{ step: 10, value: 0.8 }])
  const lane = node.automation.cutoff
  assert.ok(lane.some((p) => p.step === 47 && p.value > 10000))
  assert.ok(lane.some((p) => p.step === 16 && p.value > 10000))
  assert.ok(lane.some((p) => p.step === 78 && p.value === 3500))
  assert.ok(lane.every((p) => Number.isInteger(p.value)))
  await move(0.6)
  await page.mouse.down()
  await move(0.1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.writes.length), 1)
  await page.evaluate(() => window.render(true, true))
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Record Cutoff automation"]')?.disabled,
  )
  assert.deepEqual(await page.evaluate(() => window.notifications), [])
  assert.deepEqual(errors, [])
  console.log(
    'Inspector: one edit per drag, original parameter retained, wrapped playback and cancellation passed.',
  )
} finally {
  await browser.close()
}

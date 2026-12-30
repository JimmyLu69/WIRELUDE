import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Render only the inspector. No app server, local studio, sound, hardware or files are involved.
const source = `
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {SequencerPanel} from './src/SequencerPanel.tsx'
import {eventSpecs,eventTextExamples,processEvents} from './src/events.ts'
const root=createRoot(document.getElementById('fixture'))
function App({kind}){
 const [node,save]=useState({id:kind,kind,x:0,y:0,text:eventTextExamples[kind],params:Object.fromEntries(Object.entries(eventSpecs[kind].params).map(([key,v])=>[key,v.initial]))})
 window.actual=node
 window.notes=processEvents(node,[],{steps:16,bpm:120,cycle:0,tracks:[],side:[]})
 return <SequencerPanel node={node} engine={{getStep:()=>0}} set={patch=>{window.commits++;save({...node,...patch})}} playing={false} notify={msg=>{throw Error(msg)}}/>
}
window.choose=kind=>{window.commits=0;root.render(<App key={kind} kind={kind}/>)}`
const bundle = await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: 'tsx' },
  jsx: 'automatic',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
  write: false,
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.setContent('<main class="pt"><div class="pt-inspector" id="fixture"></div></main>')
  for (const css of ['src/patch.css', 'src/sequencer.css'])
    await page.addStyleTag({ content: readFileSync(css, 'utf8') })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const choose = (kind) => page.evaluate((k) => window.choose(k), kind)
  const result = () =>
    page.evaluate(() => ({ node: window.actual, notes: window.notes, commits: window.commits }))
  const drag = async (a, b, steps = 6) => {
    await page.mouse.move(...a)
    await page.mouse.down()
    await page.mouse.move(...b, { steps })
    await page.mouse.up()
  }
  const point = async (target, x = 0.5, y = 0.5) => {
    const box = await target.boundingBox()
    return [box.x + box.width * x, box.y + box.height * y]
  }
  await choose('drumSequencer')
  const cell = (i) => page.getByLabel('Drum 36 step ' + i, { exact: true })
  await drag(await point(cell(2)), await point(cell(4)), 1)
  let live = await result()
  assert.equal(live.commits, 1)
  assert.ok(live.node.text.startsWith('36: X777x'))
  assert.equal(live.notes.find((n) => n.pitch === 36 && n.step === 2)?.velocity, 0.8 * (7 / 9))
  await page.getByRole('button', { name: 'Velocity', exact: true }).click()
  await drag(await point(cell(3), 0.5, 0.1), await point(cell(3), 0.5, 0.85))
  live = await result()
  assert.equal(live.commits, 2)
  assert.ok(live.node.text.startsWith('36: X727x'))
  await page.getByRole('button', { name: 'Erase' }).click()
  await cell(3).click()
  assert.ok((await result()).node.text.startsWith('36: X7.7x'))
  await page.getByLabel('Next drum steps').click()
  await cell(9).click()
  await page.getByRole('button', { name: '+ Lane' }).click()
  assert.ok((await result()).node.text.endsWith('46: ................'))
  await choose('circleSequencer')
  const ring = page.getByLabel('Ring phase')
  await drag(await point(ring, 0.5, 0.1), await point(ring, 0.9, 0.5))
  live = await result()
  assert.equal(live.commits, 1)
  assert.ok(Math.abs(live.node.params.phase - 0.25) < 0.025)
  assert.ok(Math.abs(live.notes[0].step - 0.8) < 0.09)
  await page.getByLabel('More divisions').click()
  assert.equal((await result()).notes.length, 6)
  await choose('sliderSequencer')
  const timeline = page.getByLabel('Slider timeline')
  await page.mouse.click(...(await point(timeline, 0.25, 0.5)))
  live = await result()
  assert.equal(live.commits, 1)
  assert.equal(live.notes.length, 5)
  const dot = timeline.locator('[data-index="4"] circle').last()
  await drag(await point(dot), await point(timeline, 0.75, 0.25))
  live = await result()
  assert.equal(live.commits, 2)
  assert.ok(live.notes.some((n) => n.pitch === 42 && n.step > 12 && n.step < 13 && n.velocity > 0.75))
  await page.getByRole('button', { name: 'Delete' }).click()
  assert.equal((await result()).notes.length, 4)
  assert.deepEqual(errors, [])
  console.log('Sequencer pointer gestures, one commit per stroke, and resulting events passed.')
} finally {
  await browser.close()
}

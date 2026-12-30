// node tests/controllers.browser.mjs — real React + silent Web Audio, simulated MIDI and gamepad ports.
import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const source = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MidiHub} from '/src/MidiHub.tsx'
import {ModuleTools} from '/src/PatchTools.tsx'
import {demoProject} from '/src/demo'
import {synthPatch,makeNode} from '/src/patch.ts'
import {applyEdits} from '/src/core.ts'
import {createController,reconcileControllers,controllerSession} from '/src/controllers.ts'
const calls=window.calls=[]
const ports=['a','b','kk'].map(id=>Object.assign(new EventTarget(),{name:id,id,state:'connected'}))
const access=Object.assign(new EventTarget(),{inputs:new Map(ports.map(p=>[p.id,p])),outputs:new Map()})
Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>access})
window.midi=(i,...data)=>ports[i].dispatchEvent(Object.assign(new Event('midimessage'),{data:Uint8Array.from(data)}))
const pad=window.pad={index:0,id:'Simulated pad',connected:true,axes:[-.7],buttons:[{value:.8}],vibrationActuator:{playEffect:async(type,p)=>{calls.push(['rumble',p]);return 'complete'},reset:async()=>'complete'}}
Object.defineProperty(navigator,'getGamepads',{value:()=>[pad]})
const root=createRoot(document.body)
const engine={trigger(id,note){calls.push(['on',id,note.pitch]);return ()=>calls.push(['off',id,note.pitch])},expression(){},getStep(){return 23},setParam(...args){calls.push(['param',...args])}}
const sessionRef=window.sessionRef={current:{revision:1,project:{...demoProject(),bpm:120,patch:synthPatch()}}}
let project=sessionRef.current.project
const notify=m=>calls.push(['notify',m])
for(const id of ['psMove','comboGrid','controlTactileFeedback','kompleteKontrol'])project.patch.nodes.push(makeNode(id,id,1,1))
let id='comboGrid'
const send=async(action,revision)=>{
  if(revision!==sessionRef.current.revision)throw Error('Stale browser test revision')
  project=applyEdits(project,action.edits,{allowLocks:true})
  sessionRef.current={project,revision:revision+1}
  render()
  return sessionRef.current
}
const render=window.render=(next=id)=>{
  id=next
  const node=project.patch.nodes.find(n=>n.id===id)
  reconcileControllers(project.patch,(id,n)=>engine.trigger(id,n))
  const set=change=>{Object.assign(node,change);render()}
  root.render(React.createElement(React.StrictMode,null,React.createElement(MidiHub,{engine,sessionRef,project,playing:true,connected:true,inFlight:{current:false},preview:false,send,notify}),
    node&&React.createElement(ModuleTools,{key:id,engine,project,node,patch:project.patch,playing:true,notify,set,save(){},restart(){}})))
}
window.session=controllerSession
window.testCV=async()=>{
  const ctx=new AudioContext()
  await ctx.resume()
  const input=createController(ctx,project.patch.nodes.find(n=>n.kind==='psMove'))
  const haptic=createController(ctx,project.patch.nodes.find(n=>n.kind==='controlTactileFeedback'))
  input.output.connect(haptic.input)
  window.pad.axes[0]=.99
  await new Promise(r=>setTimeout(r,400))
  input.dispose()
  haptic.dispose()
  await ctx.close()
}
render()
`
const entry = 'virtual:controllers-test.tsx'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'controllers-test',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id === '\0' + entry) return source
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'ControllerTest', formats: ['iife'] } },
})
const script = [bundles].flat()[0].output.find((c) => c.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
const page = await browser.newPage({ locale: 'en-US', offline: true })
page.setDefaultTimeout(6500)
const errors = []
page.on('pageerror', (e) => {
  errors.push(e.message)
  console.error(e.message)
})
page.on('console', (m) => {
  if (m.type() === 'error') console.error(m.text())
})
try {
  await page.addScriptTag({ content: script })
  await page.getByText('Enable Web MIDI', { exact: true }).click()
  await page.getByLabel('Studio MIDI input').waitFor()
  await page.getByLabel('Grid panel 1').selectOption('a')
  await page.getByLabel('Grid panel 2').selectOption('b')
  await page.getByText('Connect grids', { exact: true }).click()
  await page.evaluate(() => {
    midi(0, 0x90, 36, 100)
    midi(1, 0x90, 36, 100)
  })
  await page.getByText('Write steps', { exact: true }).click()
  await page.evaluate(() => {
    midi(0, 0x90, 37, 100)
    midi(1, 0x90, 37, 100)
  })
  await page.getByText('Keep 2', { exact: true }).click()
  const recorded = await page.evaluate(
    () => sessionRef.current.project.patch.nodes.find((n) => n.kind === 'comboGrid').pattern,
  )
  assert.deepEqual(
    recorded.map((n) => n.step),
    [1, 9],
  )
  await page.evaluate(() => render('kompleteKontrol'))
  await page.getByLabel('Keyboard MIDI port').selectOption('kk')
  await page.getByRole('button', { name: 'Connect knobs', exact: true }).click()
  await page.evaluate(() => {
    midi(2, 0xb0, 14, 127)
    midi(1, 0x90, 39, 120)
  })
  assert.equal(await page.evaluate(() => session('kompleteKontrol').value), 1)
  for (const id of ['psMove', 'controlTactileFeedback']) {
    await page.evaluate((id) => render(id), id)
    await page.getByText('Scan gamepads', { exact: true }).click()
    await page.getByRole('button', { name: /Connect 1/ }).click()
  }
  await page.evaluate(() => testCV())
  const calls = await page.evaluate(() => window.calls)
  assert.deepEqual(calls.slice(0, 3), [
    ['on', 'comboGrid', 36],
    ['on', 'comboGrid', 44],
    ['on', 'comboGrid', 47],
  ])
  assert.equal(calls[3][0], 'rumble')
  await page.evaluate(() => render('keys'))
  await page.getByText('Overdub', { exact: false }).click()
  await page.keyboard.down('a')
  await page.waitForTimeout(60)
  await page.keyboard.up('a')
  await page.locator('.pt-keys button').nth(5).click({ delay: 60 })
  await page.evaluate(() => render(''))
  await page.getByText('Keep 2', { exact: true }).waitFor({ state: 'detached' })
  await page.evaluate(() => midi(2, 0x90, 70, 96))
  await page.waitForTimeout(160)
  await page.evaluate(() => midi(2, 0x80, 70, 0))
  await page.evaluate(() => render('keys'))
  await page.getByText('Keep 3', { exact: true }).click()
  await page.waitForFunction(() => sessionRef.current.revision === 2)
  const keys = await page.evaluate(
    () => sessionRef.current.project.patch.nodes.find((n) => n.id === 'keys').pattern,
  )
  assert.deepEqual(
    keys.map((n) => n.pitch),
    [60, 65, 70],
  )
  assert.ok(keys[2].length > 1)
  assert.deepEqual(
    await page.evaluate(() => calls.filter((c) => c[0] === 'off').map((c) => c[2])),
    [60, 65, 70],
  )
  await page.evaluate(() => render('voice'))
  await page.getByLabel('MIDI target').selectOption('level')
  await page.getByLabel('MIDI resolution').selectOption('cc14')
  await page.getByText('Learn CC', { exact: true }).click()
  await page.evaluate(() => midi(2, 0xb0, 3, 72))
  await page.waitForFunction(() => sessionRef.current.revision === 3)
  await page.evaluate(() => render(''))
  await page.getByLabel('MIDI target').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    for (let i = 0; i < 128; i++) {
      midi(2, 0xb0, 3, i)
      midi(2, 0xb0, 35, i)
    }
  })
  await page.waitForFunction(() => sessionRef.current.revision === 4)
  await page.waitForTimeout(180)
  assert.deepEqual(
    await page.evaluate(() => [
      sessionRef.current.revision,
      sessionRef.current.project.patch.nodes.find((n) => n.id === 'voice').params.level,
    ]),
    [4, 1],
  )
  assert.deepEqual(errors, [])
  console.log(
    'Passed studio controller UI, merged pads, keyboard capture, 14-bit gestures and silent CV-to-rumble tests.',
  )
} finally {
  await browser.close()
}

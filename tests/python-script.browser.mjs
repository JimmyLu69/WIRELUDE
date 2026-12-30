// Disposable origin, real local Pyodide distribution, no studio session or device.
import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const app = await build({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client'
import {useState, useEffect} from 'react'
import {PythonModule} from './src/PythonModule.tsx'
import {makeNode,patchSchema,noteStream} from './src/patch.ts'
import {demoProject} from './src/demo.ts'
import {scriptDelivery, notifyGrid, notifyScriptMidi, syncScripts, callScript, scriptRunning} from './src/scriptHost.ts'
const script = makeNode('script','py',0,0,{a:.25,midi:1})
const src = {...makeNode('noteGrid','src',0,0),pattern:[{step:3,pitch:62,length:2,velocity:.75}]}
const master = {...makeNode('output','master',0,0),cc:{gain:7}}
const initial = patchSchema.parse({
  beats:7,beatUnit:8,bars:2,harmony:{root:2,mode:'Minor'},tuning:442,
  nodes:[script,src,master,...['grid','noteGrid','noteSequencer','drumSequencer','oscillator','oscillator']
    .map((kind,i)=>makeNode(kind,'m'+i,0,0))],
  cables:[{from:'src',to:'py',port:'events'},{from:'py',to:'m4',port:'events'},{from:'py',tap:'1',to:'m5',port:'events'}]
})
window.notes=[]; window.params=[]; window.off=0; window.saves=0
window.clock=27.5
const engine={
  getStep:()=>window.clock,getBpm:()=>120,
  trigger(id,note){
    const live=scriptDelivery.get(note)
    const stream=noteStream(window.project,0,{id,note,scriptOutput:live.output})
    window.notes.push({note,...live,main:stream.get('m4')?.length??0,extra:stream.get('m5')?.length??0})
    return ()=>window.off++
  },
  setParam:(target,key,value)=>window.params.push([target,key,value,performance.now()])
}
function Test(){
  const [patch,update]=useState(initial)
  window.project={...demoProject(),patch}
  const node=patch.nodes[0]
  const save=p=>{window.saves++;update(p)}
  const set=change=>update({...patch,nodes:[{...node,...change},...patch.nodes.slice(1)]})
  window.slider=a=>set({params:{...node.params,a}})
  window.hand=()=>update({...patch,nodes:patch.nodes.map(n=>n.id==='m0'
    ?{...n,pattern:[...n.pattern,{step:4,pitch:60,length:1,velocity:.2}]}:n)})
  window.bypass=()=>set({bypass:true})
  window.monitor=()=>scriptRunning('py')
  window.replay=()=>{
    const lines=noteStream(JSON.parse(JSON.stringify(window.project)))
    return Object.fromEntries(['m4','m5','m1','m2','m3'].map(id=>[id,lines.get(id)]))
  }
  window.grid=()=>notifyGrid('m0',2,3,.5)
  window.midi=()=>notifyScriptMidi(11,1,96,3)
  window.input=v=>callScript('py','on_note',[63,v],window.clock)
  useEffect(()=>syncScripts(patch),[patch])
  return <PythonModule node={node} project={window.project} engine={engine} save={save} set={set}/>
}
createRoot(document.getElementById('root')).render(<Test/>)
`,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const types = {
  'python-worker.mjs': 'text/javascript',
  'script-lab.py': 'text/plain',
  'pyodide.mjs': 'text/javascript',
  'pyodide.asm.mjs': 'text/javascript',
  'pyodide.asm.wasm': 'application/wasm',
  'pyodide-lock.json': 'application/json',
  stdlib: 'application/octet-stream',
}
const server = createServer((req, res) => {
  if (req.url === '/') return res.end('<div id="root"></div><script src="/fixture.js"></script>')
  if (req.url === '/fixture.js')
    return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(app.outputFiles[0].text)
  const name = req.url.slice(9).split('?')[0]
  if (!req.url.startsWith('/runtime/') || !Object.hasOwn(types, name)) return res.writeHead(404).end()
  res.setHeader('Content-Type', types[name])
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src http://" +
      req.headers.host +
      "/runtime/; worker-src 'none'",
  )
  createReadStream(
    (name === 'python-worker.mjs' || name === 'script-lab.py' ? 'scripts/' : 'node_modules/pyodide/') +
      (name === 'stdlib' ? 'python_stdlib.zip' : name),
  ).pipe(res)
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  page.setDefaultTimeout(12000)
  const editor = page.getByLabel('Python code')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const vars = page.getByLabel('Python variables')
  async function run(code, listen = false) {
    await editor.fill(code)
    await button(listen ? 'Run + listen' : 'Run Python').click()
    await page.waitForFunction(
      () =>
        document.querySelector('pre')?.textContent &&
        !document.querySelector('pre').textContent.includes('Starting Python'),
    )
    return page.locator('pre').innerText()
  }
  const source = `import bespoke, grid, notecanvas, notesequencer, drumsequencer
assert bespoke.get_time_sig_ratio()==7/8
assert bespoke.count_per_measure(8)==7
assert bespoke.get_scale_range(4,3)==[50,52,53]
assert bespoke.tone_to_pitch(-1)==0
assert bespoke.name_to_pitch("Db4")==61
assert bespoke.pitch_to_name(61)=="C#4"
assert bespoke.pitch_to_freq(69)==442
assert bespoke.random(7,5)==bespoke.random(7,5)
assert me.a == me.get("a") == .25
assert "master" in bespoke.get_modules()
me.set_num_note_outputs(2)
me.set("master","gain",.4,.25)
me.schedule_set(.5,"master~gain",.3)
me.schedule_note(.25,64,100,.125,-.25,1)
me.send_cc(7,0)
count=0
def later(p):
    assert bespoke.get_step(16)==2
    assert abs(bespoke.get_measure_time()-1/7)<.00001
    me.play_note(p, 80)
me.schedule_call(bespoke.time_until_subdivision(8), "later(70)")
def on_note(p,v):
    me.note_msg(p,v)
def on_pulse():
    global count
    count += 1
bank = grid.get("m0")
bank.add_listener(me)
bank.set(1,2,.8)
notecanvas.get("m1").add_note(.5,55,127,.25)
notesequencer.get("m2").set_pitch(0,64,127,.5)
drumsequencer.get("m3").set(0,36,127)
assert drumsequencer.get("m3").get(0,36)==127
def on_slider(k,v):
    global slider
    slider=(k,v,me.a)
def on_midi(t,c,v,ch):
    global midi
    midi=(t,c,v,ch)
def on_grid_button(x,y,v):
    global pad
    pad=(x,y,v)
    bank.set(x,y,.5)
    me.schedule_note(.0625,66,100,.25,0,1)
    me.schedule_set(.125,"master~gain",.55)
    me.schedule_call(.125, later_live, 9)
def later_live(n):
    global delivered
    delivered=(n,now)
    me.output("live")
`
  const log = await run(source, true)
  assert.match(log, /3 events compiled/, log)
  await vars.filter({ hasText: 'count = 7' }).waitFor()
  const snapshot = await page.evaluate(() => ({ nodes: window.project.patch.nodes, replay: window.replay() }))
  assert.deepEqual(
    snapshot.replay.m4.map((n) => [n.step, n.pitch, n.length]),
    [
      [2, 70, 0.875],
      [3, 62, 2],
    ],
  )
  assert.deepEqual(
    snapshot.replay.m5.map((n) => [n.step, n.pitch, n.length, n.pan]),
    [[3.5, 64, 1.75, -0.25]],
  )
  assert.equal(snapshot.replay.m1[0].step, 7)
  assert.equal(snapshot.replay.m2[0].pitch, 64)
  assert.equal(snapshot.replay.m2[0].length, 1)
  assert.ok(snapshot.replay.m3.some((n) => n.step === 0 && n.pitch === 36))
  assert.deepEqual(
    snapshot.nodes[0].cues.map((c) => [c.step, c.value]),
    [
      [0, 0],
      [3.5, 0.4],
      [7, 0.3],
    ],
  )
  await page.evaluate(() => window.slider(0.7))
  await vars.filter({ hasText: "slider = ('a', 0.7, 0.7)" }).waitFor()
  await page.evaluate(() => {
    window.midi()
    window.input(100)
    window.input(0)
    window.start = performance.now()
    window.grid()
  })
  await vars
    .filter({ hasText: 'delivered = (9, 29.25)' })
    .waitFor({ timeout: 3000 })
    .catch(async (e) => {
      console.error(await vars.innerText())
      throw e
    })
  assert.match(await vars.innerText(), /pad = \(2, 3, 64\)/)
  assert.match(await vars.innerText(), /midi = \(11, 1, 96, 3\)/)
  const live = await page.evaluate(() => ({
    notes: window.notes,
    off: window.off,
    params: window.params,
    start: window.start,
  }))
  assert.equal(live.off, 1)
  assert.equal(live.notes[0].held, true)
  assert.equal(live.notes[0].main, 1)
  assert.equal(live.notes[0].extra, 0)
  assert.equal(live.notes[1].main, 0)
  assert.equal(live.notes[1].extra, 1)
  assert.ok(live.params[0][3] - live.start >= 160)
  assert.equal(live.params[0][2], 0.55)
  await page.evaluate(() => window.hand())
  await page.waitForFunction(() => window.project.patch.nodes.find((n) => n.id === 'm0').pattern.length === 2)
  await button('Keep live edits').click()
  await page.waitForFunction(() => window.project.patch.nodes.find((n) => n.id === 'm0').pattern.length === 3)
  await editor.fill('count += 5')
  await editor.selectText()
  await button('Run selection').click()
  await vars.filter({ hasText: 'count = 12' }).waitFor()
  await button('Fire Python pulse').click()
  await vars.filter({ hasText: 'count = 13' }).waitFor()
  await page.evaluate(() => {
    window.grid()
    window.input(100)
  })
  await page.waitForFunction(() => window.notes.length === 3)
  await button('Reset Python').click()
  await page.waitForTimeout(280)
  assert.deepEqual(await page.evaluate(() => [window.monitor(), window.off, window.params.length]), [
    false,
    2,
    1,
  ])
  assert.deepEqual(await page.evaluate(() => window.replay().m5), snapshot.replay.m5)
  const invalid = await run('me.schedule_call(0,"bad.call()")')
  assert.match(invalid, /function name/)
  assert.equal(await page.evaluate(() => window.saves), 2)
  const legacy = await run(
    'hits = 0\ndef on_pulse():\n    global hits\n    hits += 1\n    me.play_note(60, 96, .125)\nme.set("master","gain",.45,.25)',
    true,
  )
  assert.match(legacy, /7 events compiled/, legacy)
  await button('Fire Python pulse').click()
  await vars.filter({ hasText: 'hits = 8' }).waitFor()
  await page.evaluate(() => window.bypass())
  await page.waitForFunction(() => !window.monitor())
  assert.deepEqual(errors, [])
  console.log(
    'Real isolated Python worker passed: 7/8 meter, calls, note-off, tap routing, grid/sequence rewrites, MIDI, slides, delayed live events, selection, reset and offline replay',
  )
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
}

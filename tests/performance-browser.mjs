// In-memory build and a private Chromium page. No physical MIDI, audible output or project writes.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'vite'

const entry = 'virtual:performance-test'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'performance-test',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id !== '\0' + entry) return
        return `
        import {createElement} from 'react'
        import {createRoot} from 'react-dom/client'
        import {PerformanceTools} from '/src/PerformanceTools.tsx'
        import {demoProject} from '/src/demo.ts'
        import {makeNode,patchSchema,noteStream} from '/src/patch.ts'
        import {processEvents} from '/src/events.ts'
        import {createVoice} from '/src/voices.ts'
        import {buildGraph} from '/src/patchAudio.ts'
        import {expressionAt,liveHistory,withOrigin} from '/src/performanceRuntime.ts'
        import {scaleMatches} from '/src/events-monitors.ts'
        import {changes} from '/src/cherry.ts'
        const project=demoProject()
        const context={cycle:0,tracks:project.tracks,side:[],bpm:120,steps:32}
        const node=(kind,params={})=>makeNode(kind,kind,0,0,params)
        const note=(pitch,velocity=.8)=>({pitch,velocity,step:0,length:12})
        const process=(kind,n,params={})=>processEvents(node(kind,params),[n],context)
        window.vectors=()=>{
          const grid=(layout,ids,arrangement=0)=>ids.map(i=>process('gridKeyboard',note(36+i),{layout,arrangement}).map(n=>n.pitch))
          const mpe=process('mpeTweaker',{...note(64),pressure:.75,wheel:.25,bend:-1.25},
            {bendScale:-2,bendOffset:.5,pressureScale:-1,pressureOffset:1,wheelScale:2,wheelOffset:.125})[0]
          const detect=scaleMatches([note(73),note(66),note(61),note(57),note(60,0)])
          const raw={...node('noteExpression',{raw:1}),text:'v >= 96 & p = 68'}
          const accepted=[95,96,127].map(v=>processEvents(raw,[note(68,v/127)],context).length>0)
          const after=structuredClone(project)
          const target=after.tracks[1].notes
          target[0]=process('pitchBender',{...target[0],step:0},{cents:10})[0]
          const delta=changes(project,after).find(c=>c.edit.op==='replace')
          return {chromatic:grid(1,[0,7,8,63]),thirds:grid(3,[8,16,63]),guitar:grid(6,[24,32,40]),
            diatonic:grid(2,[0,7,8,15]),split:grid(2,[3,4,5,6,7],1),six:grid(2,[2,7,10],2),
            septatonic:grid(7,[0,6,7,8,11,16]),drum:grid(8,[0,3,4,27,32]),pads:grid(9,[0,19,63]),
            axes:expressionAt(mpe,0),detect:[detect.root,detect.intervals],accepted,
            transient:[Object.getOwnPropertySymbols(target[0]).length,Object.getOwnPropertySymbols(delta.edit.notes[0]).length]}
        }
        window.renderDrift=async()=>{
          const result={}
          const render=async n=>{
            const ctx=new OfflineAudioContext(1,24000,48000)
            const unit=createVoice(ctx,node('oscillator',{wave:2,spread:0}))
            unit.output.connect(ctx.destination)
            unit.trigger(0,.49,n.pitch,n.velocity,n)
            const b=await ctx.startRendering()
            unit.dispose()
            return b.getChannelData(0)
          }
          for(const kind of ['unstablePitch','unstablePressure','unstableModWheel']){
            const n=process(kind,note(82))[0]
            const a=await render(n),b=await render(JSON.parse(JSON.stringify(n)))
            let diff=0
            for(let i=12000;i<22000;i++)diff+=Math.abs(a[i]-b[i])
            result[kind]=diff/10000
          }
          return result
        }
        const root=createRoot(document.getElementById('app'))
        const wait=ms=>new Promise(r=>setTimeout(r,ms))
        window.show=(kind,params={})=>{
          const current=node(kind,params)
          const mirror={...node('gridNoteDisplayer'),text:'gridKeyboard'}
          const src={...node('liveKeys'),pattern:[note(53)]}
          const patch={nodes:[src,mirror,node('gridKeyboard')],cables:[{from:src.id,to:mirror.id,port:'events'}]}
          const triad=[note(64),note(67),note(72)]
          const events=kind==='gridNoteDisplayer'?[note(53)]:kind==='gridKeyboard'||window.graph?[]:triad
          window.attacks=[]
          const engine={getStep:()=>2,trigger:(id,n)=>{window.attacks.push(n.pitch);window.pressed=n.pitch;return ()=>{window.lifted=n.pitch}}}
          root.render(createElement(PerformanceTools,{node:current,project,patch,playing:true,engine,events,
            set:v=>window.edited=v,save:v=>window.saved=v,notify:msg=>{throw new Error(msg)}}))
        }
        window.setupGraph=async()=>{
          const kinds=['liveKeys','sustainPedal','noteFlusher','pitchBender','mpeSmoother','mpeTweaker','modulationVisualizer','oscillator','output']
          const patch=patchSchema.parse({nodes:kinds.map(k=>node(k,k==='oscillator'?{wave:0,spread:0}:k==='mpeSmoother'?{time:100}:{})),
             cables:kinds.slice(1).map((k,i)=>({from:kinds[i],to:k,port:k==='output'?'audio':'events'}))})
          const ctx=window.ctx=new AudioContext()
          await ctx.resume()
          const out=ctx.createAnalyser()
          out.fftSize=4096
          out.connect(new GainNode(ctx,{gain:0})).connect(ctx.destination)
          const graph=window.graph=buildGraph(ctx,{...project,patch},out,new Map(),ctx.currentTime+.01,0)
          const origin={address:'control',channel:3,key:69,changes:{}}
          window.press=()=>{window.off=withOrigin(origin,()=>graph.keys('liveKeys',note(69)));return window.off.sustained}
          window.cc=()=>{
            Object.assign(origin.changes,{pressure:.75,wheel:.5,bend:12})
            withOrigin(origin,()=>graph.expression(.75,.5,12))
          }
          window.level=async delay=>{
            await wait(delay)
            const samples=new Float32Array(out.fftSize)
            out.getFloatTimeDomainData(samples)
            let edges=0
            for(let i=1;i<samples.length;i++)if(samples[i-1]<=0&&samples[i]>0)edges++
            return [Math.max(...samples),edges*ctx.sampleRate/samples.length,liveHistory('modulationVisualizer').filter(n=>n.ended===Infinity).length]
          }
          window.closeGraph=async()=>{graph.stop(ctx.currentTime);await wait(100);await ctx.close()}
        }
        `
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'PerformanceTest', formats: ['iife'] } },
})
const script = [bundles].flat()[0].output.find((c) => c.type === 'chunk').code
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }),
  )
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: script })
  // Expected values derived by hand from the v1.3.0 source for a C-major,
  // 8-column grid with pitch 48 at bottom-left. This does not execute Bespoke.
  assert.deepEqual(await page.evaluate(() => window.vectors()), {
    chromatic: [[48], [55], [53], [90]],
    thirds: [[52], [56], [83]],
    guitar: [[63], [67], [72]],
    diatonic: [[48], [60], [53], [65]],
    split: [[], [48], [50], [52], []],
    six: [[48], [53], [54]],
    septatonic: [[48], [59], [], [55], [], [60]],
    drum: [[0], [3], [], [15], []],
    pads: [[0], [19], [63]],
    axes: { pressure: 0.25, wheel: 0.625, bend: 3 },
    detect: [9, [0, 4, 9]],
    accepted: [false, true, true],
    transient: [1, 0],
  })
  const drift = await page.evaluate(() => window.renderDrift())
  for (const [k, v] of Object.entries(drift))
    assert.ok(v > 0.000001 && Number.isFinite(v), k + ' did not affect the held signal: ' + v)
  const show = (kind) => page.evaluate((k) => window.show(k), kind)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await show('scaleDetect')
  await page.getByLabel('Scale matches').selectOption({ label: 'C Major' })
  await button('Apply to patch').click()
  assert.deepEqual(await page.evaluate(() => window.saved.harmony), { root: 0, mode: 'Major' })
  await button('Apply to keyboard').click()
  assert.equal(await page.evaluate(() => window.saved.nodes.at(-1).params.layout), 2)
  await button('Reset detection').click()
  await page.getByText('Waiting for notes').waitFor()
  await show('chordDisplayer')
  await page.getByText('C Major / E', { exact: true }).waitFor()
  await show('noteStream')
  await page.getByLabel('Note history').waitFor()
  assert.equal(await page.locator('svg rect').count(), 3)
  await show('noteExpression')
  await page.getByLabel('Rule E').fill('p + ?')
  assert.ok(await button('Apply rules').isDisabled())
  await page.getByLabel('Rule E').fill('p < 48')
  await button('Apply rules').click()
  assert.equal(await page.evaluate(() => window.edited.text.split('\n')[4]), 'p < 48')
  await show('gridNoteDisplayer')
  await page.getByLabel('Linked grid keyboard').waitFor()
  const lit = page.locator('[aria-label="Performance grid"] [aria-pressed="true"]')
  assert.equal(await lit.count(), 2)
  await show('gridKeyboard')
  const pad = page.getByRole('button', { name: /^Pad 1 / })
  await page.getByLabel('Linked grid keyboard').waitFor({ state: 'detached' })
  assert.equal(await lit.count(), 2)
  await pad.click()
  assert.deepEqual(await page.evaluate(() => [window.pressed, window.lifted]), [48, 48])
  const showSplit = (preserveRoot) =>
    page.evaluate(
      (preserveRoot) =>
        window.show('gridKeyboard', { layout: 1, arrangement: 1, latchChords: 1, preserveRoot }),
      preserveRoot,
    )
  const rootPad = button('Pad 2 Chord degree Root')
  const third = button('Pad 18 Chord degree +2')
  const mainPad = page.getByRole('button', { name: /^Pad 4 / })
  await showSplit(1)
  await third.click()
  await rootPad.click()
  await mainPad.click()
  await third.click()
  await mainPad.click()
  assert.deepEqual(await page.evaluate(() => window.attacks), [48, 52, 48])
  await showSplit(0)
  await third.click()
  await rootPad.click()
  await mainPad.click()
  assert.deepEqual(await page.evaluate(() => window.attacks), [52])
  await show('pitchBender')
  const slider = page.getByLabel('Live bend')
  await slider.press('ArrowRight')
  assert.equal(await slider.inputValue(), '0')
  await page.evaluate(() => window.setupGraph())
  assert.equal(await page.evaluate(() => window.press()), true)
  const initial = await page.evaluate(() => window.level(250))
  assert.ok(
    initial[0] > 0.001 && Math.abs(initial[1] - 440) < 20 && initial[2] === 1,
    JSON.stringify(initial),
  )
  await show('modulationVisualizer')
  await page.evaluate(() => window.cc())
  await page.getByText(/Voice 4/).waitFor()
  await page.getByText(/Bend 12\.000 st/).waitFor()
  const held = await page.evaluate(() => {
    window.off()
    return window.level(170)
  })
  assert.ok(held[0] > 0.001 && Math.abs(held[1] - 880) < 25 && held[2] === 1, JSON.stringify(held))
  await show('sustainPedal')
  await button('Release sustained keys').click()
  const released = await page.evaluate(() => window.level(360))
  assert.ok(released[0] < 0.00001 && released[2] === 0, JSON.stringify(released))
  await page.evaluate(() => window.press())
  await show('noteFlusher')
  await button('Flush now').click()
  const flushed = await page.evaluate(() => window.level(360))
  assert.ok(flushed[0] < 0.00001 && flushed[2] === 0, JSON.stringify(flushed))
  await page.evaluate(() => window.closeGraph())
  assert.deepEqual(errors, [])
  console.log(
    'Passed v1.3.0 hand-derived input vectors, browser performance panels, offline drift and silent real-time graph.',
    { drift, initial, held, released, flushed },
  )
} finally {
  await browser.close()
}

// Isolated Chromium. Test buffers and browser storage are disposable.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const fixture = `
import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {SampleLab} from './src/SampleLab.tsx'
import {storeSample,listSamples,decodeSample} from './src/samples.ts'
import {makeNode,patchSchema} from './src/patch.ts'
import {encodeWav} from './src/audio.ts'
import {beatAnalysis,saveCut,savedCuts,arrangement,waveform} from './src/beatAnalysis.ts'
import {remap,blocks,blockEdges,sliceUnit} from './src/slices.ts'

const sr=48000
const ctx=new OfflineAudioContext(2,1,sr)
const source=ctx.createBuffer(2,2*sr,sr)
const hits=[0,.27,.5,.75,1,1.25,1.5,1.75]
for(const time of hits){
  const x=Math.round(time*sr)
  source.getChannelData(1).fill(time<1?.15:.75,x,x+sr/20)
}
const make=()=>makeNode('beatBloks','test',0,0,{bars:2,level:1,mode:1,count:8})
window.check=async()=>{
  const analysis=beatAnalysis(source,0,1,2,4)
  const n=make()
  const file=ctx.createBuffer(2,sr,sr)
  const d=file.getChannelData(0)
  for(let i=0;i<sr;i++)d[i]=i/sr
  file.getChannelData(1).fill(-.2)
  Object.assign(n,{slots:saveCut(n,{start:0,end:.25}).slots})
  Object.assign(n,{slots:saveCut(n,{start:.5,end:1}).slots,text:'33 -34 0 33'})
  const clean=patchSchema.parse(JSON.parse(JSON.stringify({nodes:[n],cables:[]}))).nodes[0]
  const b=remap(ctx,clean,file)
  const audio=async reverse=>{
    const studio=new OfflineAudioContext(2,sr,sr)
    const unit=sliceUnit(studio,{...clean,params:{...clean.params,reverse}},file,120,0,0,4)
    unit.output.connect(studio.destination)
    unit.trigger(0,1,reverse?62:61,1)
    const out=await studio.startRendering()
    unit.dispose()
    return [.05,.45,.65].map(t=>+out.getChannelData(0)[sr*t].toFixed(3))
  }
  return {
    edges:Object.fromEntries(Object.entries(analysis).map(([k,v])=>[k,v.map(c=>+(c.start*2).toFixed(3))])),
    peaks:Math.max(...waveform(source,{start:0,end:1})),
    length:b.length,selected:blocks(clean),
    samples:[.1,.3,.65,.8,1].map(t=>+b.getChannelData(0)[sr*t].toFixed(3)),
    right:+b.getChannelData(1)[sr*.1].toFixed(2),
    reused:saveCut(clean,{start:0,end:.25}).id,trigger:await audio(0),reverse:await audio(1),
    limit:arrangement(clean,file,Array(128).fill(34),blockEdges(clean)).frames,
  }
}
const root=createRoot(document.getElementById('root'))
function Test({id}){
  const [node,save]=useState({...make(),sample:id})
  window.node=node
  const set=change=>save(prev=>patchSchema.parse({nodes:[{...prev,...change}],cables:[]}).nodes[0])
  return <SampleLab node={node} notify={s=>window.message=s} set={set}/>
}
window.init=async()=>{
  const id=await storeSample('test',encodeWav(source))
  root.render(<Test id={id}/>)
}
window.saved=async()=>{
 const entries=await listSamples()
 const next=entries.find(e=>e.name!=='test')
 return next?(await decodeSample(ctx,next.id)).duration:null
}
`
const result = await build({
  stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="pt"><div class="pt-inspector" id="root"></div></main>',
    }),
  )
  await page.goto('https://wirelude.test/')
  await page.addStyleTag({ path: 'src/patch.css' })
  await page.addStyleTag({ content: '*{box-sizing:border-box}' })
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const r = await page.evaluate(() => window.check())
  assert.deepEqual(r.edges.Sections, [0, 1])
  assert.deepEqual(r.edges.Bars, [0, 1])
  assert.deepEqual(r.edges.Beats, [0, 0.27, 0.5, 0.75, 1, 1.25, 1.5, 1.75])
  assert.deepEqual(r.edges.Segments, r.edges.Beats)
  assert.equal(r.edges.Tatums.length, 16)
  assert.equal(r.peaks, 0.75)
  assert.equal(r.length, 54000)
  assert.deepEqual(r.selected, [33, -34, 0, 33])
  assert.deepEqual(r.samples, [0.1, 0.95, 0.6, 0, 0.125])
  assert.equal(r.right, -0.2)
  assert.equal(r.reused, 33)
  assert.deepEqual(r.trigger, [0.95, 0.55, 0])
  assert.deepEqual(r.reverse, [0.55, 0.95, 0])
  assert.equal(r.limit, 64 * 48000)
  await page.evaluate(() => window.init())
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const node = () => page.evaluate(() => window.node)
  await click('Bar 2')
  assert.ok(await page.locator('#root').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Start remix')
  assert.equal((await node()).text, '33')
  await click('Beat 2')
  await button('Beat 3').click({ modifiers: ['Shift'] })
  await click('Pin region')
  assert.ok(Math.abs((await node()).slots[0][1].length - 0.24) < 1e-6)
  await click('Focus')
  assert.equal(await button('Beat 1').count(), 0)
  await click('Show all')
  await click('Pinned region 34')
  await click('Append')
  assert.equal((await node()).text, '33 34')
  await button('Remix position 2').evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await button('Beat 2').dragTo(button('Remix position 2'))
  assert.equal((await node()).text, '33 35 34')
  await click('Flip')
  assert.equal((await node()).text, '33 -35 34')
  await click('Copy')
  assert.equal((await node()).text, '33 -35 -35 34')
  await click('Remove')
  await button('Hear from block 1').dragTo(button('Hear from block 3'))
  assert.equal((await node()).text, '-35 34 33')
  await click('Pinned region 34')
  await click('Save region')
  await page.waitForFunction(() => window.message?.includes('sample library'))
  assert.ok(Math.abs((await page.evaluate(() => window.saved())) - 0.48) < 0.0001)
  await click('Hear region')
  await click('Stop preview')
  await click('Hear from block 1')
  await click('Stop audio')
  await click('Reset')
  await click('Clear unused pins')
  assert.deepEqual((await node()).slots, [[]])
  assert.deepEqual(errors, [])
  console.log(
    'Passed five-layer analysis, stereo timing, reverse, rests, trigger boundaries, mixed lengths, range selection, zoom, drag, pin, re-use, library and preview.',
  )
} finally {
  await browser.close()
}

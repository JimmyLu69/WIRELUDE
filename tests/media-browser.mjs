// No server or external media. Only local synthetic PCM and a muted oscillator.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
const fixture = `
import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {MediaTools} from './src/MediaTools.tsx'
import {ExtraPanel} from './src/ExtraPanel.tsx'
import {SampleLab} from './src/SampleLab.tsx'
import {decodeSample,storeSample} from './src/samples.ts'
import {makeNode,patchSchema} from './src/patch.ts'
import {encodeWav} from './src/audio.ts'
import {sampleUnit} from './src/voices-samples.ts'
import {createExtraAudio,editPlan,retainedAudio} from './src/extra-events.ts'
import {sliceUnit,analyzeBlocks,remap} from './src/slices.ts'
import {detectRoot,takeAudio,livePlayers,sampleCommand,playerWheel,hoveredCue} from './src/media-kit.ts'
import {performanceIO} from './src/patchAudio.ts'
import {liveDetector,detectorLevels} from './src/liveDetection.ts'
const rate=48000
const node=(kind,params={})=>makeNode(kind,kind,0,0,params)
function buffer(ctx,fn,length=rate){
 const file=ctx.createBuffer(1,length,rate),data=file.getChannelData(0)
 for(let i=0;i<data.length;i++)data[i]=fn(i)
 return file
}
const check=(ok,label)=>{if(!ok)throw Error(label)}
const peak=(samples,a,b)=>samples.slice(Math.floor(a*rate),Math.floor(b*rate)).reduce((m,v)=>Math.max(m,Math.abs(v)),0)
const at=(samples,sec)=>samples[Math.floor(sec*rate)]
const approx=(value,target,label)=>check(Math.abs(value-target)<.003,label+' '+value+' ≠ '+target)
const render=async (n,setup,seek=0)=>{
 const ctx=new OfflineAudioContext(2,rate,rate)
 const source=buffer(ctx,i=>(1+Math.floor(i/(rate/4)))*.125)
 const second=buffer(ctx,i=>-.125)
 const patch={nodes:[n],cables:[],beats:1}
 const files=new Map([['a',source],['b',second]])
 if(n.kind==='followingSong')patch.nodes.unshift(node('controllingSong',{scene:1,bars:2}))
 const unit=createExtraAudio(ctx,n,source,120,0,seek,patch,files)??sliceUnit(ctx,n,source,120,0,seek/8,1)??sampleUnit(ctx,n,source,120,0,seek/8,1)
 unit.output.connect(ctx.destination)
 setup?.(unit,ctx)
 const result=await ctx.startRendering()
 unit.dispose?.()
 return [result.getChannelData(0),result.getChannelData(1)]
}
window.dsp=async()=>{
 const ctx=new OfflineAudioContext(1,rate,rate)
 const active=buffer(ctx,i=>i<rate/4?0:.3*Math.cos(2*Math.PI*330*i/rate))
 const take=takeAudio(ctx,active,.1)
 check(take.audio.length===rate*3/4&&detectRoot(take.audio)===64,'sampler threshold or pitch')
 const append=takeAudio(ctx,active,.1,take.audio)
 check(append.split===.5&&append.audio.length===rate*1.5,'record append')
 const [sampler]=await render(node('sampler',{attack:.01,decay:.02,sustain:.25,release:.01,level:1}),(u)=>u.trigger(0,.2,60,1))
 check(peak(sampler,0,.02)>peak(sampler,.08,.18)*2&&at(sampler,.3)===0,'sampler ADSR')
 const [passthrough]=await render(node('sampler',{thru:1,level:1}),(u,c)=>{
   const dc=c.createConstantSource();dc.offset.value=.2;dc.connect(u.input);dc.start()
 })
 approx(at(passthrough,.2),.2,'sampler thru')
 const [cue]=await render({...node('samplePlayer',{level:1,mode:1,cues:4}),text:JSON.stringify([null,null,{speed:2,gate:true}])},u=>u.trigger(.05,.08,62,1))
 approx(at(cue,.01),0,'cue silence')
 approx(at(cue,.07),.375,'cue trigger')
 approx(at(cue,.16),0,'cue gate')
 const wheel=playerWheel(1)
 check(wheel('/wheel/z',1).speed===0&&wheel('/wheel/x',.1).speed===0,'wheel hold')
 approx(wheel('/wheel/x',.11).speed,.7,'wheel delta')
 check(wheel('/wheel/x',.9).speed===5&&wheel('/wheel/x',0).speed===-5,'wheel clamp')
 wheel('/Fader/x',.25)
 check(wheel('/wheel/z',0).speed===-1,'release fader')
 check(hoveredCue([{start:.2,length:.5},{start:.25,length:.2}],.3)===1,'nearest overlapping cue')
 const [finder]=await render(node('sampleFinder',{level:1,shift:250,bars:2,fit:1}))
 approx(at(finder,.05),.25,'sample finder offset')
 const [back]=await render(node('sampleFinder',{level:1,reverse:1,fit:1,bars:1}))
 approx(at(back,.55),.5,'sample finder reverse and fit')
 const p={...node('producer',{bars:4}),text:'2 3'}
 const parts=retainedAudio(ctx,buffer(ctx,i=>(1+Math.floor(i/(rate/4)))*.125),editPlan(p,{nodes:[],cables:[]},1,120))
 check(parts.length===rate/2,'producer edited duration')
 approx(at(parts.getChannelData(0),.3),.5,'producer kept last bar')
 const [a,b]=await render(node('debugAudioSource',{pattern:4,level:.25}))
 approx(at(a,.2),.25,'diagnostic constant left')
 approx(at(b,.2),0,'diagnostic right')
 const signal=buffer(ctx,i=>[0,4800,14400,36000].some(on=>i>=on&&i<on+960)?.55:0)
 const n=node('beatBloks',{count:4})
 const cuts=analyzeBlocks(n,signal)
 check(cuts.length===4&&Math.abs(cuts[2].step-.3)<.005,'transient positions')
 n.pattern=cuts;n.text='4 0 1 2'
 const remixed=remap(ctx,n,signal).getChannelData(0)
 check(peak(remixed,0,.03)>.4&&peak(remixed,.25,.5)===0,'beat block placement and rest')
 const [lead]=await render({...node('controllingSong',{scene:1,level:1,sourceBpm:120,bars:2,groupLevel:.5}),pads:{0:'b'}})
 approx(at(lead,.3),-.0625,'leader set and group gain')
 const [follow]=await render({...node('followingSong',{level:1}),pads:{0:'a'}},undefined,2)
 approx(at(follow,.05),.25,'follower seek and set')
 const [noStem]=await render({...node('followingSong',{level:1}),pads:{1:'a'}})
 check(peak(noStem,0,1)===0,'unassigned track was not silent')
 const clips=['a','b'].map((sample,lane)=>({sample,lane,length:4,step:0,level:.5,offset:0,portion:1}))
 const [first]=await render({...node('audioClipLauncher',{level:1,slot:1}),clips})
 const [second]=await render({...node('audioClipLauncher',{level:1,slot:2}),clips})
 const [off]=await render({...node('audioClipLauncher',{level:1,slot:0}),clips})
 approx(at(first,.55),.0625,'launcher phase')
 approx(at(second,.55),-.0625,'launcher solo')
 check(peak(off,0,1)===0,'launcher stop')
 const [detuned]=await render({...node('razor',{partials:1,level:1,attack:.003,sustain:1}),text:Array(16).fill(1).join(' ')+' 100'},u=>u.trigger(0,.96,69,1))
 let peaks=0
 for(let i=1;i<.9*rate;i++)if(detuned[i-1]<0&&detuned[i]>=0)peaks++
 check(Math.abs(peaks/.9-466.164)<2,'additive detune '+peaks/.9)
 return {root:64,attacks:cuts.map(c=>c.step),detunedHz:peaks/.9}
}
const root=createRoot(document.getElementById('root'))
let loop,sourceId,activeCtx
window.prepare=async()=>{
 const ctx=new OfflineAudioContext(1,rate,rate)
 sourceId=await storeSample('Probe.wav',encodeWav(buffer(ctx,i=>.25*Math.cos(Math.PI*2*440*i/rate))))
 activeCtx=new AudioContext({sampleRate:rate})
 await activeCtx.resume()
 loop=activeCtx.createOscillator()
 loop.frequency.value=330
 const f=activeCtx.createGain();f.gain.value=.25
 loop.connect(f)
 const silent=activeCtx.createGain();silent.gain.value=0
 f.connect(silent).connect(activeCtx.destination)
 loop.start()
 performanceIO.outputs.set('origin',f)
 const src=buffer(activeCtx,i=>.125*Math.floor(i/(rate/4)))
 const deck=sampleUnit(activeCtx,node('samplePlayer',{mode:1,level:1}),src,120,0,0,4)
 const meter=activeCtx.createAnalyser()
 meter.fftSize=256
 deck.output.connect(meter).connect(silent)
 window.readDeck=()=>{const a=new Float32Array(256);meter.getFloatTimeDomainData(a);return a[255]}
 window.command=(address,value)=>sampleCommand({id:'samplePlayer',address,value})
 window.closeDeck=()=>{deck.dispose();return livePlayers.size}
}
window.track=()=>{
 const n=node('noteSinger',{octave:1})
 const log=window.vocal={notes:[],off:0}
 const u=liveDetector(activeCtx,n,120,(id,note)=>{
   log.notes.push(note.pitch)
   return Object.assign(()=>{log.off++},{sustained:true})
 })
 performanceIO.outputs.get('origin').connect(u.input)
 window.unplug=()=>performanceIO.outputs.get('origin').disconnect(u.input)
 window.finish=()=>{u.dispose();return detectorLevels.size}
}
function Test({kind}){
 const [n,save]=useState({...node(kind),sample:sourceId})
 const patch={nodes:[n],cables:[{from:'origin',to:n.id,port:'audio'}]}
 window.node=n
 const props={node:n,project:{patch,bpm:120},patch,playing:true,notify:s=>window.messages.push(s),set:patch=>save(prev=>({...prev,...patch})),engine:{trigger:(id,note)=>window.played=note},save:graph=>window.graph=graph}
 return <>
 <MediaTools {...props}/>
 <ExtraPanel {...props}/>
 {['sampleFinder','beatBloks'].includes(kind)&&<SampleLab {...props}/>}
 </>
}
window.messages=[]
window.openModule=kind=>root.render(<Test key={kind} kind={kind}/>)
`

const bundle = await build({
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
  args: ['--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<main class="pt"><div id="root" class="pt-inspector"></div></main>',
    }),
  )
  await page.goto('http://localhost/verify-media')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const stats = await page.evaluate(() => window.dsp())
  console.log('DSP assertions passed', stats)
  await page.evaluate(() => window.prepare())
  await page.evaluate(() => window.track())
  await page.waitForFunction(() => window.vocal.notes.length > 0)
  await page.waitForTimeout(410)
  await page.evaluate(() => window.unplug())
  await page.waitForFunction(() => window.vocal.off > 0)
  assert.deepEqual(await page.evaluate(() => window.vocal), { notes: [76], off: 1 })
  assert.equal(await page.evaluate(() => window.finish()), 0)
  const open = async (kind) => {
    await page.evaluate((k) => window.openModule(k), kind)
    await page.waitForFunction((k) => window.node?.kind === k, kind)
  }
  const model = () => page.evaluate(() => window.node)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = (name) => page.getByLabel(name, { exact: true })
  await open('sampler')
  await button('Detect root').click()
  assert.equal((await model()).params.root, 69)
  const prior = (await model()).sample
  await button('Record input').click()
  await page.waitForTimeout(430)
  await page.getByRole('button', { name: /Finish take/ }).click()
  await page.waitForFunction((id) => window.node.sample !== id, prior)
  await button('Detect root').click()
  assert.equal((await model()).params.root, 64)
  await open('samplePlayer')
  await button('Slice into 4 cues').click()
  await button('Cue 3').click()
  await label('Cue speed').fill('1.35')
  await label('Cue speed').blur()
  await label('Stop with note').check()
  const point = JSON.parse((await model()).text)[2]
  assert.equal(point.speed, 1.35)
  assert.equal(point.gate, true)
  assert.equal(await page.evaluate(() => window.played.pitch), 62)
  const wave = label('Scrub waveform')
  const rect = await wave.boundingBox()
  await page.mouse.move(rect.x + rect.width * 0.4, rect.y + 10)
  await button('Play #2').click()
  assert.equal(await page.evaluate(() => window.played.pitch), 61)
  await button('Grab #2').click()
  await page.waitForFunction(() => window.messages.some((m) => m.startsWith('Saved Cue 2-')))
  await page.mouse.move(rect.x + rect.width * 0.15, rect.y + 10)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + 10)
  await page.mouse.up()
  await page.waitForFunction(() => window.readDeck() === 0.375)
  await page.evaluate(() => {
    window.command('/wheel/z', 1)
    window.command('/wheel/x', 0.2)
  })
  await page.waitForFunction(() => window.readDeck() === 0)
  await page.evaluate(() => window.command('/wheel/x', 0.18))
  await page.waitForFunction(() => window.readDeck() === 0.25)
  await page.evaluate(() => {
    window.command('/Fader/x', 0.75)
    window.command('/wheel/z', 0)
  })
  await page.waitForFunction(() => window.readDeck() === 0.375)
  assert.equal(await page.evaluate(() => window.closeDeck()), 0)
  await open('sampleFinder')
  await button('2× bars').click()
  assert.equal((await model()).params.bars, 2)
  await button('Zoom cut').click()
  await button('Zoom out').click()
  await open('producer')
  await button('Source bar 2').click()
  assert.equal((await model()).text, '2')
  await open('chaosEngine')
  await label('Insert degree').selectOption('4')
  await label('Insert inversion').selectOption('1')
  await button('Add chord').click()
  assert.ok((await model()).text.startsWith('I 4/1'))
  await button('Remove').click()
  assert.ok((await model()).text.startsWith('I\n'))
  await open('controllingSong')
  await button('Assign A').click()
  await button('Use A').click()
  assert.equal((await model()).params.scene, 1)
  assert.equal((await model()).pads[0], prior)
  await open('followingSong')
  await button('Edit slot B').click()
  await button('Assign B').click()
  assert.equal((await model()).pads[1], prior)
  await open('beatBloks')
  await button('Remix position 2').click()
  await button('Flip').click()
  assert.ok((await model()).text.startsWith('1 -2 3'))
  await button('Remix position 2').dragTo(button('Remix position 4'))
  assert.ok((await model()).text.startsWith('1 3 4 -2'))
  await open('clipLauncher')
  await button('Launch event section D').click()
  assert.equal((await model()).params.scene, 3)
  await button('+ Add audio launcher').click()
  assert.equal(await page.evaluate(() => window.graph.nodes.at(-1).kind), 'audioClipLauncher')
  await open('audioClipLauncher')
  await button('Edit slot B').click()
  await button('Assign B').click()
  await button('Launch B').click()
  assert.equal((await model()).params.slot, 2)
  await button('Stop clip').click()
  assert.equal((await model()).params.slot, 0)
  await open('razor')
  await label('Detune partial').selectOption({ value: '2' })
  await label('Harmonic cents').fill('45')
  await label('Harmonic cents').blur()
  assert.equal((await model()).text.split(' ')[18], '45')
  await button('Reset detuning').click()
  assert.equal((await model()).text.split(' ').length, 16)
  assert.deepEqual(errors, [])
  console.log(
    'Passed silent real-time detection, live sampler recording, local cue, stem, progression, block, clip and partial controls.',
  )
} finally {
  await browser.close()
}

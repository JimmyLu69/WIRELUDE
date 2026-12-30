// Captured in a clean browser context with a synthetic step signal, no remote requests.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { writeMidi } from 'midi-file'

const fixture = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { Engine, exportWav, encodeWav } from './src/audio.ts'
import { makeNode, patchSchema } from './src/patch.ts'
import { demoProject } from './src/demo.ts'
import { ExtraPanel } from './src/ExtraPanel.tsx'
import { MediaTools } from './src/MediaTools.tsx'
import { SongTempo } from './src/SongTempo.tsx'
import { renderTaps } from './src/Recorder.tsx'
import { songClock } from './src/songClock.ts'
const rate=48000, engine=new Engine()
engine.setMaster(0)
const project=patch=>({...demoProject(),bpm:120,patch})
const leader=makeNode('controllingSong','lead',0,0,{mute:1,groupLevel:.5})
const master=makeNode('output','master',600,0)
const initial={nodes:[leader,master],cables:[{from:'lead',to:'master',port:'audio'}]}
window.log=[]
window.prepare=(list,midi)=>{
 const dt=new DataTransfer()
 dt.items.add(new File([JSON.stringify(list)],'playlist.json'))
 dt.items.add(new File([new Uint8Array(midi)],'clock.mid'))
 const ctx=new OfflineAudioContext(1,rate,rate)
 for (const [id,value] of [['main',.09],['aux',.2],['second',.04]]){
  const audio=ctx.createBuffer(1,3*rate,rate)
  audio.getChannelData(0).fill(value)
  audio.getChannelData(0).fill(value*2,1.5*rate)
  dt.items.add(new File([encodeWav(audio)],id+'.wav',{type:'audio/wav'}))
 }
 const input=document.querySelector('[aria-label="Import stem playlist"]')
 input.files=dt.files
 input.dispatchEvent(new Event('change',{bubbles:true}))
}
function View(){
 const [patch,set]=useState(initial)
 const [playing,play]=useState(false)
 const next=(p)=>{const valid=patchSchema.parse(p);set(valid);if(playing)engine.update(project(valid))}
 const node=patch.nodes[0]
 const props={node,patch,engine,playing,project:project(patch),save:next,notify:m=>window.log.push(m),set:change=>next({...patch,nodes:[{...node,...change},...patch.nodes.slice(1)]})}
 window.patch=patch
 const clock=songClock(patch)
 return <>
 {clock && <SongTempo clock={clock} engine={engine} playing={playing} step={0} />}
 <ExtraPanel {...props}/>
 <MediaTools {...props}/>
 <button onClick={async()=>{await engine.play(project(patch),3);play(true)}}>Run</button>
 <button onClick={()=>{engine.stop();play(false)}}>Stop</button>
 </>
}
createRoot(document.getElementById('root')).render(<View/>)
const pcm=async file=>{
 const ctx=new OfflineAudioContext(1,rate,rate)
 const buffer=await ctx.decodeAudioData(await file.arrayBuffer())
 const data=buffer.getChannelData(0)
 const at=t=>data[Math.round(rate*t)]
 const peak=t=>data.subarray(Math.round(rate*t),Math.round(rate*(t+.08))).reduce((a,b)=>Math.max(a,Math.abs(b)),0)
 return {duration:buffer.duration,at,peak}
}
window.pos=()=>engine.getStep()
window.check=async()=>{
 const p=project(window.patch)
 const stem=p.patch.nodes.at(-1)
 const measured=await pcm(await exportWav(p,1))
 const taps=await renderTaps(p,[{id:stem.id,name:'Follower'}])
 const bus=await pcm(taps.stems[0].file)
 const speed=structuredClone(p)
 speed.patch.nodes[0].params.speed=2
 const twice=await pcm(await exportWav(speed,1))
 const keys=makeNode('noteGrid','keys',0,0)
 keys.pattern=[{step:8,pitch:69,velocity:.9,length:1}]
 const osc=makeNode('oscillator','osc',0,0,{level:1,attack:.002,release:.01})
 const notes=project({...p.patch,nodes:[...p.patch.nodes,keys,osc],cables:[{from:'keys',to:'osc',port:'events'},{from:'osc',to:'master',port:'audio'}]})
 const synth=await pcm(await exportWav(notes,1))
 const input=makeNode('trackIn','input',0,0,{track:0})
 const arrangement=project({...p.patch,nodes:[...p.patch.nodes,input],cables:[{from:'input',to:'master',port:'audio'}]})
 arrangement.tracks[0].notes=[{step:8,pitch:36,velocity:.9,length:1}]
 const backing=await pcm(await exportWav(arrangement,1))
 return {duration:measured.duration,taps:bus.duration,early:measured.at(.3),late:measured.at(1.6),follower:bus.at(1.6),
  twice:twice.duration,fast:twice.at(.8),synth:[synth.peak(1),synth.peak(1.5)],backing:[backing.peak(1),backing.peak(1.5)]}
}
`
const bundle = await build({
  stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true,
  write: false,
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5500)
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
  await page.goto('http://localhost/song-clock')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.waitForSelector('[aria-label="Import stem playlist"]', { state: 'attached' })
  const midi = writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
    tracks: [
      [
        { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 500000 },
        { type: 'setTempo', deltaTime: 480, microsecondsPerBeat: 1000000 },
        { type: 'setTempo', deltaTime: 960, microsecondsPerBeat: 500000 },
      ],
    ],
  })
  const playlist = {
    songs: [
      { name: 'One', wavs: ['main.wav', 'aux.wav'], midi: 'clock.mid', keyroot: 'D', keytype: 'minor' },
      { name: 'Two', wavs: ['second.wav'], midi: 'clock.mid', keyroot: 'Eb', keytype: 'major' },
    ],
  }
  await page.evaluate(([list, bytes]) => window.prepare(list, bytes), [playlist, midi])
  await page.waitForFunction(() => window.log.length)
  assert.deepEqual(await page.evaluate(() => window.log), ['2 songs · 1 new followers'])
  const data = await page.evaluate(() => window.check())
  assert.equal(data.duration, 3)
  assert.equal(data.taps, 3)
  assert.equal(data.twice, 1.5)
  for (const [value, target] of [
    [data.early, 0.025],
    [data.late, 0.05],
    [data.fast, 0.05],
    [data.follower, 0.05],
  ])
    assert.ok(Math.abs(value - target) < 0.001, JSON.stringify(data))
  for (const [early, late] of [data.synth, data.backing])
    assert.ok(early < 0.001 && late > 0.01, JSON.stringify(data))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Forward one beat').click()
  assert.equal(await page.evaluate(() => window.patch.nodes[0].params.cue), 1)
  await button('Back one beat').click()
  await button('Run').click()
  await page.waitForFunction(
    () => document.querySelector('output')?.textContent === '60' && window.pos() > 4.1,
  )
  await button('Next').click()
  await page.waitForFunction(() => window.patch.nodes[0].params.scene === 2 && window.pos() < 3)
  assert.deepEqual(await page.evaluate(() => window.patch.harmony), { root: 3, mode: 'Major' })
  assert.equal(await page.evaluate(() => window.patch.nodes.at(-1).pads[1]), undefined)
  await button('Stop').click()
  await page.getByLabel('Song selection').selectOption('1')
  await page.waitForFunction(() => window.patch.nodes[0].params.scene === 1)
  assert.deepEqual(await page.evaluate(() => window.patch.harmony), { root: 2, mode: 'Minor' })
  assert.deepEqual(errors, [])
  console.log(
    'Stem playlist, live tempo/seek/reset, MIDI-note and arrangement onsets, WAV and taps passed',
    data,
  )
} finally {
  await browser.close()
}

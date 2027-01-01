// Pass local project paths ending in .wirelude.json, each with a matching
// .wav from the same timeline. Only aggregate counts are written to disk.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const code = `
import {describeReference} from './src/reference-style.ts'
import {conflicts} from './src/reference-selection.ts'
import {hasEvidence} from './src/reference-distance.ts'
import {sourceNotes} from './src/production.ts'
window.selfCheck=async (project,wav)=>{
 const audio=await new OfflineAudioContext(2,1,24000).decodeAudioData(Uint8Array.from(atob(wav),x=>x.charCodeAt(0)).buffer)
 const {guard}=describeReference(audio)
 if(!guard||!hasEvidence(guard)) throw Error('No comparable melody in this recording')
 const song=project.production.timeline, lane=song.lanes.find(l=>l.musicalRole==='melody')
 if(!lane)throw Error('No melody lane')
 const z=lane.clips.flatMap(c=>sourceNotes(project,lane,c).map(n=>({...n,step:n.step+c.at}))).sort((a,b)=>a.step-b.step)
 if(z.length<8)throw Error('Need at least eight onsets in the melody')
 const make=(notes,speed=1,role='melody',name='Lead')=>({bpm:project.bpm*speed,edits:[{op:'production',value:{timeline:{...song,changes:song.changes?.map(c=>({...c,bpm:c.bpm*speed})),lanes:[{from:role==='bass'?'bass':name==='Harmony'?'pad':'lead',name,musicalRole:role,clips:[{at:0,localNotes:true,notes}]}]}}}]})
 const test=(notes,speed=1,role,name)=>+conflicts(make(notes,speed,role,name),[guard])
 const map={n:0};let rnd=5343
 const random=()=> (rnd=(Math.imul(rnd,1664525)+1013904223)>>>0)/2**32
 for(let i=0;i+8<=z.length;i++){
 const win=z.slice(i,i+8)
 const check=(key,...args)=>{map[key]=(map[key]??0)+test(...args)}
 map.n++
 check('base',win)
 check('control',win.map((n,j)=>({...n,pitch:62+((j*7+Math.floor(n.step*4)+i*5)%17)})))
 check('shuffled',win.map((n,j)=>({...n,pitch:win[[5,3,1,6,7,2,4,0][j]].pitch})))
 check('random',win.map((n,j)=>({...n,pitch:60+(i*13+j*45+j*i*7)%19})))
 check('faster',win,1.2); check('slower',win,0.8)
 for(const r of [1.2,0.8]){
 const scaled=win.map(n=>({...n,step:(n.step-win[0].step)/r,length:n.length/r}))
 check(r>1?'fastNotes':'slowNotes',scaled)
 check(r>1?'fastNotesCtrl':'slowNotesCtrl',scaled.map(n=>({...n,pitch:58+Math.floor(random()*21)})))
 }
 for(const k of [0,1,2,3,4,5,6,7]) check('omit'+k,win.toSpliced(k,1))
 check('unalteredPulse',win,1,'accompaniment','Pulse')
 check('unalteredPad',win,1,'accompaniment','Harmony')
 check('unalteredBass',win,1,'bass','Bass')
 for(const len of [5,6,7]){
 const f=win.slice(0,len)
 check('short'+len,f)
 const before=[{...f[0],step:0,pitch:67,length:1}]
 const after=[0,1,2].map(j=>({...f[0],step:f.at(-1).step-f[0].step+5+2*j,pitch:[64,72,69][j],length:1}))
 const embedded=[...before,...f.map(n=>({...n,step:n.step-f[0].step+3})),...after]
 check('inside'+len,embedded)
 check('insideCtrl'+len,embedded.map(n=>({...n,pitch:58+Math.floor(random()*21)})))
 }
 }
 return map
}`
const paths = process.argv.slice(2)
assert(
  paths.length && paths.every((path) => path.endsWith('.wirelude.json')),
  'Supply one or more matching .wirelude.json / .wav pairs by project path',
)
const b = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const q = await b.newPage({ offline: true })
  await q.goto(pathToFileURL('dist/Wirelude.html').href + '#reference')
  const bundle = await build({
    stdin: { contents: code, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
  })
  await q.addScriptTag({ content: bundle.outputFiles[0].text })
  const rows = []
  for (const path of paths) {
    const json = JSON.parse(readFileSync(path, 'utf8'))
    const data = readFileSync(path.slice(0, -'.wirelude.json'.length) + '.wav').toString('base64')
    rows.push(await q.evaluate(([p, w]) => window.selfCheck(p, w), [json, data]))
  }
  const all = {}
  for (const row of rows) for (const [k, v] of Object.entries(row)) all[k] = (all[k] || 0) + v
  console.log(all)
  mkdirSync('artifacts', { recursive: true })
  writeFileSync('artifacts/reference-windows.json', JSON.stringify({ all, rows }, null, 2))
  for (const key of [
    'base',
    'faster',
    'slower',
    'fastNotes',
    'slowNotes',
    'unalteredPulse',
    'unalteredPad',
    'unalteredBass',
  ])
    assert(all[key] / all.n >= 0.95, key)
  for (const key of ['short5', 'inside5']) assert(all[key] / all.n >= 0.75, key)
  for (const key of ['control', 'shuffled', 'random', 'fastNotesCtrl', 'slowNotesCtrl', 'insideCtrl5'])
    assert(all[key] / all.n <= 0.03, key)
} finally {
  await b.close()
}

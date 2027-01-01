// A separate, reproducible acceptance run. Use the exported player offline.
// Independent sources never leave the browser or become recipe fields.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const program = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {cases,exercise} from './tests/reference-exercises.js'
import {blendReferences,describeReference} from './src/reference-style.ts'
import {selectTakes,screen,writing} from './src/reference-selection.ts'
import {peakGrid,overlapping} from './src/reference-distance.ts'
import {compareStyles} from './src/reference-review.ts'
import {applyEdits} from './src/core.ts'
import {demoProject} from './src/demo.ts'
import {renderSong} from './src/song-render.ts'
const sources=cases.map((c,i)=>({...describeReference(exercise(c)),weight:1,id:String(i),name:c.id}))
window.measure=async (i,seed)=>{
  const {profile,guard,name}=sources[i]
  const guards=guard?[guard]:[]
  const take=selectTakes(profile,8,seed,guards)[0]
  const audio=await renderSong(applyEdits(demoProject(),take.edits),{rate:24000})
  const heard=describeReference(audio).profile
  const check=screen(take,guards)
  return {name,seed,chosen:take.seed,heard:heard.bpm,meter:heard.rhythm.meter,certainty:heard.rhythm.certainty, ...compareStyles(profile,heard),collisions:check.hits.size,independence:check.independence,musicality:writing(take,profile).musicality,
    peak:Math.max(...[0,1].map(c=>audio.getChannelData(c).reduce((p,x)=>Math.max(p,Math.abs(x)),0)))}
}
window.mix=(count,bars,seed)=>{
  const batch=[4,0,3,2,1,5].slice(0,count).map(i=>sources[i])
  const start=performance.now()
  const guards=batch.flatMap(s=>s.guard?[s.guard]:[])
  const takes=selectTakes(blendReferences(batch),bars,seed,guards,true)
  return {count,bars,seed,returned:takes.length,clean:takes.filter(t=>!screen(t,guards).hits.size).length,ms:Math.round(performance.now()-start)}
}
window.checkPitches=()=>{
  // Generated frequency exercises use disjoint random streams for positives
  // and negatives. The same held accompaniment appears in both controls.
  let state=67213
  const random=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/2**32)
  const phrase=()=>Array.from({length:8},()=>60+Math.floor(random()*18))
  let faster=0,slower=0,omit=0,unrelated=0,chord=0
  const n=360
  for(let j=0;j<n;j++){
    const pitches=phrase(),other=phrase()
    const frames=pitches.flatMap(pitch=>Array.from({length:10},(_,k)=>({chunk:0,
      peaks:[pitch,54,50],strengths:[k<7?1:0.3,0.5,0.4]})))
    const grid=peakGrid(frames,0.025,j%2?60:120)
    const notes=(line,speed=1)=>line.map((pitch,i)=>({pitch:pitch+3,at:i*2,seconds:i*0.25/speed}))
    faster+=+overlapping(grid,notes(pitches,1.2))
    slower+=+overlapping(grid,notes(pitches,0.8))
    omit+=+overlapping(grid,notes(pitches).toSpliced(3,1))
    unrelated+=+overlapping(grid,notes(other))
    chord+=+overlapping(grid,notes([60,64,67,64,60,64,67,64]))
  }
  return {n,faster,slower,omit,unrelated,chord}
}
`,
  },
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#reference')
  await page.addScriptTag({ content: program.outputFiles[0].text })
  const pitch = await page.evaluate(() => window.checkPitches())
  const render = [],
    multi = []
  for (const seed of [28201, 28202, 28203]) {
    for (const pair of [
      [0, 2],
      [3, 5],
    ])
      render.push(
        ...(await Promise.all(
          pair.map((i) => page.evaluate(([i, seed]) => window.measure(i, seed), [i, seed])),
        )),
      )
    for (const count of [1, 3, 6])
      for (const bars of [8, 16, 32])
        multi.push(await page.evaluate((args) => window.mix(...args), [count, bars, seed]))
  }
  const mean = (rows) => rows.reduce((a, b) => a + b.score, 0) / rows.length
  const groups = Object.fromEntries(
    [...new Set(render.map((r) => r.name))].map((k) => [k, mean(render.filter((r) => r.name === k))]),
  )
  const summary = {
    groups,
    mean: mean(render),
    passed: multi.reduce((n, r) => n + r.clean, 0),
    requested: multi.length * 3,
    pitch,
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/reference-acceptance.json', JSON.stringify({ summary, render, multi }, null, 2))
  console.log(summary)
  assert(render.every((r) => !r.collisions && r.peak > 0.001 && r.peak < 0.985))
  assert(summary.passed / summary.requested >= 0.99)
  assert(Math.min(pitch.faster, pitch.slower) / pitch.n >= 0.95)
  assert(pitch.omit / pitch.n >= 0.9)
  assert(Math.max(pitch.unrelated, pitch.chord) / pitch.n <= 0.03)
  assert(summary.mean >= 85, 'Four-style average below target')
} finally {
  await browser.close()
}

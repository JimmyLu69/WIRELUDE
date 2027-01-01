// A separate, reproducible acceptance run. Use the exported player offline.
// Independent sources never leave the browser or become recipe fields.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const paths = (key) =>
  process.argv
    .slice(2)
    .filter((s) => s.startsWith('--' + key + '='))
    .map((s) => s.slice(key.length + 3))
const [baseline] = paths('baseline')
const pair = ['guzheng', 'brass'].flatMap((name) => paths(name).map((path) => ({ name, path })))
assert(
  !pair.length || (pair.length === 2 && pair[0].name !== pair[1].name),
  'Supply both --guzheng and --brass exactly once',
)
const inputs = [...pair, ...paths('holdout').map((path, i) => ({ name: 'holdout-' + (i + 1), path }))]
// Keep exact copies out of both sides of the evaluation. Remasters and
// excerpts still need to be grouped by their underlying work by the evaluator.
const digests = new Set()
for (const input of inputs) {
  const hash = createHash('sha256')
    .update(await readFile(input.path))
    .digest('hex')
  assert(!digests.has(hash), 'Repeated audio in calibration or holdout set')
  digests.add(hash)
}
const program = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {cases,exercise} from './tests/reference-exercises.js'
import {blendReferences,describeReference,comparisonBpm} from './src/reference-style.ts'
import {selectTakes,screen,writing} from './src/reference-selection.ts'
import {peakGrid,overlapping,hasEvidence} from './src/reference-distance.ts'
import {compareStyles} from './src/reference-review.ts'
import {applyEdits} from './src/core.ts'
import {demoProject} from './src/demo.ts'
import {renderSong} from './src/song-render.ts'
${
  baseline
    ? `import {describeReference as previous} from ${JSON.stringify(resolve(baseline, 'src/reference-style.ts').replaceAll('\\', '/'))}
import {compareStyles as frozen} from ${JSON.stringify(resolve(baseline, 'src/reference-review.ts').replaceAll('\\', '/'))}`
    : 'const previous=null, frozen=null'
}
const source=(audio,name,i)=>({...describeReference(audio),prior:previous?.(audio).profile,weight:1,id:String(i),name})
const sources=cases.map((c,i)=>source(exercise(c),c.id,i))
window.addExample=async([name,b64])=>{
 const data=Uint8Array.from(atob(b64),v=>v.charCodeAt(0))
 const audio=await new OfflineAudioContext(2,1,24000).decodeAudioData(data.buffer)
 sources.push(source(audio,name,sources.length))
}
window.measure=async (i,seed)=>{
  const {profile,guard,name}=sources[i]
  const guards=guard&&hasEvidence(guard)?[guard]:[]
  const take=selectTakes(profile,8,seed,guards,true).find(t=>t.direction==='balanced')
  if(!take) return {name,seed,unavailable:true}
  const audio=await renderSong(applyEdits(demoProject(),take.edits),{rate:24000})
  const heard=describeReference(audio).profile
  const check=screen(take,guards)
  return {name,seed,chosen:take.seed,voice:take.instruments[2],comparable:!!guards.length,frozen:frozen?.(sources[i].prior,previous(audio).profile).score,heard:heard.bpm,meter:heard.rhythm.meter,certainty:heard.rhythm.certainty, ...compareStyles(profile,heard),collisions:check.hits.size,independence:check.independence,musicality:writing(take,profile).musicality,
    peak:Math.max(...[0,1].map(c=>audio.getChannelData(c).reduce((p,x)=>Math.max(p,Math.abs(x)),0)))}
}
window.mix=(count,bars,seed)=>{
  const batch=[4,0,3,2,1,5].slice(0,count).map(i=>sources[i])
  const start=performance.now()
  const guards=batch.flatMap(s=>s.guard&&hasEvidence(s.guard)?[s.guard]:[])
  const takes=selectTakes(blendReferences(batch),bars,seed,guards,true)
  return {count,bars,seed,returned:takes.length,clean:takes.filter(t=>!screen(t,guards).hits.size).length,ms:Math.round(performance.now()-start)}
}
window.checkPitches=()=>{
  // Generated frequency exercises use disjoint random streams for positives
  // and negatives. The same held accompaniment appears in both controls.
  let state=67213
  const random=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/2**32)
  const phrase=()=>Array.from({length:8},()=>60+Math.floor(random()*18))
  let faster=0,slower=0,omit=0,unrelated=0,chord=0,compress=0,stretch=0,solo=0,inside=0,control5=0
  const n=360
  for(let j=0;j<n;j++){
    const pitches=phrase(),other=phrase()
    const frames=pitches.flatMap(pitch=>Array.from({length:10},(_,k)=>({chunk:0,
      peaks:[pitch,54,50],strengths:[k<7?1:0.3,0.5,0.4]})))
    const grid=peakGrid(frames,0.025,j%2?60:120)
    const notes=(line,speed=1)=>line.map((pitch,i)=>({pitch:pitch+3,at:i*2,seconds:i*0.25/speed}))
    faster+=+overlapping(grid,notes(pitches,1.2))
    slower+=+overlapping(grid,notes(pitches,0.8))
    const rescale=ratio=>notes(pitches,ratio).map(x=>({...x,at:x.at/ratio}))
    compress+=+overlapping(grid,rescale(1.2))
    stretch+=+overlapping(grid,rescale(0.8))
    solo+=+overlapping(grid,notes(pitches.slice(0,5)))
    inside+=+overlapping(grid,notes(pitches.slice(0,5)),true)
    control5+=+overlapping(grid,notes(other.slice(0,5)),true)
    omit+=+overlapping(grid,notes(pitches).toSpliced(3,1))
    unrelated+=+overlapping(grid,notes(other))
    chord+=+overlapping(grid,notes([60,64,67,64,60,64,67,64]))
  }
  const meters=[]
  for(const [meter,tempo] of [['4/4',120],['6/8',120],['4/4',60],['4/4',null]]){
    const row={meter,tempo,n:200,slower:0,faster:0,control:0}
    const interval=meter==='6/8'?1/6:0.25,dt=interval/10
    for(let i=0;i<row.n;i++){
      const line=[]
      while(line.length<8){
        const p=57+Math.floor(random()*18)
        if(p!==line.at(-1))line.push(p)
      }
      const frames=line.flatMap(p=>Array.from({length:10},()=>({chunk:0,peaks:[p,48,54]})))
      const grid=peakGrid(frames,dt,comparisonBpm(tempo,meter))
      for(const [key,speed] of [['slower',.8],['faster',1.2],['control',1]]){
        const notes=(key==='control'?phrase():line).map((pitch,j)=>({pitch:pitch+4,at:j*2,seconds:j*interval/speed}))
        row[key]+=+overlapping(grid,notes)
      }
    }
    meters.push(row)
  }
  return {n,faster,slower,omit,unrelated,chord,compress,stretch,solo,inside,control5,meters}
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
  async function analyzer() {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL('dist/Wirelude.html').href + '#reference')
    await page.addScriptTag({ content: program.outputFiles[0].text })
    for (const { name, path } of inputs)
      await page.evaluate(
        (args) => window.addExample(args),
        [name, (await readFile(path)).toString('base64')],
      )
    return page
  }
  const first = await analyzer()
  const pitch = await first.evaluate(() => window.checkPitches())
  const render = [],
    multi = []
  // Isolated engines per seed, bounded to three even on large machines.
  // Playback is muted and every source stays on the local device.
  const run = async (seed, page) => {
    const render = [],
      multi = []
    for (const pair of [
      [0, 2],
      [3, 5],
      ...inputs
        .map((_, i) => [6 + i])
        .filter((_, i) => i % 2 === 0)
        .map(([i]) => (i + 1 < 6 + inputs.length ? [i, i + 1] : [i])),
    ])
      render.push(
        ...(await Promise.all(
          pair.map((i) => page.evaluate(([i, seed]) => window.measure(i, seed), [i, seed])),
        )),
      )
    console.log('Rendered seed', seed)
    for (const count of [1, 3, 6])
      for (const bars of [8, 16, 32])
        multi.push(await page.evaluate((args) => window.mix(...args), [count, bars, seed]))
    return { render, multi }
  }
  const results = await Promise.all(
    [28201, 28202, 28203].map(async (seed, i) => run(seed, i ? await analyzer() : first)),
  )
  for (const result of results) {
    render.push(...result.render)
    multi.push(...result.multi)
  }
  const core = render.filter((r) => ['jazz', 'rock', 'symphonic', 'game'].includes(r.name))
  const judged = render.filter((r) => !r.name.startsWith('holdout-'))
  const held = render.filter((r) => r.name.startsWith('holdout-'))
  const mean = (rows, key = 'score') => rows.reduce((a, b) => a + b[key], 0) / rows.length
  const groups = Object.fromEntries(
    [...new Set(render.map((r) => r.name))].map((k) => [k, mean(render.filter((r) => r.name === k))]),
  )
  const summary = {
    groups,
    mean: mean(judged),
    frozen: baseline
      ? Object.fromEntries(
          Object.keys(groups).map((name) => [
            name,
            mean(
              render.filter((r) => r.name === name),
              'frozen',
            ),
          ]),
        )
      : undefined,
    frozenMean: baseline ? mean(judged, 'frozen') : undefined,
    holdouts: held.length,
    holdoutTracks: new Set(held.map((r) => r.name)).size,
    holdoutMean: held.length ? mean(held) : null,
    evidence: Object.fromEntries(
      Object.keys(groups).map((name) => {
        const rows = render.filter((r) => r.name === name)
        const certain = rows.filter((r) => Number.isFinite(r.independence))
        return [
          name,
          {
            renders: rows.length,
            comparable: certain.length,
            meanStyle: mean(rows),
            meanCoverage: mean(rows, 'coverage'),
            meanMusicality: mean(rows, 'musicality'),
            meanIndependence: certain.length ? mean(certain, 'independence') : null,
          },
        ]
      }),
    ),
    passed: multi.reduce((n, r) => n + r.clean, 0),
    requested: multi.length * 3,
    pitch,
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/reference-acceptance.json', JSON.stringify({ summary, render, multi }, null, 2))
  console.dir(summary, { depth: 4 })
  assert(render.every((r) => !r.collisions && r.peak > 0.001 && r.peak < 0.985))
  assert(summary.passed / summary.requested >= 0.99)
  assert(Math.min(pitch.faster, pitch.slower) / pitch.n >= 0.95)
  assert(pitch.omit / pitch.n >= 0.9)
  assert(Math.max(pitch.unrelated, pitch.chord) / pitch.n <= 0.03)
  assert(Math.min(pitch.stretch, pitch.compress) / pitch.n >= 0.95)
  assert(Math.min(pitch.solo, pitch.inside) / pitch.n >= 0.75 && pitch.control5 / pitch.n <= 0.03)
  for (const row of pitch.meters)
    assert(Math.min(row.slower, row.faster) / row.n >= 0.95 && row.control / row.n <= 0.03)
  assert(core.length === 12 && mean(core) >= 85, 'Four-style average below target')
  assert(summary.mean >= 85)
  if (baseline) assert(summary.frozenMean >= 85)
  if (pair.length)
    for (const scores of [groups, summary.frozen].filter(Boolean)) {
      assert(scores.guzheng >= 83 && scores.brass >= 86)
    }
} finally {
  await browser.close()
}

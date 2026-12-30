import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
const fixture = `
import {createRoot} from 'react-dom/client'
import {StrumControl} from './src/StrumControl.tsx'
import {makeNode, noteStream} from './src/patch.ts'
import {modUnit} from './src/voices-cv.ts'
const grid={...makeNode('noteGrid','input',0,0),pattern:[61,65,70].map(pitch=>({step:0,length:8,velocity:.7,pitch,wheel:.8}))}
const hand=makeNode('noteStrummer','hand',0,0,{mode:1})
const patch={nodes:[grid,hand,makeNode('oscillator','out',0,0)],cables:[{from:'input',to:'hand',port:'events'},{from:'hand',to:'out',port:'events'}]}
const project={bpm:120,patch,tracks:[]}
window.cursor=2
window.picked=[]
const engine={getStep:()=>window.cursor,trigger:(id,note)=>window.picked.push(...(noteStream(project,0,{id,note}).get('out')||[]))}
createRoot(document.getElementById('root')).render(<StrumControl node={hand} patch={patch} project={project} engine={engine} playing notify={console.warn}/>)
window.sweep=async(times,elapsed=0)=>{
 const ctx=new OfflineAudioContext(1,48000,48000)
 const ramp=modUnit(ctx,makeNode('ramper','unit',0,0,{duration:.4,start:0,end:1}),120,0,elapsed)
 ramp.output.connect(ctx.destination)
 times.forEach(t=>ramp.trigger(t,.12,60,.9))
 const signal=(await ctx.startRendering()).getChannelData(0)
 ramp.dispose()
 return [.05,.15,.25,.35,.45,.55,.85].map(t=>signal[Math.round(t*48000)])
}`
const result = await build({
  stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' },
  platform: 'browser',
  jsx: 'automatic',
  bundle: true,
  write: false,
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.setContent('<div id="root" style="width:280px"></div>')
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const strum = page.getByLabel('Strum held chord')
  await page.getByText('3 held').waitFor({ timeout: 2500 })
  const { x, y, width } = await strum.boundingBox()
  await page.mouse.move(x + 5, y + 20)
  await page.mouse.down()
  await page.mouse.move(x + width - 4, y + 20)
  await page.mouse.move(x + 5, y + 20)
  await page.mouse.up()
  const notes = await page.evaluate(() => window.picked)
  assert.deepEqual(
    notes.map((n) => n.pitch),
    [61, 65, 70, 65, 61],
  )
  assert.ok(notes.every((n) => n.length === 2 && n.step === 0 && n.wheel === 0.8))
  await strum.press('ArrowRight')
  assert.equal(await page.evaluate(() => window.picked.at(-1).pitch), 65)
  await page.evaluate(() => {
    window.cursor = 9
  })
  await page.getByText('No held notes').waitFor({ timeout: 1200 })
  await strum.click()
  assert.equal(await page.evaluate(() => window.picked.length), 6)
  const check = (data, expect) =>
    assert.ok(
      data.every((value, i) => Math.abs(value - expect[i]) < 0.003),
      JSON.stringify({ data, expect }),
    )
  check(await page.evaluate(() => window.sweep([], 0.2)), [0.625, 0.875, 1, 1, 1, 1, 1])
  for (const order of [
    [0.2, 0.4],
    [0.4, 0.2],
    [0.2, 0.2, 0.4, 0.4],
  ]) {
    check(await page.evaluate((t) => window.sweep(t), order), [0.125, 0.375, 0.125, 0.375, 0.125, 0.375, 1])
  }
  assert.deepEqual(errors, [])
  console.log(
    'Passed bidirectional drag, keyboard playing, release and retriggered ramps including out-of-order live triggers.',
  )
} finally {
  await browser.close()
}

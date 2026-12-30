// Fast in-memory rack. Use the same track edit and Web Audio paths as the studio.
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const bundle = await build({
  bundle: true,
  write: false,
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
  import {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {Rack} from './src/Rack.tsx'
  import {applyEdits} from './src/core.ts'
  import {demoProject} from './src/demo.ts'
  import {instrument, channel} from './src/audio.ts'
  const demo=demoProject()
  const history=[]
  function Test(){
    const [index,pick]=useState(1),[project,set]=useState(demo),[preview,show]=useState(false)
    const track=project.tracks[index]
    const patch=(track,setValues,commit=true)=>{
      if(!commit)throw Error('preset should only commit once')
      history.push(project)
      set(applyEdits(project,[{op:'track',track,set:setValues}]))
    }
    Object.assign(window,{track,pick,historyCount:history.length,show,undo:()=>set(history.pop()),
      lock:locked=>set(applyEdits(project,[{op:'lock',track:track.id,locked}],{allowLocks:true})),
      adjust:()=>patch(track.id,{cutoff:7851})})
    return <Rack page="Devices" project={project} track={track} patch={patch} preview={preview}/>
  }
  createRoot(document.body.appendChild(document.createElement('div'))).render(<Test/>)
  window.compareSounds=async tracks=>{
    const rate=24000,reports=[]
    const sounds=[]
    for(const t of tracks){
      const note={pitch:t.id==='bass'?36:60,velocity:.85,step:0,length:6}
      const track={...t,notes:[note]}
      const source=await instrument(track,120,rate)
      const ctx=new OfflineAudioContext(2,rate*2,rate)
      channel(ctx,ctx.destination,source,0,0).set(track,false)
      const pcm=(await ctx.startRendering()).getChannelData(0)
      const power=a=>a.reduce((s,v)=>s+v*v,0)
      const rms=Math.sqrt(power(pcm)/pcm.length)
      const peak=pcm.reduce((m,v)=>Math.max(m,Math.abs(v)),0)
      const maxCorrelation=sounds.reduce((top,prev)=>{
        const product=prev.reduce((s,v,i)=>s+v*pcm[i],0)
        return Math.max(top,Math.abs(product)/Math.sqrt(power(prev)*power(pcm)))
      },0)
      const attack=power(pcm.subarray(0,rate*.06))/power(pcm)
      const brightness=power(pcm.map((v,i)=>v-(pcm[i-1]??0)))/power(pcm)
      sounds.push(pcm)
      reports.push({rms,peak,maxCorrelation,attack,brightness})
    }
    return reports
  }
  `,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ offline: true, locale: 'en', viewport: { width: 370, height: 810 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  for (const name of ['theme', 'styles', 'panels', 'languages'])
    await page.addStyleTag({ content: readFileSync('src/' + name + '.css', 'utf8') })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const preset = page.getByRole('combobox', { name: 'Instrument preset' })
  await preset.waitFor()
  const pick = async (index) => {
    const name = ['drums', 'bass', 'lead', 'pad'][index]
    await page.evaluate((i) => window.pick(i), index)
    await page.waitForFunction((id) => window.track.id === id, name)
  }
  const read = async () => page.evaluate(() => window.track)
  const commits = async () => page.evaluate(() => window.historyCount)
  for (let i = 1; i <= 3; i++) {
    await pick(i)
    const first = await read()
    assert.equal(await preset.inputValue(), '0')
    // Exercise oscillator presets here. Acoustic banks are exercised with their actual assets in acoustic.browser.mjs.
    const names = await preset
      .locator('option')
      .evaluateAll((options) => options.filter((o) => Number(o.value) < 6).map((o) => o.textContent))
    assert.ok(names.length >= 6)
    const before = await commits(),
      tracks = [first]
    for (let j = 1; j < names.length; j++) {
      await preset.selectOption(String(j))
      assert.equal(await commits(), before + j)
      const current = await read()
      for (const key of ['id', 'name', 'notes', 'volume', 'pan', 'muted', 'solo', 'locked', 'delay'])
        assert.deepEqual(current[key], first[key])
      tracks.push(current)
      assert.ok(
        await page.locator('.module0 .detail').evaluate((d) => {
          const box = d.getBoundingClientRect()
          const labels = [...d.querySelectorAll('label')].map((l) => l.getBoundingClientRect())
          return (
            labels.every((b) => b.width > 35 && b.left >= box.left - 1 && b.right <= box.right + 1) &&
            labels[0].right <= labels[1].left
          )
        }),
        names[j] + ' mobile layout',
      )
    }
    const metrics = await page.evaluate((v) => window.compareSounds(v), tracks)
    const minBrightness = Math.min(...metrics.map((v) => v.brightness))
    const maxBrightness = Math.max(...metrics.map((v) => v.brightness))
    const maxCorrelation = Math.max(...metrics.map((v) => v.maxCorrelation))
    const peaks = metrics.map((v) => v.peak)
    console.log(first.id, {
      names,
      brightnessRatio: maxBrightness / minBrightness,
      maxCorrelation,
      peak: Math.max(...peaks),
    })
    assert.ok(metrics.every((d) => d.rms > 0.002 && d.peak < 1 && d.maxCorrelation < 0.997))
    assert.ok(maxBrightness / minBrightness > 2)
    await page.evaluate(() => window.undo())
    await page.waitForFunction((j) => window.historyCount === j, before + names.length - 2)
    assert.deepEqual(await read(), tracks.at(-2))
    await page.evaluate(() => window.adjust())
    await page.waitForFunction(() => window.track.cutoff === 7851)
    assert.equal(await preset.inputValue(), '-1')
    await page.evaluate(() => window.lock(true))
    await page.waitForFunction(() => window.track.locked)
    assert.ok(await preset.isDisabled())
    await page.evaluate(() => window.lock(false))
    await page.evaluate(() => window.show(true))
    await page.waitForFunction(() => document.querySelector('.module0 select').disabled)
    assert.ok(await preset.isDisabled())
    await page.evaluate(() => window.show(false))
  }
  await pick(0)
  const kit = page.getByRole('combobox', { name: 'Drum kit' })
  assert.equal(await kit.inputValue(), '1')
  const before = await commits(),
    start = await read()
  await kit.selectOption('3')
  assert.deepEqual(await read(), { ...start, drumKit: 3 })
  assert.equal(await commits(), before + 1)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

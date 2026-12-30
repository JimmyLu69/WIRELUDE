// Offline Web Audio and an isolated browser sample library. Signals are constant test levels.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'vite'

const entry = 'virtual:sample-pad-browser'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'pad-browser',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id !== '\0' + entry) return
        return `
      import {createElement} from 'react'
      import {createRoot} from 'react-dom/client'
      import {SamplePads} from '/src/SamplePads.tsx'
      import {encodeWav} from '/src/audio.ts'
      import {makeNode} from '/src/patch.ts'
      import {createVoice} from '/src/voices.ts'
      import {storeSample,decodeSample,bundleSamples,sampleIds} from '/src/samples.ts'
      const root=createRoot(document.getElementById('app'))
      const rate=48000
      const wav = values=>{
        const buf=new AudioBuffer({numberOfChannels:1,length:4800,sampleRate:rate})
        const ch=buf.getChannelData(0)
        values.forEach((v,i)=>ch.fill(v,i*ch.length/values.length,(i+1)*ch.length/values.length))
        return encodeWav(buf)
      }
      const show=()=>{
        const set=patch=>{window.kit={...window.kit,...patch};window.edits++;show()}
        const play=(pitch,velocity)=>{window.audition={pitch,velocity}}
        root.render(createElement(SamplePads,{node:window.kit,set,play}))
      }
      window.setup=async()=>{
        window.edits=0
        const base=await storeSample('Base.wav',wav([.12,.24,.36,.48]))
        window.sample=await storeSample('Take.wav',wav([.6,-.6]))
        window.kit={...makeNode('samplerGrid','grid',0,0,{rows:2,cols:2,level:1,selection:1,attack:.001,release:.01}),sample:base}
        show()
      }
      window.upload=()=>{
        const dt=new DataTransfer()
        dt.items.add(new File([wav([.7])],'Soft.wav',{type:'audio/wav'}))
        dt.items.add(new File([wav([-.7])],'Hard.wav',{type:'audio/wav'}))
        const input=document.querySelector('input[type=file]')
        input.files=dt.files
        input.dispatchEvent(new Event('change',{bubbles:true}))
      }
      window.embedded=async()=> (await bundleSamples({patch:{nodes:[window.kit]}})).map(s=>s.name).sort()
      window.signal=async(pitch,velocity,changes={})=>{
        const ctx=new OfflineAudioContext(2,6000,rate)
        const node={...window.kit,...changes}
        const refs=new Map()
        for(const id of sampleIds(node))refs.set(id,await decodeSample(ctx,id))
        const unit=createVoice(ctx,node,refs.get(node.sample),120,0,0,4,refs)
        unit.output.connect(ctx.destination)
        unit.trigger(0,.12,pitch,velocity)
        const result=await ctx.startRendering()
        unit.dispose()
        const data=result.getChannelData(0)
        return [data[480],data[3400]]
      }
      window.drum=()=>{
        window.kit={...makeNode('drumPlayer','drum',0,0,{level:1,selection:2}),pads:{0:window.sample,3:window.sample}}
        show()
      }
      `
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'PadsTest', formats: ['iife'] } },
})
const script = [bundles].flat()[0].output.find((c) => c.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6500)
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }),
  )
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: script })
  await page.evaluate(() => window.setup())
  const pad = (i) => page.getByRole('button', { name: new RegExp('^Pad ' + i + ' ·') })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const choose = () => page.getByLabel('Pad sample', { exact: true }).selectOption({ label: 'Take.wav' })
  await pad(2).click()
  await choose()
  await click('Play pad')
  const check = await page.evaluate(async () => ({
    audition: window.audition,
    assigned: await window.signal(37, 0.4),
    fallback: await window.signal(37, 0.9),
    reversed: await window.signal(37, 0.4, { params: { ...window.kit.params, reverse: 1 } }),
    noBase: await window.signal(37, 0.4, { sample: undefined }),
    empty: await window.signal(37, 0.9, { sample: undefined }),
  }))
  assert.equal(check.audition.pitch, 37)
  assert.ok(check.audition.velocity > 0 && check.audition.velocity < 0.5)
  assert.ok(check.assigned[0] > 0.2 && check.assigned[1] < -0.2)
  assert.ok(check.fallback[0] > 0.4 && Math.abs(check.fallback[1]) < 0.0001)
  assert.ok(check.reversed[0] < -0.2 && check.reversed[1] > 0.2)
  assert.deepEqual(check.noBase, check.assigned)
  assert.deepEqual(check.empty, [0, 0])
  await pad(1).click()
  await page.evaluate(() => window.upload())
  await page.waitForFunction(() => window.edits === 2)
  assert.equal(await page.evaluate(() => window.kit.pads[1] === window.sample), true)
  assert.deepEqual(await page.evaluate(() => window.embedded()), [
    'Base.wav',
    'Hard.wav',
    'Soft.wav',
    'Take.wav',
  ])
  await pad(3).click()
  await choose()
  assert.equal(await page.evaluate(() => window.kit.pads[1] === window.kit.pads[2]), true)
  await click('Clear pad')
  assert.equal(await page.evaluate(() => window.kit.pads[2]), undefined)
  const drum = await page.evaluate(async () => {
    window.drum()
    return [await window.signal(60, 0.2), await window.signal(60, 0.4), await window.signal(60, 1)]
  })
  assert.ok(drum[0][0] > 0.08 && drum[2][0] > 0.4)
  assert.deepEqual(drum[1], [0, 0])
  assert.deepEqual(errors, [])
  console.log(
    'Passed multi-file pad import, reuse, embedded IDs, layered key playback, reverse and slice fallback.',
  )
} finally {
  await browser.close()
}

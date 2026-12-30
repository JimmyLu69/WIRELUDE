import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
const bundle = await build({
  stdin: {
    contents: `
 import {createRoot} from 'react-dom/client'
 import {SampleLibrary} from './src/SampleLibrary.tsx'
 import {listSamples,decodeSample} from './src/samples.ts'
 import {encodeWav} from './src/audio.ts'
 const ctx=new OfflineAudioContext(1,48000,48000)
 const buf=ctx.createBuffer(1,4800,48000)
 buf.getChannelData(0).fill(.2)
 window.testData=async()=>Array.from(new Uint8Array(await encodeWav(buf).arrayBuffer()))
 window.local=listSamples
 window.verify=async()=> {
   const entries=await listSamples()
   const item=entries.find(v=>v.id===window.current)
   const audio=await decodeSample(ctx,item.id)
   return [item.name,audio.length,Math.round(audio.getChannelData(0)[111]*100)]
 }
 createRoot(document.getElementById('app')).render(<SampleLibrary use={id=>window.current=id}/>)
 `,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  jsx: 'automatic',
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--mute-audio'],
})
try {
  const p = await browser.newPage({ locale: 'en-US' })
  p.setDefaultTimeout(6000)
  let data
  const hits = [],
    issues = []
  p.on('pageerror', (e) => issues.push(e.message))
  await p.route('**/*', async (r) => {
    const url = new URL(r.request().url())
    if (url.origin === 'https://studio.invalid')
      return r.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
    const headers = { 'access-control-allow-origin': '*' }
    hits.push(url.pathname)
    if (url.pathname === '/kit.json')
      return r.fulfill({
        headers,
        json: {
          samples: [
            { name: 'Wood', url: 'wood.wav' },
            { name: 'Bell', url: 'bell.wav', tags: ['metal'] },
          ],
        },
      })
    if (url.pathname === '/bell.wav') return r.fulfill({ headers, contentType: 'audio/wav', body: data })
    return r.abort()
  })
  await p.goto('https://studio.invalid')
  await p.addScriptTag({ content: bundle.outputFiles[0].text })
  data = Buffer.from(await p.evaluate(() => window.testData()))
  await p.locator('summary').click()
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await p.getByLabel('Library URL').fill('https://library.invalid/kit.json')
  await click('Connect library')
  await p.getByLabel('Search samples').fill('metal')
  assert.equal(await p.locator('option').count(), 1)
  assert.deepEqual(hits, ['/kit.json'])
  await click('Preview sound')
  await p.locator('audio').waitFor()
  assert.equal(await p.evaluate(async () => (await window.local()).length), 0)
  await click('Use sample')
  await p.waitForFunction(() => !!window.current)
  assert.deepEqual(await p.evaluate(() => window.verify()), ['Bell', 4800, 20])
  assert.deepEqual(hits, ['/kit.json', '/bell.wav'])
  const id = await p.evaluate(() => window.current)
  await p.context().setOffline(true)
  await p.reload()
  await p.addScriptTag({ content: bundle.outputFiles[0].text })
  await p.evaluate((id) => (window.current = id), id)
  assert.deepEqual(await p.evaluate(() => window.verify()), ['Bell', 4800, 20])
  assert.deepEqual(issues, [])
  console.log(
    'Synthetic library · search, opt-in preview, single fetch, import, offline IndexedDB audio verified',
  )
} finally {
  await browser.close()
}

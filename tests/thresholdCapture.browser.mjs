// Real AudioWorklet and IndexedDB, stereo DC test pulse with no monitor or microphone.
import assert from 'node:assert/strict'
import { build } from 'vite'
import { chromium } from 'playwright'

const entry = 'virtual:threshold-browser'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'threshold-browser',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id !== '\0' + entry) return
        return `
        import { createElement } from 'react'
        import { createRoot } from 'react-dom/client'
        import { ThresholdCapture } from '/src/ThresholdCapture.tsx'
        import { performanceIO } from '/src/patchAudio.ts'
        import { listSamples } from '/src/samples.ts'
        const root=createRoot(document.getElementById('app'))
        window.start=async()=>{
          const ctx=new AudioContext({sampleRate:48000})
          await ctx.resume()
          const right=ctx.createConstantSource()
          const merge=ctx.createChannelMerger(2)
          right.connect(merge,0,1)
          right.offset.value=.01
          right.start()
          performanceIO.outputs.set('tap',merge)
          window.hit=(hold=false)=>{
            const at=ctx.currentTime+.22
            right.offset.setValueAtTime(.65,at)
            if(!hold)right.offset.setValueAtTime(.01,at+.08)
          }
          window.reset=async()=>{
            const at=ctx.currentTime
            right.offset.cancelScheduledValues(at)
            right.offset.setValueAtTime(.01,at)
            while(ctx.currentTime<at+.05)await new Promise(requestAnimationFrame)
          }
          window.detach=()=>performanceIO.outputs.delete('tap')
          window.saved=async()=>Promise.all((await listSamples()).map(async s=>{
            const buf=await ctx.decodeAudioData(await s.blob.arrayBuffer())
            return {frames:buf.length,
              onset:buf.getChannelData(1).findIndex(v=>v>.5),
              left:buf.getChannelData(0).every(v=>v===0),rate:buf.sampleRate,mime:s.blob.type}
          }))
          root.render(createElement(ThresholdCapture,{id:'tap',enabled:true,playing:true,
            notify:m=>window.notice=m,active:on=>window.armed=on}))
        }
      `
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'CaptureTest', formats: ['iife'] } },
})
const script = [bundles].flat()[0].output.find((c) => c.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }),
  )
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: script })
  await page.evaluate(() => window.start())
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const saved = (count) =>
    page
      .locator('[aria-label="Captured WAVs"] option')
      .filter({ hasText: 'Saved' })
      .nth(count - 1)
      .waitFor({ state: 'attached' })
  const arm = async () => {
    await click('Arm threshold')
    await page.getByText('Waiting for signal', { exact: true }).waitFor()
  }
  await page.getByRole('checkbox', { name: 'Re-arm after each take' }).check()
  await arm()
  await click('Cancel waiting')
  assert.equal(await page.evaluate(() => window.armed), false)
  await arm()
  for (const count of [1, 2]) {
    await page.evaluate(() => window.hit())
    await saved(count)
  }
  const takes = await page.evaluate(() => window.saved())
  assert.equal(takes.length, 2)
  for (const take of takes) {
    assert.equal(take.rate, 48000)
    assert.equal(take.onset, 7200)
    assert.ok(Math.abs(take.frames - 27840) <= 1)
    assert.equal(take.left, true)
    assert.equal(take.mime, 'audio/wav')
  }
  await page.evaluate(() => window.hit(true))
  await click('Discard current take')
  await page.evaluate(() => window.reset())
  assert.equal(await page.evaluate(async () => (await window.saved()).length), 2)
  await arm()
  await page.evaluate(() => window.hit(true))
  await click('Finish and disarm')
  await page.getByRole('button', { name: 'Arm threshold', exact: true }).waitFor()
  await saved(3)
  assert.equal(await page.evaluate(() => window.armed), false)
  await page.evaluate(() => window.reset())
  await arm()
  await page.evaluate(() => window.detach())
  await page.waitForFunction(() => !window.armed && window.notice)
  assert.equal(await page.evaluate(async () => (await window.saved()).length), 3)
  assert.deepEqual(errors, [])
  console.log(
    'Passed stereo threshold capture, 7200-frame pre-roll, repeated takes, cancellation and tap loss.',
  )
} finally {
  await browser.close()
}

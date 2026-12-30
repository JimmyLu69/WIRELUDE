// Exercise both clocks in a disposable HTTPS page with no server, microphone or model calls.
import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import { build } from 'vite'
import { chromium } from 'playwright'

const entry = 'virtual:recorder-test'
const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'standalone-recorder-test',
      resolveId(id) {
        if (id.endsWith(entry)) return '\0' + entry
      },
      load(id) {
        if (id !== '\0' + entry) return
        return `
        import { createElement } from 'react'
        import { createRoot } from 'react-dom/client'
        import { Recorder, renderTaps } from '/src/Recorder.tsx'
        import { demoProject } from '/src/demo.ts'
        import { makeNode } from '/src/patch.ts'
        import { performanceIO } from '/src/patchAudio.ts'
        import { listSamples } from '/src/samples.ts'
        const project = demoProject()
        project.patch = {
          beats: 1, bars: 1,
          nodes: [
            makeNode('signalGenerator', 'tone', 0, 0, {level:.28}),
            makeNode('bus', 'blend', 200, 0, {gain:.5}),
            makeNode('output', 'out', 400, 0),
          ],
          cables: [{from:'tone',to:'blend',port:'audio'}, {from:'blend',to:'out',port:'audio'}],
        }
        window.saved = async () => (await listSamples()).map(s => s.blob.size)
        window.start = async () => {
          const ctx = new AudioContext({sampleRate:48000})
          await ctx.resume()
          const tone = ctx.createOscillator()
          tone.frequency.value = 364
          // Phase inversion catches even a one-frame alignment error. No path to speakers.
          for (const [id, factor] of [['tone', .25], ['blend', -.25]]) {
            const tap = ctx.createGain()
            tap.gain.value = factor
            tone.connect(tap)
            performanceIO.outputs.set(id, tap)
          }
          tone.start()
          window.closeTest = () => ctx.close()
          createRoot(document.getElementById('app')).render(createElement(Recorder,{
            project, engine:{}, playing:true, notify: text => console.log(text),
          }))
        }
        window.checkArrangement = async () => {
          const take = await renderTaps(demoProject(), [
            {id:'track0',name:'Drums'}, {id:'track1',name:'Bass'}, {id:'track2',name:'Lead'}, {id:'track3',name:'Pad'},
          ])
          return take.stems.map(s => [s.file.size,s.peak])
        }`
      },
    },
  ],
  build: { write: false, lib: { entry, name: 'Test', formats: ['iife'] } },
})
const code = [bundles].flat()[0].output.find((c) => c.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', acceptDownloads: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="app"></div>',
    }),
  )
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: code })
  await page.evaluate(() => window.start())
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const zip = async () => {
    const event = page.waitForEvent('download')
    await button('WAV ZIP').click()
    const stream = await (await event).createReadStream()
    const chunks = []
    for await (const data of stream) chunks.push(data)
    const bytes = Buffer.concat(chunks)
    const out = []
    let at = 0
    while (bytes.readUInt32LE(at) === 0x04034b50) {
      const size = bytes.readUInt32LE(at + 18)
      const nameLength = bytes.readUInt16LE(at + 26)
      const start = at + 30 + nameLength
      const wav = bytes.subarray(start, start + size)
      assert.equal(crc32(wav), bytes.readUInt32LE(at + 14))
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
      assert.equal(wav.readUInt16LE(22), 2)
      assert.equal(wav.readUInt32LE(24), 48000)
      assert.equal(wav.readUInt32LE(40), wav.length - 44)
      out.push(wav)
      at = start + size
    }
    assert.equal(bytes.readUInt32LE(at), 0x02014b50)
    assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50)
    assert.equal(bytes.readUInt32LE(bytes.length - 6), at)
    assert.equal(out.length, 2)
    assert.equal(out[0].length, out[1].length)
    return out
  }
  await button('Multitrack recorder').click()
  await page.getByRole('checkbox', { name: 'Record blend' }).check()
  await button('Record live').click()
  await button(/Stop recording/).waitFor()
  await button('Close recorder').click()
  await page.waitForTimeout(380)
  await button('Multitrack recorder').click()
  await button(/Stop recording/).click()
  await button('Save all to library').click()
  await page.getByRole('status').filter({ hasText: 'sample library' }).waitFor()
  const live = await zip()
  assert.deepEqual(
    await page.evaluate(() => window.saved()),
    live.map((b) => b.length),
  )
  let peak = 0
  for (let i = 44; i < live[0].length; i += 2) {
    peak = Math.max(peak, Math.abs(live[0].readInt16LE(i)))
    assert.ok(Math.abs(live[0].readInt16LE(i) + live[1].readInt16LE(i)) <= 1)
  }
  assert.ok(peak > 8000)
  await button('Render loop').click()
  await page.getByText(/0\.50 s ·/).waitFor()
  const offline = await zip()
  assert.equal(offline[0].length, 24000 * 4 + 44)
  assert.ok(offline[0].some((v, i) => i > 44 && v !== 0))
  for (let i = 44; i < offline[0].length; i += 2)
    assert.ok(Math.abs(offline[0].readInt16LE(i) - 2 * offline[1].readInt16LE(i)) <= 1)
  const arrangement = await page.evaluate(() => window.checkArrangement())
  assert.ok(arrangement.every(([size, level]) => size === 16 * 48000 * 4 + 44 && level > 0))
  await page.evaluate(() => window.closeTest())
  assert.deepEqual(errors, [])
  console.log({
    liveFrames: (live[0].length - 44) / 4,
    offlineFrames: 24000,
    saved: 2,
    arrangementStems: arrangement.length,
  })
} finally {
  await browser.close()
}

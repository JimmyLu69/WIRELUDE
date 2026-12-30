// Mount just the comparison inside an offline dialog. Observe the actual
// buffers handed to Engine.audition without exposing any test hook in the UI.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client'
    import {ListeningTest} from './src/ListeningTest.tsx'
    import {Engine} from './src/audio.ts'
    import {demoProject} from './src/demo.ts'
    import {setLanguage} from './src/i18n.ts'
    const host=document.createElement('dialog')
    host.className='modal-body'
    document.body.appendChild(host)
    host.showModal()
    const engine=new Engine()
    window.evidence=[]
    window.cancelled=0
    const audition=engine.audition.bind(engine)
    engine.audition=(render,done)=>audition(async()=>{
      const b=await render()
      let square=0,peak=0,crossings=0
      for(let c=0;c<2;c++){
        const x=b.getChannelData(c)
        for(let i=0;i<b.length;i++){
          square+=x[i]*x[i]
          peak=Math.max(peak,Math.abs(x[i]))
          if(!c && i>0 && x[i-1]<0 && x[i]>=0)crossings++
        }
      }
      window.evidence.push({rms:Math.sqrt(square/(2*b.length)),peak,duration:b.duration,frequency:crossings/b.duration})
      return b
    },error=>{window.cancelled++;done(error)})
    window.addEventListener('keydown',e=>{if(e.key==='F8')engine.stop()})
    window.mute=(yes)=>engine.setMaster(yes?0:.8)
    window.subject=engine
    const app=createRoot(host)
    const project=demoProject()
    const before=JSON.stringify(project)
    window.intact=()=>JSON.stringify(project)===before
    const cases={
      live:{nodes:[{id:'mic',kind:'input',params:{}}],cables:[]},
      long:{nodes:[],cables:[],bars:64,beats:12},
      missing:{nodes:[{id:'player',kind:'samplePlayer',sample:'unavailable-abx-test',params:{}}],cables:[]}
    }
    window.mount=(language,problem='')=>{
      setLanguage(language,false)
      const snapshot=problem?{...project,patch:cases[problem]}:project
      app.render(<ListeningTest key={language+problem} engine={engine} bpm={120} project={snapshot}/>)
    }
    window.unmount=()=>app.unmount()
    window.mount('en')
  `,
  },
  platform: 'browser',
  bundle: true,
  format: 'iife',
  jsx: 'automatic',
  write: false,
  outdir: 'test-memory',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})

// Independent single-tone fixtures, no disk access or recordings.
function wav(name, frequency, gain, seconds, rate = 24000) {
  const n = Math.round(seconds * rate)
  const buffer = Buffer.alloc(44 + 2 * n)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + n * 2, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++)
    buffer.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * frequency) / rate) * gain * 32767), 44 + i * 2)
  return { name, mimeType: 'audio/wav', buffer }
}
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ offline: true })
  const errors = [],
    requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) requests.push(r.url())
  })
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  const piano = await readFile(new URL('../public/instruments/upright.ogg', import.meta.url))
  await page.evaluate((data) => {
    const archive = document.createElement('script')
    archive.type = 'application/octet-stream'
    archive.id = 'instrument-upright'
    archive.textContent = data
    document.head.appendChild(archive)
  }, piano.toString('base64'))
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text })
  page.setDefaultTimeout(10000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const wait = () => page.waitForTimeout(145)
  const evidence = () => page.evaluate(() => window.evidence.at(-1))
  const hidden = async () => {
    assert.equal(await page.locator('.abx-score, .abx-reveal, table, [download]').count(), 0)
    assert.doesNotMatch(
      await page.locator('.abx').innerHTML(),
      /first-signal|second-signal|Export JSON|Correct|Accuracy/,
    )
  }
  const fit = async () => {
    await page.setViewportSize({ width: 320, height: 700 })
    assert.ok(await page.locator('.abx').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.setViewportSize({ width: 900, height: 810 })
  }
  const start = async () => {
    await button('Start test').click()
    await button('X').waitFor()
  }
  await button('Start test').waitFor()
  await fit()
  const presetNames = await page.locator('.abx-pair select').first().locator('option').allTextContents()
  assert.ok(presetNames.length >= 5)
  assert.match(presetNames[0], /Studio upright/)
  assert.match(presetNames[1], /Soft felt/)
  await start()
  await button('A').click()
  await wait()
  const a = await evidence()
  await page.keyboard.press('b')
  await wait()
  const b = await evidence()
  assert.ok(a.duration > b.duration && b.duration > 0 && a.rms > 0.001 && b.rms > 0.001)
  await page.evaluate(() => window.mute(true))
  assert.equal(await page.evaluate(() => window.subject.volume), 0)
  await page.keyboard.press('F8')
  await button('Play').waitFor()
  assert.equal(await page.evaluate(() => window.subject.preview), undefined)
  await page.evaluate(() => window.mute(false))
  await button('End test').click()
  await button('Audio files').click()
  assert.ok(await button('Start test').isDisabled())
  const file = (i) => page.locator('.abx input[type=file]').nth(i)
  const one = wav('first-signal.wav', 221, 0.08, 1.95)
  const two = wav('second-signal.wav', 611, 0.52, 1.6, 44100)
  await file(0).setInputFiles(one)
  await file(1).setInputFiles(wav('silent.wav', 0, 0, 1.5))
  await button('Start test').click()
  await page.getByRole('alert').waitFor()
  await file(1).setInputFiles(two)
  await page.locator('input[type=number]').nth(1).fill('0.1')
  await page.getByLabel('Trials').selectOption('5')
  await fit()
  await start()
  await hidden()
  await fit()
  assert.ok(await button('X = A').isDisabled())
  await button('A').click()
  await wait()
  const first = await evidence()
  assert.ok(Math.abs(first.duration - 1.5) < 0.002)
  await button('Pause').click()
  await page.getByRole('slider').press('Home')
  await button('B').click()
  await wait()
  const second = await evidence()
  assert.ok(Math.abs(first.rms - second.rms) < 0.0003 && first.rms > 0.07 && first.peak < 0.61)
  assert.ok(Math.abs(first.frequency - second.frequency) > 350)
  const recorded = []
  for (let i = 0; i < 5; i++) {
    await hidden()
    await button('X').click()
    await wait()
    const x = await evidence()
    recorded.push(Math.abs(x.frequency - first.frequency) < 5 ? 'A' : 'B')
    await button('X = A').click()
  }
  await button('Export JSON').waitFor()
  await fit()
  const download = page.waitForEvent('download')
  await button('Export JSON').click()
  const fileReport = await download
  const chunks = []
  for await (const data of await fileReport.createReadStream()) chunks.push(data)
  const result = JSON.parse(Buffer.concat(chunks).toString())
  await fileReport.delete()
  assert.deepEqual(
    result.trials.map((t) => t.x),
    recorded,
  )
  assert.ok(result.trials.every((t) => t.answer === 'A'))
  assert.equal(result.A.name, first.frequency > 400 ? two.name : one.name)
  assert.equal(result.hits, recorded.filter((x) => x === 'A').length)
  assert.equal(result.accuracy, result.hits / 5)
  assert.equal(result.pOneSided, [32, 31, 26, 16, 6, 1][result.hits] / 32)
  assert.ok(result.matchedRMS && result.frames === 72000)
  await button('New test').click()
  await button('Dry / processed').click()
  await file(0).setInputFiles(one)
  const fx = page.locator('.abx-field select')
  const options = await fx.locator('option').allTextContents()
  const room = options.findIndex((s) => s.includes('Reference room'))
  assert.ok(room >= 0)
  await fx.selectOption({ index: room })
  await start()
  const estimates = []
  for (const k of ['A', 'B']) {
    await button(k).click()
    await wait()
    estimates.push(await evidence())
    await button('Pause').click()
    await page.getByRole('slider').press('Home')
  }
  assert.ok(Math.abs(estimates[0].peak - estimates[1].peak) > 0.001)
  await button('End test').click()
  await button('Use current project').click()
  await start()
  await hidden()
  assert.ok(!(await page.locator('.abx').innerText()).includes('Night Signal'))
  const demo = []
  for (const k of ['A', 'B']) {
    await button(k).click()
    await wait()
    demo.push(await evidence())
    await button('Pause').click()
    await page.getByRole('slider').press('Home')
  }
  assert.ok(demo.every((x) => x.duration === 12 && x.rms > 0.01 && x.peak <= 0.551))
  assert.ok(Math.abs(demo[0].peak - demo[1].peak) > 0.001 && Math.abs(demo[0].rms - demo[1].rms) < 0.001)
  assert.ok(await page.evaluate(() => window.intact()))
  await button('End test').click()
  for (const reason of ['live', 'long', 'missing']) {
    await page.evaluate((cause) => window.mount('en', cause), reason)
    await button('Dry / processed').click()
    await button('Use current project').click()
    await button('Start test').click()
    await page.getByRole('alert').waitFor()
    assert.match(await page.getByRole('alert').innerText(), /Offline audio only/)
    assert.equal(await button('X').count(), 0)
  }
  for (const lang of ['zh-Hans', 'ar', 'de']) {
    await page.evaluate((code) => window.mount(code), lang)
    await page.waitForTimeout(70)
    await fit()
  }
  await page.evaluate(() => window.unmount())
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
  console.log('ABX offline · ' + presetNames[0] + ' / ' + presetNames[1], {
    pair: [first.rms, second.rms],
    p: result.pOneSided,
    fx: estimates.map((e) => e.peak),
    demo,
  })
} finally {
  await browser.close()
}

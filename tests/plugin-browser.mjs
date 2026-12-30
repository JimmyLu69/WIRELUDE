import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { createServer } from 'node:http'

const python =
  process.env.WIRELUDE_PYTHON ||
  resolve('.wirelude/native-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const studio = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end('<main id="panel"></main>')
})
studio.listen(0, '127.0.0.1')
await once(studio, 'listening')
const studioPort = String(studio.address().port)
const origin = 'http://127.0.0.1:' + studioPort
const code = await build({
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client'
    import {PluginPanel} from './src/PluginPanel.tsx'
    import {createPlugin,preparePlugin} from './src/plugin.ts'
    const node={id:'test',params:{send:1,level:1},kind:'plugin'}
    createRoot(document.getElementById('panel')).render(<PluginPanel node={node} restart={()=>{}}/>)
    const ctx=new AudioContext({sampleRate:48000})
    const meter=ctx.createAnalyser()
    meter.fftSize=2048
    const silent=ctx.createGain()
    silent.gain.value=0
    meter.connect(silent).connect(ctx.destination)
    window.testOffline=async()=>{
       const offline=new OfflineAudioContext(2,4800,48000)
       await preparePlugin(offline)
       try{createPlugin(offline,node)}catch(e){return e.message}
       return ''
    }
    window.start=async()=>{
      await ctx.resume()
      await preparePlugin(ctx)
      const src=ctx.createConstantSource()
      src.offset.value=.2
      const unit=createPlugin(ctx,node)
      window.held=()=>{window.release=unit.perform({pitch:60,velocity:1,voice:5,step:0,length:2})}
      window.short=()=>unit.trigger(ctx.currentTime+.03,.27,62,1,{voice:3})
      src.connect(unit.input)
      unit.output.connect(meter)
      src.start()
      window.stopEffect=()=>unit.dispose()
    }
    window.amplitude=()=>{
      const y=new Float32Array(2048)
      meter.getFloatTimeDomainData(y)
      return y.reduce((sum,val)=>sum+Math.abs(val),0)/y.length
    }
  `,
  },
})
const probe = process.argv[2] === '--probe' ? process.argv[3] : undefined
const args = probe
  ? ['--plugin', probe, '--set', 'probe=0.5', '--control', 'probe']
  : ['--gain-db', '-6.0206']
const server = spawn(python, ['-B', 'scripts/plugin.py', ...args, '--studio-port', studioPort], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const instrument = spawn(
  python,
  ['-B', 'scripts/plugin.py', '--test-instrument', '--studio-port', studioPort],
  {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
)
const codeLine = Promise.race([
  once(createInterface({ input: instrument.stdout }), 'line'),
  once(instrument, 'exit').then(() => {
    throw Error('Instrument host failed')
  }),
])
let browser
try {
  const lines = createInterface({ input: server.stdout })
  const ready = await Promise.race([
    once(lines, 'line'),
    once(server, 'exit').then(() => {
      throw Error('Python bridge stopped before startup')
    }),
  ])
  const { code: pairing } = JSON.parse(ready[0])
  browser = await chromium.launch({
    channel: process.env.WIRELUDE_BROWSER || 'chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  })
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  let sockets = 0
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('websocket', () => sockets++)
  await page.goto(origin)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  assert.match(await page.evaluate(() => window.testOffline()), /cannot render offline/)
  await page.evaluate(() => window.start())
  const input = page.getByLabel('Plugin pairing code')
  await input.fill(pairing)
  await page.waitForTimeout(180)
  assert.equal(sockets, 0)
  assert.equal(await page.evaluate(() => window.amplitude()), 0)
  await page.getByText('Connect plugin', { exact: true }).click()
  await page.waitForFunction(() => Math.abs(window.amplitude() - 0.1) < 0.001, null, { timeout: 5000 })
  assert.equal(sockets, 1)
  assert.equal(await input.count(), 0)
  if (probe) {
    const slider = page.getByRole('slider', { name: 'probe' })
    await slider.fill('0.25')
    await page.waitForFunction(() => Math.abs(window.amplitude() - 0.05) < 0.001, null, { timeout: 5000 })
    await page.getByText('0.250', { exact: true }).waitFor({ timeout: 3000 })
    console.log('VST3 native probe · gain 0.5 → 0.25, browser return 0.1 → 0.05')
  }
  await page.getByText('Disconnect plugin', { exact: true }).click()
  await page.waitForFunction(() => window.amplitude() === 0, null, { timeout: 3000 })
  await input.fill(JSON.parse((await codeLine)[0]).code)
  await page.getByText('Connect plugin', { exact: true }).click()
  await page.getByText(/Instrument · Test instrument/).waitFor({ timeout: 5000 })
  assert.equal(sockets, 2)
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(() => window.amplitude()), 0)
  await page.evaluate(() => window.held())
  await page.waitForFunction(() => window.amplitude() > 0.01, null, { timeout: 3000 })
  await page.waitForTimeout(250)
  assert.ok(await page.evaluate(() => window.amplitude() > 0.01))
  await page.evaluate(() => window.release())
  await page.waitForFunction(() => window.amplitude() === 0, null, { timeout: 3000 })
  await page.evaluate(() => window.short())
  await page.waitForFunction(() => window.amplitude() > 0.01, null, { timeout: 3000 })
  await page.waitForFunction(() => window.amplitude() === 0, null, { timeout: 3000 })
  await page.getByText('Disconnect plugin', { exact: true }).click()
  await page.evaluate(() => window.stopEffect())
  assert.deepEqual(errors, [])
  console.log(
    'Passed opt-in, silent disconnect, stereo Gain, instrument schedule, hold and release and offline rejection · ' +
      browser.version(),
  )
} finally {
  await browser?.close()
  studio.close()
  server.kill()
  instrument.kill()
}

import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { useRef, useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { TapTempo } from './src/TapTempo.tsx'
      import { NumberField } from './src/Controls.tsx'
      window.writes = []
      window.drainTasks = (resolve)=>{
        const channel=new MessageChannel()
        channel.port1.onmessage=()=>{
          channel.port1.close()
          channel.port2.close()
          resolve()
        }
        channel.port2.postMessage(null)
      }
      function Header() {
        const ref = useRef(null)
        const [bpm, edit] = useState(96)
        const [preview, show] = useState()
        const [revision, revise] = useState(18)
        const [disabled, block] = useState(false)
        const tap = () => ref.current.tap()
        Object.assign(window, { tap, revise, block })
        return <>
          <label onFocusCapture={()=>ref.current.cancel()}>
            <NumberField label="Tempo" min={60} max={200} value={preview ?? bpm} save={edit}/> BPM
          </label>
          <TapTempo ref={ref} bpm={bpm} revision={revision} disabled={disabled} onPreview={show}
            onCommit={async (value,rev)=>{window.writes.push([value,rev]);edit(value);revise(rev+1)}}/>
        </>
      }
      window.root = createRoot(document.body.appendChild(document.createElement('main')))
      window.root.render(<Header/>)
    `,
  },
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({ channel: process.env.WIRELUDE_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({
    locale: 'en-US',
    offline: true,
    viewport: { width: 360, height: 640 },
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2025-01-01T00:01:00Z'))
  await page.addScriptTag({ content: script.outputFiles[0].text })
  const button = page.getByRole('button', { name: 'Tap tempo' })
  const input = page.getByRole('spinbutton', { name: 'Tempo' })
  // Advancing simulated time handles the tap timer. React can still have
  // pending work on its separate browser task queue, including preview resets.
  const time = async (milliseconds) => {
    await page.clock.runFor(milliseconds)
    await page.evaluate(() => new Promise((resolve) => window.drainTasks(resolve)))
  }
  const writes = () => page.evaluate(() => window.writes)
  const tap = () => page.evaluate(() => window.tap())
  const pair = async (interval) => {
    await button.dispatchEvent('click')
    await time(interval)
    await tap()
    await time(2)
  }
  const box = await button.boundingBox()
  assert.ok(box.width <= 38 && box.height <= 28)
  await button.dispatchEvent('click')
  await time(1500)
  assert.deepEqual(await writes(), [])
  await pair(500)
  assert.equal(await input.inputValue(), '120')
  await time(498)
  await tap()
  await time(1100)
  assert.deepEqual(await writes(), [])
  await time(200)
  assert.deepEqual(await writes(), [[120, 18]])
  await pair(500)
  await time(1400)
  assert.deepEqual(await writes(), [[120, 18]], 'same BPM does not add history')
  await pair(600)
  assert.equal(await input.inputValue(), '100')
  await page.evaluate(() => window.revise(20))
  await time(1300)
  assert.equal(await input.inputValue(), '120')
  await pair(600)
  await page.evaluate(() => window.block(true))
  await time(10)
  assert.ok(await button.isDisabled())
  await tap()
  await time(500)
  await tap()
  await time(1200)
  await page.evaluate(() => window.block(false))
  await time(10)
  await pair(600)
  await input.focus()
  await time(10)
  await input.fill('111')
  await input.press('Enter')
  await time(1400)
  assert.equal(await input.inputValue(), '111')
  await pair(500)
  assert.equal(await input.inputValue(), '120')
  await button.focus()
  await button.press('Escape')
  await time(1400)
  assert.equal(await input.inputValue(), '111')
  await pair(500)
  await page.evaluate(() => window.root.unmount())
  await time(1400)
  assert.deepEqual(await writes(), [[120, 18]])
  assert.deepEqual(errors, [])
  console.log(
    'Tap tempo · shared button and ref, single commit, stale revision, sync, manual edit, cancel · ' +
      browser.version(),
  )
} finally {
  await browser.close()
}

// Isolated Chromium fixture, no transport or playing project.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
const result = await build({
  stdin: {
    contents: `
  import {StrictMode,useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {BarRuler} from './src/BarRuler.tsx'
  window.seeks=[]
  window.changes=[]
  window.keys=[]
  window.addEventListener('keydown',e=>{window.keys.push(e.key);e.preventDefault()})
  function Demo(){
    const [region,set]=useState()
    const [locked,lock]=useState(false)
    const [loop,toggle]=useState(true)
    window.lock=lock
    window.toggle=toggle
    return <div style={{position:'relative',margin:'36px',width:'min(640px,calc(100vw - 72px))'}}>
      <div style={{height:'32px',display:'grid'}}>
        <BarRuler loop={loop} region={region} setRegion={locked?undefined:r=>{set(r);window.changes.push(r??null)}}
          onPosition={v=>window.seeks.push(v)}/>
      </div>
      <div className="play-track" style={{inset:0,'--head':'25%'}}><div className="playhead"/></div>
    </div>
  }
  createRoot(document.getElementById('app')).render(<StrictMode><Demo/></StrictMode>)
  `,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  write: false,
  bundle: true,
  outdir: 'virtual',
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
})
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER || 'chrome' })
try {
  const page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 900, height: 550 },
    hasTouch: true,
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3500)
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<main id="app"></main>' }))
  await page.goto('https://wirelude.test/')
  for (const name of ['styles', 'panels', 'theme']) await page.addStyleTag({ path: 'src/' + name + '.css' })
  await page.addStyleTag({ content: result.outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: result.outputFiles.find((f) => f.path.endsWith('.js')).text })
  const slider = page.getByRole('slider', { name: 'Arrangement ruler' })
  await slider.waitFor()
  const values = () =>
    page.evaluate(() => ({ seeks: window.seeks, changes: window.changes, keys: window.keys }))
  const range = () => slider.locator('.wl-ruler-range')
  const box = await slider.boundingBox()
  const x = (pos) => box.x + (pos * box.width) / 8
  const y = box.y + box.height / 2
  async function drag(from, to, release = true) {
    await page.mouse.move(x(from), y)
    await page.mouse.down()
    await page.mouse.move(x(to), y, { steps: 6 })
    if (release) await page.mouse.up()
  }
  const press = (k) => page.keyboard.press(k)
  assert.equal(await slider.locator('div').count(), 8)
  await page.mouse.click(x(0.01), y)
  await page.mouse.click(x(2), y)
  await page.mouse.click(x(5.6), y)
  await page.mouse.click(x(7.99), y)
  assert.deepEqual((await values()).seeks, [0, 32, 88, 124])
  await drag(1.2, 3.6, false)
  assert.equal(await slider.locator('.is-pending').count(), 1)
  assert.deepEqual((await values()).changes, [])
  await page.mouse.up()
  assert.deepEqual((await values()).changes, [[1, 4]])
  const r = await range().boundingBox()
  assert.ok(Math.abs(r.x - x(1)) < 0.01 && Math.abs(r.width - (3 * box.width) / 8) < 0.01)
  await drag(5.7, 2.1)
  await drag(4.2, 4.7)
  await drag(2, 5)
  await drag(7.7, 8.8)
  await drag(1.7, -0.1)
  assert.deepEqual((await values()).changes, [
    [1, 4],
    [2, 6],
    [4, 5],
    [2, 5],
    [7, 8],
    [0, 2],
  ])
  assert.deepEqual((await values()).seeks, [0, 32, 88, 124])
  await drag(1.3, 5.7, false)
  await press('Escape')
  await page.mouse.up()
  assert.deepEqual((await values()).changes.at(-1), [0, 2])
  assert.equal((await values()).changes.length, 6)
  await page.mouse.dblclick(x(2.1), y)
  await range().waitFor({ state: 'detached' })
  await page.waitForTimeout(310)
  assert.equal((await values()).changes.at(-1), null)
  assert.deepEqual((await values()).seeks, [0, 32, 88, 124])
  await slider.focus()
  await press('Home')
  await press('ArrowRight')
  await press('PageUp')
  await press('ArrowLeft')
  assert.deepEqual((await values()).seeks.slice(-4), [0, 4, 20, 16])
  await press('Shift+Enter')
  await press('Shift+ArrowRight')
  await press('Shift+End')
  await press('Shift+Home')
  assert.deepEqual((await values()).changes.slice(-4), [
    [1, 2],
    [1, 3],
    [1, 8],
    [0, 2],
  ])
  await page.evaluate(() => window.toggle(false))
  await slider.locator('.is-inactive').waitFor()
  assert.match(await slider.getAttribute('aria-valuetext'), /Inactive loop/)
  await press('Delete')
  assert.equal((await values()).changes.at(-1), null)
  await press('End')
  await press('ArrowRight')
  assert.deepEqual((await values()).seeks.slice(-2), [124, 124])
  await press('Shift+Enter')
  await press('Escape')
  assert.deepEqual((await values()).changes.slice(-2), [[7, 8], null])
  await press('Space')
  assert.deepEqual(
    (await values()).keys.filter((key) => key !== 'Shift'),
    [' '],
  )
  await page.touchscreen.tap(x(4.9), y)
  assert.equal((await values()).seeks.at(-1), 76)
  const before = (await values()).changes
  await page.evaluate(() => {
    window.lock(true)
    document.documentElement.dataset.theme = 'dark'
  })
  // Locking changes React state asynchronously. Start the gesture only once
  // the ruler has dropped its loop controls and exposes seek-only instructions.
  await page.waitForFunction(() => {
    const help = document.querySelector('.wl-ruler')?.getAttribute('aria-description')
    return help?.includes('Click to seek') && !help.includes('Drag to loop')
  })
  await drag(7.8, 3.3)
  assert.equal((await values()).seeks.at(-1), 52)
  await press('Shift+ArrowRight')
  assert.deepEqual((await values()).changes, before)
  assert.equal(await range().count(), 0)
  await page.setViewportSize({ width: 360, height: 480 })
  const small = await slider.boundingBox()
  await page.mouse.click(small.x + small.width - 1, small.y + 10)
  assert.equal((await values()).seeks.at(-1), 124)
  assert.deepEqual(errors, [])
  console.log(
    'Bar ruler · beat seek, two-way and one-bar drags, boundaries, cancellation, double-click, keyboard, touch, read-only, narrow theme passed.',
  )
} finally {
  await browser.close()
}

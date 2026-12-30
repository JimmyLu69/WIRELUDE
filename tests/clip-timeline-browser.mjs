import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Isolated component + real IndexedDB. Only synthetic, in-memory PCM reaches the local browser.
function probe(name, period) {
  const size = 2048
  const buffer = Buffer.alloc(44 + size * 2)
  buffer.write('RIFF')
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(48000, 24)
  buffer.writeUInt32LE(96000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(size * 2, 40)
  for (let i = 0; i < size; i++) buffer.writeInt16LE(i % period < 3 ? 14000 : -1000, 44 + 2 * i)
  return { name, mimeType: 'audio/wav', buffer }
}
const fixture = `
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ClipTimeline} from './src/ClipTimeline.tsx'
const root=createRoot(document.getElementById('fixture'))
function Test({kind,count}){
 const [node,save]=useState({id:'test',kind,params:{mix:.5},sample:'original',clips:Array.from({length:count},()=>({step:1,length:2,lane:1,sample:'original',offset:0,portion:1,level:1}))})
 window.project=node
 const set=patch=>{window.edits.push(patch);save(n=>({...n,...patch}))}
 return <ClipTimeline node={node} span={64} set={set}/>
}
window.init=(kind,count=0)=>{window.edits=[];root.render(<Test key={kind+count} kind={kind} count={count}/>)}`
const bundle = await build({
  stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' },
  jsx: 'automatic',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
  write: false,
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1260, height: 880 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(3800)
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="pt"><div class="pt-inspector" id="fixture"></div></main>',
    }),
  )
  await page.goto('http://localhost/timeline')
  for (const css of ['src/styles.css', 'src/panels.css', 'src/patch.css'])
    await page.addStyleTag({ content: readFileSync(css, 'utf8') })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const state = () => page.evaluate(() => ({ ...window.project, edits: window.edits.length }))
  async function open(kind, count = 0) {
    await page.evaluate(([k, n]) => window.init(k, n), [kind, count])
    await button('Clip timeline · ' + count + '/64').click()
    await page.getByRole('dialog', { name: 'Clip timeline' }).waitFor()
  }
  const point = async (step, lane) => {
    const b = await page.getByLabel('Clip lanes').boundingBox()
    return [b.x + (step * b.width) / 64, b.y + ((lane + 0.5) * b.height) / 8]
  }
  async function drag(start, end) {
    await page.mouse.move(...start)
    await page.mouse.down()
    await page.mouse.move(...end, { steps: 5 })
    await page.mouse.up()
  }
  async function number(name, value) {
    const f = page.getByLabel(name, { exact: true })
    await f.fill(String(value))
    await f.press('Enter')
  }
  const pick = page.getByLabel('Timeline source')
  await open('sampleCanvas')
  await page.getByLabel('Import timeline audio').setInputFiles([probe('one.wav', 13), probe('two.wav', 21)])
  await pick.locator('option').nth(1).waitFor({ state: 'attached' })
  await pick.selectOption({ label: 'one.wav' })
  await page.mouse.click(...(await point(8, 2)))
  let model = await state()
  const original = model.clips[0]
  assert.deepEqual(original, {
    lane: 2,
    step: 8,
    length: 16,
    level: 1,
    offset: 0,
    portion: 1,
    sample: original.sample,
  })
  assert.equal(model.edits, 1)
  await page.locator('[data-clip="0"] svg').waitFor()
  await drag(await point(13, 2), await point(29, 5))
  model = await state()
  assert.equal(model.edits, 2)
  assert.deepEqual(model.clips[0], { ...original, step: 24, lane: 5 })
  for (const [handle, delta] of [
    ['right', 4],
    ['left', -4],
  ]) {
    const b = await page.locator('[data-clip="0"] [data-handle="' + handle + '"]').boundingBox()
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2
    await drag([x, y], [x + delta * ((await point(1, 0))[0] - (await point(0, 0))[0]), y])
  }
  model = await state()
  assert.equal(model.edits, 4)
  assert.deepEqual(model.clips[0], { ...original, step: 20, lane: 5, length: 24 })
  await number('File in %', 25)
  await number('Use %', 30)
  await number('Level', 4)
  await page.getByLabel('Clip reverse').check()
  model = await state()
  assert.deepEqual(model.clips[0], {
    ...original,
    step: 20,
    lane: 5,
    length: 24,
    offset: 0.25,
    portion: 0.3,
    level: 2,
    reverse: true,
  })
  await pick.selectOption({ label: 'two.wav' })
  await drag(await point(16, 1), await point(24, 1))
  model = await state()
  assert.equal(model.clips.length, 2)
  assert.equal(model.clips[1].length, 8)
  assert.notEqual(model.clips[1].sample, original.sample)
  await button('Duplicate').click()
  assert.equal((await state()).clips.length, 3)
  await button('Remove clip').click()
  await page.getByLabel('Selected clip').selectOption('0')
  await button('Replace source').click()
  model = await state()
  assert.equal(model.clips[0].sample, model.clips[1].sample)
  await button('Remove clip').click()
  await button('Remove clip').click()
  assert.equal((await state()).clips.length, 0)
  assert.equal((await state()).sample, 'original')
  await button('Done').click()
  await open('beats')
  await page.getByText('A · 0', { exact: true }).waitFor()
  await page.getByText('B · 1', { exact: true }).waitFor()
  await pick.selectOption({ label: 'one.wav' })
  await button('+ Add clip').click()
  await page.getByLabel('Clip lane', { exact: true }).selectOption('7')
  assert.equal((await state()).clips[0].lane, 7)
  await page.setViewportSize({ width: 390, height: 800 })
  assert.ok(await page.getByRole('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  assert.ok(await page.locator('.ct-window').evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  await page.getByLabel('Timeline zoom').selectOption('4')
  assert.ok(await page.locator('.ct-window').evaluate((d) => d.scrollWidth > 3 * d.clientWidth))
  await button('Done').click()
  await open('beats', 64)
  assert.ok(await button('+ Add clip').isDisabled())
  assert.ok(await button('Duplicate').isDisabled())
  assert.deepEqual(errors, [])
  console.log(
    'Passed library import, waveforms, placement, cross-lane drag, both edges, fields, non-destructive fallback, Beat A/B lanes, narrow layout and 64-clip cap.',
  )
} finally {
  await browser.close()
}

// Real offline studio. Use only an isolated profile, an in-memory file and a
// fake MIDI destination, with all browser audio muted at launch.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const file = pathToFileURL(resolve(process.env.WIRELUDE_LAYOUT_HTML || 'dist/Wirelude.html')).href
const channel = process.env.BROWSER || process.env.WIRELUDE_BROWSER || 'chrome'
const browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] })
try {
  const page = await browser.newPage({
    offline: true,
    locale: 'en-US',
    viewport: { width: 1440, height: 960 },
  })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/i.test(r.url())) errors.push('Unexpected request ' + r.url())
  })
  await page.addInitScript(() => {
    window.sent = []
    const port = Object.assign(new EventTarget(), {
      id: 'test',
      name: 'Test MIDI',
      state: 'connected',
      clear: () => window.sent.push('clear'),
      send: (bytes) => window.sent.push([...bytes]),
    })
    const access = Object.assign(new EventTarget(), {
      inputs: new Map(),
      outputs: new Map([[port.id, port]]),
    })
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access })
    // Read the existing master meter without adding an audio connection.
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (...args) {
      if (
        this instanceof AnalyserNode &&
        args[0] === this.context.destination &&
        this.context instanceof AudioContext
      )
        window.meter = this
      return connect.apply(this, args)
    }
    window.peak = () => {
      if (!window.meter) return -1
      const samples = new Float32Array(window.meter.fftSize)
      window.meter.getFloatTimeDomainData(samples)
      return Math.max(...samples.map(Math.abs))
    }
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const state = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)))
  const slot = () => page.evaluate(() => JSON.parse(localStorage.getItem('wirelude.project.slot.7')))
  const shelf = () => page.evaluate(() => JSON.parse(localStorage.getItem('wirelude:shelf')))
  const menu = async (name) => {
    await page.locator('.project-open').click()
    await page.locator('.project-menu').getByRole('button', { name, exact: true }).click()
  }
  const command = async (name) => {
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await palette.getByRole('combobox').fill(name)
    await palette.getByRole('option', { name, exact: true }).click()
    await palette.waitFor({ state: 'hidden' })
  }
  const setNumber = async (input, value) => {
    await input.fill(String(value))
    await input.press('Enter')
    await page.waitForFunction(() => document.activeElement?.tagName !== 'INPUT')
  }
  const tempo = page.locator('.readouts input[type=number]')
  const closeSlots = () => page.locator('dialog .modal-title button').click()
  await page.goto(file)
  await page.locator('.lanes').waitFor()
  await setNumber(tempo, 137)
  const original = await state()
  assert.equal(original.project.bpm, 137)
  await menu('Project slots')
  assert.equal(await page.locator('.slots .slot-open:disabled').count(), 8)
  await button('Save slot 8').click()
  assert.deepEqual(await slot(), original.project)
  assert.deepEqual(await state(), original, 'Saving a slot cannot push history')
  await closeSlots()
  await setNumber(tempo, 111)
  const edited = await state()
  await page.reload()
  await page.locator('.lanes').waitFor()
  await command('Project slots')
  await button('Load slot 8').click()
  await page.locator('.slots').waitFor({ state: 'hidden' })
  const loaded = await state()
  assert.deepEqual(loaded.project, original.project)
  assert.equal(loaded.revision, edited.revision + 1)
  assert.equal(await tempo.inputValue(), '137')
  await button('Undo').click()
  assert.deepEqual((await state()).project, edited.project)
  assert.equal(await tempo.inputValue(), '111')
  await menu('Project slots')
  const before = await state()
  await button('Save slot 8').click()
  assert.deepEqual(await slot(), original.project, 'Replacement requires a second click')
  await button('Save slot 8').click()
  assert.deepEqual(await slot(), edited.project)
  await button('Delete slot 8').click()
  assert.deepEqual(await slot(), edited.project, 'Deletion requires a second click')
  await button('Delete slot 8').click()
  assert.equal(await slot(), null)
  assert.ok(await button('Load slot 8').isDisabled())
  assert.deepEqual(await state(), before)
  await closeSlots()
  console.log('Project slots · menu, palette, persistence, confirmed overwrite/delete and undo passed')

  await page.locator('.pt-enter').click()
  await button('Enable routing').click()
  const initial = await state()
  async function snapshot(name) {
    await button('Patches').click()
    page.once('dialog', (d) => d.accept(name))
    await button('Save snapshot').click()
    await button('Close patches').click()
    assert.equal((await shelf()).at(-1).name, name)
  }
  await snapshot('Bright')
  assert.deepEqual(await state(), initial)
  // Exercise normal project import as well as the snapshot UI. Both saved
  // patches differ on three gains. Only one is free in the receiving patch.
  async function openCopy(project) {
    const ready = page.waitForEvent('filechooser')
    await menu('Open JSON file')
    await (
      await ready
    ).setFiles({
      name: 'fixture.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)),
    })
    await button('Open copy').click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
  }
  const altered = structuredClone(initial.project)
  const at = (p, id) => p.patch.nodes.find((n) => n.id === id)
  for (const id of ['mix', 'track0', 'track1']) at(altered, id).params.gain = 0.2
  await openCopy(altered)
  await snapshot('Quiet')
  const receiving = structuredClone(altered)
  at(receiving, 'mix').name = 'Bus to keep'
  at(receiving, 'mix').x += 22
  at(receiving, 'track0').automation = { gain: [{ step: 1, value: 0.6 }] }
  receiving.patch.nodes.push({ kind: 'lfo', id: 'mod', x: 600, y: 20, params: {} })
  receiving.patch.cables.push({ from: 'mod', to: 'track1', port: '@gain', amount: 0.1 })
  await openCopy(receiving)
  const base = await state()
  await page.reload()
  await page.locator('.pt-stage').waitFor()
  await button('Patches').click()
  await page.locator('.pt-shelf summary').filter({ hasText: 'Blend snapshots' }).click()
  const blend = button('Apply blend')
  const a = page.getByLabel('Snapshot A', { exact: true }),
    b = page.getByLabel('Snapshot B', { exact: true })
  await a.selectOption({ label: 'Quiet' })
  await b.selectOption({ label: 'Quiet' })
  assert.ok(await blend.isDisabled(), 'Identical snapshots do not create history')
  await a.selectOption({ label: 'Bright' })
  await page.getByLabel('Snapshot mix', { exact: true }).fill('25')
  assert.deepEqual(await state(), base, 'Moving the mix slider only previews a change')
  await blend.click()
  const applied = await state(),
    expected = structuredClone(base.project)
  at(expected, 'mix').params.gain = 0.8
  assert.deepEqual(applied.project, expected, 'Do not change automation, wired gains, positions or cables')
  assert.equal(applied.revision, base.revision + 1)
  await button('Close patches').click()
  await button('Undo').click()
  assert.deepEqual((await state()).project, base.project)
  console.log(
    'Blend snapshots · stored A/B, 25% gain interpolation, protected values and one-step undo passed',
  )

  await page.locator('.pt-search input').fill('MIDI output')
  await button('Add MIDI output').click()
  await button('Enable Web MIDI').click()
  await page.getByLabel('MIDI output', { exact: true }).selectOption('test')
  const prior = await state()
  const release = Array.from({ length: 16 }, (_, i) => [64, 120, 123].map((cc) => [176 + i, cc, 0])).flat()
  for (const trigger of ['button', 'F8', 'palette']) {
    await button('Play').click()
    await page.waitForFunction(
      () => window.peak() > 0.0001 && document.querySelector('.clock').textContent !== '01.01.01',
    )
    await page.evaluate(() => {
      window.sent = []
    })
    if (trigger === 'button') await button('Panic').click()
    else if (trigger === 'F8') await page.keyboard.press('F8')
    else await command('Panic')
    await button('Play').waitFor()
    await page.waitForFunction(() => window.peak() === 0)
    assert.equal(await page.locator('.clock').textContent(), '01.01.01', trigger)
    const sent = await page.evaluate(() => window.sent)
    const cleared = sent.lastIndexOf('clear')
    assert.ok(cleared >= 0, trigger + ' must clear scheduled MIDI')
    assert.deepEqual(sent.slice(cleared + 1, cleared + 49), release, trigger)
    assert.deepEqual(await state(), prior, 'Panic must not alter the project or consume undo')
  }
  await button('Undo').click()
  assert.deepEqual((await state()).project, base.project, 'Undo still removes the last user edit')
  assert.deepEqual(errors, [])
  console.log(
    'Panic · footer, F8 and palette stopped real audio and released 16 simulated MIDI channels in',
    channel,
    browser.version(),
  )
} finally {
  await browser.close()
}

import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const source = await build({
  write: false,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {catalog} from './src/acoustic-catalog.ts'
import {prepareAcoustic,createAcoustic} from './src/voices-acoustic.ts'
import {makeNode} from './src/patch.ts'
import {demoProject} from './src/demo.ts'
import {instrument,exportWav} from './src/audio.ts'
import {soundPreview} from './src/soundPreview.ts'
import {factorySounds} from './src/sounds.ts'
window.testRig={catalog,prepareAcoustic,createAcoustic,makeNode,demoProject,instrument,exportWav,soundPreview,factorySounds}`,
  },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio'],
  headless: true,
})
try {
  const page = await browser.newPage({
    offline: true,
    locale: 'en-US',
    viewport: { width: 1440, height: 900 },
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url())
  })
  page.setDefaultTimeout(12000)
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#sounds')
  await page.addScriptTag({ content: source.outputFiles[0].text })
  const report = await page.evaluate(async () => {
    const {
      catalog,
      prepareAcoustic,
      createAcoustic,
      makeNode,
      demoProject,
      instrument,
      exportWav,
      soundPreview,
      factorySounds,
    } = window.testRig
    const check = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const rms = (x, from = 0, to = x.length) => {
      let sum = 0
      for (let i = from; i < to; i++) sum += x[i] ** 2
      return Math.sqrt(sum / (to - from))
    }
    const power = (x, f, sr) => {
      let a = 0,
        b = 0
      for (let i = Math.floor(sr * 0.06); i < sr * 0.4; i++) {
        a += x[i] * Math.sin((i * 2 * Math.PI * f) / sr)
        b += x[i] * Math.cos((i * 2 * Math.PI * f) / sr)
      }
      return Math.hypot(a, b) / sr
    }
    const ctx = (seconds = 1, sr = 48000) => new OfflineAudioContext(2, Math.ceil(seconds * sr), sr)
    const play = async (index, pitch, notes, seconds = 1, sr = 48000, overrides = {}) => {
      const context = ctx(seconds, sr)
      await prepareAcoustic(context, index)
      const sound = createAcoustic(
        context,
        makeNode('acoustic', 'x', 0, 0, { instrument: index, release: 0.08, ...overrides }).params,
      )
      sound.output.connect(context.destination)
      for (const [t, d, v] of notes) sound.trigger(t, d, pitch, v)
      const data = (await context.startRendering()).getChannelData(0)
      sound.dispose()
      return data
    }
    const data = []
    let worst = 1,
      peak = 0,
      entries = 0
    for (const [index, bank] of catalog.entries()) {
      const env = ctx()
      const [zones, duplicate] = await Promise.all([
        prepareAcoustic(env, index),
        prepareAcoustic(ctx(), index),
      ])
      check(zones === duplicate, 'deduplicated decode')
      const all = Array.from(zones.values()).flat()
      check(all.length === bank.zones.length, 'missing zone ' + bank.id)
      for (const { root, layer, take, buffer, loopStart, loopEnd } of all) {
        const key = bank.id + ' ' + root + '/' + layer + '/' + take
        check(buffer.numberOfChannels === 2 && buffer.sampleRate === 44100, key)
        check(
          !loopEnd || (loopStart > 0 && loopEnd > loopStart && loopEnd < buffer.duration),
          key + ' sustain loop',
        )
        for (let ch = 0; ch < 2; ch++) {
          const x = buffer.getChannelData(ch)
          const energy = rms(x, 0, Math.min(22050, x.length))
          check(energy > 0.0006 && energy < 0.65, 'silent or excessive level ' + key)
          worst = Math.min(worst, energy)
          for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
        }
      }
      entries += all.length
      const pitch = all[Math.floor(all.length / 2)].root
      const loop = all.some((z) => z.loopEnd)
      const x = await play(index, pitch, [[0, loop ? 3.25 : 0.53, 0.75]], loop ? 3.6 : 1)
      check(rms(x) > 0.001 && rms(x, x.length - 4000) < 0.00001, bank.id + ' level/release')
      if (loop) {
        const off = await play(index, pitch, [[0, 3.25, 0.75]], 3.6, 48000, { loop: 0 })
        check(
          rms(x, 48000 * 3.1, 48000 * 3.22) > 0.002 && rms(off, 48000 * 3.1, 48000 * 3.22) < 0.0001,
          bank.id + ' looped sustain',
        )
      }
      const track = {
        ...demoProject().tracks[2],
        acoustic: index + 1,
        attack: 0.002,
        release: 0.23,
        notes: [{ pitch, length: 4, step: 0, velocity: 0.8 }],
      }
      const dry = (await instrument(track, 120, 24000)).getChannelData(0)
      check(rms(dry, 0, 12000) > 0.001 && rms(dry, 24000) < 1e-6, bank.id + ' rack')
      data.push([bank.id, zones.size, all.length])
    }
    check(
      entries === 335 && Number.isFinite(peak) && peak <= 1.001,
      'recordings ' + entries + ' peak ' + peak,
    )
    const levels = []
    for (const sr of [24000, 44100, 48000, 96000]) {
      const tones = []
      for (const v of [0.2, 0.565, 0.93]) {
        const x = await play(0, 69, [[0, 0.53, v]], 1, sr)
        const volume = rms(x, 0, Math.round(sr * 0.5))
        check(power(x, 440, sr) > power(x, 415.3, sr) * 3, 'piano A4 ' + sr)
        tones.push({ x, volume })
      }
      check(tones[0].volume < tones[1].volume && tones[1].volume < tones[2].volume, 'velocity dynamics')
      const difference = rms(tones[0].x.map((v, i) => v / tones[0].volume - tones[2].x[i] / tones[2].volume))
      check(difference > 0.1, 'timbre changes independently of gain')
      levels.push([sr, ...tones.map((t) => t.volume)])
    }
    for (const index of [1, 7]) {
      const notes = [
        [0, 0.27, 0.86],
        [0.5, 0.27, 0.86],
      ]
      const root = index === 1 ? 40 : 45
      const spread = (x) => rms(x.slice(0, 22000).map((v, i) => v - x[24000 + i]))
      check(spread(await play(index, root, notes)) > 0.005, 'alternating ' + index)
      check(spread(await play(index, root, notes, 1, 48000, { alternate: 0 })) < 0.0001, 'fixed take')
    }
    const project = demoProject()
    project.tracks[2].notes = [{ step: 0, pitch: 69, length: 4, velocity: 0.8 }]
    project.patch = {
      bars: 1,
      nodes: [
        makeNode('trackNotes', 'seq', 0, 0, { track: 2 }),
        makeNode('acoustic', 'piano', 100, 0),
        makeNode('output', 'out', 380, 0),
      ],
      cables: [
        { from: 'seq', to: 'piano', port: 'events' },
        { from: 'piano', to: 'out', port: 'audio' },
      ],
    }
    const wav = async () => new Int16Array(await (await exportWav(project)).arrayBuffer(), 44)
    const baseline = await wav()
    check(rms(baseline) > 80, 'offline project')
    project.patch.nodes[1].bypass = true
    check(rms(await wav()) === 0, 'bypass')
    const audible = []
    for (const name of ['analogTape', 'convolutionRoom', 'stereoSpace', 'mastering']) {
      const n = makeNode(name, 'fx', 0, 0, factorySounds(name)[0].set)
      const render = async (dry) =>
        (await soundPreview(n, 120, false, 48000, 57, dry, 0.8, 0)).getChannelData(0)
      const a = await render(true),
        b = await render(false)
      const delta = rms(a.map((v, i) => v - b[i]))
      check(rms(a) > 0.0003 && rms(b) > 0.0003 && delta > 1e-5, name + ' on piano')
      audible.push([name, delta])
    }
    return { data, entries, worst, peak, levels, audible }
  })
  console.log('Recorded instruments', report)
  const manifest = JSON.parse(readFileSync('public/instruments/manifest.json', 'utf8'))
  for (const [name, , count] of report.data) assert.equal(count, manifest.files[name + '.ogg'].notes)
  const keyboard = page.locator('.sl-keys')
  assert.equal(await keyboard.locator('button').count(), 24)
  const path = page.locator('.sl-monitor > svg path')
  await keyboard.locator('[aria-label="C4"]').click()
  await page.waitForFunction(
    () => document.querySelector('.sl-monitor > svg path')?.getAttribute('d')?.length > 100,
  )
  const before = await path.getAttribute('d')
  await page.locator('.sl-velocity select').selectOption('24')
  await page.waitForFunction((old) => {
    const d = document.querySelector('.sl-monitor > svg path')?.getAttribute('d')
    return d?.length > 100 && d !== old
  }, before)
  await page.keyboard.press('Escape')
  const select = page.getByRole('combobox', { name: 'Instrument preset' })
  await select.waitFor()
  const read = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)))
  const track = async () => (await read()).project.tracks.find((t) => t.id === 'bass')
  const base = await page.evaluate(() => window.testRig.demoProject().tracks.find((t) => t.id === 'bass'))
  for (let i = 0; i < 10; i++) {
    await select.selectOption(String(6 + i))
    await page.waitForFunction(
      (a) =>
        JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.tracks.some(
          (t) => t.acoustic === a,
        ),
      i + 1,
    )
    const t = await track()
    assert.equal(t.acoustic, i + 1)
    assert.deepEqual(t.notes, base.notes)
    assert.equal(t.volume, base.volume)
    assert.equal(t.pan, base.pan)
  }
  await select.selectOption('0')
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.tracks.some(
      (t) => t.acoustic === 0,
    ),
  )
  await page.keyboard.press('Control+z')
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.tracks.some(
      (t) => t.acoustic === 10,
    ),
  )
  assert.deepEqual(errors, [])
  console.log('Portable preview velocity, rack switches and undo passed without a network.')
} finally {
  await browser.close()
}

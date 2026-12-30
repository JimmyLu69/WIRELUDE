import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const bundle = await build({
  stdin: {
    contents: `
 import {soundPreview} from './src/soundPreview.ts'
 import {factorySounds} from './src/sounds.ts'
 import {specs,makeNode} from './src/patch.ts'
 import {createVoice} from './src/voices.ts'
 window.lab={soundPreview,factorySounds,specs,makeNode,createVoice}`,
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  platform: 'browser',
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
try {
  const p = await browser.newPage({ offline: true, locale: 'en-US', viewport: { width: 1460, height: 900 } })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(pathToFileURL(resolve('dist/Wirelude.html')).href)
  await p.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await p.evaluate(async () => {
    const { soundPreview, factorySounds, specs, makeNode, createVoice } = window.lab
    const check = (ok, msg) => {
      if (!ok) throw Error(msg)
    }
    let count = 0,
      low = Infinity,
      high = 0,
      peak = 0
    const rms = (data, from = 0, to = data.length) =>
      Math.sqrt(data.subarray(from, to).reduce((s, v) => s + v * v, 0) / (to - from))
    for (const kind of Object.keys(specs)) {
      const previous = []
      for (const sound of factorySounds(kind)) {
        const audio = await soundPreview(makeNode(kind, 'x', 0, 0, sound.set), 120)
        const left = audio.getChannelData(0),
          right = audio.getChannelData(1)
        const amp = Math.hypot(rms(left, 0, 48000), rms(right, 0, 48000)) / Math.SQRT2
        check(amp > 0.001 && amp <= 0.0751, kind + ' ' + sound.name + ' RMS ' + amp)
        high = Math.max(high, amp)
        low = Math.min(low, amp)
        const xs = []
        for (let i = 0; i < audio.length; i++) {
          peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
          if (i % 64 === 0) xs.push(left[i], right[i])
        }
        for (const ref of previous) {
          const delta = xs.reduce((a, b, i) => a + (b - ref[i]) ** 2, 0) / xs.length
          check(delta > 1e-10, kind + ' inaudible preset difference: ' + sound.name + ' ' + delta)
        }
        previous.push(xs)
        count++
      }
    }
    check(peak <= 0.50001, 'peak ' + peak)
    const cases = []
    for (const rate of [24000, 44100, 48000, 96000]) {
      const render = async (params, note = {}) => {
        const ctx = new OfflineAudioContext(2, rate, rate)
        const voice = createVoice(
          ctx,
          makeNode('oscillator', 'voice', 0, 0, {
            wave: 0,
            unison: 1,
            attack: 0.001,
            decay: 0.03,
            sustain: 1,
            release: 0.05,
            cutoff: 9000,
            resonance: 0.707,
            ...params,
          }),
        )
        voice.output.connect(ctx.destination)
        voice.trigger(0, 0.8, 69, 0.8, note)
        const out = await ctx.startRendering()
        voice.dispose()
        return [out.getChannelData(0), out.getChannelData(1)]
      }
      const power = (x, hz, from = 0.1, n = 0.5) => {
        let a = 0,
          b = 0
        for (let i = Math.round(from * rate); i < Math.round((from + n) * rate); i++) {
          const w = (2 * Math.PI * hz * i) / rate
          a += x[i] * Math.cos(w)
          b += x[i] * Math.sin(w)
        }
        return (Math.hypot(a, b) * 2) / (n * rate)
      }
      const [base] = await render({})
      const [square] = await render({ wave: 3 })
      const [pulse] = await render({ wave: 3, pulseWidth: 0.25 })
      const [sync] = await render({ sync: 1, syncRatio: 3 })
      const [shuffled] = await render({ shuffle: 0.35 })
      const [left, right] = await render({ unison: 8, width: 1, spread: 25 })
      const [closed] = await render({
        wave: 2,
        filterEnv: 1,
        filterAttack: 0.001,
        filterDecay: 0.22,
        filterSustain: 0,
        floor: 90,
      })
      const [wheel] = await render({ cutoff: 650 }, { wheel: 1 })
      const [classic] = await render({ unison: 0, spread: 0 })
      const a = power(base, 440),
        sym = power(square, 880),
        asym = power(pulse, 880)
      check(a > 0.13 && power(base, 439) < a * 0.7 && power(base, 441) < a * 0.7, 'pitch ' + a)
      check(asym > 0.08 && sym < asym * 0.02, 'PWM ' + sym + '/' + asym)
      check(power(sync, 1320) > a * 0.9 && power(sync, 440) < a * 0.02, 'sync')
      check(power(shuffled, 220) > 0.03, 'two-period shuffle')
      check(rms(left.map((v, i) => v - right[i])) > 0.02, 'unison stereo')
      check(power(closed, 440, 0.01, 0.1) > power(closed, 440, 0.4, 0.1) * 8, 'filter envelope')
      check(rms(wheel) < rms(base) * 0.1, 'per-note wheel cutoff')
      check(rms(base, Math.floor(rate * 0.9)) < 0.00001 && rms(classic) > 0.1, 'tail or legacy')
      cases.push([rate, a, asym, sym])
    }
    return { count, low, high, peak, cases }
  })
  assert.ok(result.count >= 93)
  console.log('Factory sounds and oscillator harmonics', result)
  await p.goto(pathToFileURL(resolve('dist/Wirelude.html')).href)
  p.setDefaultTimeout(6500)
  const button = (name) => p.getByRole('button', { name, exact: true }).first()
  const read = () =>
    p.evaluate(() => JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)))
  await button('Patch').click()
  await button('Patches').click()
  await button('Keys + lead → Synth → Reverb').click()
  await p.locator('[data-kind=oscillator]').first().click()
  const picker = p.locator('.sounds')
  await picker.waitFor()
  const baseline = await read()
  await picker.getByRole('button', { name: 'Next preset' }).click()
  await picker.getByRole('button', { name: 'Preview', exact: true }).click()
  await picker.locator('button[aria-pressed=true]').waitFor()
  await p.waitForTimeout(260)
  assert.equal(await picker.locator('[role=alert]').count(), 0)
  await p.keyboard.press('F8')
  await picker.locator('button[aria-pressed=true]').waitFor({ state: 'detached' })
  await picker.getByRole('button', { name: 'Original', exact: true }).click()
  await picker.locator('button[aria-pressed=true]').waitFor()
  await picker.getByRole('checkbox').uncheck()
  await picker.locator('button[aria-pressed=true]').waitFor({ state: 'detached' })
  assert.deepEqual(await read(), baseline)
  await picker.getByRole('button', { name: 'Apply', exact: true }).click()
  await p.waitForFunction(() =>
    JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.patch.nodes.some(
      (n) => n.kind === 'oscillator' && n.params.unison === 3,
    ),
  )
  const changed = await read()
  assert.equal(changed.undo.length, baseline.undo.length + 1)
  assert.deepEqual(changed.project.patch.cables, baseline.project.patch.cables)
  await button('Undo').click()
  await p.waitForFunction(() =>
    JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.patch.nodes.some(
      (n) => n.kind === 'oscillator' && n.params.unison === 2,
    ),
  )
  assert.deepEqual((await read()).project, baseline.project)
  await p.locator('.sound-toggle').click()
  const grid = p.locator('.sl-grid button')
  const trace = () =>
    p.waitForFunction(() => document.querySelector('.sl-monitor > svg path')?.getAttribute('d')?.length > 100)
  await grid.first().waitFor()
  assert.equal(await grid.count(), 39)
  await grid.filter({ hasText: 'Seven skies' }).click()
  await trace()
  await p.keyboard.press('F8')
  await p.locator('.sl-monitor button[aria-label=Play]').waitFor()
  await p.locator('.sl-filter button').last().click()
  assert.equal(await grid.count(), 54)
  await grid.filter({ hasText: 'Blue hall' }).click()
  await trace()
  const wave = p.locator('.sl-monitor > svg path')
  const wet = await wave.getAttribute('d')
  await p.locator('.sl-controls button').first().click()
  await p.waitForFunction((prev) => {
    const d = document.querySelector('.sl-monitor > svg path')?.getAttribute('d')
    return d?.length > 100 && d !== prev
  }, wet)
  await p.locator('.sl-controls button').last().click()
  await p.waitForFunction(
    (prev) => document.querySelector('.sl-monitor > svg path')?.getAttribute('d') === prev,
    wet,
  )
  assert.deepEqual((await read()).project, baseline.project)
  await p.setViewportSize({ width: 390, height: 808 })
  assert.ok(
    await p
      .locator('.sound-library')
      .evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth),
  )
  await p.locator('.sl-add .primary').click()
  await p.waitForFunction(() =>
    JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.patch.nodes.some(
      (n) => n.kind === 'freeverb' && n.params.mode === 1 && n.params.room === 0.89,
    ),
  )
  const added = await read()
  assert.equal(added.undo.length, baseline.undo.length + 1)
  assert.equal(added.project.patch.nodes.length, baseline.project.patch.nodes.length + 1)
  await p.setViewportSize({ width: 1460, height: 900 })
  await button('Undo').click()
  await p.waitForFunction(
    (count) =>
      JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname)).project.patch.nodes
        .length === count,
    baseline.project.patch.nodes.length,
  )
  assert.deepEqual((await read()).project, baseline.project)
  await p.goto(pathToFileURL(resolve('dist/Wirelude.html')).href + '#sounds')
  await grid.first().waitFor()
  await p.keyboard.press('Escape')
  await grid.first().waitFor({ state: 'detached' })
  assert.equal(new URL(p.url()).hash, '')
  assert.deepEqual(errors, [])
  console.log('Offline A/B, monitor stop, apply and undo passed.')
} finally {
  await browser.close()
}

// node tests/voices.browser.mjs — no server, network requests, microphone or audio device.
import assert from 'node:assert/strict'
import { build } from 'vite'
import { chromium } from 'playwright'

const bundles = await build({
  configFile: false,
  logLevel: 'silent',
  build: { write: false, lib: { entry: 'src/voices.ts', name: 'Voices', formats: ['iife'] } },
})
const script = [bundles].flat()[0].output.find((chunk) => chunk.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate(
    (b) => {
      const data = document.createElement('script')
      data.type = 'audio/ogg'
      data.id = 'instrument-upright'
      data.textContent = b
      document.head.append(data)
    },
    (await import('node:fs')).readFileSync('public/instruments/upright.ogg').toString('base64'),
  )
  await page.addScriptTag({ content: script })
  const report = await page.evaluate(async () => {
    const { voiceSpecs, sourceSpecs, modSpecs, sampleKinds, createVoice } = window.Voices
    const specs = { ...voiceSpecs, ...sourceSpecs, ...modSpecs }
    const rate = 48000
    async function render(
      kind,
      overrides = {},
      missing = false,
      offset = 0,
      pitch = 67,
      expression = {},
      channel = 0,
    ) {
      const ctx = new OfflineAudioContext(2, Math.floor(rate * 0.46), rate)
      const spec = specs[kind]
      const params = Object.fromEntries(Object.entries(spec.params).map(([key, p]) => [key, p.initial]))
      Object.assign(params, overrides)
      let sample
      if (sampleKinds.includes(kind) && !missing) {
        // A broadband test signal, entirely in memory.
        sample = ctx.createBuffer(2, rate, rate)
        for (let ch = 0; ch < 2; ch++) {
          const channel = sample.getChannelData(ch)
          for (let i = 0; i < rate; i++) channel[i] = 0.35 * Math.sin(i * (0.032 + ch * 0.02 + i * 0.000002))
        }
      }
      if (kind === 'acoustic') await window.Voices.prepareAcoustic(ctx, params.instrument)
      const u = createVoice(ctx, { id: 'n', kind, params, x: 0, y: 0 }, sample, 120, 0.02, offset)
      const check = (ok, msg) => {
        if (!ok) throw new Error(kind + ': ' + msg)
      }
      check(u.output, 'missing output')
      u.scheduleCycle?.(0.02, offset)
      for (const target of spec.modulatable) {
        check(u.params[target] instanceof AudioParam, 'missing modulation target ' + target)
        check(Math.abs(u.params[target].value - params[target]) < 0.001, 'wrong initial ' + target)
      }
      for (const port of spec.inputs ?? []) {
        if (port === 'events') {
          check(typeof u.trigger === 'function', 'missing note trigger')
          u.trigger(0.04, 0.2, pitch, 0.7, { pressure: 0.4, wheel: 0.65, ...expression })
        } else if (kind === 'vinylControl') {
          const test = ctx.createBufferSource()
          test.buffer = ctx.createBuffer(2, ctx.length, rate)
          const left = test.buffer.getChannelData(0)
          const right = test.buffer.getChannelData(1)
          for (let i = 0; i < left.length; i++) {
            left[i] = Math.cos((2 * Math.PI * 1000 * i) / rate)
            right[i] = Math.sin((2 * Math.PI * 1000 * i) / rate)
          }
          test.connect(u.input)
          test.start()
        } else {
          const fixed = ctx.createConstantSource()
          fixed.offset.value = port === 'side' ? 0.125 : 0.5
          fixed.connect(port === 'side' ? u.side : u.input)
          fixed.start(0.03)
        }
      }
      u.output.connect(ctx.destination)
      const buf = await ctx.startRendering()
      u.dispose()
      u.dispose()
      const audio = buf.getChannelData(channel)
      let peak = 0
      for (const x of audio) peak = Math.max(peak, Math.abs(x))
      check(Number.isFinite(peak), 'NaN or infinity')
      check(
        missing || (expression.pan === 1 && !channel) ? peak < 0.000001 : peak > 0.000001,
        'unexpected peak ' + peak,
      )
      if (kind in modSpecs) check(peak <= 1.00001, 'out of range')
      if (kind in voiceSpecs) check(!audio.slice(0, rate * 0.039).some((x) => x !== 0), 'note began early')
      return audio
    }
    for (const kind of Object.keys(specs)) await render(kind)
    for (const kind of sampleKinds) await render(kind, {}, true)
    for (const pitch of [36, 38, 39, 42, 46, 56]) await render('drumSynth', {}, false, 0, pitch)
    const seq = await render('controlSequencer', {}, false, 2)
    // A 120 BPM bar lasts two seconds. With a half-step offset, the first
    // pulse at 40 ms should hold the position reached 20 ms after transport start.
    const position = await render('dataProvider', { metric: 5 }, false, 0.5)
    const sampled = await render('dataProvider', { metric: 5, sample: 1 }, false, 0.5)
    const envelope = await render('envelope', { release: 0.04 })
    const random = await render('sampleHold', { rate: 10 })
    const repeat = await render('sampleHold', { rate: 10 })
    const blend = await render('mult')
    const reversed = await render('sampler', { reverse: 1, loop: 1 })
    const normal = await render('sampler', { reverse: 0, loop: 1 })
    const vinyl = await render('vinylControl')
    const pressure = await render('pressureToCV')
    const wheel = await render('modWheelToCV')
    const bent = await render('oscillator', {}, false, 0, 67, {
      bend: 12,
      bendStart: -7,
      bendTime: 80,
      vibrato: 0.1,
      vibratoRate: 4,
    })
    const plain = await render('oscillator')
    await render('oscillator', {}, false, 0, 67, { pan: 1 }, 0)
    await render('oscillator', {}, false, 0, 67, { pan: 1 }, 1)
    return {
      count: Object.keys(specs).length,
      noSample: sampleKinds.length,
      nextStep: seq[rate * 0.1],
      position: [position[rate * 0.1], sampled[rate * 0.03], sampled[rate * 0.1], sampled[rate * 0.4]],
      multiplication: blend[rate * 0.1],
      released: envelope.slice(rate * 0.35).every((x) => Math.abs(x) < 1e-6),
      repeatable: random.every((v, i) => repeat[i] === v),
      reverse: reversed.some((v, i) => Math.abs(normal[i] - v) > 0.01),
      vinyl: vinyl[rate * 0.35],
      pressure: pressure[rate * 0.1],
      wheel: wheel[rate * 0.1],
      pitchChanged: bent.some((v, i) => Math.abs(plain[i] - v) > 0.01),
    }
  })
  assert.deepEqual(errors, [])
  assert.ok(Math.abs(report.nextStep - 0.5) < 0.0001)
  const expectedPosition = [0.07125, 0.03125, 0.04125, 0.04125]
  assert.ok(expectedPosition.every((v, i) => Math.abs(v - report.position[i]) < 0.00001))
  assert.ok(Math.abs(report.multiplication - 0.0625) < 0.0001)
  assert.ok(report.released && report.repeatable && report.reverse)
  assert.ok(report.pitchChanged)
  assert.ok(Math.abs(report.vinyl - 0.5) < 0.01)
  assert.ok(Math.abs(report.pressure - 0.4) < 0.00001)
  assert.ok(Math.abs(report.wheel - 0.65) < 0.00001)
  console.log(report)
} finally {
  await browser.close()
}

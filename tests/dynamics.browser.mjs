// Independent closed-form tests for the Reference paths. No project, network,
// audio hardware, test recordings or upstream checkout required.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

export const rates = [24000, 44100, 48000, 96000]
export const compressor = {
  mode: 1,
  drive: 1,
  threshold: -24,
  ratio: 4,
  autoGain: 1,
  makeup: 1,
  mix: 1,
  lookahead: 3,
  knee: 0,
  attack: 0.0001,
  release: 0.1,
}
export const delay = {
  mode: 1,
  time: 1 / 128,
  sync: 0,
  feedback: 0.5,
  tone: 20000,
  mix: 1,
  direct: 1,
  repeat: 1,
  accept: 1,
  cross: 0,
  invert: 0,
}
export const stereo = (n, points = []) => {
  const data = new Float32Array(n * 2)
  for (const [index, left = 0, right = 0] of points) {
    data[index] = left
    data[n + index] = right
  }
  return data
}
export async function withDynamics(test) {
  const { outputFiles } = await build({
    entryPoints: ['src/effects.ts'],
    format: 'iife',
    globalName: 'dynamics',
    bundle: true,
    write: false,
  })
  const browser = await chromium.launch({
    channel: process.env.WIRELUDE_BROWSER || process.env.BROWSER || 'chrome',
    args: ['--mute-audio'],
  })
  try {
    const page = await browser.newPage({ offline: true })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('./effects-host.html', import.meta.url).href)
    await page.addScriptTag({ content: outputFiles[0].text })
    const render = async ({ kind, rate, data, params, events = [], bpm = 120 }) => {
      const b64 = await page.evaluate(
        async ({ kind, rate, params, events, bpm, bytes }) => {
          const pcm = new Float32Array(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)).buffer)
          const frames = pcm.length / 2
          const ctx = new OfflineAudioContext(2, frames, rate)
          await dynamics.prepareEffects(ctx)
          const unit = dynamics.createEffect(ctx, { id: 'check', kind, params }, bpm)
          if (!(unit.output instanceof AudioWorkletNode)) throw Error('Expected worklet: ' + kind)
          const source = ctx.createBufferSource()
          source.buffer = ctx.createBuffer(2, frames, rate)
          for (let i = 0; i < 2; i++)
            source.buffer.copyToChannel(pcm.subarray(frames * i, frames * (i + 1)), i)
          source.connect(unit.input)
          unit.output.connect(ctx.destination)
          for (const [frame, delta] of events) {
            for (const [key, value] of Object.entries(delta))
              unit.params[key].setValueAtTime(value, frame / rate)
          }
          source.start()
          try {
            const result = await ctx.startRendering()
            for (let i = 0; i < 2; i++) pcm.set(result.getChannelData(i), frames * i)
            const out = new Uint8Array(pcm.buffer)
            let text = ''
            for (let i = 0; i < out.length; i += 16384)
              text += String.fromCharCode(...out.subarray(i, i + 16384))
            return btoa(text)
          } finally {
            unit.dispose()
          }
        },
        {
          kind,
          rate,
          params,
          events,
          bpm,
          bytes: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
        },
      )
      const raw = Buffer.from(b64, 'base64')
      const out = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4)
      assert.equal(out.length, data.length)
      assert.ok(out.every(Number.isFinite))
      assert.deepEqual(errors, [])
      return out
    }
    await test(render)
  } finally {
    await browser.close()
  }
}

const close = (actual, expected, name, epsilon = 2e-6) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, name + ' ' + actual + ' vs ' + expected)
async function dynamicsChecks(render, rate) {
  const comp = (data, params) =>
    render({ kind: 'compressor', rate, data, params: { ...compressor, ...params } })
  const echo = (data, params, events) =>
    render({ kind: 'delay', rate, data, params: { ...delay, ...params }, events })
  const n = 8192
  // One side carries a sustained quiet probe. The loud side drives gain on
  // both channels, then disappears. Evaluate the exact two exponential segments
  // at independent times rather than simulating the detector sample by sample.
  const key = stereo(n)
  const start = 256,
    end = 3072
  key.fill(0.015625, 0, n)
  key.fill(-0.75, n + start, n + end)
  const gain = 10 ** (9 / 20)
  const over = 24 + 20 * Math.log10(0.75)
  const attack = 0.004,
    release = 0.018
  const charging = (t) => over * (1 - Math.exp(-t / (rate * attack)))
  const envelope = (i) =>
    i < start
      ? 0
      : i < end
        ? charging(i - start + 1)
        : charging(end - start) * Math.exp(-(i - end + 1) / (rate * release))
  const linked = await comp(key, { lookahead: 0, attack, release })
  const manual = await comp(key, { lookahead: 0, attack, release, autoGain: 0, makeup: 0.63, mix: 0.4 })
  for (const i of [
    0,
    start - 1,
    start,
    start + 1,
    start + 127,
    start + 256,
    end - 1,
    end,
    end + 512,
    n - 1,
  ]) {
    const reduction = 10 ** ((-0.75 * envelope(i)) / 20)
    close(linked[i], key[i] * reduction * gain, 'linked left')
    close(linked[n + i], key[n + i] * reduction * gain, 'linked right')
    close(manual[i], key[i] * (0.6 + 0.4 * 0.63 * reduction), 'manual level')
  }
  // A 24 dB-over-threshold impulse, including its exact first attack step.
  const impulses = stereo(n, [
    [17, 1, -0.25],
    [n - 260, 0.5, 1],
  ])
  const immediate = await comp(impulses, { lookahead: 0 })
  close(immediate[17], 10 ** ((9 - 18 * (1 - Math.exp(-1 / (0.0001 * rate)))) / 20), 'transient')
  const offset = Math.floor(0.003 * rate)
  const ahead = await comp(impulses, {})
  assert.equal(
    ahead.findIndex((x) => x !== 0),
    17 + offset,
  )
  close(
    ahead[17 + offset],
    10 ** ((9 - 18 * (1 - Math.exp(-1 / (0.0001 * rate))) * Math.exp(-offset / (0.1 * rate))) / 20),
    'lookahead release',
  )
  close(ahead[17 + offset + n], -0.25 * ahead[17 + offset], 'lookahead stereo link')
  const max = await comp(impulses, { lookahead: 50, mix: 0 })
  const maxFrames = Math.floor(rate * 0.05) - 2
  assert.equal(
    max.findIndex((x) => x !== 0),
    17 + maxFrames,
    '50 ms read distance at ' + rate,
  )
  close(max[17 + maxFrames], 1, 'dry lookahead')
  const unity = await comp(impulses, { ratio: 1, threshold: -70, drive: 2, makeup: 0.5, lookahead: 0 })
  assert.ok(unity.every((v, i) => v === impulses[i]))
  const kneeInput = stereo(n)
  kneeInput.fill(0.125)
  const knee = await comp(kneeInput, {
    lookahead: 0,
    threshold: 20 * Math.log10(0.125),
    knee: 16,
    autoGain: 0,
  })
  close(knee[1024], 0.125 * 10 ** ((-0.75 * 2) / 20), 'soft knee center')

  // In free-time mode the fractional-delay impulse splits into two adjacent
  // frames. Reapplying linear interpolation yields a binomial kernel at each
  // successive return, including when feedback inverts the polarity.
  const dt = rate / 128,
    d = Math.floor(dt),
    f = dt - d
  const hit = stereo(n, [
    [0, 0.75],
    [23, 0, -0.375],
  ])
  const processed = await echo(hit, { invert: 1 })
  close(processed[0], 0.75, 'direct')
  close(processed[n + 23], -0.375, 'direct right')
  let worst = 0
  for (let tap = 1; tap <= 7; tap++) {
    let c = 1
    for (let i = 0; i <= tap; i++) {
      const weight = (-0.5) ** tap * c * f ** i * (1 - f) ** (tap - i)
      const at = d * tap + i
      worst = Math.max(worst, Math.abs(processed[at] - 0.75 * weight))
      close(processed[at], 0.75 * weight, 'left tap ' + tap)
      close(processed[n + 23 + at], -0.375 * weight, 'right tap ' + tap)
      c *= (tap - i) / (i + 1)
    }
  }
  const once = await echo(hit, { repeat: 0, direct: 0 })
  assert.equal(
    once.findIndex((v) => v !== 0),
    d,
  )
  assert.ok(once.subarray(d + 2, n).every((v) => v === 0))
  const through = await echo(hit, { feedback: 0 })
  assert.ok(through.every((v, i) => v === hit[i]))
  const blocked = await echo(hit, { accept: 0, direct: 0 })
  assert.ok(blocked.every((v) => v === 0))
  // After closing input the old echo keeps circulating, with repeat disabled.
  // A later impulse in the other channel must not enter the line.
  const freeze = await echo(
    stereo(n, [
      [0, 0.5],
      [259, 0, 1],
    ]),
    { repeat: 0, direct: 0 },
    [[128, { accept: 0 }]],
  )
  close(freeze[2 * d], 0.125 * (1 - f) ** 2, 'hold feedback')
  assert.ok(freeze.subarray(n).every((v) => v === 0))
  const ping = await echo(stereo(n, [[0, 1]]), { cross: 1, direct: 0 })
  close(ping[d], 0.5 * (1 - f), 'ping')
  close(ping[n + 2 * d], 0.25 * (1 - f) ** 2, 'pong')
  close(ping[2 * d], 0, 'cross routing')
  const smooth = await echo(hit, { tone: 1200, direct: 0, repeat: 0 })
  assert.ok(smooth[d] < once[d] && smooth[d + 2] > 0)
  const synced = await echo(stereo(n, [[0, 1]]), { sync: 1, direct: 0, repeat: 0 })
  const syncFrames = Math.fround((Math.fround(62.6) * rate) / 1000)
  close(synced[Math.floor(syncFrames)], 0.5 * (1 - (syncFrames % 1)), 'synchronised return', 0.0005)
  const brief = await echo(hit, { time: 0.0001, direct: 0, feedback: 1, repeat: 0 })
  const minFrames = rate * 0.0001
  close(brief[Math.floor(minFrames)], 0.75 * (1 - (minFrames % 1)), 'minimum delay and unity gain', 1e-5)
  // Bias changes the shape of the response. On a disconnected or silent
  // input it must not cost headroom or produce a step on either output.
  for (let shape = 0; shape < 7; shape++) {
    const params = {
      mode: 1,
      shape,
      center: 1,
      drive: 3.8,
      clip: 1,
      fuzz: 0,
      bias: 0.03,
      level: 0.52,
      mix: 0.75,
    }
    const silence = await render({
      kind: 'distortion',
      rate,
      params,
      data: stereo(4096),
      events: [
        [1024, { bias: 0.7, fuzz: -0.5 }],
        [2048, { bias: -0.7, center: 0, mix: 1 }],
        [3072, { bias: -0.15, fuzz: 0.5, clip: 0.73 }],
      ],
    })
    assert.ok(
      silence.every((v) => v === 0),
      'DC on silent distortion shape ' + shape + ' at ' + rate,
    )
    const pulse = await render({
      kind: 'distortion',
      rate,
      params: { ...params, center: 0, mix: 1 },
      data: stereo(512, [[30, -0.1, 0.1]]),
    })
    assert.ok(Math.abs(pulse[30]) > 0.001 && Math.abs(pulse[542]) > 0.001, 'muted distortion shape ' + shape)
    assert.equal(pulse.filter((v) => v !== 0).length, 2)
  }
  return {
    rate,
    lookahead: offset,
    maxFrames,
    leftBefore: linked[0],
    leftCompressed: linked[end - 1],
    fraction: f,
    worst,
  }
}
if (fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await withDynamics(async (render) => {
    const results = []
    for (const rate of rates) results.push(await dynamicsChecks(render, rate))
    console.table(results)
    // Wrap the delay ring with a 4-second read, then verify a new pulse is
    // not contaminated by the previously occupied memory at that address.
    const rate = 24000,
      frames = rate * 4,
      n = 2 * frames + 512
    const params = { ...delay, feedback: 1, direct: 0, repeat: 0, time: 4 }
    const data = stereo(n, [
      [1, 0.75],
      [frames + 30, -0.25],
    ])
    const out = await render({ kind: 'delay', rate, data, params })
    assert.equal(out[frames + 1], 0.75)
    assert.equal(out[2 * frames + 30], -0.25)
    assert.equal(out.filter((v) => v !== 0).length, 2)
  })
}

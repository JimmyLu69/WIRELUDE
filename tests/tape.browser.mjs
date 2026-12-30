// Synthetic test signals through the public Web Audio graph. Stereo arrays
// contain the entire left channel followed by the entire right channel.
import assert from 'node:assert/strict'
import { withRoom, impulse } from './room-fixture.mjs'
const db = (x) => 20 * Math.log10(Math.max(x, 1e-12))
const tone = (rate, hz, amp = 0.5, n = Math.floor(0.5 * rate)) => {
  const x = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * hz * i) / rate) * amp
  return x
}
function magnitude(data, hz, rate, channel = 0) {
  const n = data.length / 2
  const count = Math.floor(n / 2),
    start = channel * n + n - count
  let re = 0,
    im = 0
  for (let i = 0; i < count; i++) {
    const y = data[start + i] * (1 - Math.cos((2 * Math.PI * i) / count))
    const a = (2 * Math.PI * i * hz) / rate
    re += Math.cos(a) * y
    im += Math.sin(a) * y
  }
  return (Math.hypot(re, im) * 2) / count
}
function rms(a, begin = 0, end = a.length) {
  let sum = 0
  for (let i = begin; i < end; i++) sum += a[i] * a[i]
  return Math.sqrt(sum / (end - begin))
}
function difference(a, b) {
  let sum = 0
  for (let i = 0; i < b.length; i++) sum += (a[i] - b[i]) ** 2
  return Math.sqrt(sum / b.length)
}
function peak(a) {
  return a.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
}
const flat = { bump: 0, hysteresis: 0, cutoff: 20000, drive: 0, level: 1 }

const show = (x) => Number(x.toFixed(3))
await withRoom(async (render, page) => {
  const process = (rate, data, params = {}, opts = {}) =>
    render(rate, data, params, { ...opts, kind: 'analogTape' })
  const results = []
  for (const rate of [24000, 44100, 48000, 96000]) {
    const aliases = [],
      thd = [],
      second = []
    // 3*fs/16 has no harmonics below Nyquist. Folded odd harmonics
    // land at 1, 5 and 7 times fs/16. Count each alias bin once.
    const hz = (rate * 3) / 16
    const x = tone(rate, hz, 0.75)
    const fundamental = []
    for (const oversampling of [0, 1, 2, 3]) {
      const out = await process(rate, x, { ...flat, drive: 20, oversampling })
      const main = magnitude(out, hz, rate)
      fundamental.push(db(main))
      aliases.push(db(Math.hypot(...[1, 5, 7].map((k) => magnitude(out, (k * rate) / 16, rate))) / main))
      assert.equal(peak(out.subarray(out.length / 2)), 0, 'left to right leakage')
      const spike = impulse(512)
      spike[0] = 0.0001
      const wet = await process(rate, spike, { ...flat, oversampling })
      const dry = await process(rate, spike, { ...flat, oversampling, mix: 0 })
      const latency = [0, 64, 80, 84][oversampling]
      assert.equal(wet.indexOf(Math.max(...wet)), latency, 'filter delay')
      assert.equal(dry.indexOf(spike[0]), latency, 'parallel mix alignment')
      assert.equal(dry.filter((x) => x !== 0).length, 1)
    }
    assert.ok(
      Math.max(...fundamental) - Math.min(...fundamental) < 0.1,
      'alias reduction by attenuating the source',
    )
    for (let i = 1; i <= 3; i++) assert.ok(aliases[i] < aliases[i - 1] - 7, JSON.stringify(aliases))
    assert.ok(aliases[3] < -65 && aliases[0] > -13)
    const test = tone(rate, 780, 0.6)
    const curves = []
    for (const circuit of [0, 1, 2]) {
      const y = await process(rate, test, { ...flat, circuit, drive: 6 })
      const [first, ...overtones] = Array.from({ length: 8 }, (_, k) => magnitude(y, (k + 1) * 780, rate))
      thd.push(db(Math.hypot(...overtones) / first))
      second.push(db(overtones[0] / first))
      curves.push(y)
      assert.ok(peak(y) < 0.9 && first > 0.4, 'invalid circuit level')
    }
    assert.ok(thd.every((v) => v > -27 && v < -14))
    assert.ok(second[0] < -85 && second[1] > -27 && second[2] < -85, 'tube even harmonic')
    for (const i of [0, 1, 2])
      assert.ok(difference(curves[i], curves[(i + 1) % 3]) > 0.008, 'identical knees')
    const biased = await process(rate, test, { ...flat, drive: 6, bias: 0.46 })
    assert.ok(db(magnitude(biased, 1560, rate) / magnitude(biased, 780, rate)) > -32, 'bias')
    const memory = await process(rate, test, { ...flat, drive: 6, hysteresis: 0.9 })
    assert.ok(difference(memory, curves[0]) > 0.04, 'hysteresis')
    // Remanence should survive the end of a steady input, then dissipate.
    const held = new Float32Array(2 * rate)
    const stop = rate / 4
    held.fill(0.16, 0, stop)
    const tail = await process(rate, held, { ...flat, hysteresis: 1 })
    const fast = await process(rate, held, { ...flat, hysteresis: 0 })
    const at = stop + 80 + Math.floor(rate * 0.00035)
    assert.ok(tail[at] - fast[at] > 0.031 && Math.abs(tail[rate - 1]) < 1e-7, 'remanence decay')
    const silence = new Float32Array(2 * rate)
    const bare = await process(rate, silence, { ...flat, bias: 0.67, hysteresis: 1 })
    assert.equal(peak(bare), 0, 'silent bias')
    const noise = await process(rate, silence, { ...flat, hiss: -60 })
    const level = db(rms(noise))
    assert.ok(Math.abs(level + 60) < 0.2 && difference(noise.subarray(rate), noise.subarray(0, rate)) > 0.001)
    assert.equal(
      difference(noise, await process(rate, silence, { ...flat, hiss: -60 })),
      0,
      'repeatable seed',
    )
    const bass = tone(rate, 73, 0.01)
    const plain = magnitude(await process(rate, bass, flat), 73, rate)
    const bump = db(magnitude(await process(rate, bass, { ...flat, bump: 5 }), 73, rate) / plain)
    const top = tone(rate, 8000, 0.01)
    const cut = db(magnitude(await process(rate, top, { ...flat, cutoff: 2600 }), 8000, rate) / 0.01)
    assert.ok(Math.abs(bump - 5) < 0.07 && cut < -19, 'frequency response')
    results.push({
      rate,
      aliases: aliases.map(show).join(' / '),
      thd: thd.map(show).join(' / '),
      noise: show(level),
      bump: show(bump),
      cut: show(cut),
    })
  }
  console.table(results)
  const rate = 48000
  const carrier = tone(rate, 1000, 0.1, rate * 4)
  const steady = await process(rate, carrier, flat)
  const wobble = []
  for (const [param, speed, depth] of [
    ['wow', 0.63, 0.16],
    ['flutter', 6.2, 0.4],
  ]) {
    const params = { ...flat, [param]: depth }
    const out = await process(rate, carrier, params)
    const ratio = db(magnitude(out, 1000 + speed, rate) / magnitude(out, 1000, rate))
    const floor = db(magnitude(steady, 1000 + speed, rate) / magnitude(steady, 1000, rate))
    assert.ok(ratio > -20 && ratio > floor + 8, 'missing ' + param + ' sideband ' + ratio)
    const pitches = []
    let last = 0
    for (let i = rate; i < out.length / 2; i++) {
      if (out[i - 1] >= 0 || out[i] < 0) continue
      const at = i - out[i] / (out[i] - out[i - 1])
      if (last) pitches.push(rate / (at - last))
      last = at
    }
    const swing = (Math.max(...pitches) - Math.min(...pitches)) / 20
    assert.ok(Math.abs(swing - depth) < depth * 0.25, 'speed deviation ' + param + ' ' + swing)
    assert.equal(difference(out, await process(rate, carrier, params)), 0, 'repeatable ' + param)
    wobble.push([param, speed, show(ratio), show(swing)])
  }
  console.log('Transport modulation, Hz, upper sideband dBc, measured speed excursion %', wobble)
  // Compare the real clock to an OfflineAudioContext at the same rate. A
  // separate worklet records exact frames and keeps the hardware output muted.
  for (const hz of [44100, 48000, 96000]) {
    const frames = 16384
    const input = tone(hz, 481, 0.72, frames)
    for (let j = 0; j < frames; j++) input[j + frames] = 0.45 * Math.cos((2 * Math.PI * 1350 * j) / hz)
    const params = { oversampling: 3, drive: 11 }
    const events = [
      [2048, { drive: 9, bias: 0.22 }],
      [5376, { hysteresis: 0.96, bump: 4 }],
      [7424, { cutoff: 4000 }],
      [9984, { level: 0.6, mix: 0.7 }],
    ]
    const offline = await process(hz, input, params, { events })
    const start = performance.now()
    const live = await process(hz, input, params, { events, live: true })
    const error = difference(live, offline)
    console.log(
      hz,
      '8x live capture incl setup (ms)',
      Math.round(performance.now() - start),
      'RMS error',
      error,
    )
    assert.ok(error < 1e-6 && rms(live) > 0.05)
  }
  // Warm-up before a delayed transport start must not change the phase of
  // the wow, flutter or random sequence. Include a partial first quantum.
  const aligned = await page.evaluate(async () => {
    async function run(offset) {
      const ctx = new OfflineAudioContext(2, 16384 + offset, 48000)
      await fx.prepareEffects(ctx)
      const start = offset / 48000
      const params = { wow: 0.6, flutter: 0.08, hiss: -40, oversampling: 3 }
      const unit = fx.createEffect(ctx, { id: 'check', kind: 'analogTape', params }, 120, { start })
      const src = ctx.createBufferSource()
      src.buffer = ctx.createBuffer(1, 16384, 48000)
      src.buffer.getChannelData(0).set(Float32Array.from({ length: 16384 }, (_, i) => Math.sin(i * 0.204)))
      src.connect(unit.input)
      unit.output.connect(ctx.destination)
      src.start(start)
      const y = (await ctx.startRendering()).getChannelData(0)
      unit.dispose()
      if (y.subarray(0, offset).some((v) => v !== 0)) throw Error('noise before transport')
      return y.subarray(offset)
    }
    const a = await run(0),
      b = await run(864)
    return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0)
  })
  assert.ok(aligned < 1e-6, 'preroll changed tape phase ' + aligned)
  // Timed separately from compilation, memory transfer and device startup.
  // Throughput is diagnostic, since CI hosts have differing CPU budgets.
  const throughput = await page.evaluate(async () => {
    const table = []
    for (const rate of [48000, 96000])
      for (const oversampling of [0, 1, 2, 3]) {
        const length = 2 * rate
        const ctx = new OfflineAudioContext(2, length, rate)
        await fx.prepareEffects(ctx)
        const u = fx.createEffect(ctx, {
          kind: 'analogTape',
          params: { oversampling, wow: 0.23, flutter: 0.09, hiss: -74 },
        })
        const src = ctx.createOscillator()
        src.frequency.value = 1000
        src.connect(u.input)
        u.output.connect(ctx.destination)
        src.start()
        const tick = performance.now()
        const out = await ctx.startRendering()
        const ms = performance.now() - tick
        u.dispose()
        if (!out.getChannelData(0).some((x) => Math.abs(x) > 0.02))
          throw Error('performance test rendered silence')
        table.push({ rate, factor: 1 << oversampling, msPerSecond: +(ms / 2).toFixed(1) })
      }
    return table
  })
  console.table(throughput)
})

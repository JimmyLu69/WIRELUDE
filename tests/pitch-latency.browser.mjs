// Energy-centroid delay of a short, windowed tone through the real processor.
import assert from 'node:assert/strict'
import { withRoom } from './room-fixture.mjs'
await withRoom(async (render, page) => {
  const report = await page.evaluate(async () => {
    const result = []
    const tau = 2 * Math.PI
    function centre(data) {
      let e = 0,
        t = 0
      for (let i = 0; i < data.length; i++) {
        e += data[i] * data[i]
        t += data[i] * data[i] * i
      }
      return t / e
    }
    for (const rate of [24000, 44100, 48000, 96000])
      for (const kind of ['pitchShift', 'pitchChorus']) {
        const n = Math.round(0.8 * rate)
        const start = Math.floor(rate * 0.1)
        const probe = new Float32Array(n)
        for (let i = 0; i < n; i++) {
          const t = (i - start) / rate
          const gate = Math.exp(-0.5 * (t / 0.0017) ** 2)
          probe[i] = 0.4 * Math.sin(tau * 1200 * t) * (t > 0.19 ? 1 : gate)
        }
        const before = centre(probe.subarray(0, Math.round(rate * 0.25)))
        const measure = async (latency, ratio = 1.5) => {
          const ctx = new OfflineAudioContext(2, n, rate)
          await fx.prepareEffects(ctx)
          const defaults = Object.fromEntries(
            Object.entries(fx.effectSpecs[kind].params).map(([k, v]) => [k, v.initial]),
          )
          const params = { ...defaults, mix: 1 }
          if (kind === 'pitchShift') params.ratio = ratio
          else Object.assign(params, { pass: 1, attack: 0.005, release: 0.005 })
          if (latency === undefined) delete params.latency
          else params.latency = latency
          const unit = fx.createEffect(ctx, { id: 'pitch', kind, params }, 120)
          const source = ctx.createBufferSource()
          source.buffer = ctx.createBuffer(2, n, rate)
          source.buffer.copyToChannel(probe, 0)
          source.connect(unit.input)
          unit.output.connect(ctx.destination)
          if (kind === 'pitchChorus') unit.trigger(0, 1, 60 + 12 * Math.log2(ratio), 1)
          source.start()
          const output = await ctx.startRendering()
          unit.dispose()
          const data = output.getChannelData(0),
            right = output.getChannelData(1)
          if (!data.every(Number.isFinite)) throw Error('non-finite pitch sample')
          const delay = centre(data.subarray(0, Math.round(rate * 0.25))) - before
          let re = 0,
            im = 0,
            leak = 0
          const i0 = Math.floor(0.4 * rate),
            count = Math.floor(0.25 * rate)
          for (let j = 0; j < count; j++) {
            const val = data[i0 + j]
            const phase = (j * tau * 1200 * ratio) / rate
            re += val * Math.cos(phase)
            im += val * Math.sin(phase)
            leak = Math.max(leak, Math.abs(right[i0 + j]))
          }
          return { delay, amp: (2 * Math.hypot(re, im)) / count, leak, data }
        }
        const hq = await measure(0),
          live = await measure(1),
          old = await measure()
        const max = (a, b) => a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0)
        result.push({
          kind,
          rate,
          full: hq.delay,
          fast: live.delay,
          ms: (1000 * live.delay) / rate,
          amp: live.amp,
          leak: live.leak,
          legacy: max(hq.data, old.data),
        })
      }
    return result
  })
  console.table(report)
  for (const row of report) {
    const n = row.rate > 64000 ? 4096 : row.rate > 32000 ? 2048 : 1024
    assert.ok(Math.abs(row.full - n) < 1, 'high quality latency')
    assert.ok(Math.abs(row.fast - n / 4) < 1 && row.fast < row.full * 0.35, 'low latency')
    assert.equal(row.legacy, 0, 'older spectral patch default')
    assert.ok(row.amp > 0.3 && row.amp < 0.5, 'transposition amplitude')
    assert.ok(row.leak < 1e-5, 'stereo separation')
  }
  const rate = 48000
  const up = 12288,
    down = 35840
  const sine = new Float32Array(2 * rate)
  for (let j = 0; j < rate; j++) sine[j] = 0.55 * Math.sin((2 * Math.PI * 440 * j) / rate + 0.64)
  for (const latency of [0, 1]) {
    const length = latency ? 512 : 2048
    const pitch = (input, ratio, events = []) =>
      render(rate, input, { engine: 0, mix: 1, latency, ratio }, { kind: 'pitchShift', events })
    const pulse = new Float32Array(2 * rate)
    for (let j = 0; j < 8; j++) {
      pulse[7680 + 4096 * j] = 0.65
      pulse[rate + 7680 + 4096 * j] = -0.33
    }
    for (const ratio of [0.5, 1.5, 2]) {
      const shifted = await pitch(pulse, ratio)
      for (let i = 0; i < shifted.length; i++) {
        const expected = i % rate < length ? 0 : pulse[i - length]
        if (Math.abs(shifted[i] - expected) > 1e-6)
          throw Error('lost or smeared impulse at ' + i + ' ratio ' + ratio)
      }
    }
    const automated = await pitch(sine, 1, [
      [up, { ratio: 1.5 }],
      [down, { ratio: 1 }],
    ])
    const gain = (from, freq) => {
      let re = 0,
        im = 0
      for (let j = 0; j < 4800; j++) {
        const phase = (j * 2 * Math.PI * freq) / rate
        re += automated[from + j] * Math.cos(phase)
        im += automated[from + j] * Math.sin(phase)
      }
      return Math.hypot(re, im) / 2400
    }
    assert.ok(
      gain(4000, 440) > 0.54 && gain(20000, 660) > 0.53 && gain(40000, 440) > 0.54,
      'ratio automation',
    )
    let jump = 0,
      longest = 0,
      quiet = 0
    for (let i = 1; i < rate; i++) {
      jump = Math.max(jump, Math.abs(automated[i] - automated[i - 1]))
      quiet = Math.abs(automated[i]) < 0.0003 ? quiet + 1 : 0
      longest = Math.max(quiet, longest)
    }
    console.log('FFT frames', length, 'largest step', jump, 'longest quiet run', longest)
    assert.ok(jump < 0.065 && longest < 8, 'click or gap while crossing unity')
    assert.ok(
      automated.subarray(rate).every((v) => Math.abs(v) < 1e-6),
      'unexpected right channel',
    )
    assert.ok(
      automated.subarray(down + 320, rate).every((v, i) => v === sine[down + 320 + i]),
      'return to dry unity',
    )
  }
})

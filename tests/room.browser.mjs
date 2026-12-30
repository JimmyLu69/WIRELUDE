import assert from 'node:assert/strict'
import { impulse, preset, withRoom } from './room-fixture.mjs'

function energy(a, start, end) {
  let sum = 0
  for (let i = start; i < end; ++i) sum += a[i] * a[i]
  return sum
}

function difference(a, b) {
  assert.equal(a.length, b.length)
  let max = 0
  for (let i = 0; i < a.length; ++i) max = Math.max(max, Math.abs(a[i] - b[i]))
  return max
}

// Measurements of the unmodified Room reverb with a unit pulse on channel 0.
// Wet onset, total wet energy per channel and the energy remaining past 400 ms.
const legacy = [
  [44100, 1794, [0.001806455839, 0.001842197693], [0.0000444521585, 0.0000516302216]],
  [48000, 1954, [0.002021879048, 0.002052073474], [0.0000458170358, 0.000050531296]],
  [96000, 3907, [0.001301307982, 0.001334217455], [0.000039647452, 0.000044742146]],
]
await withRoom(async (render) => {
  const active = { ...preset, wet: 1, dry: 0, width: 1 }
  for (const [rate, onset, total, late] of legacy) {
    const input = impulse(rate)
    const old = await render(rate, input, {}, { legacy: true })
    assert.equal(difference(old, await render(rate, input, {})), 0)
    assert.ok(Math.abs(old[0] - 0.72) < 1e-7)
    for (const ch of [0, 1]) {
      const a = old.subarray(ch * rate, (ch + 1) * rate)
      assert.equal(
        a.findIndex((v, i) => i && v !== 0),
        onset,
      )
      assert.ok(Math.abs(energy(a, 1, rate) / total[ch] - 1) < 2e-6)
      assert.ok(Math.abs(energy(a, rate * 0.4, rate) / late[ch] - 1) < 2e-6)
    }
    const wet = await render(rate, input, active)
    assert.equal(
      wet.findIndex((v) => v !== 0),
      1116,
    )
    assert.equal(
      wet.subarray(rate).findIndex((v) => v !== 0),
      1139,
    )
    assert.equal(wet[1116], Math.fround(0.015))
    assert.equal(wet[1341], Math.fround(-0.015))
    const ref = await render(rate, input, preset)
    assert.equal(ref[0], 1)
    assert.ok(Math.abs(ref[1116] - 0.005625) < 1e-8)
    assert.ok(Math.abs(ref[rate + 1116] - 0.001875) < 1e-8)
    console.log(rate, 'original room preserved, Freeverb first reflections 1116 / 1139')
  }

  const rate = 48000
  const input = impulse(rate)
  const renderWet = (params, data = input, options) => render(rate, data, { ...active, ...params }, options)
  const wet = await renderWet({})
  const delayed = await renderWet({ predelay: 0.03125 })
  assert.equal(
    delayed.findIndex((v) => v !== 0),
    1116 + 1500,
  )
  assert.equal(difference(delayed.subarray(1500, rate), wet.subarray(0, rate - 1500)), 0)
  assert.equal(difference(await renderWet({ mix: 0 }), input), 0)
  const mono = await renderWet({ width: 0 })
  assert.equal(difference(mono.subarray(rate), mono.subarray(0, rate)), 0)
  const tail = await renderWet({ decay: 3.5 })
  assert.ok(energy(tail, 18000, rate) > 10 * energy(wet, 18000, rate))
  const dim = await renderWet({ damp: 1 })
  const open = await renderWet({ damp: 0 })
  assert.ok(energy(dim, 6000, rate) < 0.65 * energy(open, 6000, rate))
  const filtered = []
  for (const [hz, settings] of [
    [80, { highpass: 1200 }],
    [8000, { tone: 900 }],
  ]) {
    const sine = new Float32Array(rate * 2)
    for (let i = 0; i < rate; ++i) sine[i] = Math.sin((2 * Math.PI * hz * i) / rate)
    const a = await renderWet({}, sine)
    const b = await renderWet(settings, sine)
    const ratio = Math.sqrt(energy(b, rate / 2, rate) / energy(a, rate / 2, rate))
    assert.ok(ratio < 0.15)
    filtered.push(ratio.toFixed(4))
  }
  console.log('wet high-pass and low-pass RMS ratios', filtered)

  // With pre-delay, the last pulse during freeze would be emitted *after*
  // release if only the output of the delay line were gated.
  for (const mode of [0, 1]) {
    const clean = impulse(rate * 4)
    const dirty = clean.slice()
    dirty[32000] = dirty[64500] = 1
    const events = [
      [8192, { freeze: 1 }],
      [65536, { freeze: 0 }],
    ]
    const params = { mode, predelay: 0.05, room: 0.45, decay: 0.65 }
    const held = await renderWet(params, clean, { events })
    assert.equal(difference(held, await renderWet(params, dirty, { events })), 0)
    const before = energy(held, 20000, 34000)
    const after = energy(held, 50000, 64000)
    assert.ok(before > 1e-9 && after / before > 0.7 && after / before < 1.3)
    assert.ok(energy(held, 160000, 174000) < after * 1e-6)
    console.log('mode', mode, 'held energy ratio', (after / before).toFixed(4), 'then released')
  }

  // Test truly discontinuous parameter events, without the editor's own glide.
  const level = new Float32Array(rate * 2).fill(0.4)
  const switching = await renderWet({ mode: 0, dry: 1, wet: 0 }, level, {
    events: [
      [4096, { mode: 1 }],
      [8192, { dry: 0 }],
      [12288, { mix: 0 }],
    ],
  })
  assert.equal(switching[4095], 0)
  assert.equal(switching[6144], level[0])
  assert.equal(switching[10000], 0)
  assert.equal(switching[14000], level[0])
  assert.ok(difference(switching.subarray(1, rate), switching.subarray(0, rate - 1)) < 0.0012)

  for (const hz of [44100, 48000, 96000]) {
    const frames = 24576
    const data = impulse(frames)
    for (let i = 337; i < frames; i += 337) data[i + (i % 2) * frames] = ((i % 7) - 3) * 0.05
    const events = [
      [3072, { predelay: 0.012, damp: 0.3, room: 0.94 }],
      [5120, { predelay: 0.004, width: 0.24 }],
      [8192, { freeze: 1 }],
      [12288, { mode: 0, highpass: 80 }],
      [16384, { mode: 1, freeze: 0, tone: 4500 }],
    ]
    const offline = await render(hz, data, active, { events })
    if (hz === 96000) {
      // Both the 3,072 and 16,384-frame changes used to depend on the
      // absolute start of a take. Include offsets that reproduced this.
      for (const blocks of [86, 93, 96, 107, 110, 113, 124, 127]) {
        const delayed = await render(hz, data, active, { events, preroll: blocks * 128 })
        assert.ok(difference(offline, delayed) < 1e-6, 'automation drift at block ' + blocks)
      }
    }
    const live = await render(hz, data, active, { events, live: true })
    const delta = difference(offline, live)
    assert.ok(energy(offline, 6550, frames) > 1e-7)
    assert.ok(delta < 1e-6, 'live / offline max difference ' + delta)
    console.log(hz, 'live vs offline max difference', delta)
  }
})

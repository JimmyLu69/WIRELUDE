// Run inside an isolated file:// page. No studio server or network requests.
export async function checkExtraEffects() {
  const { effectSpecs, createEffect, prepareEffects } = window.fx
  const rate = 48000
  const tau = 2 * Math.PI
  const tone = (f, t) => Math.sin(tau * f * t)
  const test = (condition, name, ...metrics) => {
    if (!condition) throw Error(name + ' · ' + metrics.join(', '))
  }
  async function run(kind, overrides, signal, setup, seconds = 1.25, sr = rate) {
    const ctx = new OfflineAudioContext(2, Math.floor(sr * seconds), sr)
    await prepareEffects(ctx)
    const spec = effectSpecs[kind]
    const params = Object.fromEntries(Object.entries(spec.params).map(([k, v]) => [k, v.initial]))
    const unit = createEffect(ctx, { kind, id: 'test', x: 0, y: 0, params: { ...params, ...overrides } }, 120)
    const src = ctx.createBufferSource()
    const audio = ctx.createBuffer(2, ctx.length, sr)
    src.buffer = audio
    for (let c = 0; c < 2; c++) {
      const data = audio.getChannelData(c)
      for (let i = 0; i < ctx.length; i++) data[i] = signal(i / sr, c)
    }
    src.connect(unit.input)
    unit.output.connect(ctx.destination)
    setup?.(unit)
    src.start()
    const result = await ctx.startRendering()
    unit.dispose()
    const x = result.getChannelData(0),
      y = result.getChannelData(1)
    test(x.every(Number.isFinite) && y.every(Number.isFinite), kind + ' nonfinite')
    return { x, y, input: audio.getChannelData(0) }
  }
  function amplitude(x, hz, from = 0.4, to = 1.1, sr = rate) {
    let a = 0,
      b = 0
    const begin = Math.round(from * sr),
      end = Math.round(to * sr)
    for (let i = begin; i < end; i++) {
      const w = 1 - Math.cos((tau * (i - begin)) / (end - begin))
      a += x[i] * w * Math.cos((tau * hz * i) / sr)
      b += x[i] * w * Math.sin((tau * hz * i) / sr)
    }
    return (2 * Math.hypot(a, b)) / (end - begin)
  }
  function peak(x, from, to) {
    let p = 0
    for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) p = Math.max(p, Math.abs(x[i]))
    return p
  }
  function frequency(x, from = 0.4, to = 1.1, sr = rate) {
    const crossings = []
    for (let i = Math.round(from * sr); i < Math.round(to * sr); i++) {
      if (x[i] < 0 && x[i + 1] >= 0) crossings.push(i - x[i] / (x[i + 1] - x[i]))
    }
    return ((crossings.length - 1) * sr) / (crossings.at(-1) - crossings[0])
  }
  const stats = {}
  for (const [sr, f, goal, scale] of [
    [48000, 432, 440, 0],
    [44100, 204, 196, 1],
    [32000, 229, 233.082, 0],
    [48000, 867, 880, 0],
    [96000, 112, 110, 0],
  ]) {
    const { x } = await run(
      'autoTalent',
      { amount: 1, smooth: 0.01, scale },
      (t) => 0.3 * tone(f, t),
      null,
      1.25,
      sr,
    )
    const measured = frequency(x, 0.45, 1.1, sr)
    stats['tune' + f] = measured
    test(Math.abs(measured - goal) < 1.2, 'autoTalent ' + sr, f, goal, measured)
  }
  const harmony = await run(
    'pitchChorus',
    { mix: 1, pass: 1, release: 0.015 },
    (t) => 0.25 * tone(220, t),
    (unit) => {
      for (const pitch of [60, 67, 72]) unit.trigger(0.12, 0.8, pitch, 0.9)
    },
  )
  const chord = [220, 220 * 2 ** (7 / 12), 440].map((f) => amplitude(harmony.x, f, 0.32, 0.83))
  test(peak(harmony.x, 0, 0.1) === 0 && peak(harmony.x, 1.1, 1.2) < 0.0001, 'pitchChorus envelope')
  test(
    chord.every((a) => a > 0.06),
    'pitchChorus triad',
    ...chord,
  )
  stats.chord = chord
  const additive = await run(
    'fftToAdditive',
    { mix: 1, shift: 12, partials: 1 },
    (t) => 0.26 * tone(432, t) + 0.11 * tone(800, t),
  )
  const main = amplitude(additive.x, 864),
    cut = amplitude(additive.x, 1600)
  test(main > 0.17 && cut < 0.01, 'fftToAdditive one partial', main, cut)
  stats.resynthesis = [main, cut]
  const clean = await run('freqDomainBoilerplate', { tilt: 0 }, (t, c) =>
    c ? 0 : 0.13 * tone(323, t) + 0.21 * tone(4250, t),
  )
  let error = 0
  for (let i = 1024; i < clean.x.length; i++)
    error = Math.max(error, Math.abs(clean.x[i] - clean.input[i - 1024]))
  test(error < 0.00001 && peak(clean.y, 0, 1) === 0, 'FFT unity & stereo isolation', error)
  stats.fftError = error
  const gate = await run(
    'freqDomainBoilerplate',
    { floor: -32, tilt: 0 },
    (t) => 0.31 * tone(375, t) + 0.003 * tone(3000, t),
  )
  test(amplitude(gate.x, 375) > 0.27 && amplitude(gate.x, 3000) < 0.0002, 'Spectral gate')
  const compressed = await run(
    'multiband',
    { lowThreshold: -40, midThreshold: 0, highThreshold: 0, ratio: 12 },
    (t, c) => (c ? 0.04 : 0.4) * tone(60, t) + 0.12 * tone(7000, t),
  )
  const bands = [amplitude(compressed.x, 60), amplitude(compressed.x, 7000), amplitude(compressed.y, 60)]
  test(
    bands[0] < 0.04 && bands[1] > 0.1 && Math.abs(bands[0] / bands[2] - 10) < 0.4,
    'linked multiband',
    ...bands,
  )
  stats.bands = bands
  for (const factor of [2, 4]) {
    const { x } = await run(
      'slowLayers',
      { mix: 1, half: +(factor === 2), quarter: +(factor === 4), retain: 0, beats: 0.5 },
      (t) => 0.24 * tone(480, t),
    )
    const out = amplitude(x, 480 / factor)
    test(out > 0.16 && amplitude(x, 480) < 0.005, 'slowLayers', factor, out)
    stats['slow' + factor] = out
  }
  const bank = await run(
    'loopStorer',
    { beats: 0.25 },
    (t, c) => (c ? 0 : t < 0.2 ? 0.2 : t < 0.4 ? -0.3 : 0.1),
    (unit) => {
      for (const [time, slot] of [
        [0.2, 1],
        [0.4, 0],
        [0.6, 1],
        [0.8, 0],
      ])
        unit.params.slot.setValueAtTime(slot, time)
      unit.params.mode.setValueAtTime(3, 0.98)
    },
  )
  const samples = [0.17, 0.37, 0.51, 0.73, 0.93, 1.1].map((t) => bank.x[Math.round(t * rate)])
  const expected = [0.2, -0.3, 0.2, -0.3, 0.2, 0]
  test(
    samples.every((v, i) => Math.abs(v - expected[i]) < 0.001) && peak(bank.y, 0, 1.2) === 0,
    'loopStorer',
    ...samples,
  )
  stats.bank = samples
  const overdub = await run(
    'loopStorer',
    { beats: 0.25, amount: 0.5 },
    (t) => (t < 0.2 ? 0.2 : t < 0.5 ? 0.4 : -0.15),
    (unit) => {
      for (const [time, mode] of [
        [0.25, 1],
        [0.38, 0],
        [0.63, 2],
        [0.77, 0],
      ])
        unit.params.mode.setValueAtTime(mode, time)
    },
  )
  const layers = [0.18, 0.44, 0.98].map((t) => overdub.x[Math.round(t * rate)])
  test(
    layers.every((v, i) => Math.abs(v - [0.2, 0.4, -0.15][i]) < 0.001),
    'bank overdub & replace',
    ...layers,
  )
  let seed = 42
  const noise = await run('autoTalent', { shift: 7 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  })
  test(
    noise.x.every((v, i) => v === noise.input[i]),
    'unpitched noise must pass through',
  )
  return stats
}

// In-memory Web Audio tests. No project, device, server or reference audio is used.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const js = await build({
  stdin: {
    contents: `
      import { createVoice,voiceSpecs } from './src/voices.ts'
      import { prepareStrings } from './src/voices-strings.ts'
      window.api={createVoice,voiceSpecs,prepareStrings}
    `,
    resolveDir: process.cwd(),
  },
  write: false,
  platform: 'browser',
  bundle: true,
  minify: true,
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://strings.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
  )
  await page.goto('https://strings.test/')
  await page.addScriptTag({ content: js.outputFiles[0].text })
  const report = await page.evaluate(async () => {
    const { createVoice, voiceSpecs, prepareStrings } = window.api
    const results = []
    if (!window.AudioWorkletNode) throw Error('Test requires AudioWorklet')
    for (const sr of [24000, 44100, 48000, 96000]) {
      const sec = 1.5
      const render = async (pitch, overrides = {}, opts = {}) => {
        const kind = opts.fm ? 'fmSynth' : 'karplusStrong'
        const ctx = new OfflineAudioContext(1, Math.ceil(sr * sec), sr)
        if (!opts.raw && !opts.fm) await Promise.all([prepareStrings(ctx), prepareStrings(ctx)])
        const defaults = Object.fromEntries(
          Object.entries(voiceSpecs[kind].params).map(([k, v]) => [k, v.initial]),
        )
        const params = opts.imported ? overrides : { ...defaults, ...overrides }
        const u = createVoice(ctx, { id: 'test', x: 0, y: 0, kind, params })
        for (const name of voiceSpecs[kind].modulatable) {
          if (!(u.params[name] instanceof AudioParam)) throw Error('Missing ' + name)
        }
        if (opts.audio) {
          const input = ctx.createOscillator()
          input.frequency.value = 220
          input.connect(u.input)
          input.start(0.02)
          input.stop(0.46)
        }
        u.output.connect(ctx.destination)
        let pause, off
        const note = { pitch, step: 0, length: 1, velocity: opts.velocity ?? 0.88, ...opts.note }
        if (opts.held) {
          off = u.perform(note)
          pause = ctx.suspend(0.32)
        } else {
          for (let i = 0; i < (opts.chord ?? 1); i++)
            u.trigger(0.04, opts.length ?? 1.24, pitch + i / 12, note.velocity, note)
        }
        opts.setup?.(u)
        const done = ctx.startRendering()
        if (pause) {
          await pause
          off()
          off()
          await ctx.resume()
        }
        const audio = (await done).getChannelData(0)
        if (!audio.every(Number.isFinite)) throw Error('Nonfinite output')
        if (!pause && audio.slice(0, Math.floor(0.039 * sr)).some((v) => Math.abs(v) > 1e-7))
          throw Error('Early onset')
        u.dispose()
        u.dispose()
        return audio
      }
      const amplitude = (x, f, start = 0.16, end = 0.76) => {
        const first = Math.round(sr * start),
          n = Math.round(sr * end) - first
        let a = 0,
          b = 0
        for (let i = 0; i < n; i++) {
          const angle = (2 * Math.PI * i * f) / sr
          const v = x[i + first] * (1 - Math.cos((2 * Math.PI * i) / n))
          a += v * Math.cos(angle)
          b += v * Math.sin(angle)
        }
        return (Math.hypot(a, b) * 2) / n
      }
      const rms = (x, start = 0, end = sec) => {
        const a = Math.round(sr * start),
          b = Math.round(sr * end)
        let sum = 0
        for (let i = a; i < b; i++) sum += x[i] * x[i]
        return Math.sqrt(sum / (b - a))
      }
      const delta = (x, y) => rms(x.map((v, i) => v - y[i]))
      const maxabs = (x) => x.reduce((a, b) => Math.max(a, Math.abs(b)), 0)
      const hz = (n) => 440 * 2 ** ((n - 69) / 12)
      // Search for the local spectral maximum around the target independently
      // of zero crossings. Higher string modes may dominate the initial attack.
      const cents = (x, f) => {
        let a = f * 0.97,
          b = f * 1.03
        if (amplitude(x, f) < 1e-6) throw Error('No fundamental ' + f + ' @ ' + sr)
        for (let j = 0; j < 30; j++) {
          const next = a + (b - a) / 3,
            prev = b - (b - a) / 3
          if (amplitude(x, next) < amplitude(x, prev)) a = next
          else b = prev
        }
        return 1200 * Math.log2((a + b) / (2 * f))
      }
      const accuracy = []
      for (const [pitch, params] of [
        [40, { source: 6 }],
        [57.37, { source: 6 }],
        [69, { source: 6, invert: 1 }],
        [88, { source: 6 }],
        [100, { source: 6 }],
        [53.3, {}],
        [76, { source: 0, brightness: 0.28 }],
        [69, { source: 6, detune: 31 }],
      ]) {
        const a = await render(pitch, params)
        accuracy.push(+cents(a, hz(pitch + (params.detune ?? 0) / 100)).toFixed(4))
      }
      const bent = await render(57, { source: 6 }, { note: { bend: 1.35 } })
      accuracy.push(cents(bent, hz(58.35)))
      // Single-note checkpoints measured with the earlier WIRELUDE renderer.
      // Check both missing-engine imports and the explicit Legacy selection.
      const reference = {
        24000: [
          -0.00025302, -0.15900756, 0.00473655, -0.0673769, 0.0319651, 0.12956595, -0.01412235, -0.0031869,
          0.00052368, -0.00101102,
        ],
        44100: [
          -0.07115952, -0.14832738, 0.15237758, -0.018528, -0.07754043, 0.01253647, -0.03777208, -0.01656882,
          0.00265063, -0.00055289,
        ],
        48000: [
          0.00744122, -0.04399612, -0.12557989, 0.22812194, -0.03934887, 0.0656935, -0.03990036, -0.0286201,
          0.00096973, -0.00079411,
        ],
        96000: [
          -0.03597218, -0.23379137, 0.24137275, 0.03847038, 0.00294542, -0.04730715, 0.01100611, -0.00144995,
          -0.00562386, 0.00029274,
        ],
      }[sr]
      const times = [0.0403, 0.041, 0.046, 0.052, 0.073, 0.12, 0.2, 0.35, 0.63, 1.11]
      const legacy = await render(57.37, { engine: 1 })
      const imported = await render(
        57.37,
        { level: 0.32, ring: 1.6, detune: 0, release: 0.18, brightness: 0.67 },
        { imported: true, raw: true },
      )
      const legacyError = Math.max(
        ...times.map((t, i) => Math.abs(legacy[Math.round(sr * t)] - reference[i])),
      )
      if (legacyError > 1e-6 || delta(legacy, imported) !== 0)
        throw Error('Legacy string parity ' + sr + ' ' + legacyError)
      const pluck = await render(57, { source: 6, ring: 1.5 })
      const raw = await render(57, { source: 6, ring: 1.5 }, { raw: true })
      const slope = 20 * Math.log10(amplitude(pluck, 220, 0.74, 0.84) / amplitude(pluck, 220, 0.14, 0.24))
      const invert = await render(57, { source: 6, invert: 1 })
      const parity = amplitude(invert, 440) / amplitude(invert, 220)
      const dark = await render(57, { source: 6, brightness: 0.1 })
      const bright = await render(57, { source: 6, brightness: 0.95 })
      const richness = (x) => amplitude(x, 660, 0.2, 0.46) / amplitude(x, 220, 0.2, 0.46)
      const modes = []
      for (let i = 0; i < 7; i++) modes.push(await render(57, { source: i }, { audio: i === 4 || i === 5 }))
      const power = modes.map((x) => +rms(x, 0.06, 0.25).toFixed(5))
      let closest = Infinity
      for (let i = 0; i < modes.length; i++)
        for (let j = 0; j < i; j++) closest = Math.min(closest, delta(modes[i], modes[j]))
      const silent = await render(57, { source: 5 })
      const controls = [
        delta(modes[1], await render(57, { source: 1, exciterHz: 330 })),
        delta(modes[6], await render(57, { source: 6, position: 0.4 })),
        delta(modes[2], await render(57, { source: 2, exciterDecay: 20 })),
        delta(modes[1], await render(57, { source: 1, velocityAttack: 1 })),
        delta(modes[0], await render(57, { source: 0, velocityLevel: 0 })),
      ]
      const held = await render(57, { source: 6, release: 0.08 }, { held: true })
      const chord = await render(57, { source: 6, level: 1 }, { chord: 12 })
      const damping = await render(57, { source: 6, feedback: 0.86 })
      const soft = await render(57, { source: 6 }, { velocity: 0.25 })
      const mod = await render(
        57,
        { source: 6, brightness: 0.98 },
        { setup: (u) => u.params.brightness.setValueAtTime(0.03, 0.15) },
      )
      const patch = {
        ratio: 2,
        ratio2: 1.5,
        index: 1.3,
        index2: 0.95,
        bSustain: 1,
        cSustain: 1,
        bPitchSustain: 1,
        cPitchSustain: 1,
      }
      const linked = await render(57, { ...patch, algorithm: 5 }, { fm: true })
      const existing = await render(57, { ...patch, algorithm: 2 }, { fm: true })
      const expressive = []
      for (const edit of [
        { bPitchSustain: 0.68 },
        { cPitchSustain: 0.7 },
        { ratio2Fine: 0.91 },
        { ratioFine: 1.004 },
      ]) {
        expressive.push(delta(linked, await render(57, { ...patch, algorithm: 5, ...edit }, { fm: true })))
      }
      const played = await render(
        57,
        { ...patch, algorithm: 5, velocityIndex: 1 },
        { fm: true, velocity: 0.25 },
      )
      const loud = await render(57, { ...patch, algorithm: 5, level: 1 }, { fm: true, chord: 12 })
      const sidebands = (x) =>
        [110, 330, 550, 770, 990].reduce((sum, f) => sum + amplitude(x, f, 0.46, 1.06), 0)
      const data = {
        sr,
        accuracy,
        slope: +slope.toFixed(2),
        parity,
        power,
        closest,
        fallback: delta(raw, pluck),
        brightness: [richness(dark), richness(bright)],
        silence: maxabs(silent),
        release: [rms(held, 0.15, 0.23), rms(held, 0.42, 0.6)],
        peak: maxabs(chord),
        damping: rms(damping, 0.25, 0.38) / rms(pluck, 0.25, 0.38),
        velocity: rms(soft) / rms(pluck),
        controls,
        modulation: richness(mod),
        fm: [sidebands(existing), sidebands(linked), Math.min(...expressive), maxabs(loud)],
        fmVelocity: [
          amplitude(linked, 660) / amplitude(linked, 220),
          amplitude(played, 660) / amplitude(played, 220),
        ],
      }
      results.push(data)
    }
    return results
  })
  for (const row of report) {
    const {
      sr,
      accuracy,
      slope,
      parity,
      power,
      closest,
      fallback,
      brightness,
      silence,
      release,
      peak,
      damping,
      velocity,
      controls,
      modulation,
      fm,
      fmVelocity,
    } = row
    const check = (ok, label) => assert.ok(ok, sr + ' ' + label + ' ' + JSON.stringify(row))
    check(
      accuracy.every((c) => Math.abs(c) < 0.25),
      'fundamental error in cents',
    )
    check(Math.abs(slope + 24) < 0.15, 'T60 decay')
    check(parity < 0.001, 'even harmonic suppression')
    check(power.every((r) => r > 0.001 && r < 0.75) && closest > 0.001, 'seven distinct exciters')
    check(
      controls.every((x) => x > 0.0001),
      'exciter and performance controls',
    )
    check(fallback < 1e-5, 'synchronous and worklet paths agree')
    check(
      brightness[1] > 20 * brightness[0] && modulation < brightness[1] * 0.25,
      'tone control and automation',
    )
    check(silence === 0 && release[0] > 0.01 && release[1] < 1e-6, 'input isolation and note off')
    check(
      peak <= 0.98 && peak > 0.3 && damping < 0.1 && Math.abs(velocity - 0.29) < 0.03,
      'level, feedback and velocity',
    )
    check(
      fm[0] > 0.01 && fm[1] < 1e-5 && fm[2] > 0.01 && fm[3] <= 0.98,
      'linked FM spectrum, envelopes and trims',
    )
    check(fmVelocity[1] < 0.55 * fmVelocity[0], 'velocity-dependent index')
    console.log(
      sr + ' Hz',
      'max error',
      Math.max(...accuracy.map(Math.abs)).toFixed(4),
      'ct, decay',
      slope,
      'dB, peaks',
      peak.toFixed(4),
      fm[3].toFixed(4),
    )
  }
  // The portable HTML path uses a data URL for the worklet. Verify that a
  // held, continuously driven string remains controllable and releases.
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: js.outputFiles[0].text })
  const live = await page.evaluate(async () => {
    const { prepareStrings, createVoice } = window.api
    const ctx = new OfflineAudioContext(1, 48000, 48000)
    await prepareStrings(ctx)
    const u = createVoice(ctx, {
      kind: 'karplusStrong',
      params: { engine: 0, source: 5, release: 0.1 },
    })
    const driver = ctx.createOscillator()
    driver.frequency.value = 220
    driver.connect(u.input)
    driver.start()
    u.output.connect(ctx.destination)
    const off = u.perform({ pitch: 57, velocity: 1, vibrato: 0.02 })
    const pause = ctx.suspend(0.4)
    const done = ctx.startRendering()
    await pause
    off()
    off()
    await ctx.resume()
    const x = (await done).getChannelData(0)
    u.dispose()
    return [x.slice(4800, 14400).some((v) => Math.abs(v) > 0.01), x.slice(27000).every((v) => v === 0)]
  })
  assert.deepEqual(live, [true, true])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

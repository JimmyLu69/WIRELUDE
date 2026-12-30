import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { writeFile, mkdir } from 'node:fs/promises'
const bundle = await build({
  platform: 'browser',
  format: 'iife',
  write: false,
  bundle: true,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {demoProject} from './src/demo.ts'
import {Engine} from './src/audio.ts'
import {stereo,processEffect} from './src/production-fx.ts'
import {makeClip,makeLane} from './src/production.ts'
import {measureMaster} from './src/space-meter.ts'
import {makeSpace,convolve} from './src/studio-dsp.ts'
import {RackRoute} from './src/rack-route.ts'
import {renderPlayer} from './src/players.ts'
import {renderSong,clearVoiceCache} from './src/song-render.ts'
import {prepareRack,LiveRack} from './src/live-rack.ts'
import {conductor} from './src/conductor.ts'
import {scoreMap} from './src/score-map.ts'
import {zones,plan,packs,packSource} from './src/packs.ts'
window.lab={RackRoute,convolve,demoProject,Engine,stereo,makeClip,makeLane,processEffect,measureMaster,makeSpace,renderSong,renderPlayer,clearVoiceCache,LiveRack,prepareRack,conductor,scoreMap,zones,plan,packs,packSource}`,
  },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://audio.test/**', (r) =>
    r.fulfill({
      body: '<title>DSP lab</title>',
      contentType: 'text/html',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  )
  await page.goto('https://audio.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const data = await page.evaluate(async () => {
    const {
      demoProject,
      Engine,
      stereo,
      makeClip,
      makeLane,
      processEffect,
      measureMaster,
      makeSpace,
      renderSong,
      renderPlayer,
      clearVoiceCache,
      RackRoute,
      convolve,
      LiveRack,
      prepareRack,
      conductor,
      scoreMap,
      zones,
      plan,
      packs,
      packSource,
    } = window.lab
    const sr = 48000,
      n = sr,
      pi = Math.PI
    const test = (condition, what) => {
      if (!condition) throw Error(what)
    }
    const make = (f) => {
      const b = stereo(n)
      for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) b.getChannelData(c)[i] = f(i / sr, c, i)
      return b
    }
    const tone = (hz, t) => Math.sin(2 * pi * hz * t)
    function rms(b, start = 0, end = 1) {
      const x = b.getChannelData(0)
      let y = 0
      for (let i = Math.round(start * sr); i < Math.min(x.length, end * sr); i++) y += x[i] ** 2
      return Math.sqrt(y / ((end - start) * sr))
    }
    function db(b, f, from = 0.5, to = 1) {
      const x = b.getChannelData(0)
      let u = 0,
        v = 0
      for (let i = Math.round(from * sr); i < to * sr; i++) {
        u += x[i] * tone(f, i / sr)
        v += x[i] * Math.cos((2 * pi * f * i) / sr)
      }
      return 20 * Math.log10((2 * Math.hypot(u, v)) / ((to - from) * sr))
    }
    const selective = []
    for (const detector of [70, 1000]) {
      const signal = make((t) => 0.1 * tone(1000, t)),
        key = make((t) => 0.24 * tone(detector, t))
      const level = db(signal, 1000)
      processEffect(
        signal,
        { kind: 'dynamicEq', amount: 1, threshold: -22, frequency: 1000, q: 2, gain: -9, key: 'trigger' },
        key,
      )
      selective.push(db(signal, 1000) - level)
    }
    test(Math.abs(selective[0]) < 0.1 && selective[1] < -7, 'dynamic EQ selectivity ' + selective)
    const restored = []
    for (const f of [50, 60]) {
      const sample = make((t) => 0.24 * tone(f, t) + 0.18 * tone(880, t))
      const hum = db(sample, f),
        useful = db(sample, 880)
      processEffect(sample, { kind: 'deHum', amount: 1, frequency: f })
      const loss = db(sample, f) - hum,
        keep = db(sample, 880) - useful
      test(loss < -23 && Math.abs(keep) < 0.4, 'hum rejection ' + [f, loss, keep])
      restored.push({ hz: f, loss, keep })
    }
    const spectral = make((t) => 0.35 * tone(1700, t) + 0.23 * tone(300, t))
    const original = db(spectral, 1700, 0.35, 0.65)
    processEffect(spectral, {
      kind: 'spectralRepair',
      at: 0.23,
      end: 0.77,
      frequency: 1400,
      high: 2000,
      amount: 1,
    })
    const repair = [db(spectral, 1700, 0.35, 0.65) - original, db(spectral, 1700, 0.05, 0.15) - original]
    test(repair[0] < -18 && Math.abs(repair[1]) < 0.2, 'local repair ' + repair)
    const master = make(
      (t, c, i) => 0.32 * tone(82, t) * (c ? -1 : 1) + 0.95 * tone(1199, t) + (i === 20201 ? 1.6 : 0),
    )
    processEffect(master, { kind: 'multiband', target: -14, ceiling: -1.4, amount: 1 })
    const measured = measureMaster(master)
    test(measured.truePeak <= -1.399 && measured.truePeak > -30, 'true peak ' + measured.truePeak)
    const compressors = []
    const curves = []
    for (const kind of ['fet', 'opto', 'vca', 'variMu']) {
      const b = make((t) => (t >= 0.2 && t < 0.45 ? 0.86 : 0.09) * tone(600, t))
      processEffect(b, { kind, threshold: -20, ratio: 4, amount: 1 })
      const curve = [0.201, 0.215, 0.39, 0.46, 0.55, 0.75].map((s) => rms(b, s, s + 0.01))
      test(curve[2] < 0.52 && curve.every(Number.isFinite), 'compression ' + kind + ' ' + curve)
      for (const row of curves)
        test(
          curve.some((v, i) => Math.abs(v - row[i]) > 0.012),
          'indistinct compression ' + kind,
        )
      curves.push(curve)
      compressors.push({ kind, curve })
    }
    const rooms = {}
    for (const kind of ['plate', 'spring', 'hall', 'chamber', 'shimmer', 'earlyRoom']) {
      const b = make((t, c, i) => +(i === 0))
      processEffect(b, { kind, amount: 1, decay: 1 })
      const tail = rms(b, 0.1, 0.45),
        late = rms(b, 0.75, 0.99)
      test(tail > 1e-6 && tail > late, 'missing decay ' + kind)
      rooms[kind] = [tail, late]
      if (kind === 'earlyRoom') continue
      const factory = makeSpace(sr, { kind, amount: 1, decay: 1 }),
        l = new Float32Array(n),
        r = new Float32Array(n)
      l[0] = r[0] = 1
      for (let i = 0; i < n; i += 128) factory(l.subarray(i, i + 128), r.subarray(i, i + 128), 128)
      test(
        l.every((v, i) => v === b.getChannelData(0)[i]),
        'block drift ' + kind,
      )
    }
    const guitar = makeLane('guitar')
    const ctx = new OfflineAudioContext(2, n, sr)
    await prepareRack(ctx)
    const rack = new LiveRack(ctx, true)
    const chain = [
      { kind: 'tube', amount: 0.4 },
      { kind: 'hall', amount: 0.4 },
      { kind: 'equalizer', frequency: 600, gain: -3, amount: 0.8 },
    ]
    const dry = make((t) => (t < 0.1 || t > 0.6 ? 0 : 0.45 * tone(600, t)))
    const src = ctx.createBufferSource()
    src.buffer = dry
    src.connect(rack.node).connect(ctx.destination)
    rack.set(chain, conductor({ bars: 1 }, 120), 0, 0)
    await rack.configured()
    src.start()
    const result = await ctx.startRendering()
    for (const fx of chain) processEffect(dry, fx)
    let diff = 0
    for (let i = sr * 0.1; i < sr; i++)
      diff = Math.max(diff, Math.abs(dry.getChannelData(0)[i] - result.getChannelData(0)[i]))
    test(rms(result) > 0.01 && diff < 1e-5, 'insert playback drift ' + diff)
    const routedDrift = []
    for (const rate of [44100, 48000, 96000]) {
      const frames = Math.ceil(rate * 0.48)
      const session = new OfflineAudioContext(2, frames, rate)
      await prepareRack(session)
      const inlet = session.createGain()
      const route = new RackRoute(session, inlet, true)
      const ir = session.createBuffer(1, Math.ceil(rate * 0.075), rate)
      ir.getChannelData(0)[0] = 1
      ir.getChannelData(0)[113] = 0.5
      const input = stereo(frames, rate)
      for (let c = 0; c < 2; c++) {
        const x = input.getChannelData(c)
        for (let i = Math.floor(rate * 0.051); i < rate * 0.32; i++)
          x[i] = 0.32 * tone(441, i / rate) + 0.18 * tone(6703, i / rate)
      }
      const list = [
        { kind: 'compressor', amount: 0.72 },
        { kind: 'hall', ir: 'room', amount: 0.37 },
        { kind: 'bandComp', amount: 0.56 },
        { kind: 'grainDelay', amount: 0.23, at: 0.05 },
        { kind: 'modalBody', amount: 0.12 },
        { kind: 'djFilter', amount: 0.27 },
        { kind: 'studioDrive', amount: 0.73 },
        { kind: 'deEss', amount: 0.61 },
        { kind: 'tube', amount: 0.26 },
      ]
      const signal = session.createBufferSource()
      signal.buffer = input
      signal.connect(inlet)
      route.node.connect(session.destination)
      route.set(list, conductor({ bars: 1 }, 120), 0, 0, () => undefined, new Map([['room', ir]]))
      await route.configured()
      signal.start()
      const actual = await session.startRendering()
      for (const fx of list) {
        processEffect(input, fx)
        if (fx.ir) await convolve(input, ir, fx)
      }
      let error = 0
      for (let c = 0; c < 2; c++) {
        const x = actual.getChannelData(c),
          ref = input.getChannelData(c)
        for (let j = 0; j < x.length; j++) error = Math.max(error, Math.abs(x[j] - ref[j]))
      }
      test(rms(actual) > 0.001 && error < 1e-5, 'IR + worklet difference ' + rate + ' ' + error)
      routedDrift.push({ rate, error })
    }
    const packsChecked = {}
    for (const pack of packs) {
      const lane = makeLane(packSource[pack])
      lane.pack = pack
      const layers = new Set(),
        roots = new Set()
      for (const pitch of pack === 'grand'
        ? Array.from({ length: 88 }, (_, i) => 21 + i)
        : [36, 38, 42, 44, 46, 50, 60, 72]) {
        for (let index = 0; index < 16; index++) {
          const hits = plan(
            pack,
            lane,
            { pitch, style: 'natural', v: (index + 0.5) / 16, t: 0, length: 0.4 },
            index,
          )
          if (pack === 'virtuosity' && [60, 72].includes(pitch)) {
            test(!hits.length, 'unmapped kit must be silent')
            continue
          }
          test(hits.length && hits.every((h) => Number.isFinite(h.level) && h.rate > 0), 'zone ' + pack)
          if (pack === 'grand')
            test(
              hits.some((s) => s.z.role === 'release' && s.z.root === pitch),
              'missing release',
            )
          for (const { z } of hits.filter((h) => h.z.role === 'main')) {
            layers.add(z.layer)
            roots.add(z.root)
          }
        }
      }
      packsChecked[pack] = { files: zones(pack).length, layers: layers.size, roots: roots.size }
    }
    test(packsChecked.grand.roots === 30 && packsChecked.grand.layers === 16, 'piano coverage')
    const articulation = {}
    for (const [source, styles] of Object.entries({
      electricBass: ['ghost', 'slap', 'pop', 'finger', 'pick'],
      choir: ['ee', 'oh', 'ah'],
      guitar: ['palmMute', 'hammer', 'slide', 'harmonic'],
    })) {
      const list = []
      for (const style of styles) {
        const b = await renderPlayer(
          { ...guitar, source, style },
          [
            { pitch: 52, length: 2, step: 0, velocity: 0.8 },
            { pitch: 57, length: 3, step: 3, velocity: 0.8 },
          ],
          0.125,
          n,
          sr,
        )
        const x = b.getChannelData(0)
        for (const y of list)
          test(
            y.some((v, i) => Math.abs(v - x[i]) > 0.0001),
            'identical ' + source + ' ' + style,
          )
        list.push(x)
        test(rms(b) > 1e-5, 'silent ' + style)
        articulation[source + '/' + style] = rms(b)
      }
    }
    const p = demoProject(),
      a = makeLane('guitar'),
      b = makeLane('electricBass')
    a.clips.push({ ...makeClip(0, 16), notes: p.tracks[2].notes.filter((x) => x.step < 16) })
    b.clips.push({ ...makeClip(0, 16), notes: p.tracks[1].notes.filter((x) => x.step < 16) })
    b.chain.push({ kind: 'sidechain', amount: 0.45, key: a.id })
    p.production = {
      timeline: { lanes: [a, b], bars: 2, changes: [{ bar: 1, bpm: 95, beats: 3, unit: 4 }] },
      master: chain,
    }
    clearVoiceCache()
    const t = performance.now(),
      raw = await renderSong(p),
      first = performance.now() - t,
      again = await renderSong(p),
      second = performance.now() - t - first
    test(
      raw.getChannelData(0).every((v, i) => v === again.getChannelData(0)[i]),
      'cache changed audio',
    )
    const e = new Engine(),
      wait = (ms) => new Promise((r) => setTimeout(r, ms))
    await e.play(structuredClone(p))
    await wait(300)
    const old = e.getRenderStatus()
    for (const kind of ['spring', 'plate', 'chamber', 'hall', 'shimmer']) {
      chain[1].kind = kind
      b.panAutomation = [
        { step: 0, value: -0.32 },
        { step: 12, value: 0.4 },
      ]
      b.chain[0].amount += 0.05
      e.update(structuredClone(p))
      await wait(85)
    }
    const last = e.getRenderStatus(),
      status = e.getOutputStatus()
    e.stop()
    test(
      old.renders === 2 && last.renders === 2 && last.changes === 6 && status.truePeak > 0,
      'incremental ' + JSON.stringify({ old, last, status }),
    )
    // Measure dispatch and the scheduled audio-clock lead separately. Neither is a hardware loopback.
    const live = e.audioContext(),
      silent = live.createBuffer(2, 4800, live.sampleRate)
    const create = live.createBufferSource.bind(live)
    const delays = [],
      leads = []
    let tap
    live.createBufferSource = () => {
      const source = create(),
        start = source.start.bind(source)
      source.start = (at, ...args) => {
        start(at, ...args)
        tap(at)
      }
      return source
    }
    for (let j = 0; j < 110; j++) {
      await new Promise((resolve, reject) => {
        const t = performance.now()
        tap = (at) => {
          if (j >= 10) {
            delays.push(performance.now() - t)
            leads.push(Math.max(0, at - live.currentTime) * 1000)
          }
          resolve()
        }
        e.audition(
          async () => silent,
          (err) => {
            if (err) reject(err)
          },
        )
      })
      await wait(6)
    }
    e.stop()
    await live.close()
    const total = delays.map((a, i) => a + leads[i]).sort((a, b) => a - b)
    delays.sort((a, b) => a - b)
    const warm = {
      count: total.length,
      dispatchMedianMs: delays[49],
      dispatchP99Ms: delays[98],
      leadMaxMs: Math.max(...leads),
      toScheduledP99Ms: total[98],
    }
    test(total.length === 100 && warm.leadMaxMs <= 3.01, 'scheduling lead ' + JSON.stringify(warm))
    return {
      warm,
      selective,
      restored,
      repair,
      peak: measured.truePeak,
      compressors,
      rooms,
      diff,
      routedDrift,
      articulation,
      packsChecked,
      render: { first, second, last },
      music: scoreMap(p).music.groove,
    }
  })
  assert.deepEqual(errors, [])
  await mkdir('artifacts', { recursive: true })
  await writeFile(process.argv[2] || 'artifacts/audio21.json', JSON.stringify(data, null, 2) + '\n')
  console.log(
    JSON.stringify({
      selective: data.selective,
      warm: data.warm,
      hum: data.restored,
      repair: data.repair,
      peak: data.peak,
      drift: data.diff,
      routed: data.routedDrift,
      render: data.render,
    }),
  )
} finally {
  await browser.close()
}

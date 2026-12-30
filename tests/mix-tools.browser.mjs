// Synthetic impulses, tones and internally generated buffers only. Muted browser,
// isolated origin, no studio server and no saved project.
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({
  platform: 'browser',
  bundle: true,
  format: 'iife',
  write: false,
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
  import {createRoot} from 'react-dom/client'
  import {Recorder,stemZip,renderTaps} from './src/Recorder.tsx'
  import {MixMeter} from './src/MixMeter.tsx'
  import {createEffect,prepareEffects} from './src/effects.ts'
  import {makeNode} from './src/patch.ts'
  import {buildGraph,prepareGraph} from './src/patchAudio.ts'
  import {demoProject} from './src/demo.ts'
  import {fixedLatency,latencyPlan} from './src/effects-latency.ts'
  import {exportStems,renderStemBuffers} from './src/stemExport.ts'
  import {mixPresets} from './src/mix-presets.ts'
  Object.assign(window,{createEffect,prepareEffects,makeNode,buildGraph,prepareGraph,demoProject,
    fixedLatency,latencyPlan,exportStems,renderStemBuffers,stemZip,renderTaps,mixPresets})
  window.ui=p=>createRoot(document.getElementById('app')).render(
    <><MixMeter id="live" bands={1}/><Recorder project={p} engine={{}} playing={false} notify={()=>{}}/></>)
  `,
  },
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  headless: true,
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage({ locale: 'en-US' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('http://localhost/**', (r) =>
    r.fulfill({ body: '<!doctype html><div id="app"></div>', contentType: 'text/html' }),
  )
  await page.goto('http://localhost/mix')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const main = await page.evaluate(async () => {
    const check = (v, s) => {
      if (!v) throw Error(s)
    }
    const peak = (x) => x.reduce((a, b) => Math.max(a, Math.abs(b)), 0)
    const level = (x) => Math.sqrt(x.reduce((a, b) => a + b * b, 0) / x.length)
    const db = (v) => 20 * Math.log10(v)
    const near = (a, b, t) => check(Math.abs(a - b) < t, [a, b, t].join(' '))
    const node = (kind, params = {}, id = kind) => makeNode(kind, id, 0, 0, params)
    const cable = (from, to, amount = 1, port = 'audio') => ({ from, to, port, amount })
    const stats = []
    for (const sr of [44100, 48000, 96000]) {
      const tone = (hz, amp = 0.35) =>
        Float32Array.from({ length: sr / 2 }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / sr))
      const pulse = tone(0)
      pulse[4096] = 0.15
      const src = (ctx, data) => {
        const s = ctx.createBufferSource()
        s.buffer = ctx.createBuffer(2, data.length, sr)
        s.buffer.copyToChannel(data, 0)
        s.buffer.copyToChannel(
          data.map((x) => -x),
          1,
        )
        s.start()
        return s
      }
      async function render(kind, params, data, side) {
        const ctx = new OfflineAudioContext(2, data.length, sr)
        await prepareEffects(ctx)
        const u = createEffect(ctx, node(kind, params))
        src(ctx, data).connect(u.input)
        if (side) src(ctx, side).connect(u.side)
        u.output.connect(ctx.destination)
        const y = await ctx.startRendering()
        u.dispose?.()
        const l = y.getChannelData(0),
          r = y.getChannelData(1)
        check(peak(l) > 0 && Number.isFinite(level(r)), 'bad ' + kind)
        if (['bandCompressor', 'dynamicEq'].includes(kind))
          check(peak(l.map((v, i) => v + r[i])) < 1e-6, 'lost stereo link')
        return l
      }
      const tail = (x) => x.slice(sr / 4)
      const delta = async (kind, p, x, key) => db(level(tail(await render(kind, p, x, key))) / level(tail(x)))
      const eq = { frequency: 3000, threshold: -32, ratio: 12, q: 3, range: -10, attack: 1 }
      const cut = await delta('dynamicEq', eq, tone(3000))
      near(cut, -10, 0.04)
      near(await delta('dynamicEq', eq, tone(3000, 0.001)), 0, 0.02)
      near(await delta('dynamicEq', { ...eq, range: 5 }, tone(3000)), 5, 0.04)
      near(await delta('dynamicEq', { ...eq, sidechain: 1 }, tone(3000, 0.001), tone(3000)), -10, 0.03)
      near(await delta('dynamicEq', { ...eq, sidechain: 1 }, tone(3000, 0.001), tone(50)), 0, 0.03)
      const plain = { lowRatio: 1, midRatio: 1, highRatio: 1 }
      for (const f of [60, 180, 1000, 3100, 9000])
        near(await delta('bandCompressor', plain, tone(f)), 0, 0.03)
      const compress = { ...plain, lowRatio: 8, lowThreshold: -32, lowAttack: 2 }
      const low = await delta('bandCompressor', compress, tone(50))
      check(low < -14, 'low band dynamics ' + low)
      near(await delta('bandCompressor', compress, tone(6000)), 0, 0.04)
      const split = await Promise.all(
        [0, 1, 2, 3].map((solo) => render('bandCompressor', { ...compress, solo }, tone(320))),
      )
      check(
        peak(split[0].map((v, i) => v - split[1][i] - split[2][i] - split[3][i])) < 2e-7,
        'solo reconstruction',
      )
      for (const [kind, params] of [
        ['mastering', { mono: 0, input: 0, glue: 0 }],
        ['compressor', { mode: 1, lookahead: 4.7, mix: 0 }],
        ['compressor', { mode: 0 }],
        ['distortion', { mode: 0 }],
        ['dynamicEq', { lookahead: 3, ratio: 1 }],
        ['analogTape', { oversampling: 1, mix: 0 }],
        ['analogTape', { oversampling: 2, mix: 0 }],
        ['analogTape', { oversampling: 3, mix: 0 }],
        ['pitchShift', { mix: 1, ratio: 1.5, latency: 1 }],
        ['pitchShift', { mix: 1, ratio: 1.5, latency: 0 }],
      ]) {
        const out = await render(kind, params, pulse)
        const pos = out.indexOf(peak(out))
        check(
          pos - 4096 === fixedLatency(node(kind, params), sr),
          kind + ' latency ' + (pos - 4096) + ' expected ' + fixedLatency(node(kind, params), sr),
        )
      }
      async function graphNull(separate, pitch) {
        const ctx = new OfflineAudioContext(2, pulse.length, sr)
        const p = demoProject()
        p.patch = {
          bars: 1,
          nodes: [
            node('trackIn'),
            node('analogTape', { mix: 0, oversampling: 3 }),
            node('compressor', { mode: 1, mix: 0, lookahead: 3 }),
            node('output'),
            node('output', {}, 'other'),
          ],
          cables: [
            cable('trackIn', 'analogTape'),
            cable('analogTape', 'compressor'),
            cable('compressor', 'output'),
            cable('trackIn', separate ? 'other' : 'output', -1),
          ],
        }
        if (pitch)
          p.patch.nodes[1] = node(
            pitch,
            { latency: 1, mix: 0.5, ...(pitch === 'pitchShift' ? { ratio: 1 } : {}) },
            'analogTape',
          )
        const g = buildGraph(ctx, p, ctx.destination, await prepareGraph(ctx, p), 0, 0, true)
        src(ctx, pulse).connect(g.tracks[0])
        const rendered = await ctx.startRendering()
        g.stop(0)
        check(
          g.latency.total === (pitch ? (sr > 64000 ? 1024 : 512) : 84) + Math.floor(sr * 0.003),
          'bad total',
        )
        const residue = peak(rendered.getChannelData(0))
        check(residue < 2e-5, 'PDC null ' + residue)
        return residue
      }
      stats.push({
        sr,
        cut,
        low,
        null: await graphNull(false),
        outputs: await graphNull(true),
        pitch: await graphNull(false, 'pitchShift'),
        chorus: await graphNull(true, 'pitchChorus'),
      })
    }
    const loop = { ...cable('feedback', 'gain'), tap: 'Return' }
    const route = cable('gain', 'feedback')
    const feedback = latencyPlan(
      {
        nodes: [node('trackIn'), node('feedback'), node('gain'), node('mastering')],
        cables: [cable('trackIn', 'mastering'), cable('mastering', 'feedback'), loop, route],
      },
      48000,
    )
    check(!feedback.delays.has(loop) && !feedback.delays.has(route), 'changed feedback timing')
    const main = cable('trackIn', 'dynamicEq')
    const side = latencyPlan(
      {
        nodes: [node('trackIn'), node('mastering'), node('dynamicEq')],
        cables: [main, cable('trackIn', 'mastering'), cable('mastering', 'dynamicEq', 1, 'side')],
      },
      48000,
    )
    check(side.delays.get(main) === 256, 'sidechain PDC')
    const p = demoProject()
    p.bpm = 120
    for (const t of p.tracks)
      t.notes = [{ step: 4, length: 1, pitch: t.id === 'drums' ? 36 : 60, velocity: 0.6 }]
    p.tracks[2].muted = true
    p.patch = {
      nodes: [node('trackIn'), node('analogTape', { mix: 0, oversampling: 3 }), node('output')],
      bars: 1,
      cables: [cable('trackIn', 'analogTape'), cable('analogTape', 'output')],
    }
    const options = {
      tracks: true,
      modules: [{ id: 'analogTape', name: 'tape' }],
      format: 'f32',
      rate: 48000,
      tail: 1,
    }
    const { rendered, taps, frames } = await renderStemBuffers(p, options)
    check(taps.length === 5 && frames === 144000 && taps[4].skip === 84, 'stem timing')
    const track = rendered.getChannelData(0).slice(0, frames)
    check(peak(track) > 0.01 && peak(track.slice(0, 23996)) === 0, 'track origin')
    check(peak(rendered.getChannelData(4)) === 0, 'muted track')
    check(peak(track.map((v, i) => v - rendered.getChannelData(8)[84 + i])) < 1e-7, 'tap phase')
    const pcm = await exportStems(p, { ...options, tracks: false, format: 'pcm24', tail: 0, rate: 44100 })
    const wav = new DataView(await pcm.files[0].file.arrayBuffer())
    check(
      wav.getUint16(34, true) === 24 &&
        wav.getUint32(24, true) === 44100 &&
        wav.byteLength === 44 + 6 * 88200,
      '24-bit WAV',
    )
    const legacy = await renderTaps(p, [{ id: 'trackIn', name: 'track' }, ...options.modules])
    const dry = new Uint8Array(await legacy.stems[0].file.arrayBuffer())
    const wet = new Uint8Array(await legacy.stems[1].file.arrayBuffer())
    check(
      dry.every((x, i) => x === wet[i]),
      'legacy tap PDC mismatch',
    )
    const hot = {
      ...p,
      patch: {
        bars: 1,
        nodes: [node('dcOffset', { offset: 0.75 }), node('gain', { gain: 2 })],
        cables: [cable('dcOffset', 'gain')],
      },
    }
    const float = await exportStems(hot, {
      ...options,
      tracks: false,
      modules: [{ id: 'gain', name: 'gain' }],
      tail: 0,
    })
    const samples = new Float32Array(await float.files[0].file.arrayBuffer(), 56)
    check(peak(samples) === 1.5 && float.manifest.stems[0].clipped === 0, 'floating point headroom')
    const clipped = await exportStems(hot, {
      ...options,
      format: 'pcm24',
      tracks: false,
      modules: [{ id: 'gain', name: 'gain' }],
      tail: 0,
    })
    check(clipped.manifest.stems[0].clipped === 192000, 'PCM overload reporting')
    const long = structuredClone(p)
    long.patch.bars = 9
    long.tracks[0].delay = 0
    long.tracks[0].notes.push({ step: 21, length: 1, pitch: 36, velocity: 0.6 })
    const full = await renderStemBuffers(long, { ...options, tracks: false })
    const drum = full.rendered.getChannelData(0).slice(84)
    check(peak(drum.slice(16.5 * 48000, 17 * 48000)) > 0.01, 'missing ninth bar')
    check(peak(drum.slice(18.5 * 48000)) < 1e-5, 'extra notes entered tail')
    ui(p)
    const live = new AudioContext({ sampleRate: 48000 })
    await live.resume()
    await prepareEffects(live)
    const u = createEffect(
      live,
      node('dynamicEq', { frequency: 3000, ratio: 8, threshold: -40, range: -10 }, 'live'),
    )
    const muted = live.createGain()
    muted.gain.value = 0
    const osc = live.createOscillator()
    osc.frequency.value = 3000
    osc.connect(u.input)
    u.output.connect(muted).connect(live.destination)
    osc.start()
    window.stopLive = async () => {
      osc.stop()
      u.dispose()
      await live.close()
    }
    return stats
  })
  await page.waitForFunction(
    () => +document.querySelector('[role=meter]')?.getAttribute('aria-valuenow') < -9.8,
    null,
    { timeout: 5000 },
  )
  await page.evaluate(() => window.stopLive())
  await page.waitForFunction(
    () => document.querySelector('[role=meter]')?.getAttribute('aria-valuenow') === '0',
    null,
    { timeout: 5000 },
  )
  await page.getByRole('button', { name: 'Multitrack recorder' }).click()
  await page.locator('summary').click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: /Export stems/ }).click()
  const data = await (await downloaded).createReadStream()
  const chunks = []
  for await (const c of data) chunks.push(c)
  const zip = Buffer.concat(chunks)
  const files = new Map()
  for (let i = 0; zip.readUInt32LE(i) === 0x04034b50;) {
    const method = zip.readUInt16LE(i + 8)
    const bytes = zip.readUInt32LE(i + 18),
      n = zip.readUInt16LE(i + 26)
    const label = zip.toString('utf8', i + 30, i + 30 + n)
    const start = i + 30 + n
    const payload = zip.subarray(start, start + bytes)
    files.set(label, method === 8 ? inflateRawSync(payload) : payload)
    i = start + bytes
  }
  assert.deepEqual(errors, [])
  const manifest = JSON.parse(files.get('manifest.json').toString())
  assert.equal(manifest.stems.length, 4)
  assert.equal(manifest.frames, 96000)
  assert.equal(manifest.originFrame, 0)
  for (const stem of manifest.stems) {
    const data = files.get(stem.filename)
    assert.equal(data.readUInt16LE(20), 3)
    assert.equal(data.readUInt16LE(34), 32)
    assert.equal(data.length, 56 + 96000 * 8)
  }
  console.log('Dynamics and latency', main, 'ZIP', zip.length)
} finally {
  await browser.close()
}

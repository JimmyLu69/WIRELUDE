// Isolated, muted browser. No running studio or physical audio inputs required.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const bundle = await build({
  bundle: true,
  write: false,
  minify: true,
  outdir: 'memory',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {Engine,joinLoop,channel,exportWav,encodeTake} from './src/audio.ts'
    import {createGuard,protectRender,protectMonitor} from './src/output-safety.ts'
    import {demoProject} from './src/demo.ts'
    import {makeNode} from './src/patch.ts'
    import {createRoot} from 'react-dom/client'
    import {OutputStatus} from './src/OutputStatus.tsx'
    import {recordTaps} from './src/Recorder.tsx'
    import {performanceIO} from './src/patchAudio.ts'
    import {armThreshold,thresholdDefaults} from './src/thresholdCapture.ts'
    window.tools={Engine,joinLoop,channel,exportWav,encodeTake,demoProject,createGuard,protectRender,protectMonitor,makeNode,recordTaps,performanceIO,armThreshold,thresholdDefaults,
      render:e=>createRoot(document.body.appendChild(document.createElement('div'))).render(<OutputStatus engine={e}/>)}
  `,
  },
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') console.log(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  for (const file of bundle.outputFiles)
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
    else await page.addStyleTag({ content: file.text })
  const checks = await page.evaluate(async () => {
    const { createGuard, protectRender, protectMonitor } = window.tools
    // Independent, longer Hann-windowed sinc detector at 8x.
    function truePeak(data) {
      let peak = 0
      for (let phase = 0; phase < 8; phase++) {
        const taps = []
        for (let k = -31; k <= 32; k++) {
          const x = Math.PI * (k - phase / 8)
          taps.push(x === 0 ? 1 : (Math.sin(x) / x) * (0.5 + 0.5 * Math.cos(x / 32)))
        }
        for (let i = 0; i < data.length; i++) {
          let y = 0
          for (let j = 0; j < 64; j++) y += (data[i - 31 + j] ?? 0) * taps[j]
          peak = Math.max(peak, Math.abs(y))
        }
      }
      return peak
    }
    const results = []
    for (const rate of [44100, 48000, 96000]) {
      const create = (length) => new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate })
      const normal = create(16000)
      const mono = normal.getChannelData(0)
      for (let i = 0; i < mono.length; i++) mono[i] = 0.8 * Math.sin((2 * Math.PI * i) / 48)
      const clean = mono.slice()
      const normalStats = await protectRender(normal)
      const exact = mono.every((x, i) => x === clean[i]) && normalStats.reductionDb === 0
      const loud = create(18000)
      const left = loud.getChannelData(0),
        right = loud.getChannelData(1)
      for (let i = 0; i < left.length; i++) {
        left[i] =
          i < 2200
            ? 0
            : Math.min(1, (i - 2200) / 400, (left.length - i) / 400) *
              1.2 *
              Math.sin((Math.PI / 2) * i + Math.PI / 4)
        right[i] = left[i] * -0.5
      }
      const headroom = await protectRender(loud)
      const linked = left.every((x, i) => x === -2 * right[i])
      const peak = truePeak(left)
      const input = create(18000)
      const impulse = input.getChannelData(0)
      impulse[0] = 1.7
      impulse[451] = 8
      impulse[1635] = -16
      impulse[17999] = 1.5
      input.getChannelData(1)[891] = Infinity
      const expected = impulse.slice()
      const delay = createGuard(rate).delay
      const ctx = new OfflineAudioContext(2, input.length + delay, rate)
      const src = ctx.createBufferSource()
      src.buffer = input
      const monitor = protectMonitor(ctx, src, ctx.destination)
      await monitor.ready
      src.start()
      const rendered = await ctx.startRendering()
      const output = rendered.getChannelData(0)
      const stats = await protectRender(input)
      let diff = 0
      for (let i = 0; i < impulse.length; i++) diff = Math.max(diff, Math.abs(impulse[i] - output[i + delay]))
      results.push({
        rate,
        delay,
        exact,
        linked,
        peak,
        headroom,
        stats,
        mode: monitor.read().mode,
        first: output.findIndex((v) => v !== 0),
        diff,
        impulsePeak: truePeak(impulse),
        aligned: impulse.every((v, i) =>
          expected[i] === 0 ? v === 0 : Math.sign(v) === Math.sign(expected[i]),
        ),
        finite: input.getChannelData(1).every(Number.isFinite),
      })
    }
    return results
  })
  for (const c of checks) {
    assert.equal(c.mode, 'guard', 'worklet must load from the minified standalone bundle')
    assert.ok(c.exact && c.linked && c.aligned && c.finite, JSON.stringify(c))
    assert.ok(c.headroom.samplePeak < 0.85 && c.headroom.truePeak > 1.19 && c.headroom.truePeak < 1.21)
    assert.ok(c.headroom.overloads > 1000 && c.headroom.reductionDb > 2)
    assert.ok(c.peak <= 0.9 && c.peak > 0.85 && c.impulsePeak <= 0.9, JSON.stringify(c))
    assert.equal(c.first, c.delay)
    assert.equal(c.stats.peakFrame, 1635)
    assert.equal(c.stats.truePeak, 16)
    assert.ok(c.stats.hotspots.some((x) => x.frame === 1635 && x.peak === 16))
    assert.ok(c.diff < 1e-6)
    console.log(
      'Guard ·',
      c.rate,
      'Hz ·',
      c.delay,
      'frames · 8x TP',
      c.peak.toFixed(5),
      '· impulse',
      c.impulsePeak.toFixed(5),
      '· realtime kernel vs WAV max error',
      c.diff,
    )
  }
  const arrangement = await page.evaluate(async () => {
    const { Engine, demoProject, joinLoop, channel, exportWav } = window.tools
    const rate = 48000,
      project = demoProject()
    const clip = new AudioBuffer({ numberOfChannels: 2, length: rate, sampleRate: rate })
    const pcm = clip.getChannelData(0)
    for (let i = 0; i < rate; i++) pcm[i] = i / rate - 0.5
    const clean = pcm.slice()
    const raw = new AudioBuffer({ numberOfChannels: 2, length: 2048, sampleRate: rate })
    raw.getChannelData(0)[500] = 1.75
    raw.getChannelData(1)[501] = -1.25
    const saved = await window.tools.encodeTake(raw).arrayBuffer()
    const decoded = await new OfflineAudioContext(2, 1, rate).decodeAudioData(saved.slice(0))
    const take = {
      a: decoded.getChannelData(0)[500],
      b: decoded.getChannelData(1)[501],
      format: new DataView(saved).getUint16(20, true),
      quietFormat: new DataView(await window.tools.encodeTake(clip).arrayBuffer()).getUint16(20, true),
    }
    const multi = new OfflineAudioContext(4, 8192, rate)
    const src = multi.createBufferSource()
    src.buffer = multi.createBuffer(4, 8192, rate)
    src.buffer.getChannelData(0)[1000] = 0.5
    src.buffer.getChannelData(2)[1000] = 3
    const protection = window.tools.protectMonitor(multi, src, multi.destination)
    await protection.ready
    src.start()
    const rendered = await multi.startRendering()
    const channels = Array.from({ length: 4 }, (_, i) => rendered.getChannelData(i)[1154])
    async function seam(range) {
      const begin = range ? (range[0] * rate) / 128 : 0
      const end = range ? (range[1] * rate) / 128 : rate
      const joined = joinLoop(clip, range).getChannelData(0)
      const ctx = new OfflineAudioContext(2, (end - begin) * 3, rate)
      const row = channel(ctx, ctx.destination, clip, 0, range?.[0] ?? 0, range)
      row.set(
        { ...project.tracks[1], volume: 1, pan: 0, delay: 0, lfoDepth: 0, cutoff: 16000, resonance: 0.71 },
        false,
      )
      const audio = (await ctx.startRendering()).getChannelData(0)
      let delta = 0,
        periodDiff = 0
      for (let i = end - begin - 512; i < end - begin + 512; i++) {
        periodDiff = Math.max(periodDiff, Math.abs(audio[i] - audio[i + end - begin]))
        delta = Math.max(delta, Math.abs(audio[i] - audio[i - 1]))
      }
      return {
        original: Math.abs(pcm[end - 1] - pcm[begin]),
        corrected: Math.abs(joined[end - 1] - joined[begin]),
        delta,
        periodDiff,
      }
    }
    const seams = await Promise.all([seam(), seam([32, 64])])
    const e = new Engine()
    e.prewarm(project)
    await new Promise((r) => setTimeout(r, 420))
    const prewarm = !e.ctx && e.cache.length === 4
    // Stress the mixer with identical, intentionally coherent sources.
    const bass = project.tracks[1]
    project.tracks = project.tracks.map((t) => ({ ...t, notes: [] }))
    project.tracks[1] = {
      ...bass,
      volume: 1,
      notes: Array(10).fill({ pitch: 36, step: 0, length: 12, velocity: 1 }),
    }
    const render = async (level) => {
      let stats
      const blob = await exportWav(project, level, (s) => (stats = s))
      const pcm = new Int16Array(await blob.arrayBuffer(), 44)
      let peak = 0
      for (const x of pcm) peak = Math.max(peak, Math.abs(x) / 32767)
      return { stats, peak, frames: pcm.length / 2 }
    }
    const hot = await render(1)
    const quiet = await render(0.05)
    const muted = await render(0)
    return { seams, hot, quiet, muted, prewarm, take, channels, clean: pcm.every((v, i) => v === clean[i]) }
  })
  assert.ok(arrangement.prewarm && arrangement.clean)
  assert.deepEqual(arrangement.take, { a: 1.75, b: -1.25, format: 3, quietFormat: 1 })
  const [mainL, mainR, cueL, cueR] = arrangement.channels
  assert.ok(
    mainL === 0.5 && mainR === 0 && cueL > 0.87 && cueL < 0.9 && cueR === 0,
    JSON.stringify(arrangement.channels),
  )
  for (const s of arrangement.seams) {
    assert.ok(
      s.original > 0.2 && s.corrected < 0.0001 && s.delta < 0.01 && s.periodDiff < 1e-5,
      JSON.stringify(s),
    )
  }
  const { hot, quiet, muted } = arrangement
  assert.ok(
    hot.peak <= 0.9 &&
      hot.peak > 0.7 &&
      hot.stats.truePeak > 1 &&
      hot.stats.overloads > 0 &&
      hot.stats.reductionDb > 0,
  )
  assert.equal(hot.frames, hot.stats.frames)
  assert.equal(hot.frames, 768000)
  assert.equal(muted.peak, 0)
  assert.equal(quiet.stats.reductionDb, 0)
  assert.ok(Math.abs(quiet.stats.truePeak * 20 - hot.stats.truePeak) < 1e-5)
  console.log(
    'WAV ·',
    hot.frames,
    'frames · pre',
    hot.stats.truePeak.toFixed(3),
    '· post',
    hot.peak.toFixed(3),
    '· max GR',
    hot.stats.reductionDb.toFixed(2),
    'dB · loop edges',
    arrangement.seams,
  )
  const live = await page.evaluate(async () => {
    const { Engine, render } = window.tools
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const ctx = new AudioContext({ sampleRate: 48000 })
    const e = new Engine()
    e.ctx = ctx
    e.audioContext()
    e.meter.disconnect()
    const url =
      'data:text/javascript;charset=utf-8,' +
      encodeURIComponent(`
      class Capture extends AudioWorkletProcessor{
        process(inputs,outputs){
          if(inputs[0][0])this.port.postMessage(inputs[0][0])
          return true
        }
      }
      registerProcessor('capture',Capture)
    `)
    await ctx.audioWorklet.addModule(url)
    URL.revokeObjectURL(url)
    const tap = new AudioWorkletNode(ctx, 'capture')
    // Observer writes only zeros to its output.
    e.meter.connect(tap).connect(ctx.destination)
    const samples = []
    tap.port.onmessage = ({ data }) => samples.push(...data)
    await Promise.all([e.guard.ready, ctx.resume()])
    async function advance(ms) {
      const until = samples.length + 48 * ms
      const deadline = performance.now() + 5000
      while (samples.length < until) {
        if (performance.now() > deadline) throw Error('Audio monitor did not advance')
        await wait(12)
      }
    }
    await advance(80)
    render(e)
    const clip = (v) => {
      const buf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate)
      buf.getChannelData(0).fill(v)
      return buf
    }
    const aud = (v) =>
      e.audition(
        async () => clip(v),
        () => {},
      )
    e.setMaster(0.5)
    aud(0.5)
    await advance(130)
    const monitor = () => samples.at(-1)
    const first = monitor()
    const cancel = aud(-0.5)
    await advance(120)
    const second = monitor()
    cancel()
    await advance(90)
    const stopped = monitor()
    aud(0.5)
    await advance(90)
    e.setMaster(0)
    await advance(70)
    const muted = monitor()
    e.setMaster(0.5)
    await advance(75)
    e.stop()
    await advance(80)
    const panic = monitor()
    e.audition(
      async () => {
        await wait(35)
        return clip(0.5)
      },
      () => {},
    )
    e.stop()
    await advance(100)
    const pending = monitor()
    let delta = 0
    for (let i = 1; i < samples.length; i++) delta = Math.max(delta, Math.abs(samples[i] - samples[i - 1]))
    aud(3)
    await advance(280)
    const status = e.getOutputStatus()
    const limited = monitor()
    e.stop()
    await advance(90)
    const end = monitor()
    await ctx.close()
    return { first, second, stopped, muted, panic, pending, delta, limited, end, status }
  })
  console.log('Muted monitor ·', live)
  assert.ok(live.first === 0.25 && live.second === -0.25)
  assert.ok(live.delta < 0.005)
  for (const name of ['muted', 'stopped', 'panic', 'pending', 'end']) assert.equal(live[name], 0, name)
  assert.ok(live.limited > 0.8 && live.limited < 0.9 && live.status.warning && live.status.reductionDb > 4)
  assert.ok(Number.isInteger(live.status.gaps))
  assert.ok(Number.isInteger(live.status.clockResyncs))
  assert.ok(live.status.frameDiscontinuities >= live.status.gaps + live.status.clockResyncs)
  await page.getByRole('button', { name: 'Output protection' }).click()
  assert.ok(await page.getByText('Buffer underruns').isVisible())
  assert.ok(await page.getByText('Callback gaps').isVisible())
  assert.ok(await page.getByText('Clock resyncs').isVisible())
  await page.keyboard.press('Escape')
  const recorded = await page.evaluate(async () => {
    const { performanceIO, recordTaps, armThreshold, thresholdDefaults } = window.tools
    const ctx = new AudioContext({ sampleRate: 48000 })
    await ctx.resume()
    const source = ctx.createConstantSource()
    source.offset.value = 1.625
    source.start()
    performanceIO.outputs.set('tap', source)
    const take = await recordTaps([{ id: 'tap', name: 'Internal' }], () => {}, true)
    await new Promise((r) => setTimeout(r, 180))
    take.stop()
    const { stems } = await take.result
    const clip = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Capture timed out')), 6000)
      armThreshold(
        'tap',
        { ...thresholdDefaults, repeat: false, tail: 100 },
        {
          status: (phase) => {
            if (phase !== 'waiting') source.offset.value = 0
          },
          take: (blob) => {
            clearTimeout(timeout)
            resolve(blob)
          },
          end: (reason) => {
            if (reason) reject(Error(reason))
          },
        },
      )
    })
    const peaks = []
    for (const file of [stems[0].file, clip]) {
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer())
      let peak = 0
      for (const v of decoded.getChannelData(0)) peak = Math.max(peak, Math.abs(v))
      peaks.push(peak)
    }
    source.stop()
    performanceIO.outputs.delete('tap')
    await ctx.close()
    return peaks
  })
  assert.deepEqual(recorded, [1.625, 1.625])
  const region = await page.evaluate(async () => {
    const { Engine, demoProject, makeNode } = window.tools
    const project = demoProject()
    project.bpm = 200
    const seq = makeNode('noteGrid', 'seq', 0, 0)
    seq.pattern = [1, 4, 9].map((step) => ({ step, length: 1, pitch: 36, velocity: 0.88 }))
    project.patch = {
      bars: 4,
      beats: 1,
      beatUnit: 4,
      nodes: [seq, makeNode('drumSynth', 'kit', 0, 0), makeNode('output', 'out', 0, 0)],
      cables: [
        { from: 'seq', to: 'kit', port: 'events' },
        { from: 'kit', to: 'out', port: 'audio' },
      ],
    }
    const e = new Engine()
    const ctx = (e.ctx = new AudioContext({ sampleRate: 48000 }))
    e.audioContext()
    e.meter.disconnect()
    const silence = ctx.createGain()
    silence.gain.value = 0
    e.meter.connect(silence).connect(ctx.destination)
    const hits = []
    const native = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.context === ctx && !this.loop) hits.push(args[0])
      return native.apply(this, args)
    }
    try {
      e.setArrangementLoop([4, 8], project.patch)
      await e.play(project, 0)
      const graph = e.run.graph
      const positions = []
      for (let i = 0; i < 22; i++) {
        await new Promise((r) => setTimeout(r, 52))
        positions.push(e.getStep())
      }
      return { hits, positions, reused: graph === e.run.graph }
    } finally {
      AudioBufferSourceNode.prototype.start = native
      e.stop()
      await ctx.close()
    }
  })
  console.log('Patch · scheduled hits', region.hits)
  assert.ok(region.reused && region.positions.every((x) => x >= 4 && x < 8))
  assert.ok(
    region.hits.length >= 3 &&
      region.hits.slice(1).every((t, i) => Math.abs(t - region.hits[i] - 0.3) < 1e-5),
  )
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

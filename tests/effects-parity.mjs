import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'esbuild'
const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
 import {createRoot} from 'react-dom/client'
 import {prepareEffects,createEffect,effectSpecs} from './src/effects.ts'
 import {loopAction} from './src/effects-loop-control.ts'
 import {loopTempo,retimeLoop} from './src/effects-sync.ts'
 import {LoopTools} from './src/LoopTools.tsx'
 import {bundleSamples,decodeSample,sampleIds,unpackSamples} from './src/samples.ts'
 import {buildGraph,prepareGraph} from './src/patchAudio.ts'
 import {patchSchema,makeNode} from './src/patch.ts'
 window.graph={buildGraph,prepareGraph,patchSchema,makeNode}
 function node(kind,id,params={},text=''){
   const init=Object.fromEntries(Object.entries(effectSpecs[kind].params).map(([key,p])=>[key,p.initial]))
   return {id,x:0,y:0,kind,params:{...init,...params},text}
 }
 window.fx={prepareEffects,createEffect,effectSpecs,node,loopAction,loopTempo,retimeLoop,bundleSamples,decodeSample,sampleIds,unpackSamples}
 window.tools=(node,patch)=>{
   window.root ||= createRoot(document.body.appendChild(document.createElement('main')))
   window.root.render(
    <LoopTools {...{node,patch,project:{bpm:120,key:'F# min'},playing:true,notify:message=>window.problem=message,
      save:(p,label,bpm,key)=>{window.savedLabels?.push(label); window.project={patch:p,bpm,key}},set:()=>{}}}/>)
 }
 window.rewriteGraph=async(ctx,text,offline)=>{
   const mod=(kind,id,params={})=>{
     const item=makeNode(kind,id,0,0)
     return {...item,params:{...item.params,...params}}
   }
   const rewrite={...mod('looperRewriter','rewrite',{beats:0.25,bars:1,quantize:2,mode:2}),text}
   if(offline) rewrite.automation={commit:[{step:0,value:0},{step:2,value:1},{step:3,value:0}]}
   const nodes=[mod('trackIn','inputA'),mod('trackIn','inputB',{track:1}),mod('looper','capture',{mix:1,beats:0.25}),
     rewrite,mod('send','early',{level:0}),mod('send','late',{level:0.25}),mod('output','out')]
   const cables=[['inputA','capture'],['inputB','rewrite'],['capture','late'],['inputA','early'],
     ['late','out'],['early','out']].map(([from,to])=>({from,to,port:'audio'}))
   const patch=patchSchema.parse({nodes,cables,bars:8,beats:1})
   const doc={tracks:[{notes:[]},{notes:[]}],bpm:120,patch}
   const graph=buildGraph(ctx,doc,ctx.destination,await prepareGraph(ctx,doc),ctx.currentTime,0,offline)
   for(const [i,level] of [0.22,-0.35].entries()){
     const source=ctx.createConstantSource()
     source.offset.value=level
     source.connect(graph.tracks[i])
     source.start()
   }
   return {graph,patch,rewrite}
 }
`,
  },
  platform: 'browser',
  format: 'iife',
  write: false,
  bundle: true,
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  headless: true,
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const load = async () => {
    await page.goto(new URL('./effects-host.html', import.meta.url).href)
    await page.addScriptTag({ content: script.outputFiles[0].text })
  }
  await load()
  assert.deepEqual(errors, [])
  const stats = await page.evaluate(async () => {
    const { node, createEffect, prepareEffects } = window.fx
    const sr = 24000,
      tau = 2 * Math.PI
    const check = (ok, label, ...v) => {
      if (!ok) throw Error(label + ' ' + v.join(', '))
    }
    const near = (x, y, e, label) => check(Math.abs(x - y) < e, label, x, y)
    const tone = (freq, t) => Math.sin(t * tau * freq)
    const rms = (a, from, to, step = 0) => {
      let sum = 0,
        n = 0
      for (let j = Math.round(from * sr); j < Math.round(to * sr); j++) {
        const x = step ? a[j] - a[j - 1] : a[j]
        sum += x * x
        n++
      }
      return Math.sqrt(sum / n)
    }
    const amp = (a, hz, from = 0.4, to = 1) => {
      let s = 0,
        c = 0
      for (let i = Math.round(from * sr); i < Math.round(to * sr); i++) {
        const wt = 1 - Math.cos((tau * (i / sr - from)) / (to - from))
        s += wt * a[i] * tone(hz, i / sr)
        c += wt * a[i] * Math.cos((tau * hz * i) / sr)
      }
      return (2 * Math.hypot(c, s)) / (sr * (to - from))
    }
    const freq = (a, from = 0.4, to = 1) => {
      const points = []
      for (let i = Math.round(from * sr); i < Math.round(to * sr) - 1; i++)
        if (a[i] < 0 && a[i + 1] >= 0) points.push(i - a[i] / (a[i + 1] - a[i]))
      return ((points.length - 1) * sr) / (points.at(-1) - points[0])
    }
    const context = async (seconds = 1.2) => {
      const ctx = new OfflineAudioContext(2, Math.round(seconds * sr), sr)
      await prepareEffects(ctx)
      return ctx
    }
    const feed = (ctx, to, fn) => {
      const src = ctx.createBufferSource(),
        b = ctx.createBuffer(1, ctx.length, sr)
      const x = b.getChannelData(0)
      for (let i = 0; i < ctx.length; i++) x[i] = fn(i / sr)
      src.buffer = b
      src.connect(to)
      src.start()
    }
    async function test(kind, p, signal, setup, seconds = 1.2) {
      const ctx = await context(seconds)
      const u = createEffect(ctx, node(kind, 'unit', p), 120, { patch: { beats: 1 } })
      feed(ctx, u.input, signal)
      u.output.connect(ctx.destination)
      setup?.(u, ctx)
      const buffer = await ctx.startRendering()
      u.dispose()
      const x = buffer.getChannelData(0),
        y = buffer.getChannelData(1)
      check(x.every(Number.isFinite) && y.every(Number.isFinite), kind + ' invalid samples')
      return { x, y }
    }
    const report = {}
    const impulse = (t) => (t === 0 ? 1 : 0)
    const room = async (p) =>
      test('freeverb', { mix: 1, predelay: 0.02, room: 0.9, damp: 0, width: 0, decay: 1.2, ...p }, impulse)
    const { x: tail, y: tailR } = await room({})
    const { x: short } = await room({ room: 0.08 }),
      { x: damped } = await room({ damp: 0.97 })
    check(
      tail.every((v, i) => v === tailR[i]),
      'freeverb mono width',
    )
    check(rms(tail, 0, 0.04) === 0 && rms(tail, 0.05, 0.18) > 0.0001, 'freeverb pre-delay')
    check(rms(tail, 0.4, 1) > 10 * rms(short, 0.4, 1), 'room size')
    check(rms(damped, 0.18, 0.7, 1) < 0.4 * rms(tail, 0.18, 0.7, 1), 'feedback damping')
    const { x: wide, y: wideR } = await room({ width: 1, dry: 0.4, mix: 0.5 })
    near(wide[0], 0.2, 1e-6, 'independent dry trim')
    check(
      wide.some((v, i) => Math.abs(v - wideR[i]) > 0.001),
      'stereo diffusion',
    )
    report.freeverb = [rms(short, 0.4, 1), rms(tail, 0.4, 1)]

    const p = { amount: 1, smooth: 0.006 }
    const mono = (t) => 0.25 * tone(415, t)
    const midi = (await test('autoTalent', p, mono, (u) => u.trigger(0.08, 0.08, 69, 1))).x
    near(freq(midi), 440, 1, 'autoTalent latched pitch class')
    const custom = {
      ...p,
      scale: 5,
      ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['tone' + i, +(i === 7)])),
    }
    const { x: c } = await test('autoTalent', custom, mono)
    near(freq(c), 392, 1, 'custom pitch set')
    const { x: vib } = await test(
      'autoTalent',
      { ...p, note: 9, lfoRate: 5, lfoDepth: 1, lfoShape: 2, quantized: 1 },
      mono,
    )
    check(
      freq(vib, 0.42, 0.48) > 450 && freq(vib, 0.52, 0.58) < 430,
      'quantized LFO',
      freq(vib, 0.42, 0.48),
      freq(vib, 0.52, 0.58),
    )
    const voiced = (t) => 0.14 * tone(213, t) + 0.1 * tone(639, t) + 0.05 * tone(1065, t)
    const f1 = (await test('autoTalent', { ...p, formant: 1, shift: 5, formantWarp: 4 }, voiced)).x
    const f2 = (await test('autoTalent', { ...p, formant: 1, shift: 5, formantWarp: -4 }, voiced)).x
    check(
      rms(f1, 0.3, 1) > 0.002 &&
        rms(
          f1.map((v, i) => v - f2[i]),
          0.3,
          1,
        ) > 0.002,
      'spectral envelope warp',
    )
    report.autotalent = [freq(midi), freq(c)]

    const { x: harmony } = await test(
      'pitchChorus',
      { pass: 2, mix: 1, release: 0.03 },
      (t) => 0.16 * tone(220, t),
      (u) => {
        for (const pitch of [67, 72]) u.trigger(0.2, 0.55, pitch, 0.95)
      },
    )
    const notes = [220, 329.6276, 440].map((f) => amp(harmony, f, 0.32, 0.68))
    check(
      notes.every((v) => v > 0.07) && amp(harmony, 440, 0.93, 1.15) < 0.0001,
      'harmony release and through',
      ...notes,
    )
    report.pitchchorus = notes
    {
      const { x } = await test(
        'pitchChorus',
        { pass: 1 },
        () => 0.2,
        (u) => {
          u.trigger(0, 1, 60, 0.05)
          u.trigger(0, 1, 60, 1)
          u.trigger(0.4, 1, 60, 0)
          u.trigger(0.8, 1, 60, 0)
        },
      )
      for (const [t, level] of [
        [0.05, 0.2],
        [0.12, 0.4],
        [0.45, 0.3],
        [0.55, 0.2],
        [0.85, 0.1],
        [0.92, 0],
      ])
        near(x[Math.round(t * sr)], level, 0.001, 'equal gain, 100 ms ramps and matching release at ' + t)
      const six = async (p) =>
        (
          await test(
            'pitchChorus',
            p,
            (t) => 0.04 * tone(220, t),
            (u) => {
              for (const pitch of [60, 62, 64, 65, 67, 72]) u.trigger(0.05, 0.6, pitch, 1)
              u.trigger(0.76, 0.33, 72, 1)
            },
          )
        ).x
      const classic = await six({}),
        extended = await six({ polyphony: 1 })
      const voices = [60, 62, 64, 65, 67, 72].map((p) => amp(classic, 220 * 2 ** ((p - 60) / 12), 0.25, 0.6))
      const reused = amp(classic, 440, 0.9, 1.07),
        sixth = amp(extended, 440, 0.29, 0.6)
      check(
        voices.slice(0, 5).every((v) => v > 0.035) &&
          voices[0] > 0.075 &&
          voices[5] < 0.0001 &&
          reused > 0.035 &&
          sixth > 0.01,
        'first five, dry through, freed voice and optional eight',
        ...voices,
        reused,
        sixth,
      )
      report.voiceLimit = [...voices, reused, sixth]
    }
    {
      const ctx = await context()
      const u = createEffect(ctx, node('pitchChorus', 'played', { mix: 1, pass: 1, release: 0.03 }), 120)
      feed(ctx, u.input, (t) => 0.16 * tone(220, t))
      u.output.connect(ctx.destination)
      const off = u.perform({ pitch: 72, velocity: 1, step: 0, length: 1 })
      const paused = ctx.suspend(0.75),
        done = ctx.startRendering()
      await paused
      off()
      off()
      await ctx.resume()
      const x = (await done).getChannelData(0)
      check(amp(x, 440, 0.35, 0.7) > 0.1 && rms(x, 0.92, 1.1) === 0, 'held pitch chorus note')
      u.dispose()
    }

    const mult = (t) => 0.4 * tone(56, t) + 0.08 * tone(7000, t)
    const band = async (bands, p = {}) =>
      (
        await test(
          'multiband',
          { bands, lowThreshold: -42, midThreshold: 0, highThreshold: 0, ratio: 12, ...p },
          mult,
        )
      ).x
    const one = await band(1),
      ten = await band(10),
      ceil = await band(1, { ceiling: 0.04 })
    check(
      amp(ten, 56) < amp(one, 56) * 0.25 && amp(ten, 7000) > 0.06,
      'ten linked bands',
      amp(one, 56),
      amp(ten, 56),
      amp(ten, 7000),
    )
    check(amp(ceil, 56) < 0.1, 'single band peak ceiling')
    report.multiband = [amp(one, 56), amp(ten, 56), amp(ten, 7000)]

    const sine = (t) => 0.2 * tone(375, t)
    const fft = async (p) => (await test('freqDomainBoilerplate', { tilt: 0, ...p }, sine)).x
    const plain = await fft({ preamp: 0.5 }),
      reverse = await fft({ phase: 180, preamp: 0.5 }),
      direct = await fft({ mix: 0, aligned: 1 })
    near(amp(plain, 375), 0.1, 0.001, 'FFT preamp')
    check(
      rms(
        plain.map((v, i) => v + reverse[i]),
        0.3,
        1,
      ) < 1e-5,
      'phase inversion',
    )
    near(direct[16], sine(16 / sr), 1e-6, 'direct dry')
    report.freqdomainboilerplate = amp(plain, 375)

    const bins = async (n) =>
      (
        await test(
          'fftToAdditive',
          { method: 1, bins: n, level: 1, mix: 1, threshold: -96 },
          (t) => sine(t) + 0.15 * tone(3000, t),
        )
      ).x
    const all = await bins(512),
      low = await bins(19)
    near(amp(all, 3000), 0.15, 0.001, 'bank upper partial')
    near(amp(low, 375), 0.2, 0.001, 'bank base partial')
    check(amp(low, 3000) < 0.001, 'bin count')
    report.ffttoadditive = [amp(all, 3000), amp(low, 3000)]

    const { x: stack } = await test(
      'slowLayers',
      { method: 1, bars: 1, feed: 1, normal: 0.9, half: 0.7, quarter: 0.45, eighth: 0.25, mix: 1, retain: 0 },
      (t) => 0.2 * tone(480, t),
      (u) => u.params.clear.setValueAtTime(1, 1.03),
    )
    const layers = [480, 240, 120, 60].map((f) => amp(stack, f))
    check(
      layers.every((v, i) => Math.abs(v - [0.18, 0.14, 0.09, 0.05][i]) < 0.001) &&
        rms(stack, 1.08, 1.17) === 0,
      'four layers and clear',
      ...layers,
    )
    report.slowlayers = layers
    {
      const rendered = []
      for (const [links, after] of [
        ['capture', -0.35],
        ['capture|early:before|late:after', -0.35],
        ['capture|late:keep', -0.0875],
      ]) {
        const ctx = await context(1)
        const { graph } = await window.rewriteGraph(ctx, links, true)
        const x = (await ctx.startRendering()).getChannelData(0)
        near(x[0.42 * sr], 0.055, 0.0001, 'before quantized rewrite')
        near(x[0.72 * sr], after, 0.0001, 'after quantized rewrite ' + links)
        rendered.push(x[0.72 * sr])
        graph.stop(0)
      }
      report.rewriteSends = rendered
    }
    {
      const { loopTempo, retimeLoop } = window.fx
      const snapped = loopTempo(120, 128, 'F# min')
      const raw = loopTempo(120, 128, 'F# min', false)
      check(snapped.key === 'G min' && snapped.bpm === 127 && snapped.steps === 1, 'key transposition')
      check(
        loopTempo(120, 113, 'Eb major').key === 'D major' &&
          loopTempo(120, 127, 'B').key === 'C' &&
          loopTempo(120, 128, 'custom').key === undefined &&
          !loopTempo(120, 201, 'C'),
        'key and tempo bounds',
      )
      for (let base = 60; base <= 200; base++)
        for (const requested of [60, 180, 192, 200]) {
          const { bpm } = loopTempo(base, requested, 'A')
          check(Number.isInteger(bpm) && bpm >= 60 && bpm <= 200, 'BPM schema', base, requested, bpm)
        }
      const take = {
        rate: sr,
        left: Float32Array.from({ length: sr * 4 }, (_, i) => 0.2 * tone(440, i / sr)),
        right: Float32Array.from({ length: sr * 4 }, (_, i) => 0.2 * tone(220, i / sr)),
      }
      const a = await retimeLoop(take, snapped),
        b = await retimeLoop(take, raw)
      near(freq(a.left), 440 * 2 ** (1 / 12), 0.02, 'exact semitone')
      near(freq(a.right, 2.3, 3.1), 220 * 2 ** (1 / 12), 0.02, 'stereo retune after tempo correction')
      near(freq(b.left), (440 * 128) / 120, 0.02, 'raw ratio')
      check(
        a.left.length === Math.round((sr * 4 * 120) / 127) &&
          b.left.length === (sr * 4 * 120) / 128 &&
          a.left.every((v, i) => Number.isFinite(v) && (!i || Math.abs(v - a.left[i - 1]) < 0.035)),
        'corrected duration and continuous read heads',
      )
      report.tempoSnap = [snapped.bpm, snapped.key, freq(a.left), freq(b.left)]
    }
    for (const kind of ['looperRecorder', 'looperRewriter']) {
      const ctx = await context(2)
      const patch = { beats: 1 }
      const group = { patch }
      const a = createEffect(ctx, node('looper', 'first', { mix: 1, beats: 0.25 }), 120, group)
      const b = createEffect(ctx, node('looper', 'second', { mix: 1, beats: 0.25 }), 120, group)
      const controller = createEffect(
        ctx,
        node(kind, 'record', { bars: 1, advance: 1, quantize: 2 }, 'first,second'),
        120,
        group,
      )
      const join = ctx.createChannelMerger(2)
      a.output.connect(join, 0, 0)
      b.output.connect(join, 0, 1)
      join.connect(ctx.destination)
      feed(ctx, controller.input, (t) => (t < 0.5 ? 0.2 : t < 1 ? -0.3 : 0.42))
      if (controller.side) feed(ctx, controller.side, (t) => (t < 0.5 ? -0.16 : t < 1 ? 0.28 : -0.39))
      for (const t of [0.25, 0.75, 1.25]) {
        controller.params.commit.setValueAtTime(1, t)
        controller.params.commit.setValueAtTime(0, t + 0.1)
      }
      controller.params.all.setValueAtTime(1, 1.2)
      const buf = await ctx.startRendering()
      const x = buf.getChannelData(0),
        y = buf.getChannelData(1)
      const actual = [
        x[0.44 * sr],
        x[0.72 * sr],
        y[0.72 * sr],
        x[1.2 * sr],
        y[1.2 * sr],
        x[1.7 * sr],
        y[1.7 * sr],
      ]
      const expected = controller.side
        ? [0, -0.16, 0, -0.16, 0.28, -0.39, -0.39]
        : [0, 0.2, 0, 0.2, -0.3, 0.42, 0.42]
      check(
        actual.every((v, i) => Math.abs(v - expected[i]) < 0.0001),
        kind + ' captured one bar, rotation and simultaneous targets',
        ...actual,
      )
      report[kind.toLowerCase()] = actual
      for (const u of [a, b, controller]) u.dispose()
    }
    {
      const ctx = await context(1.4)
      const byId = new Map()
      for (const [name, level] of [
        ['take', 0.32],
        ['second', -0.4],
      ]) {
        const b = ctx.createBuffer(1, sr / 2, sr)
        b.getChannelData(0).fill(level)
        byId.set(name, b)
      }
      const group = { patch: { beats: 1 }, byId }
      const a = createEffect(ctx, { ...node('looper', 'target', { mix: 1 }), sample: 'take' }, 120, group)
      const bank = createEffect(
        ctx,
        { ...node('loopStorer', 'bank', { quantize: 1 }, 'target'), pads: { 1: 'second' } },
        120,
        group,
      )
      bank.params.slot.setValueAtTime(1, 0.18)
      bank.params.slot.setValueAtTime(0, 0.72)
      a.output.connect(ctx.destination)
      const x = (await ctx.startRendering()).getChannelData(0)
      const values = [0.35, 0.62, 0.9, 1.2].map((t) => x[Math.round(t * sr)])
      check(
        values.every((v, i) => Math.abs(v - [0.32, -0.4, -0.4, 0.32][i]) < 0.001),
        'quantized recall',
        ...values,
      )
      report.loopstorer = values
      a.dispose()
      bank.dispose()
    }
    return report
  })
  console.log(
    'Offline behavior',
    JSON.stringify(stats, (_, v) => (typeof v === 'number' ? +v.toPrecision(4) : v)),
  )
  const live = await page.evaluate(async () => {
    const { node, prepareEffects, createEffect, loopAction } = window.fx
    const ctx = new AudioContext({ sampleRate: 24000 })
    // Capture begins on the first processed frame. Don't let the worklet
    // record a silent quantum while the main thread is still wiring sources.
    await ctx.suspend()
    await prepareEffects(ctx)
    const nodes = [
      node('looper', 'a', { beats: 0.25, mix: 1 }),
      node('looper', 'b', { beats: 0.25, mix: 1 }),
      node('loopStorer', 'bank', { beats: 0.25, mix: 1 }, 'a'),
      node('looperRecorder', 'rec', { beats: 0.25, mode: 1 }, 'b'),
    ]
    const patch = { nodes, cables: [], beats: 1, bars: 8 }
    const units = nodes.map((n) => createEffect(ctx, n, 120, { patch }))
    const mute = ctx.createGain()
    mute.gain.value = 0
    mute.connect(ctx.destination)
    for (const [index, unit] of units.entries()) {
      const src = ctx.createConstantSource()
      src.offset.value = [0.22, -0.34, 0.13, 0.48][index]
      src.connect(unit.input)
      src.start()
      unit.output.connect(mute)
    }
    await ctx.resume()
    const wait = (n) => new Promise((resolve) => setTimeout(resolve, n))
    const deadline = performance.now() + 5000
    while (ctx.currentTime < 0.38) {
      if (performance.now() > deadline) throw Error('Capture clock stalled')
      await wait(20)
    }
    const read = async (id, want, slot = 0) => {
      const take = (await loopAction(id, 'snapshot', { slot })).audio
      if (!take || Math.abs(take.left[Math.floor(take.left.length * 0.7)] - want) > 0.0001)
        throw Error(
          id + ' snapshot expected ' + want + ' got ' + take?.left[Math.floor(take.left.length * 0.7)],
        )
      return take.left.length
    }
    await read('a', 0.22)
    await read('b', -0.34)
    const captured = (await loopAction('a', 'snapshot', { slot: 0 })).audio.left
    if (!captured.every((x) => Math.abs(x - 0.22) < 0.0001))
      throw Error('Nonuniform test signal before saving the loop')
    await loopAction('a', 'swap', { target: 'b' })
    await read('a', -0.34)
    await read('b', 0.22)
    await loopAction('a', 'undo')
    await read('a', 0.22)
    await loopAction('b', 'undo')
    await loopAction('a', 'merge', { target: 'b' })
    await read('b', -0.12)
    await loopAction('a', 'copy', { target: 'b' })
    await read('b', 0.22)
    await loopAction('b', 'clear')
    await read('b', 0)
    await loopAction('a', 'extend')
    const len = await read('a', 0.22)
    if (len !== 6000) throw Error('Double length ' + len)
    await loopAction('bank', 'store', { target: 'a', slot: 0 })
    await loopAction('bank', 'recall', { target: 'b', slot: 0 })
    await read('b', 0.22)
    await loopAction('rec', 'begin')
    await wait(160)
    const free = await loopAction('rec', 'finish')
    if (free.frames < 128) throw Error('Missing free take')
    await read('b', 0.48)
    await loopAction('bank', 'store', { target: 'b', slot: 1 })
    await read('bank', 0.48, 1)
    await loopAction('bank', 'store', { target: 'b', slot: 15 })
    await read('bank', 0.48, 15)
    await loopAction('rec', 'fit', { targets: ['b'] })
    if ((await read('b', 0.48)) !== 3000) throw Error('Fit target to tempo')
    window.tools(nodes[2], patch)
    window.recorder = () => window.tools(nodes[3], patch)
    window.finish = async () => {
      units.forEach((u) => u.dispose())
      await ctx.close()
    }
    return { len, free: free.frames }
  })
  await page.getByRole('button', { name: 'Save all loops to project' }).click()
  await page.waitForFunction(() => window.project || window.problem, {}, { timeout: 5000 })
  const project = await page.evaluate(async () => {
    if (window.problem) throw Error(window.problem)
    window.recorder()
    return window.project
  })
  assert.ok(project.patch.nodes[0].sample)
  assert.ok(
    project.patch.nodes[2].pads[0] && project.patch.nodes[2].pads[1] && project.patch.nodes[2].pads[15],
  )
  await page.getByText('Resample loops', { exact: true }).click()
  await page.getByRole('spinbutton', { name: 'Target BPM' }).fill('128')
  for (const [name, bpm, key] of [
    ['Resample at 128 BPM', 128, undefined],
    ['Resample & set key', 127, 'G min'],
  ]) {
    await page.getByRole('button', { name }).click()
    await page.waitForFunction((want) => window.project?.bpm === want || window.problem, bpm, {
      timeout: 5000,
    })
    const write = await page.evaluate(async () => {
      if (window.problem) throw Error(window.problem)
      const { patch, bpm, key } = window.project,
        ctx = new OfflineAudioContext(2, 1, 48000)
      const lengths = await Promise.all(
        patch.nodes
          .slice(0, 2)
          .map(async (n) => Math.round((await window.fx.decodeSample(ctx, n.sample)).duration * 24000)),
      )
      return { bpm, key, lengths }
    })
    assert.equal(write.bpm, bpm)
    assert.equal(write.key, key)
    assert.deepEqual(write.lengths, [6000, Math.round((3000 * 120) / bpm)])
    console.log('Resample only linked target', write)
  }
  await page.evaluate(() => window.finish())
  await page.evaluate(async () => {
    const ctx = new AudioContext({ sampleRate: 24000 })
    await ctx.resume()
    const { graph, patch, rewrite } = await window.rewriteGraph(ctx, 'capture', false)
    const meters = ['early', 'late'].map((id) => {
      const meter = ctx.createAnalyser()
      meter.fftSize = 512
      graph.outputs.get(id).connect(meter)
      return meter
    })
    window.levels = () =>
      meters.map((meter) => {
        const x = new Float32Array(512)
        meter.getFloatTimeDomainData(x)
        return Math.max(...x.map(Math.abs))
      })
    window.savedLabels = []
    window.tools(rewrite, patch)
    window.endRewrite = async () => {
      graph.stop(ctx.currentTime)
      await ctx.close()
    }
  })
  const picker = (id) => page.getByRole('combobox', { name: 'Rewrite send ' + id })
  await picker('early').selectOption('before')
  await picker('late').selectOption('after')
  await page.getByRole('button', { name: 'Hear after' }).click()
  await page.waitForFunction(() => window.levels()[1] > 0.2, null, { timeout: 3000 })
  await page.getByRole('button', { name: 'Hear before' }).click()
  await page.waitForFunction(() => window.levels()[0] > 0.1 && window.levels()[1] < 0.001, null, {
    timeout: 3000,
  })
  await page.getByRole('button', { name: 'Rewrite at target length' }).click()
  await page.waitForFunction(() => window.savedLabels.length || window.problem, null, { timeout: 5000 })
  await page.waitForFunction(() => window.levels()[1] > 0.34 && window.levels()[0] < 0.001, null, {
    timeout: 3000,
  })
  const switched = await page.evaluate(async () => {
    if (window.problem) throw Error(window.problem)
    const { nodes } = window.graph.patchSchema.parse(window.project.patch)
    const audio = await window.fx.decodeSample(new OfflineAudioContext(2, 1, 48000), nodes[2].sample)
    const result = {
      labels: window.savedLabels,
      levels: nodes.slice(4, 6).map((n) => n.params.level),
      links: nodes[3].text,
      take: audio.getChannelData(0)[3000],
    }
    await window.endRewrite()
    return result
  })
  assert.deepEqual(switched.labels, ['Rewrite loops and switch sends'])
  assert.deepEqual(switched.levels, [0, 1])
  assert.equal(switched.links, 'capture|early:before|late:after')
  assert.ok(Math.abs(switched.take + 0.35) < 0.0001)
  console.log('Live rewrite, before/after monitoring, single save', switched)
  await page.reload()
  await page.addScriptTag({ content: script.outputFiles[0].text })
  const saved = await page.evaluate(async (project) => {
    const ids = project.patch.nodes.flatMap(window.fx.sampleIds)
    const bundle = await window.fx.bundleSamples(project)
    if (ids.length !== bundle.length) throw Error('Missing loop samples')
    return bundle
  }, project)
  const fresh = await browser.newPage({ locale: 'en-US', offline: true })
  await fresh.goto(new URL('./effects-host.html', import.meta.url).href)
  await fresh.addScriptTag({ content: script.outputFiles[0].text })
  const restored = await fresh.evaluate(
    async ({ project, saved }) => {
      const { unpackSamples, prepareEffects, decodeSample, createEffect, sampleIds } = window.fx
      unpackSamples(saved)
      const ctx = new OfflineAudioContext(2, 16000, 32000)
      await prepareEffects(ctx)
      const patch = project.patch
      const byId = new Map()
      for (const id of patch.nodes.flatMap(sampleIds)) byId.set(id, await decodeSample(ctx, id))
      const restored = createEffect(ctx, patch.nodes[0], 120, { patch, byId })
      const bank = createEffect(ctx, patch.nodes[2], 120, { patch, byId })
      const mix = ctx.createChannelMerger(2)
      restored.output.connect(mix, 0, 0)
      bank.output.connect(mix, 0, 1)
      bank.params.slot.setValueAtTime(1, 0.25)
      mix.connect(ctx.destination)
      const audio = await ctx.startRendering()
      const { makeNode, patchSchema, prepareGraph, buildGraph } = window.graph
      const verified = patchSchema.parse({
        ...patch,
        nodes: [...patch.nodes, makeNode('output', 'out', 0, 0)],
        cables: [{ from: 'a', to: 'out', port: 'audio' }],
      })
      const doc = { ...project, bpm: 120, tracks: [], patch: verified }
      const second = new OfflineAudioContext(2, 8192, 32000)
      const graph = buildGraph(second, doc, second.destination, await prepareGraph(second, doc), 0, 0, true)
      const roundtrip = (await second.startRendering()).getChannelData(0)
      if (Math.abs(roundtrip[4000] - 0.22) > 0.0001)
        throw Error('Project render dropped loop ' + roundtrip[4000])
      graph.stop(0)
      return [audio.getChannelData(0)[4000], audio.getChannelData(1)[4000], audio.getChannelData(1)[12000]]
    },
    { project, saved },
  )
  assert.ok(
    restored.every((v, i) => Math.abs(v - [0.22, 0.22, 0.48][i]) < 0.0001),
    JSON.stringify(restored),
  )
  console.log(
    'Live loop operations, IndexedDB reload, portable copy and sample rate conversion',
    live,
    restored,
  )
  assert.deepEqual(errors, [])
  console.log('Passed verified effects · ' + browser.version())
} finally {
  await browser.close()
}

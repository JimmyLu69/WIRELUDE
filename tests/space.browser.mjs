// Offline, isolated file-origin browser. No microphone, device, project or
// external test files. Run the same bundled worklets as the portable build.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const code = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {prepareEffects,createEffect,effectSpecs} from './src/effects.ts'
    import {roomImpulse,reflections} from './src/effects-space.ts'
    import {measureMaster,readMaster} from './src/space-meter.ts'
    import {spacePresets} from './src/space-presets.ts'
    import {soundPreview} from './src/soundPreview.ts'
    import {SpacePanel} from './src/SpacePanel.tsx'
    import {PatchView} from './src/PatchView.tsx'
    import {makeNode} from './src/patch.ts'
    import {demoProject} from './src/demo.ts'
    import {buildGraph,prepareGraph} from './src/patchAudio.ts'
    import {bundleSamples} from './src/samples.ts'
    import {encodeWav} from './src/audio.ts'
    import {createRoot} from 'react-dom/client'
    const root = createRoot(document.body.appendChild(document.createElement('main')))
    window.lab={prepareEffects,createEffect,effectSpecs,roomImpulse,reflections,measureMaster,readMaster,spacePresets,soundPreview,
      panel:node=>root.render(<SpacePanel node={node}/>)}
    window.spaceInspector=()=>{
      const project=demoProject()
      const room=makeNode('convolutionRoom','mix',310,70,{mix:1,predelay:0})
      project.patch={nodes:[makeNode('trackIn','track',15,70),room,makeNode('output','out',610,70)],
        cables:[{from:'track',to:'mix',port:'audio'},{from:'mix',to:'out',port:'audio'}]}
      const commit=(patch,label)=>{
        window.writes.push(label)
        project.patch=patch
        render()
      }
      window.writes=[]
      window.notifications=[]
      const render=()=>root.render(<PatchView project={{...project}} s={{project,revision:1}} engine={{getStep:()=>0}} step={0}
        preview={false} playing={false} commit={commit} notify={text=>window.notifications.push(text)}/>)
      render()
      window.renderIR=async()=>{
        const p=project.patch.nodes[1]
        const preview=await soundPreview(p,120,true,44100)
        const ctx=new OfflineAudioContext(2,22050,44100)
        const samples=await prepareGraph(ctx,project)
        const graph=buildGraph(ctx,project,ctx.destination,samples,0,0,true)
        const src=ctx.createBufferSource()
        src.buffer=ctx.createBuffer(1,1,44100)
        src.buffer.getChannelData(0)[0]=1
        src.connect(graph.tracks[0])
        src.start()
        const out=await ctx.startRendering()
        graph.stop(0)
        const files=await bundleSamples(project)
        return {id:p.sample,files:files.map(f=>f.id),
          first:out.getChannelData(0).findIndex(v=>Math.abs(v)>0.001),
          preview:preview.getChannelData(0).findIndex(v=>Math.abs(v)>0.0001)}
      }
      window.impulseWav=async()=>{
        const b=new AudioBuffer({numberOfChannels:2,length:2400,sampleRate:48000})
        b.getChannelData(0)[960]=0.8
        b.getChannelData(1)[1440]=0.55
        return Array.from(new Uint8Array(await encodeWav(b).arrayBuffer()))
      }
    }
  `,
  },
  loader: { '.css': 'empty' },
  bundle: true,
  write: false,
  jsx: 'automatic',
  minify: true,
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ offline: true, locale: 'en-US' })
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const {
      prepareEffects,
      createEffect,
      effectSpecs,
      roomImpulse,
      reflections,
      measureMaster,
      spacePresets,
      soundPreview,
    } = window.lab
    const node = (kind, p = {}) => ({
      kind,
      id: 'probe',
      x: 0,
      y: 0,
      params: {
        ...Object.fromEntries(Object.entries(effectSpecs[kind].params).map(([key, v]) => [key, v.initial])),
        ...p,
      },
    })
    const check = (ok, ...msg) => {
      if (!ok) throw Error(msg.join(' · '))
    }
    const rms = (v, start = 0, end = v.length) => {
      let e = 0
      for (let i = start; i < end; i++) e += v[i] * v[i]
      return Math.sqrt(e / (end - start))
    }
    const onset = (v) => v.findIndex((x) => Math.abs(x) > 1e-5)
    const peakIndex = (v) => v.reduce((best, x, i) => (Math.abs(x) > Math.abs(v[best]) ? i : best), 0)
    const impulses = (left, right) => {
      left[0] = right[0] = 1
    }
    const render = async (kind, params, rate, samples, fill = impulses, custom, setup) => {
      const ctx = new OfflineAudioContext(2, samples, rate)
      await prepareEffects(ctx)
      const point = node(kind, params)
      if (custom) point.sample = 'local'
      const unit = createEffect(ctx, point, 120, { byId: new Map([['local', custom]]) })
      let failed = false
      unit.output.onprocessorerror = () => {
        failed = true
      }
      const source = ctx.createBufferSource()
      source.buffer = ctx.createBuffer(2, samples, rate)
      fill(source.buffer.getChannelData(0), source.buffer.getChannelData(1))
      source.connect(unit.input)
      unit.output.connect(ctx.destination)
      setup?.(unit)
      source.start()
      const result = await ctx.startRendering()
      unit.dispose()
      const l = result.getChannelData(0),
        r = result.getChannelData(1)
      check(!failed && l.every(Number.isFinite) && r.every(Number.isFinite), kind, 'processor error')
      return { l, r, result }
    }

    const stats = { rooms: [], positions: [], masters: [], presets: 0 }
    for (const rate of [44100, 48000, 96000]) {
      const ctx = new OfflineAudioContext(2, 1, rate)
      const p = node('convolutionRoom', { predelay: 0, mix: 1 }).params
      const ir = roomImpulse(ctx, p)
      const a = ir.getChannelData(0),
        b = ir.getChannelData(1)
      const repeat = roomImpulse(ctx, p).getChannelData(0)
      check(
        a.every((v, i) => v === repeat[i]),
        'nonrepeatable IR',
      )
      const sourceX = p.width * p.position
      const ear = p.width * 0.54 - 0.0875
      const direct = Math.hypot(sourceX - ear, p.length * 0.39, 1.42 - 1.24)
      const floor = Math.hypot(sourceX - ear, p.length * 0.39, 1.42 + 1.24)
      const first = ((floor - direct) / 343) * rate
      check(Math.abs(onset(a) - first) < 1, 'floor path', rate, first, onset(a))
      const tail = rms(a, Math.floor(rate * 0.1), Math.floor(rate * 0.2))
      const after = rms(a, Math.floor(rate * 0.8), Math.floor(rate * 0.9))
      check(tail > after * 8 && after > 0, 'diffuse field', tail, after)
      check(rms(a.map((v, i) => v - b[i])) > 0.001, 'IR is mono')
      const wet = await render('convolutionRoom', p, rate, rate)
      const fromLeft = await render('convolutionRoom', p, rate, rate, (l) => {
        l[0] = 1
      })
      check(rms(fromLeft.r) > 0.2 * rms(wet.r), 'one-sided signal failed to excite the far wall')
      const pre = await render('convolutionRoom', { ...p, predelay: 0.03125 }, rate, rate)
      const shift = onset(pre.l) - onset(wet.l)
      check(Math.abs(shift - rate / 32) < 1.1, 'predelay', shift, rate / 32)
      const custom = ctx.createBuffer(2, 4800, 48000)
      custom.getChannelData(0)[960] = 0.7
      custom.getChannelData(1)[1920] = 0.55
      const measured = await render('convolutionRoom', p, rate, Math.floor(rate / 5), impulses, custom)
      check(
        Math.abs(peakIndex(measured.l) - 0.02 * rate) < 4 &&
          Math.abs(peakIndex(measured.r) - 0.04 * rate) < 4,
        'resampled custom IR',
        peakIndex(measured.l),
        peakIndex(measured.r),
      )
      const dry = await render('convolutionRoom', { mix: 0 }, rate, 8192)
      check(dry.l[0] === 1 && rms(dry.l, 1) === 0, 'dry leakage')
      stats.rooms.push({ rate, first: onset(a), shift, lateDb: 20 * Math.log10(after / tail) })

      const space = { room: 0, spread: 0, head: 1, air: 0, azimuth: 90, distance: 2 }
      const right = await render('stereoSpace', space, rate, 8192)
      const left = await render('stereoSpace', { ...space, azimuth: -90 }, rate, 8192)
      const delta = onset(right.l) - onset(right.r)
      check(Math.abs(delta - (rate * 0.0875 * (Math.PI / 2 + 1)) / 343) < 1.1, 'interaural time', delta)
      check(
        rms(right.r) > rms(right.l) * 1.65 && right.r.every((v, i) => v === left.l[i]),
        'head shadow and symmetry',
      )
      const front = await render('stereoSpace', { ...space, azimuth: 0, distance: 1 }, rate, 8192)
      const far = await render('stereoSpace', { ...space, azimuth: 0, distance: 4 }, rate, 8192)
      const sum = (v) => v.reduce((total, x) => total + x, 0)
      check(Math.abs(sum(front.l) / sum(far.l) - 4) < 1e-5, 'distance attenuation')
      check(Math.abs(onset(far.l) - (4 * rate) / 343) < 1, 'travel time')
      const walls = await render('stereoSpace', { ...space, room: 0.75 }, rate, 8192)
      check(rms(walls.l, Math.round(rate * 0.01)) > 0.0001, 'missing reflections')
      stats.positions.push({ rate, delay: delta, attenuation: sum(front.l) / sum(far.l) })

      const original = { input: 0, bass: 0, treble: 0, width: 1, mono: 0, glue: 0, ceiling: -1, lookahead: 5 }
      const sine = (l, r) => {
        for (let i = 0; i < rate; i++) l[i] = r[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * i) / rate)
      }
      const reference = await render('mastering', original, rate, rate * 2, sine)
      const measuredTone = measureMaster(reference.result)
      check(Math.abs(measuredTone.integrated + 20) < 1, 'gated loudness', measuredTone.integrated)
      check(measuredTone.momentary < -90, 'silence', measuredTone.momentary)
      const steady = measureMaster((await render('mastering', original, rate, rate, sine)).result)
      check(
        Math.abs(steady.integrated + 20) < 0.05 && Math.abs(steady.momentary + 20) < 0.05,
        'K weighting',
        rate,
        steady.integrated,
      )
      const loud = await render('mastering', original, rate, rate, (l, r) => {
        l[1000] = 4
        r[1000] = -2
      })
      const k = peakIndex(loud.l)
      check(k === 1000 + Math.round(0.005 * rate) + 16, 'limiter latency', k)
      check(
        loud.l[k] > 0.88 && loud.l[k] <= 10 ** (-1 / 20) && loud.r[k] === -loud.l[k] * 0.5,
        'linked limiter',
        loud.l[k],
      )
      const intersample = (l, r) => {
        for (let i = 0; i < rate; i++)
          l[i] = r[i] =
            1.22 * Math.sin((Math.PI * i) / 2 + Math.PI / 4) * Math.min(1, i / 1000, (rate - i - 1) / 1000)
      }
      const limited = measureMaster((await render('mastering', original, rate, rate, intersample)).result)
      check(
        limited.truePeak <= -0.999 && limited.truePeak > -1.04 && limited.samplePeak < -3.95,
        'intersample limiting',
        JSON.stringify(limited),
      )
      const width = await render('mastering', { ...original, width: 0 }, rate, 8192, (l, r) => {
        l[0] = 0.4
        r[0] = -0.4
      })
      check(rms(width.l) === 0 && rms(width.r) === 0, 'mono')
      stats.masters.push({
        rate,
        toneLUFS: steady.integrated,
        dBTP: limited.truePeak,
        dBFS: limited.samplePeak,
        latency: k - 1000,
      })
    }
    const orig = node('convolutionRoom')
    const ctx = new OfflineAudioContext(2, 1, 48000)
    let rejected = 0
    for (const invalid of [undefined, ctx.createBuffer(3, 8, 48000), ctx.createBuffer(1, 480001, 48000)]) {
      try {
        createEffect(ctx, { ...orig, sample: 'x' }, 120, { byId: new Map([['x', invalid]]) })
      } catch {
        rejected++
      }
    }
    check(rejected === 3, 'invalid custom IR')
    const quad = ctx.createBuffer(4, 960, 48000)
    for (let c = 0; c < 4; c++) quad.getChannelData(c)[48 * (c + 1)] = 0.5
    for (const side of [0, 1]) {
      const x = await render(
        'convolutionRoom',
        { mix: 1, predelay: 0 },
        48000,
        1024,
        (l, r) => {
          ;(side ? r : l)[0] = 1
        },
        quad,
      )
      check(
        Math.abs(peakIndex(x.l) - (side * 2 + 1) * 48) < 3 &&
          Math.abs(peakIndex(x.r) - (side * 2 + 2) * 48) < 3,
        'four-channel matrix',
        side,
        peakIndex(x.l),
        peakIndex(x.r),
      )
    }
    const mono = ctx.createBuffer(1, 960, 48000)
    mono.getChannelData(0)[390] = 0.3
    const monoWet = await render('convolutionRoom', { mix: 1, predelay: 0 }, 48000, 1024, impulses, mono)
    check(
      Math.abs(peakIndex(monoWet.l) - 390) < 3 && monoWet.l.every((v, i) => v === monoWet.r[i]),
      'single-channel IR',
    )
    const bassInput = (l, r) => {
      for (let i = 0; i < l.length; i++) {
        l[i] = 0.05 * Math.sin((i * 2 * Math.PI * 45) / 48000)
        r[i] = -l[i]
      }
    }
    const lowBand = async (params) => {
      const x = await render('mastering', { input: 0, mono: 0, glue: 0, ...params }, 48000, 24000, bassInput)
      return rms(x.l, 12000)
    }
    const flat = await lowBand({})
    check(
      (await lowBand({ bass: 6 })) > flat * 1.8 && (await lowBand({ mono: 225 })) < flat * 0.21,
      'bass tone and mono',
    )
    const moved = await render(
      'stereoSpace',
      { azimuth: -72, room: 0, spread: 0 },
      48000,
      48000,
      (l, r) => {
        for (let i = 0; i < l.length; i++) l[i] = r[i] = Math.sin(i * 0.7)
      },
      undefined,
      (unit) => unit.params.azimuth.setValueAtTime(72, 0.3),
    )
    check(
      rms(moved.l, 4000, 10000) > 2 * rms(moved.r, 4000, 10000) &&
        rms(moved.r, 28000, 38000) > 2 * rms(moved.l, 28000, 38000),
      'moving position',
    )
    for (const [kind, choices] of Object.entries(spacePresets)) {
      const previous = []
      for (const [name, set] of Object.entries(choices)) {
        for (const [key, value] of Object.entries(set)) {
          const spec = effectSpecs[kind].params[key]
          check(spec && value >= spec.min && value <= spec.max, name, key)
        }
        const b = await soundPreview(node(kind, set), 120)
        const x = b.getChannelData(0)
        check(rms(x) > 0.001 && x.every((v) => Math.abs(v) < 0.501), name, 'preset levels')
        for (const old of previous) check(rms(x.map((v, i) => v - old[i])) > 1e-4, 'duplicate sound', name)
        previous.push(x)
        stats.presets++
      }
    }
    return stats
  })
  console.log(JSON.stringify(result))
  assert.equal(result.presets, 12)

  const live = await page.evaluate(async () => {
    const { prepareEffects, createEffect, effectSpecs, readMaster, panel } = window.lab
    const ctx = new AudioContext({ sampleRate: 48000 })
    await prepareEffects(ctx)
    await ctx.resume()
    const node = {
      kind: 'mastering',
      id: 'live',
      params: Object.fromEntries(
        Object.entries(effectSpecs.mastering.params).map(([k, v]) => [k, v.initial]),
      ),
    }
    panel(node)
    const unit = createEffect(ctx, node)
    const osc = ctx.createOscillator(),
      silent = ctx.createGain()
    osc.frequency.value = 1000
    silent.gain.value = 0
    osc.connect(unit.input)
    unit.output.connect(silent).connect(ctx.destination)
    osc.start()
    try {
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 50))
        const current = readMaster(node.id)
        if (Number.isFinite(current?.integrated) && current.reduction > 0) {
          await new Promise((r) => setTimeout(r, 150))
          return { current, text: document.body.innerText }
        }
      }
      throw Error('No live loudness readings')
    } finally {
      osc.stop()
      unit.dispose()
      await ctx.close()
    }
  })
  assert.ok(live.current.truePeak <= -0.99)
  assert.match(live.text, /-\d+\.\d LUFS/)
  assert.equal(await page.evaluate(() => window.lab.readMaster('live')), undefined)
  assert.deepEqual(problems, [])
  console.log('Live meters', live.current)
  await page.evaluate(() => window.spaceInspector())
  const length = page.getByRole('slider', { name: 'Room length', exact: true })
  await length.waitFor({ timeout: 5000 })
  const input = page.locator('.pt-settings input[type=file][accept="audio/*"]').first()
  const wave = Buffer.from(await page.evaluate(() => window.impulseWav()))
  await input.setInputFiles({ name: 'probe-ir.wav', mimeType: 'audio/wav', buffer: wave })
  await page.getByText('Custom impulse', { exact: true }).waitFor({ timeout: 5000 })
  assert.equal(await length.count(), 0)
  const custom = await page.evaluate(() => window.renderIR())
  assert.ok(custom.id && custom.files.length === 1 && custom.files[0] === custom.id)
  assert.ok(Math.abs(custom.first - 882) < 5)
  assert.ok(Math.abs(custom.preview - 1235) < 10)
  const picker = page.locator('.pt-settings select[aria-label="Sample library"]')
  await picker.selectOption('')
  await length.waitFor({ timeout: 4000 })
  const model = await page.evaluate(() => window.renderIR())
  assert.ok(!model.id && model.files.length === 0 && model.first < 200)
  await picker.selectOption(custom.id)
  await page.getByText('Custom impulse', { exact: true }).waitFor({ timeout: 4000 })
  assert.deepEqual(await page.evaluate(() => window.writes), [
    'Assign sample',
    'Choose sample',
    'Choose sample',
  ])
  assert.deepEqual(await page.evaluate(() => window.notifications), [])
  assert.deepEqual(problems, [])
  console.log('Inspector IR upload, packed sample, preview, graph, clear and reselect passed')
  if (process.argv.includes('--portable')) {
    const html = await browser.newPage({
      offline: true,
      locale: 'en-US',
      viewport: { width: 1460, height: 920 },
    })
    html.setDefaultTimeout(5000)
    html.on('pageerror', (e) => problems.push(e.message))
    await html.goto(new URL('../dist/Wirelude.html', import.meta.url).href)
    await html.locator('.pt-enter').click()
    const search = html.locator('.pt-search input')
    for (const kind of ['convolutionRoom', 'stereoSpace', 'mastering']) {
      await search.fill(kind)
      await search.press('Enter')
      await html
        .locator('[data-kind="' + kind + '"]')
        .first()
        .waitFor()
      const box = html.locator('.pt-settings')
      await box.locator('.sounds').waitFor()
      assert.equal(await box.locator('.sounds option').count(), 4)
      if (kind === 'convolutionRoom') {
        await box
          .locator('input[type=file][accept="audio/*"]')
          .first()
          .setInputFiles({ name: 'probe-ir.wav', mimeType: 'audio/wav', buffer: wave })
        await box.getByText('Custom impulse', { exact: true }).waitFor()
        assert.equal(await box.getByRole('slider', { name: 'Room length', exact: true }).count(), 0)
      }
      if (kind === 'mastering') await box.getByText('Master meters', { exact: true }).waitFor()
      const preview = box.locator('.sounds').getByRole('button', { name: 'Preview', exact: true })
      await preview.click()
      await html.waitForFunction(() => document.querySelector('.sounds [aria-pressed=true]'))
      await html.waitForFunction(() => !document.querySelector('.sounds [aria-pressed=true]'))
      assert.equal(await box.locator('.sounds [role=alert]').count(), 0)
    }
    await html.reload()
    await html.locator('.pt-stage,.pt-enter').first().waitFor()
    if (await html.locator('.pt-enter').isVisible()) await html.locator('.pt-enter').click()
    await html.locator('[data-kind="convolutionRoom"]').first().click()
    await html.getByText('Custom impulse', { exact: true }).waitFor()
    await html.locator('.pt-settings select[aria-label="Sample library"]').selectOption('')
    await html.getByText('Modelled room', { exact: true }).waitFor()
    assert.deepEqual(problems, [])
    console.log('Portable inspector previews, IR persistence and restoration passed')
  }
} finally {
  await browser.close()
}

// Local, synthetic signals only. Exercise the real Web Audio paths, the
// arrangement render, WAV export and the inspector without opening a project.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const { outputFiles } = await build({
  bundle: true,
  write: false,
  jsx: 'automatic',
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
  import {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {DrumPanel} from './src/DrumPanel.tsx'
  import {makeNode,patchSchema} from './src/patch.ts'
  import {createVoice} from './src/voices.ts'
  import {demoProject} from './src/demo.ts'
  import {Engine,instrument,exportWav} from './src/audio.ts'
  import {applyEdits} from './src/core.ts'
  import {drumTaps,drumNotes} from './src/voices-drums.ts'
  const node=()=>makeNode('drumSynth','kit',0,0)
  const engine=window.checkEngine=new Engine()
  window.masterPeak=()=>{
    if(!engine.meter)return 0
    const block=new Float32Array(engine.meter.fftSize)
    engine.meter.getFloatTimeDomainData(block)
    return block.reduce((m,x)=>Math.max(m,Math.abs(x)),0)
  }
  Object.assign(window,{node,patchSchema,createVoice,demoProject,instrument,exportWav,applyEdits,drumTaps,drumNotes})
  function Panel(){
    const [n,set]=useState(node)
    window.current=n
    return <DrumPanel node={n} engine={engine} set={(c)=>set({...n,...c})}/>
  }
  createRoot(document.body.appendChild(document.createElement('div'))).render(<Panel/>)
  `,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true, locale: 'en' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addScriptTag({ content: outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const {
      node,
      patchSchema,
      createVoice,
      demoProject,
      instrument,
      exportWav,
      drumTaps,
      drumNotes,
      applyEdits,
    } = window
    const rate = 48000
    const check = (ok, msg) => {
      if (!ok) throw Error(msg)
    }
    const norm = (s, a = 0, b = s.length / rate) => {
      const v = s.subarray(Math.round(a * rate), Math.round(b * rate))
      return Math.sqrt(v.reduce((sum, x) => sum + x * x, 0) / v.length)
    }
    const peak = (s) => s.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
    const pitch = (s, a, b) => {
      const cycles = []
      for (let i = Math.max(1, Math.round(a * rate)); i < b * rate; i++)
        if (s[i - 1] < 0 && s[i] >= 0) cycles.push(i)
      return ((cycles.length - 1) * rate) / (cycles.at(-1) - cycles[0])
    }
    // Energy above 4 kHz from Hann-windowed DFT bins, independent of the voice implementation.
    const high = (s) => {
      let sum = 0,
        top = 0
      for (let k = 1; k < 512; k++) {
        let re = 0,
          im = 0
        for (let i = 0; i < 1024; i++) {
          const a = (i * Math.PI) / 512,
            x = s[i + 120] * (1 - Math.cos(a))
          re += x * Math.cos(a * k)
          im += x * Math.sin(a * k)
        }
        const power = re * re + im * im
        sum += power
        if ((k * rate) / 1024 >= 4000) top += power
      }
      return top / sum
    }
    const render = async (notes, params = {}, tap = '', sr = rate, ch = 0) => {
      const ctx = new OfflineAudioContext(2, sr, sr)
      const n = node()
      Object.assign(n.params, { level: 0.8 }, params)
      const kit = createVoice(ctx, n)
      ;(tap ? kit.taps[tap] : kit.output).connect(ctx.destination)
      for (const [key, time = 0, v = 1] of notes) kit.trigger(time, 0.01, key, v)
      const data = (await ctx.startRendering()).getChannelData(ch)
      kit.dispose()
      check(data.every(Number.isFinite), 'non-finite sample')
      return data
    }
    const original = node()
    check(original.params.kit === 1 && original.params.d0Tone === -1, 'fresh kit')
    const saved = { level: 0.8, cutoff: 14500, tune: 0, decay: 0.24, noise: 0.6, bend: 0.52 }
    const read = patchSchema.parse({ nodes: [{ ...original, params: saved }], cables: [] })
    check(read.nodes[0].params.kit === 0, 'old kit migration')
    const legacy = await render([[36]], read.nodes[0].params)
    check(peak(legacy) > 0.3 && norm(legacy, 0.46, 0.5) === 0, 'old one-shot envelope')
    const track = demoProject().tracks[0]
    check(track.drumKit === 1, 'arrangement default')
    const project = { ...demoProject(), patch: { nodes: [original], cables: [] } }
    const edited = applyEdits(project, [
      { op: 'module', id: 'kit', set: { d0End: 62, d4Noise: 0.2 } },
      { op: 'track', track: 'drums', set: { drumKit: 2 } },
    ])
    check(
      edited.patch.nodes[0].params.d0End === 62 &&
        edited.patch.nodes[0].params.d4Noise === 0.2 &&
        edited.tracks[0].drumKit === 2,
      'agent settings',
    )
    const pads = []
    for (let i = 0; i < 8; i++) {
      const hit = await render([[i]])
      const alias = await render([[drumNotes[i]]])
      check(
        hit.every((x, j) => x === alias[j]),
        'GM alias ' + i,
      )
      check(norm(hit, 0, 0.05) > 0.005 && peak(hit) < 1, 'drum range ' + i)
      const isolated = await render([[i]], {}, drumTaps[(i + 1) % 8])
      check(peak(isolated) === 0, 'tap leakage ' + i)
      pads.push(hit)
    }
    const [kick, snare, closed, open] = pads
    const first = pitch(kick, 0, 0.038),
      last = pitch(kick, 0.1, 0.25)
    const kickHi = high(kick),
      snareHi = high(snare),
      hatHi = high(closed)
    const tail = norm(open, 0.14, 0.22)
    const choked = norm(await render([[46], [42, 0.08]], {}, 'Open hat'), 0.14, 0.22)
    const ringing = norm(await render([[46], [42, 0.08]], { choke: 0 }, 'Open hat'), 0.14, 0.22)
    const tuned = await render([[36]], { d0End: 87, d0Start: 87, d0Noise: 0 })
    const vel = await render([[36, 0, 0.35]])
    const wet = await render([[38]], { d1CutStart: 720, d1CutEnd: 720 })
    const short = await render([[36]], { d0ToneDecay: 48 })
    const muted = await render([[36]], { d0Tone: 0, d0Noise: 0 })
    const silent = await render([[36]], { d0Pan: 1 })
    const changed = await render([[42]], { seed: 10000 })
    const extreme = [0, 1, 2, 3].map((n) =>
      render(
        [[36], [38], [42], [46], [48], [41], [39], [56]],
        { oversampling: n, level: 1, d0Drive: 1, d0Q: 20, d1Q: 20, d0CutStart: 9999, d1CutStart: 9999 },
        '',
        n === 1 ? 44100 : rate,
      ),
    )
    const peaks = (await Promise.all(extreme)).map(peak)
    const patches = []
    for (let kit = 1; kit <= 4; kit++) patches.push(pitch(await render([[36]], { kit }), 0.1, 0.216))
    const originalTrack = { ...track, notes: track.notes.slice(0, 9) }
    delete originalTrack.drumKit
    const arr = async (t) => (await instrument(t, 120, rate)).getChannelData(0)
    const a = await arr(originalTrack),
      b = await arr({ ...originalTrack, drumKit: 0 })
    const diff = (x, y) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0)
    const oldDifference = diff(a, b)
    check(oldDifference < 1e-6, 'legacy track renders changed ' + oldDifference)
    const start = performance.now()
    const fresh = await arr(track)
    const renderMs = performance.now() - start
    const repeat = await arr(track)
    const difference = diff(fresh, repeat)
    check(difference < 1e-6, 'arrangement repeatability ' + difference)
    const demo = demoProject()
    demo.tracks[0].solo = true
    const file = await exportWav(demo)
    const wav = new Int16Array(await file.arrayBuffer(), 44)
    const live = new AudioContext()
    await live.resume()
    const unit = createVoice(live, node()),
      meter = live.createAnalyser(),
      silentOut = live.createGain()
    silentOut.gain.value = 0
    meter.fftSize = 8192
    unit.output.connect(meter).connect(silentOut).connect(live.destination)
    const block = new Float32Array(meter.fftSize)
    unit.trigger(live.currentTime + 0.01, 0.1, 36, 1)
    let livePeak = 0
    for (let j = 0; j < 24 && !livePeak; j++) {
      await new Promise((resolve) => setTimeout(resolve, 18))
      meter.getFloatTimeDomainData(block)
      livePeak = peak(block)
    }
    unit.dispose()
    await live.close()
    return {
      first,
      last,
      kickHi,
      snareHi,
      hatHi,
      tail,
      choked,
      ringing,
      peaks,
      patches,
      renderMs,
      livePeak,
      difference,
      oldDifference,
      tuned: pitch(tuned, 0.05, 0.2),
      velocity: norm(vel, 0.01, 0.07) / norm(kick, 0.01, 0.07),
      velocityTail: norm(vel, 0.25, 0.34),
      closedTail: norm(closed, 0.14, 0.22),
      short: norm(short, 0.08, 0.14),
      lowpass: high(wet),
      muted: peak(muted),
      silent: peak(silent),
      seed: changed.some((v, i) => v !== closed[i]),
      decay: norm(kick, 0.2, 0.25) / norm(kick, 0.02, 0.07),
      arrangement: peak(fresh),
      wav: peak(wav) / 32768,
      arrRms: norm(fresh),
      legacyRms: norm(a, 0, 0.2),
    }
  })
  console.log(result)
  assert.ok(result.first > 90 && Math.abs(result.last - 49) < 1)
  assert.ok(Math.abs(result.tuned - 87) < 1)
  assert.ok(
    result.kickHi < 0.02 && result.snareHi > 0.04 && result.hatHi > result.snareHi && result.hatHi > 0.55,
  )
  assert.ok(result.lowpass < result.snareHi * 0.1)
  assert.ok(result.decay < 0.46 && result.decay > 0.025)
  assert.ok(result.velocity > 0 && result.velocity < 0.5 && result.velocityTail < 1e-6)
  assert.ok(result.tail > 0.001 && result.ringing > 0.001 && result.choked < 1e-6 && result.closedTail < 1e-6)
  assert.ok(result.muted === 0 && result.silent === 0 && result.short < 1e-6 && result.seed)
  assert.ok(result.peaks.every((x) => x > 0.25 && x < 1))
  assert.equal(new Set(result.patches.map(Math.round)).size, 4)
  assert.ok(
    result.livePeak > 0.001 &&
      result.arrRms > 0.01 &&
      result.arrangement < 1 &&
      result.wav > 0.1 &&
      result.wav < 0.98,
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  // Exercise the same master gain and panic path as the main workspace.
  await page.evaluate(() => window.checkEngine.setMaster(0))
  await click('Kick')
  await page.waitForFunction(
    () => window.checkEngine.ctx?.state === 'running' && !!window.checkEngine.preview,
    null,
    { timeout: 3000 },
  )
  await page.waitForTimeout(85)
  assert.equal(await page.evaluate(() => window.masterPeak()), 0)
  await page.evaluate(() => window.checkEngine.setMaster(0.8))
  await click('Kick')
  await page.waitForFunction(() => window.masterPeak() > 0.001, null, { timeout: 3000 })
  await page.evaluate(() => window.checkEngine.stop())
  await page.waitForTimeout(110)
  assert.equal(await page.evaluate(() => window.masterPeak()), 0)
  assert.equal(await page.evaluate(() => !!window.checkEngine.preview), false)
  // Panic immediately, while the offline render promise is still pending.
  await page.getByRole('button', { name: 'Kick', exact: true }).evaluate((button) => {
    button.click()
    window.checkEngine.stop()
  })
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => window.masterPeak()), 0)
  assert.equal(await page.evaluate(() => !!window.checkEngine.preview), false)
  await click('Pitch')
  const end = page.getByRole('spinbutton', { name: 'Kick · Pitch · End Value' })
  await end.fill('78')
  await end.press('Enter')
  assert.equal(await page.evaluate(() => current.params.d0End), 78)
  await click('Snare')
  await click('Noise')
  await page.getByRole('slider', { name: 'Snare · Noise · Decay' }).press('Home')
  assert.equal(await page.evaluate(() => current.params.d1NoiseDecay), 0)
  await click('Reset pad')
  assert.deepEqual(await page.evaluate(() => [current.params.d0End, current.params.d1NoiseDecay]), [78, -1])
  await click('Reset all pads')
  assert.equal(await page.evaluate(() => current.params.d0End), -1)
  await page.getByRole('combobox', { name: 'Drum kit' }).selectOption('0')
  assert.equal(await page.getByRole('slider').count(), 0)
  await page.evaluate(() => {
    window.checkEngine.stop()
    return window.checkEngine.ctx.close()
  })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

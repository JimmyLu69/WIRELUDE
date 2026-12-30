// Short, deterministic Web Audio probes. No device, private bank or server access.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const bundle = await build({
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {spaces,roomIR} from './src/spaces.ts'
import {renderSong,PatternCache} from './src/song-render.ts'
import {convolve} from './src/studio-dsp.ts'
import {spectrum,matchBands} from './src/match-eq.ts'
import {inspectBank} from './src/voices-bank-files.ts'
import {createInstrumentBank} from './src/voices-regions.ts'
import {encodeWav} from './src/audio.ts'
import {makeNode,directPatch} from './src/patch.ts'
import {makeLane,initialSong,acousticBand} from './src/production.ts'
import {demoProject} from './src/demo.ts'
import {loadImpulses,segments} from './src/rack-route.ts'
import {musicReview} from './src/music-critic.ts'
window.wl24={musicReview,acousticBand,spaces,roomIR,renderSong,PatternCache,convolve,matchBands,spectrum,inspectBank,createInstrumentBank,encodeWav,makeNode,makeLane,demoProject,initialSong,directPatch,loadImpulses,segments}
`,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const p = await browser.newPage()
  await p.route('https://wirelude.test/**', (r) =>
    r.fulfill({ body: '<!doctype html><title>Audio</title>', contentType: 'text/html' }),
  )
  await p.route('https://wirelude.test/instruments/*.ogg', (r) => {
    const name = new URL(r.request().url()).pathname.split('/').at(-1)
    if (!/^[a-z]+\.ogg$/.test(name)) return r.abort()
    return r.fulfill({ path: 'public/instruments/' + name, contentType: 'audio/ogg' })
  })
  await p.goto('https://wirelude.test/')
  await p.context().setOffline(true)
  await p.addScriptTag({ content: bundle.outputFiles[0].text })
  const report = await p.evaluate(async () => {
    const {
      spaces,
      roomIR,
      renderSong,
      PatternCache,
      convolve,
      matchBands,
      spectrum,
      inspectBank,
      createInstrumentBank,
      encodeWav,
      makeNode,
      demoProject,
      initialSong,
      directPatch,
      loadImpulses,
      segments,
    } = window.wl24
    const rate = 24000
    const ctx = new OfflineAudioContext(2, rate, rate)
    const signal = (hz = 0, scale = 0.3) => {
      const b = ctx.createBuffer(2, rate, rate)
      for (let ch = 0; ch < 2; ch++) {
        const x = b.getChannelData(ch)
        if (!hz) x[0] = scale
        else for (let i = 0; i < rate; i++) x[i] = scale * Math.sin((i * 2 * Math.PI * hz) / rate)
      }
      return b
    }
    const power = (b, lo, hi) =>
      b
        .getChannelData(0)
        .slice(Math.round(lo * rate), Math.round(hi * rate))
        .reduce((s, v) => s + v * v, 0)
    const tails = []
    for (const space of Object.keys(spaces)) {
      const fx = { kind: 'hall', amount: 0.75, space }
      const b = signal()
      const bank = await loadImpulses(ctx, [fx])
      const ir = bank.get(segments([fx])[0].ir)
      if (ir !== roomIR(ctx, space)) throw Error('Live IR mismatch')
      await convolve(b, ir, fx)
      tails.push(power(b, 0.01, 1))
    }
    const source = spectrum(signal(500))
    const target = spectrum(signal(2000))
    const bands = matchBands(source, target)
    const level = matchBands(source, spectrum(signal(500, 0.06)))
    // Deliberately silent attack and non-silent transition and release probes.
    const empty = signal(0, 0),
      join = signal(520),
      off = signal(936)
    const sfz = new File(
      [
        '<region> sample=a.wav lokey=0 hikey=127 <region> sample=b.wav trigger=legato sw_previous=60 key=62 <region> sample=r.wav trigger=release key=62',
      ],
      'probe.sfz',
    )
    const waves = [empty, join, off].map((b, i) => new File([encodeWav(b)], ['a.wav', 'b.wav', 'r.wav'][i]))
    const pkg = await (await inspectBank([sfz, ...waves])).load(0)
    const node = makeNode('instrumentBank', 'test', 0, 0)
    node.bank = pkg.map
    const map = new Map()
    for (const [k, v] of pkg.waves) map.set(k, await ctx.decodeAudioData(await v.arrayBuffer()))
    const bank = createInstrumentBank(ctx, node, map)
    bank.output.connect(ctx.destination)
    bank.trigger(0, 0.18, 60, 0.8)
    bank.trigger(0.14, 0.13, 62, 0.7)
    const render = await ctx.startRendering()
    bank.dispose?.()
    const transition = power(render, 0.16, 0.24),
      release = power(render, 0.62, 0.78)
    const project = demoProject()
    project.bpm = 120
    project.patch = { ...directPatch(), bars: 8, beats: 3, beatUnit: 4 }
    const timeline = initialSong(project)
    project.production = { master: [], timeline }
    const lane = timeline.lanes[0]
    const mix = await renderSong(project, { rate, rawLane: true, lane: lane.id })
    const resumed = power(mix, 12.01, 12.8)
    const disconnected = demoProject()
    disconnected.patch = directPatch()
    disconnected.patch.cables = disconnected.patch.cables.filter((c) => c.from !== 'track0')
    disconnected.production = { master: [], timeline: initialSong(disconnected, 8) }
    const review = await window.wl24.musicReview(disconnected, {
      strategy: 'create_variations',
      parts: ['drums'],
      budget: 1,
    })
    const silentTrial = review.trials.map((t) => [t.audible.changed, t.reason, t.edits.length])
    delete project.patch
    const cache = new PatternCache()
    const patterns = ['bass', 'drums', 'pad', 'lead'].map((source) => ({
      ...project,
      production: { master: [], timeline: { bars: 16, lanes: [{ ...lane, source }] } },
    }))
    const opts = {
      rate,
      lane: lane.id,
      rawLane: true,
      window: { start: 0, frames: rate },
      patternCache: cache,
    }
    await Promise.all(patterns.map((q) => renderSong(q, opts)))
    const warm = cache.hits
    await Promise.all(patterns.map((q) => renderSong(q, { ...opts, window: { start: rate, frames: rate } })))
    const reuse = cache.hits - warm
    project.tracks[1].notes[0].velocity *= 0.5
    await Promise.all(patterns.map((q) => renderSong(q, opts)))
    const band = window.wl24.acousticBand(project)
    const recordings = []
    for (const part of band.lanes) {
      const one = {
        ...project,
        production: {
          master: [],
          timeline: { bars: 2, lanes: [{ ...part, clips: [{ ...part.clips[0], length: 32 }] }] },
        },
      }
      recordings.push(power(await renderSong(one, { rate }), 0, 2))
    }
    return {
      silentTrial,
      recordings,
      tails,
      bands,
      level,
      transition,
      release,
      resumed,
      reuse,
      afterEdit: cache.hits - reuse - warm,
    }
  })
  console.log(report)
  assert.deepEqual(report.silentTrial, [[false, 'no audible change', 0]])
  assert.equal(new Set(report.tails).size, 6)
  assert(report.recordings.every((v) => v > 0 && Number.isFinite(v)))
  assert(report.tails.every((v) => Number.isFinite(v) && v > 0))
  assert(report.transition > 0.0001 && report.release > 0.0001 && report.resumed > 0.001)
  assert.equal(report.reuse, 4)
  assert.equal(report.afterEdit, 3)
  assert(report.level.every((x) => Math.abs(x) < 0.1))
  assert(report.bands[3] < 0 && report.bands[5] > 0)
} finally {
  await browser.close()
}

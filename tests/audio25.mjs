import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const lab = await build({
  bundle: true,
  platform: 'browser',
  write: false,
  format: 'iife',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {renderPlayer,phrased} from './src/players.ts'
import {renderSong} from './src/song-render.ts'
import {processEffect} from './src/production-fx.ts'
import {LiveRack,prepareRack} from './src/live-rack.ts'
import {conductor} from './src/conductor.ts'
import {demoProject} from './src/demo.ts'
import {makeLane,initialSong} from './src/production.ts'
import {branchSet} from './src/arrange.ts'
import {LiveSong} from './src/live-song.ts'
import {levels} from './src/deck.ts'
import {stripProbe,blockBudget} from './src/live-song.ts'
import {codecCheck} from './src/codec-check.ts'
import {checkRepair} from './src/ear.ts'
import {barRender} from './src/bar-render.ts'
import {PatternCache} from './src/song-render.ts'
window.probe={blockBudget,stripProbe,codecCheck,checkRepair,barRender,PatternCache,levels,LiveSong,branchSet,makeLane,initialSong,demoProject,conductor,LiveRack,prepareRack,processEffect,renderSong,renderPlayer,phrased}`,
  },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage()
  await page.route('https://wirelude.test/**', (r) =>
    r.fulfill({ body: '<title>Audio</title>', contentType: 'text/html' }),
  )
  await page.goto('https://wirelude.test/')
  await page.context().setOffline(true)
  await page.addScriptTag({ content: lab.outputFiles[0].text })
  const report = await page.evaluate(async () => {
    const {
      processEffect,
      prepareRack,
      LiveRack,
      conductor,
      demoProject,
      initialSong,
      renderSong,
      branchSet,
      LiveSong,
      levels,
      renderPlayer,
      makeLane,
    } = window.probe
    const sr = 48000,
      n = sr
    const test = (ok, label) => {
      if (!ok) throw Error(label)
    }
    test(
      window.probe.blockBudget(128000 / 48000, 48000) === 100 && window.probe.blockBudget(1, 48000) === 37.5,
      'quantum usage',
    )
    const fx = {},
      perform = {}
    for (const kind of [
      'console',
      'spectralDuck',
      'autoPhase',
      'deRoom',
      'bandTransient',
      'tapDelay',
      'fdn',
      'irMorph',
      'tapeDeck',
      'cabStack',
      'spectralMatch',
      'vocalShift',
      'stereoBands',
      'nyBus',
    ]) {
      const session = new OfflineAudioContext(2, n, sr)
      const buffer = session.createBuffer(2, n, sr)
      for (let c = 0; c < 2; c++) {
        const a = buffer.getChannelData(c)
        for (let i = 2000; i < 30000; i++)
          a[i] = 0.26 * Math.sin((i - 12 * c) * 0.33) * Math.exp(-0.00027 * ((i - 2000) % 9800))
      }
      const dry = buffer.getChannelData(0).slice()
      await prepareRack(session)
      const rack = new LiveRack(session, true)
      const f = { kind, amount: 0.85, at: 0.08 }
      const src = session.createBufferSource()
      src.buffer = buffer
      src.connect(rack.node).connect(session.destination)
      rack.set([f], conductor({ bars: 1 }, 120), 0, 0)
      await rack.configured()
      src.start()
      const result = await session.startRendering()
      rack.dispose()
      processEffect(buffer, f)
      let drift = 0,
        change = 0
      for (let c = 0; c < 2; c++) {
        const a = buffer.getChannelData(c),
          b = result.getChannelData(c)
        for (let i = 0; i < n; i++) {
          drift = Math.max(drift, Math.abs(a[i] - b[i]))
          if (!c) change = Math.max(change, Math.abs(a[i] - dry[i]))
        }
      }
      test(drift < 1e-5 && change > 1e-5, kind + ' drift ' + drift + ' delta ' + change)
      fx[kind] = drift
    }
    const rms = (b) => Math.sqrt(b.getChannelData(0).reduce((v, x) => v + x * x, 0) / b.length)
    const demo = demoProject()
    demo.bpm = 120
    demo.tracks.forEach((t) => (t.muted = t.id !== 'drums'))
    demo.production = { master: [], timeline: initialSong(demo, 2) }
    const original = await renderSong(demo)
    const { codecCheck, checkRepair, stripProbe, barRender, PatternCache } = window.probe
    const decoded = await codecCheck(original)
    test(
      Number.isFinite(decoded.after.truePeak) &&
        Math.abs(decoded.after.integrated - decoded.before.integrated) < 1.2,
      'Opus roundtrip',
    )
    const scan = await checkRepair(demo)
    test(Number.isFinite(scan.before.lufs) && scan.before.bars.length === 2, 'feedback loop')
    const boosted = structuredClone(demo)
    boosted.production.master = [{ kind: 'trim', gain: 15, amount: 1 }]
    const repair = await checkRepair(boosted)
    test(
      repair.approved && repair.after.peak < -1 && repair.before.peak > 0,
      'repair evidence ' +
        JSON.stringify({ from: repair.before.peak, to: repair.after?.peak, accepted: repair.approved }),
    )
    const delta = []
    for (const d of [-3, 3]) {
      const { tree } = branchSet([], demo, 1, 'test', 'test', 'drums ' + (d > 0 ? '+' : '') + d + ' dB')
      const b = await renderSong(tree[1].project)
      const piece = await barRender(tree[1].project, original, 2, 4, new PatternCache())
      test(Math.abs(piece.getChannelData(0)[sr] - original.getChannelData(0)[sr]) < 1e-5, 'bar prefix')
      test(
        piece
          .getChannelData(0)
          .slice(2 * sr + 750, 3 * sr)
          .some((s, i) => Math.abs(s - original.getChannelData(0)[i + 2 * sr + 750]) > 0.001),
        'bar update',
      )
      const db = 20 * Math.log10(rms(b) / rms(original))
      const gains = levels([original, b])
      test(
        Math.abs(db - d) < 0.05 && Math.abs(gains[0] * rms(original) - gains[1] * rms(b)) < 0.0003,
        'trim ' + db,
      )
      delta.push(db)
    }
    for (const source of [
      'guitar',
      'electricBass',
      'drumRoom',
      'pipe',
      'modalKeys',
      'erhu',
      'dizi',
      'pipa',
    ]) {
      const lane = makeLane(source)
      const notes = demo.tracks[source === 'drumRoom' ? 0 : 1].notes.slice(0, 5)
      const render = () => renderPlayer(lane, notes, 0.09, sr * 2, sr)
      const a = await render()
      lane.touch = 1
      const b = await render()
      const x = a.getChannelData(0),
        y = b.getChannelData(0)
      const diff = x.reduce((v, f, i) => Math.max(v, Math.abs(y[i] - f)), 0)
      test(diff > 1e-6 && Number.isFinite(diff), source + ' touch')
      perform[source] = diff
    }
    const ctx = new AudioContext({ sampleRate: sr, sinkId: { type: 'none' } })
    await ctx.resume()
    const silent = ctx.createGain()
    silent.gain.value = 0
    silent.connect(ctx.destination)
    const live = new LiveSong(ctx, silent)
    demo.production.timeline.lanes[0].chain = [{ kind: 'fdn', amount: 0.4 }]
    const nullDb = await stripProbe(demo.production.timeline.lanes[0], sr, demo)
    test(nullDb < -80, 'strip print residual ' + nullDb)
    const source = JSON.stringify(demo)
    const run = await live.sync(
      demo,
      (t) => t * 8,
      () => true,
    )
    await new Promise((resolve) => setTimeout(resolve, 1150))
    const timers = live.diagnostics()
    await live.relieve(
      demo,
      (t) => t * 8,
      () => true,
    )
    const frozen = live.diagnostics().some((t) => t.frozen)
    const cleaned = await live.restore(
      demo,
      demo.production.timeline.lanes[0].id,
      (t) => t * 8,
      () => true,
    )
    test(cleaned && !live.diagnostics().some((t) => t.frozen), 'resume live strip')
    live.stop(ctx.currentTime)
    await ctx.close()
    test(run && timers.some((t) => t.blocks >= 256) && timers.every((t) => !t.invalid), 'profiling')
    test(frozen && source === JSON.stringify(demo), 'reversible print')
    return {
      fx,
      delta,
      perform,
      timers,
      frozen,
      nullDb,
      opus: [decoded.before.integrated, decoded.after.integrated],
      listening: scan.before.lufs,
      corrected: [repair.before.peak, repair.after.peak],
    }
  })
  console.log(report)
  assert.equal(Object.keys(report.fx).length, 14)
} finally {
  await browser.close()
}

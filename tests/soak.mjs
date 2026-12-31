import { chromium } from 'playwright'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
const tracks = Number(process.argv.find((x) => x.startsWith('--tracks='))?.split('=')[1] ?? 32)
assert.ok([32, 64, 128].includes(tracks))
const seconds = Number(process.argv[2] || 3600)
assert.ok(Number.isFinite(seconds) && seconds >= 2)
const bundle = await build({
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 import {Engine} from './src/audio.ts'
 import {demoProject} from './src/demo.ts'
 import {makeLane,makeClip} from './src/production.ts'
 import {kernel,coefficients} from './src/kernel.ts'
 window.rig={Engine,demoProject,makeLane,makeClip,kernel,coefficients}`,
  },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: [
    '--mute-audio',
    '--disable-background-timer-throttling',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
try {
  const page = await browser.newPage()
  await page.route('https://wirelude.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<title>WIRELUDE lab</title>',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  )
  page.on('pageerror', (e) => console.error(e.message))
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  page.on('console', (msg) => console.log(msg.text()))
  const result = await page.evaluate(
    async ({ seconds, stream, tracks, distinct }) => {
      const { Engine, demoProject, makeLane, makeClip, kernel, coefficients } = window.rig
      const p = demoProject()
      const lanes = Array.from({ length: tracks }, (_, i) => ({
        ...makeLane('guitar'),
        volume: (0.014 * 32) / tracks,
        automation: [
          { step: 0, value: 0.45 },
          { step: 12, value: 1 },
        ],
        clips: [{ ...makeClip(0, 16), notes: p.tracks[i % 4].notes.filter((n) => n.step < 16) }],
        chain: [
          { kind: ['fet', 'opto', 'vca', 'variMu'][i % 4], amount: 0.5 },
          { kind: 'tape', amount: 0.21 },
        ],
      }))
      lanes[3].chain.push({ kind: 'sidechain', amount: 0.6, key: lanes[0].id })
      p.production = { timeline: { bars: 1, lanes }, master: [{ kind: 'dynamicEq', gain: -2, amount: 0.55 }] }
      if (stream) {
        p.bpm = 120
        p.production.timeline.bars = 90
        for (const [i, l] of lanes.entries()) {
          const c = l.clips[0]
          if (distinct) {
            c.localNotes = true
            c.notes = c.notes.map((n) => ({ ...n, velocity: n.velocity * (0.45 + i / (tracks * 2)) }))
          }
          l.clips = Array.from({ length: 90 }, (_, j) => ({ ...c, id: 'l' + i + 'b' + j, at: j * 16 }))
          l.source = ['guitar', 'electricBass', 'membrane', 'drumRoom'][i % 4]
        }
        lanes[3].chain.push({ kind: 'dynamicEq', key: lanes[1].id, amount: 0.4 })
        lanes[0].chain.push({ kind: 'bandComp', amount: 0.55 })
      }
      const blocks = lanes.map((l) => {
        const k = kernel()
        k.args.set(coefficients(l.chain, 48000))
        k.io.fill(0.15)
        return k
      })
      const costs = []
      for (let j = 0; j < 1300; j++) {
        const t = performance.now()
        for (const k of blocks) {
          k.io.fill(0.15)
          k.run(128, 2, 0)
        }
        if (j >= 300) costs.push(performance.now() - t)
      }
      costs.sort((a, b) => a - b)
      for (const k of blocks) k.release()
      const e = new Engine()
      await e.play(structuredClone(p))
      const ctx = e.audioContext()
      const wait = (n) => new Promise((r) => setTimeout(r, n))
      await wait(1100)
      const start = ctx.currentTime,
        t = performance.now(),
        baseline = e.getOutputStatus()
      console.log(
        JSON.stringify({
          seconds,
          baseline,
          tracks,
          distinct,
          kernelP99ms: costs[989],
          render: e.getRenderStatus(),
          baseLatency: ctx.baseLatency,
        }),
      )
      let warnings = +baseline.warning,
        peak = 0,
        updates = 0,
        last = 0,
        positive = 0,
        elapsed = 0,
        lastFaults = baseline.underruns ?? 0,
        prev = performance.now()
      do {
        await wait(1000)
        const status = e.getOutputStatus()
        const now = performance.now()
        if ((status.underruns ?? 0) > lastFaults || now - prev > 1700) {
          console.log(
            JSON.stringify({
              fault: true,
              at: ctx.currentTime,
              start,
              wall: now - t,
              previousPollMs: now - prev,
              stats: ctx.playbackStats?.toJSON?.(),
              status,
              events: e.performanceLog(),
            }),
          )
          lastFaults = status.underruns ?? 0
        }
        prev = now
        peak = Math.max(status.truePeak, peak)
        if (status.truePeak > 0) positive++
        if (status.warning) warnings++
        if (updates % 3 === 0) {
          const lane = lanes[updates % tracks]
          lane.pan = Math.sin(updates * 0.63) * 0.52
          lane.chain[0].threshold = -12 - 6 * (updates % 2)
          lane.automation[0].value = 0.65 + 0.2 * Math.cos(updates)
          p.production.master[0].gain = -1 - (updates % 4)
          e.update(structuredClone(p))
        }
        updates++
        elapsed = ctx.currentTime - start
        if (elapsed - last > 59.9 || updates === 2) {
          console.log(JSON.stringify({ elapsed, peak, status, render: e.getRenderStatus(), positive }))
          last = elapsed
        }
        if (performance.now() - t > seconds * 1500 + 10000) throw Error('Audio clock stalled')
      } while (elapsed < seconds)
      const status = e.getOutputStatus()
      const report = {
        elapsed,
        warnings,
        wall: (performance.now() - t) / 1000,
        peak,
        positive,
        updates,
        render: e.getRenderStatus(),
        status,
        clockResyncs: status.clockResyncs - baseline.clockResyncs,
        frameDiscontinuities: status.frameDiscontinuities - baseline.frameDiscontinuities,
        gaps: status.gaps - baseline.gaps,
        underruns: status.underruns === undefined ? null : status.underruns - baseline.underruns,
        events: e.performanceLog(),
      }
      e.stop()
      await ctx.close()
      return report
    },
    {
      seconds,
      tracks,
      distinct: process.argv.includes('--distinct'),
      stream: process.argv.includes('--stream'),
    },
  )
  if (process.argv.includes('--stream')) {
    assert.ok(result.render.stream.windows >= tracks * 3)
    assert.equal(result.render.stream.late, 0)
    assert.equal(result.render.stream.errors, 0)
  }
  console.log(JSON.stringify(result))
  assert.ok(result.positive >= 0.97 * result.updates && result.peak < 1)
  assert.equal(result.warnings, 0)
  assert.equal(result.render.renders, tracks)
  assert.equal(result.render.mode, 'stems')
  assert.equal(result.status.rate, 48000)
  assert.equal(result.gaps, 0)
  assert.equal(result.status.spikes, 0)
  assert.ok(result.events.racks.every((rack) => !rack.invalid))
  if (result.underruns != null) assert.equal(result.underruns, 0)
} finally {
  await browser.close()
}

import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

// Local, synthetic inputs only. No server, microphone, MIDI, network or media files.
const bundle = await build({
  configFile: false,
  logLevel: 'silent',
  build: { write: false, lib: { entry: 'src/extra-events.ts', formats: ['iife'], name: 'Extra' } },
})
const script = [bundle].flat()[0].output.find((chunk) => chunk.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const context = await browser.newContext({ offline: true })
  const page = await context.newPage()
  await page.addScriptTag({ content: script })
  const report = await page.evaluate(async () => {
    const { createExtraAudio, extraAudioSpecs } = window.Extra
    const make = (kind, params = {}, text = '') => {
      const current = Object.fromEntries(
        Object.entries(extraAudioSpecs[kind].params).map(([k, v]) => [k, v.initial]),
      )
      return { id: kind, kind, x: 0, y: 0, text, params: { ...current, ...params } }
    }
    const rate = 48000
    const render = async (nodes, offset = 0, trigger, seconds = 1.12) => {
      const ctx = new OfflineAudioContext(2, Math.round(seconds * rate), rate)
      const sample = ctx.createBuffer(1, rate * 2, rate)
      const raw = sample.getChannelData(0)
      for (let i = 0; i < raw.length; i++) raw[i] = (Math.floor(i / (rate / 2)) + 1) * 0.125
      const units = nodes.map((node, i) => {
        const u = createExtraAudio(ctx, node, sample, 120, 0, offset, { nodes, cables: [], beats: 1 })
        if (!u.output || !u.params.level) throw Error('Missing bus or level')
        const pan = ctx.createStereoPanner()
        pan.pan.value = i === 0 ? -1 : 1
        u.output.connect(pan).connect(ctx.destination)
        return u
      })
      trigger?.(units[0])
      const output = await ctx.startRendering()
      units.forEach((u) => u.dispose?.())
      return Array.from({ length: 2 }, (_, i) => output.getChannelData(i))
    }
    const at = (data, t) => data[Math.round(t * rate)]
    const peak = (data, a, b) =>
      data.slice(Math.round(a * rate), Math.round(b * rate)).reduce((p, v) => Math.max(p, Math.abs(v)), 0)
    const series = (d) => [0.08, 0.58, 1.08].map((t) => at(d, t))
    const lead = make('controllingSong', { level: 1, loop: 1, bars: 2, from: 2 })
    const follow = make('followingSong', { level: 1 })
    const [a, b] = await render([lead, follow], 4)
    const [orphan] = await render([follow])
    const [edited] = await render([make('producer', { level: 1, bars: 4 }, '2 4')])
    const [keys] = await render([make('producer', { level: 1, bars: 4, mode: 1 }, '1 3')], 0, (u) =>
      u.trigger(0.1, 0.5, 61, 0.8),
    )
    const [tone] = await render([make('razor', { level: 1, release: 0.1, partials: 320 })], 0, (u) =>
      u.trigger(0.05, 0.3, 65, 0.8, { pan: 0, bendStart: -2, bendTime: 35 }),
    )
    const [empty] = await render([make('razor', { partials: 2 }, '0 0')], 0, (u) =>
      u.trigger(0.05, 0.3, 65, 0.8),
    )
    return {
      leader: series(a),
      follower: series(b),
      orphan: peak(orphan, 0, 1),
      edited: series(edited),
      key: [at(keys, 0.05), at(keys, 0.25), at(keys, 0.75)],
      tone: [peak(tone, 0, 0.04), peak(tone, 0.1, 0.3), peak(tone, 0.5, 1)],
      muted: peak(empty, 0, 1),
    }
  })
  assert.deepEqual(report.leader, [0.375, 0.25, 0.375])
  assert.deepEqual(report.leader, report.follower)
  assert.equal(report.orphan, 0)
  assert.deepEqual(report.edited, [0.125, 0.375, 0.125])
  assert.equal(report.key[0], 0)
  assert.ok(Math.abs(report.key[1] - 0.4) < 1e-5)
  assert.equal(report.key[2], 0)
  assert.equal(report.tone[0], 0)
  assert.ok(report.tone[1] > 0.08 && report.tone[1] <= 1)
  assert.equal(report.tone[2], 0)
  assert.equal(report.muted, 0)
  console.log('Offline stems, bar omissions, keyboard triggering, additive attack and release', report)
} finally {
  await browser.close()
}

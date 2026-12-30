// Public, generated probes only. No studio session or device playback.
import assert from 'node:assert/strict'
import { scoreMap } from '../src/score-map.ts'
import { demoProject } from '../src/demo.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { validateProject } from '../src/core.ts'
import { directSong, streamSong } from '../src/live-song.ts'
import { describePack, packSource } from '../src/packs.ts'
const tri = (ch, step, length) => ch.map((pitch) => ({ pitch, step, length, velocity: 0.65 }))
const C = [60, 64, 67],
  G = [55, 59, 62]
function fixture(bars, notes, source = 'choir') {
  const p = demoProject(),
    l = makeLane(source)
  p.bpm = 120
  l.clips = [{ ...makeClip(0, bars * 16), notes }]
  p.production = { timeline: { lanes: [l], bars }, master: [] }
  validateProject(p)
  return p
}

const held = scoreMap(fixture(4, tri(C, 0, 64))).music
assert(
  held.arc.every((b) => b.coverage === 1 && b.activity === 1) &&
    !held.arrangement.some((s) => s.label === 'rest'),
)
assert.equal(scoreMap(fixture(4, [])).music.arrangement[0].label, 'rest')
for (let step = 1; step < 16; step++) {
  const a = scoreMap(fixture(1, [...tri(C, 0, step), ...tri(G, step, 16 - step)])).music
  assert.deepEqual(
    a.changes.map((c) => [c.start, c.end, c.chord]),
    [
      [0, step, 'C'],
      [step, 16, 'G'],
    ],
  )
}
import { advise } from '../src/committee.ts'
import { applyEdits } from '../src/core.ts'
async function experiment(split) {
  const p = demoProject()
  const lanes = ['guitar', 'choir', 'membrane'].map((s, i) => {
    const row = makeLane(s)
    row.id = 't' + i
    for (let start = 0; start < 128; start += split) {
      const c = makeClip(start, split)
      for (let k = 0; k < split; k += 4) {
        const pitch =
          i === 2
            ? [36, 42, 38, 42][((start + k) / 4) % 4]
            : i === 1
              ? 48
              : 60 + [0, 2, 4, 5, 7, 2, 4, 2][((start + k) / 4) % 8]
        c.notes.push({ pitch, step: k, length: 2, velocity: 0.65 })
      }
      row.clips.push(c)
    }
    return row
  })
  p.production = { timeline: { bars: 8, lanes }, master: [] }
  validateProject(p)
  const s = scoreMap(p)
  const edits = await advise(p, s, {
    development: true,
    allowPitch: true,
    from: 64,
    to: 128,
    goal: 'natural',
  })
  const flat = (pt, i) =>
    pt.production.timeline.lanes[i].clips.flatMap((c) =>
      c.notes.map((n) => [n.step + c.at, n.pitch, n.velocity]),
    )
  const r = {}
  for (const q of edits.slice(0, 3)) {
    const t = q.edits.length ? applyEdits(p, q.edits) : p
    r[q.role] = {
      flat: [flat(t, 0), flat(t, 1), flat(t, 2)],
      leadPitchChanges: flat(p, 0).filter((n, i) => n[1] !== flat(t, 0)[i]?.[1]).length,
      padNotes: flat(t, 1).filter((n) => n[0] >= 64).length,
    }
  }
  return { r, notesByBar: s.sections.map((x) => x.notes) }
}

const whole = await experiment(128)
for (const split of [16, 4]) assert.deepEqual(await experiment(split), whole)
assert(Object.values(whole.r).some((q) => q.leadPitchChanges === 8))
assert(Object.values(whole.r).some((q) => q.padNotes === 8))
for (const bars of [13, 14, 90]) {
  const p = fixture(bars, tri(C, 0, 16))
  const t = p.production.timeline
  t.lanes = Array.from({ length: 32 }, (_, i) => ({
    ...makeLane('guitar'),
    id: 'lane' + i,
    clips: [{ ...makeClip(0, 16), notes: tri(C, 0, 8) }],
  }))
  for (const kind of ['bandComp', 'earlyRoom', 'linearEq', 'multiband', 'deClick']) {
    t.lanes[0].chain = [{ kind, amount: 0.5 }]
    validateProject(p)
    assert(directSong(p))
    assert.equal(streamSong(p), bars >= 14)
  }
}
const lookup = (k, p, s) => describePack(k, makeLane(packSource[k]), p, s)
assert.equal(lookup('virtuosity', 40).root, 38)
assert.equal(lookup('virtuosity', 60).method, 'unavailable')
for (const [k, p] of [
  ['tenorSax', 104],
  ['ocarina', 60],
])
  assert.equal(lookup(k, p).risk, 'extreme')
assert.equal(lookup('tenorSax', 60, 'legato').transition, 'modeled')
assert.equal(lookup('grand', 60, 'slide').method, 'fallback')
import { chromium } from 'playwright'
import { build } from 'esbuild'
import fs from 'node:fs'
const bundle = await build({
  platform: 'browser',
  format: 'iife',
  write: false,
  bundle: true,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {demoProject} from './src/demo.ts'
import {makeLane,makeClip,initialSong,splitClip} from './src/production.ts'
import {renderSong,clearVoiceCache} from './src/song-render.ts'
import {storeSample} from './src/samples.ts'
import {validateProject,applyEdits} from './src/core.ts'
import {encodeWav} from './src/audio.ts'
import {scoreMap} from './src/score-map.ts'
import {advise} from './src/committee.ts'
window.test={demoProject,makeLane,makeClip,initialSong,splitClip,applyEdits,renderSong,clearVoiceCache,storeSample,encodeWav,validateProject,scoreMap,advise}
`,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage()
  await page.route('https://wirelude.test/**', (r) =>
    r.fulfill({ body: '<!doctype html><title>Offline probes</title>', contentType: 'text/html' }),
  )
  await page.goto('https://wirelude.test/')
  await page.context().setOffline(true)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  // The second repeat is split with the real editor action. Only its right half
  // should change, even when the first three clips share the same source.
  const repeats = await page.evaluate(async () => {
    const { demoProject, initialSong, splitClip, applyEdits, advise, scoreMap, renderSong } = window.test
    const p = demoProject()
    const timeline = initialSong(p)
    const lane = timeline.lanes[0]
    lane.clips.splice(1, 1, ...splitClip(lane.clips[1], 192))
    p.production = { master: [], timeline }
    const [plan] = await advise(p, scoreMap(p), {
      strategy: 'create_variations',
      goal: 'natural',
      from: 192,
      to: 256,
      seed: 3,
    })
    const variation = applyEdits(p, plan.edits)
    const audio = await renderSong(variation, { rate: 24000, rawLane: true, lane: lane.id })
    const samples = audio.getChannelData(0)
    const half = samples.length / 2
    const delta = [0, 0]
    for (let i = 0; i < half; i++) {
      const j = i < half / 2 ? 0 : 1
      delta[j] = Math.max(delta[j], Math.abs(samples[i] - samples[i + half]))
    }
    const segment = await renderSong(variation, {
      rate: 24000,
      rawLane: true,
      lane: lane.id,
      window: { start: half * 1.5, frames: half / 2 },
    })
    const out = segment.getChannelData(0)
    let err = 0
    for (let i = 0; i < out.length; i++) err = Math.max(err, Math.abs(samples[half * 1.5 + i] - out[i]))
    return { delta, err }
  })
  assert.equal(repeats.delta[0], 0)
  assert(repeats.delta[1] > 1e-4)
  assert(repeats.err < 1e-5)
  console.log('Current mix · untouched, edited, streaming error', repeats)
  const stats = await page.evaluate(async () => {
    const {
      demoProject,
      makeLane,
      makeClip,
      renderSong,
      clearVoiceCache,
      storeSample,
      encodeWav,
      validateProject,
      scoreMap,
      advise,
    } = window.test
    const samples = 48000
    const stereo = () => new AudioBuffer({ numberOfChannels: 2, length: samples, sampleRate: samples })
    const results = { parallel: [], windows: [] }
    for (const hz of [600, 3000, 6000, 12000]) {
      const tone = stereo()
      for (let ch = 0; ch < 2; ch++) {
        const x = tone.getChannelData(ch)
        for (let i = 0; i < x.length; i++) x[i] = 0.08 * Math.sin((2 * Math.PI * hz * i) / samples)
      }
      const f = await storeSample('test.wav', encodeWav(tone))
      const p = demoProject(),
        a = makeLane('sample'),
        g = makeLane('group')
      p.bpm = 120
      a.clips = [{ ...makeClip(0, 8), samples: [f] }]
      a.send = g.id
      a.sendGain = 1
      p.production = { timeline: { lanes: [a, g], bars: 1 }, master: [] }
      const rms = async (amt) => {
        g.chain = amt ? [{ kind: 'studioDrive', gain: 0, amount: amt }] : []
        validateProject(p)
        const x = (await renderSong(p)).getChannelData(0)
        let val = 0
        for (let i = 4800; i < 43200; i++) val += x[i] * x[i]
        return Math.sqrt(val / 38400)
      }
      const ref = await rms(0)
      results.parallel.push({
        hz,
        reference: ref,
        delta01: 20 * Math.log10((await rms(0.001)) / ref),
        delta10: 20 * Math.log10((await rms(0.1)) / ref),
        delta50: 20 * Math.log10((await rms(0.5)) / ref),
      })
    }
    for (const [source, human, room] of [
      ['guitar', 0, 0],
      ['guitar', 0.55, 0],
      ['modalKeys', 0, 0],
      ['drumRoom', 0, 0],
    ]) {
      const p = demoProject(),
        l = makeLane(source)
      p.bpm = 120
      l.human = human
      l.room = room
      const c = makeClip(0, 144)
      c.notes = Array.from({ length: 72 }, (_, i) => ({
        step: 2 * i,
        length: 1.5,
        velocity: 0.6,
        pitch: source === 'drumRoom' ? [36, 42, 38, 42][i % 4] : 60 + 2 * (i % 3),
      }))
      l.clips = [c]
      p.production = { timeline: { lanes: [l], bars: 9 }, master: [] }
      validateProject(p)
      const raw = { lane: l.id, rawLane: true }
      clearVoiceCache()
      const full = (await renderSong(p, raw)).getChannelData(0)
      for (const t of [3, 6, 9, 12, 15]) {
        const mid = (
          await renderSong(p, { ...raw, window: { start: t * samples, frames: 3 * samples } })
        ).getChannelData(0)
        let xx = 0,
          yy = 0,
          xy = 0,
          diff = 0,
          peak = 0
        for (let i = 0; i < mid.length; i++) {
          const x = full[i + t * samples],
            y = mid[i]
          xx += x * x
          yy += y * y
          xy += x * y
          diff += (x - y) ** 2
          peak = Math.max(peak, Math.abs(x - y))
        }
        results.windows.push([source, human, t, +(xy / Math.sqrt(xx * yy)).toFixed(5), +peak.toFixed(6)])
      }
    }
    return results
  })
  console.log('Chrome', browser.version())
  console.log(JSON.stringify(stats))
  for (const x of stats.parallel)
    assert(Math.abs(x.delta01) < 0.01 && Math.abs(x.delta10) < 0.16, JSON.stringify(x))
  for (const w of stats.windows) assert(w[3] >= 0.99999 && w[4] < 0.0001, JSON.stringify(w))
  if (process.argv[2])
    fs.writeFileSync(
      process.argv[2],
      JSON.stringify({ switches: 15, heldBars: 4, clipSizes: [128, 16, 4], ...stats }, null, 2) + '\n',
    )
} finally {
  await browser.close()
}

// Browser-level audio regressions. Use a fresh offline profile and a muted device.
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
const res = await build({
  bundle: true,
  platform: 'browser',
  write: false,
  format: 'iife',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import { renderSong } from './src/song-render.ts'

import { auditionPlan } from './src/ear.ts'

import { demoProject } from './src/demo.ts'
import { validateProject } from './src/core.ts'
import { initialSong, makeLane, makeClip } from './src/production.ts'
import { branchSet, previewPlan } from './src/arrange.ts'

import { renderPlayer } from './src/players.ts'

import {inspectInserts, printCheck, compensate} from './src/fx-review.ts'
import {coverage,combineBanks,expressive} from './src/sample-layers.ts'
import {isolated as loadBank} from './src/isolated.ts'
import { isolated } from './src/isolated.ts'

import { rememberChoice, affinity, storeTaste, taste } from './src/taste.ts'

import { RackRoute } from './src/rack-route.ts'
import { prepareRack } from './src/live-rack.ts'
import { conductor } from './src/conductor.ts'
import { processEffect } from './src/production-fx.ts'
import { scoreMap } from './src/score-map.ts'
import { changes, noteView } from './src/cherry.ts'
import { StemStream } from './src/stream.ts'
import { LiveSong, directSong, streamSong } from './src/live-song.ts'

window.runChecks = async function () {
  const mk = (bars = 2) => {
    const p = demoProject()
    p.bpm = 120
    if (bars) p.production = { master: [], timeline: initialSong(p, bars) }
    return p
  }
  const rms = (b, time = 0, end = b.duration) =>
    Math.sqrt(
      b
        .getChannelData(0)
        .slice(time * b.sampleRate, end * b.sampleRate)
        .reduce((v, x) => v + x * x, 0) /
        ((end - time) * b.sampleRate),
    )

  const metrics = {}
  // Natural language to note-level changes on an initial 16-bar mix
  {
    const source = validateProject(mk(16))
    metrics.briefs = []
    for (const text of [
      '从第9小节开始不要改动，鼓密一点',
      'Do not change anything from bar 9 onward, denser drums',
      'Lower bass by 3 dB from bar 5 to bar 8',
      '从第5小节到第8小节把贝斯降低3 dB',
      '从第5小节开始到第8小节，贝斯降低3 dB',
      '只给第 8 小节的军鼓加一点混响',
    ]) {
      try {
        const { tree } = branchSet([], source, 2, 'QA', 'isolated', text)
        const takes = tree.slice(1).map((t) => {
          const d = noteView(source, changes(source, t.project))
          return {
            barsByPart: Object.fromEntries(
              ['drums', 'bass', 'lead', 'pad']
                .map((track) => [
                  track,
                  [
                    ...new Set(
                      d.filter((r) => r.track === track).map((r) => Math.floor(r.step / 16) + 1),
                    ),
                  ],
                ])
                .filter(([, x]) => x.length),
            ),
            changes: d.length,
            move:t.project.production.timeline.lanes[0].moves?.[0],
            example: d[0]?.detail,
            fx: [
              ...t.project.production.master,
              ...t.project.production.timeline.lanes.flatMap((l) => l.chain),
            ].map((f) => f.kind),
          }
        })
        metrics.briefs.push({
          text,
          plan: previewPlan(source, text).map((x) => [x.firstBar, x.lastBar, x.direction, x.gainDb]),
          takes,
        })
      } catch (e) {
        metrics.briefs.push({ text, rejected: e.message })
      }
    }
  }
  // Cross-check protection against all three auditioned drafts
  {
    const pr = validateProject(mk(4))
    const tb = await auditionPlan(pr, '从第2小节开始不要改动，鼓密一点')
    metrics.scoped = tb.map((t) => ({
      compliance:t.evidence.compliance,proof: t.verified,
      compared:t.evidence.comparisons.some(f => f.before.density !== f.after.density),
      violations: noteView(pr, changes(pr, t.project)).filter((r) => r.step >= 16).length,
      bars: [...new Set(noteView(pr, changes(pr, t.project)).map((r) => Math.floor(r.step / 16) + 1))],
    }))
  }
  // Slide = +4 semitones to zero over the first 40 percent of the event
  {
    const delta = (a, b) => {
      let m = 0,
        top = 0,
        power = 0
      for (let c = 0; c < 2; c++) {
        const x = a.getChannelData(c),
          y = b.getChannelData(c)
        for (let i = 0; i < x.length; i++) {
          const d = x[i] - y[i]
          m = Math.max(m, Math.abs(d))
          top = Math.max(top, Math.abs(x[i]), Math.abs(y[i]))
          power += d * d
        }
      }
      return [+m.toFixed(7), +top.toFixed(6), +Math.sqrt(power / a.length / 2).toFixed(7)]
    }
    // Normalized autocorrelation near the expected fundamental, with parabolic
    // lag interpolation. Compare against the same unbent recording so that
    // a sample's natural tuning and vibrato remain visible.
    function cents(buf, pitch, center) {
      const data=buf.getChannelData(0), rate=buf.sampleRate
      const period=rate / (440 * 2**((pitch-69)/12))
      const lo=Math.floor(period*.73),hi=Math.ceil(period*1.13)
      const first = Math.round((center-.035)*rate), last=first+Math.round(.07*rate)
      const corr=[]
      for(let lag=lo-1;lag<=hi+1;lag++) {
        let cross=0, left=0, right=0
        for(let i=first;i<last;i++) {
          const a=data[i],b=data[i+lag]
          cross+=a*b;left+=a*a;right+=b*b
        }
        corr[lag]=cross/Math.sqrt(Math.max(1e-20,left*right))
      }
      let peak=lo
      for(let k=lo+1;k<=hi;k++) if(corr[k]>corr[peak]) peak=k
      const offset=(corr[peak-1]-corr[peak+1])/(2*(corr[peak-1]+corr[peak+1]-2*corr[peak])||1)
      return 1200*Math.log2(period/(peak+Math.min(.5,Math.max(-.5,offset))))
    }
    const makeNotes = (n, b, end, pr = 0.5) => [
      {
        step: 0,
        pitch: n,
        length: 6,
        velocity: 0.65,
        expression: [
          { at: 0, bend: b, pressure: pr, tone: 0.6 },
          { at: 2.4, bend: end, pressure: pr, tone: 0.6 },
        ],
      },
    ]
    for (const [src, pitch, bank] of [
      ['violin', 69],
      ['cello', 55],
      ['strings', 69],
      ['guitar', 62],
      ['dizi', 72, 'dizi'],
      ['dizi', 72],
    ]) {
      try {
        const l = makeLane(src)
        if (bank) l.bank = await isolated(bank)
        l.room = 0
        const render = async (b, e, pressure = 0.5, style = {}) =>
          await renderPlayer({ ...l, ...style }, makeNotes(pitch, b, e, pressure), 0.125, 48000, 48000)
        const [plain, slide, constant, pr] = await Promise.all([
          render(0, 0),
          render(4, 0),
          render(4, 4),
          render(0, 0, 1),
        ])
        metrics[src + (bank ? 'Bank' : '')] = {
          cents: [.09,.21,.39,.5,.61].map(t=>+(cents(slide,pitch,t)-cents(plain,pitch,t)).toFixed(2)),
          zeroVsSlide: delta(plain, slide)[0],
          slideVsFixed: delta(slide, constant)[0],
          pressureChange: delta(plain, pr)[0],
          peak: delta(plain, slide)[1],
        }
      } catch (e) {
        metrics[src] = e.message
      }
    }
  }
  // Same input velocity with two actual recordings. Test layer selection, not loudness.
  {
    const normal=await loadBank('dizi'),flutter=await loadBank('flutter')
    const bank=combineBanks(normal,flutter,'layers',88)
    const lane={...makeLane('dizi'),room:0,bank}
    const event={step:0,length:5,velocity:.83,pitch:72}
    const sound=async(b,n,options={})=>renderPlayer({...lane,bank:b,...options},[n],.125,48000,48000)
    const a=await sound(bank,event), b=await sound(normal,event), c=await sound(flutter,event)
    const diff=(x,y)=>x.getChannelData(0).reduce((v,t,i)=>Math.max(v,Math.abs(t-y.getChannelData(0)[i])),0)
    const soft={...event,velocity:.23}
    metrics.layer={
      ...coverage(bank,[event]),tuned:normal.zones.filter(z=>z.cents!==0).length,
      soft:diff(await sound(bank,soft),await sound(normal,soft)),
      strong:diff(a,c),attack:diff(b,c),tongue:diff(b,await sound(normal,event,{doubleTongue:true})),
      bend:diff(b,await sound(normal,expressive(event,'bend'))),
    }
  }
  // Full playback graph and export with a quiet external guitar detector
  {
    const p = mk(1)
    const lane = makeLane('violin'),
      ctrl = makeLane('guitar')
    lane.room = ctrl.room = 0
    ctrl.volume = 0.001
    lane.clips = [
      {
        ...makeClip(0, 16),
        localNotes: true,
        notes: [{ step: 0, pitch: 69, velocity: 0.87, length: 14 }],
      },
    ]
    ctrl.clips = [
      {
        ...makeClip(0, 16),
        localNotes: true,
        notes: [{ step: 0, pitch: 55, velocity: 0.5, length: 14 }],
      },
    ]
    p.production.timeline.lanes = [ctrl, lane]
    lane.chain=[{kind:'carve',key:ctrl.id,amount:.75},{kind:'valve',amount:.42},{kind:'oxide',amount:.4},{kind:'transformer',amount:.28}]
    const q0=validateProject(p)
    const audit=await inspectInserts(q0,{id:lane.id,i:1})
    metrics.insert={proof:await printCheck(q0),list:audit.list.map(r=>[r.fx.kind,r.input.rms,r.output.rms]),gain:audit.preview.gainDb,key:rms(audit.preview.key)}
    metrics.insert.trim=compensate(q0,lane.id,1,audit.preview.gainDb)[0].value.timeline.lanes[1].chain[2].gain
    const band = { kind: 'bandComp', amount: 1, threshold: -32, ratio: 10 },
      eq = { kind: 'dynamicEq', amount: 1, key: ctrl.id, gain: -3 }
    for (const [j, chain] of [
      [band],
      [eq],
      [band, eq],
      [eq, band],
      [{ ...band, key: ctrl.id }, eq],
    ].entries()) {
      lane.chain = chain
      const q = validateProject(p)
      const c = new OfflineAudioContext(2, 48000 * 2, 48000)
      const inst = new LiveSong(c, c.destination)
      const conf = await inst.sync(
        q,
        () => 0,
        () => true,
      )
      await Promise.all([
        inst.master.configured(),
        ...[...inst.strips.values()].map((s) => s.rack.configured()),
      ])
      const live = await c.startRendering()
      inst.stop(c.currentTime)
      const off = await renderSong(q)
      const lv = rms(live, 0.5 + conf.start, 1.5 + conf.start),
        ov = rms(off, 0.5, 1.5)
      metrics['chain' + j] = {
        dB: 20 * Math.log10(lv / ov),
        live: lv,
        off: ov,
        direct: directSong(q),
        start: conf.start,
      }
    }
  }
  // Isolated rack vs individual offline inserts with known signals
  {
    const delta = (a, b) => {
      let m = 0,
        top = 0,
        power = 0
      for (let c = 0; c < 2; c++) {
        const x = a.getChannelData(c),
          y = b.getChannelData(c)
        for (let i = 0; i < x.length; i++) {
          const d = x[i] - y[i]
          m = Math.max(m, Math.abs(d))
          top = Math.max(top, Math.abs(x[i]), Math.abs(y[i]))
          power += d * d
        }
      }
      return [+m.toFixed(7), +top.toFixed(6), +Math.sqrt(power / a.length / 2).toFixed(7)]
    }

    const fxTest = async (chain) => {
      const sr = 48000,
        n = sr
      const c = new OfflineAudioContext(2, n, sr)
      const a = c.createBuffer(2, n, sr),
        b = c.createBuffer(2, n, sr)
      for (let ch = 0; ch < 2; ch++) {
        let d = a.getChannelData(ch),
          k = b.getChannelData(ch)
        for (let i = 0; i < n; i++) {
          d[i] = 0.35 * Math.sin((i * 2 * Math.PI * 180) / sr)
          k[i] = 0.0001 * Math.sin((i * 2 * Math.PI * 60) / sr)
        }
      }
      await prepareRack(c)
      const input = c.createGain()
      const rack = new RackRoute(c, input, true)
      const src = c.createBufferSource(),
        key = c.createBufferSource()
      src.buffer = a
      key.buffer = b
      src.connect(input)
      rack.node.connect(c.destination)
      rack.set(chain, conductor({ bars: 1 }, 120), 0, 0, () => key, new Map())
      await rack.configured()
      src.start()
      key.start()
      const live = await c.startRendering()
      rack.dispose()
      for (const f of chain) processEffect(a, f, f.key ? b : undefined)
      return {
        peaks: delta(live, a),
        live: rms(live, 0.5),
        offline: rms(a, 0.5),
        dB: 20 * Math.log10(rms(live, 0.5) / rms(a, 0.5)),
      }
    }
    const band = { kind: 'bandComp', amount: 1, threshold: -32, ratio: 10 },
      eq = { kind: 'dynamicEq', amount: 1, key: 'other', gain: -3, frequency: 1000 }
    for (const [j, chain] of [
      [band],
      [eq],
      [band, eq],
      [eq, band],
      [{ ...band, key: 'other' }, eq],
    ].entries())
      metrics['fx' + j] = await fxTest(chain)
  }
  // Silent automation and opt-in local preference features in a fresh browser profile
  {
    const p = mk(4)
    const voices = makeLane('piano')
    voices.room = 0
    voices.automation = [
      { step: 0, value: 0 },
      { step: 63, value: 0 },
    ]
    voices.clips = [
      {
        ...makeClip(0, 64),
        localNotes: true,
        notes: [0, 16, 32, 48].flatMap((step) =>
          [60, 64, 67].map((pitch) => ({ step, pitch, length: 10, velocity: 0.68 })),
        ),
      },
    ]
    p.production.timeline.lanes = [voices]
    const q = validateProject(p)
    for (const [k, pr] of [
      ['zero', q],
      ['normal', validateProject(p)],
    ]) {
      if (k === 'normal') pr.production.timeline.lanes[0].automation = []
      const out = await renderSong(pr)
      const sc = scoreMap(pr)
      metrics[k] = {
        level: rms(out),
        key: sc.inferredKey,
        part: sc.parts[0],
        chord: sc.sections.map((r) => r.chord?.name),
        partial: sc.partial,
      }
    }
    const base = validateProject(mk(8))
    const picks = ['鼓密一点', '鼓稀一点', '贝斯降低 3dB', '贝斯增加 3dB'].map(
      (s) => branchSet([], base, 0, 'QA', 'QA', s).tree[1].project,
    )
    storeTaste({ enabled: true, votes: {} })
    rememberChoice(base, picks[0], picks[0])
    metrics.taste = [taste(), picks.map((v) => affinity(base, v))]
    rememberChoice(base, picks[1])
    metrics.taste.push(
      taste(),
      picks.map((v) => affinity(base, v)),
    )
  }
  // Real scheduler with a missing sample in the third window and a healthy fourth window
  {
    const p = mk(120),
      lanes = Array.from({ length: 4 }, () => makeLane('violin'))
    for (const l of lanes) {
      l.room = 0
      l.clips = [0, 26, 74, 98].map((i) => ({
        ...makeClip(i, 16),
        localNotes: true,
        notes: [{ step: 0, pitch: 69, length: 15, velocity: 0.72 }],
      }))
    }
    lanes[0].clips.splice(2, 0, { ...makeClip(52, 8), samples: ['missing-261-audit'] })
    p.production.timeline.lanes = lanes
    const q = validateProject(p)
    const id = lanes[0].id
    const one = {
      ...q,
      production: {
        timeline: { ...q.production.timeline, lanes: [q.production.timeline.lanes[0]] },
        master: [],
      },
    }
    const stats = { windows: 0, errors: 0, late: 0, cacheHits: 0 },
      sr = 48000
    const c = new AudioContext({ sampleRate: sr })
    await c.resume()
    const a = c.createAnalyser()
    a.fftSize = 4096
    a.connect(c.destination)
    const s = new StemStream(c, one, id, 240, stats)
    await s.prime(2.92)
    // Jump directly into a fault in either preloaded slot. Other lanes must still start.
    const initialFaults = { windows: 0, errors: 0, late: 0, cacheHits: 0 }
    for (const pos of [3.01, 6.01]) {
      const stream = new StemStream(c, one, id, 240, initialFaults)
      await stream.prime(pos)
      stream.start(c.createGain(),c.currentTime + .08,pos)
      await new Promise(resolve=>setTimeout(resolve, 15))
      stream.stop(c.currentTime)
    }
    metrics.prime = initialFaults
    const start = c.currentTime + 0.06
    s.start(a, start, 2.92)
    const peak = () => {
      const data = new Float32Array(a.fftSize)
      a.getFloatTimeDomainData(data)
      return Math.max(...data.map(Math.abs))
    }
    const at = async (t) => {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, (start + t - 2.92 - c.currentTime) * 1000)),
      )
      return [c.currentTime - start + 2.92, peak()]
    }
    const vals = [await at(4), await at(7), await at(10)]
    const next = await renderSong(one, {
      lane: id,
      rawLane: true,
      window: { start: 9 * sr, frames: 3 * sr },
    })
    metrics.fail = {
      direct: directSong(q),
      streamed: streamSong(q),
      vals,
      stats,
      expectedRms: rms(next, 0.7, 1.1),
    }
    metrics.fail.diagnostics=s.metrics()
    s.stop(c.currentTime)
    await c.close()
  }
  return metrics
}
`,
  },
})
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#production')
  await page.addScriptTag({ content: res.outputFiles[0].text })
  const result = await page.evaluate(() => window.runChecks())
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/audio-262.json', JSON.stringify(result, null, 2) + '\n')
  const r = result
  assert.ok(
    r.scoped.length > 0 &&
      r.scoped.every((t) => t.compared && !t.violations && !t.proof.protectedChanges && t.compliance === 100),
  )
  for (const b of r.briefs.slice(0, 2)) {
    assert.ok(b.takes.length)
    for (const t of b.takes) assert.ok(t.barsByPart.drums.every((v) => v < 9))
  }
  for (const b of r.briefs.slice(2, 5))
    assert.deepEqual(
      b.takes.map((t) => t.barsByPart),
      [{ bass: [5, 6, 7, 8] }],
    )
  assert.equal(r.briefs[5].takes.length, 1)
  assert.equal(r.briefs[5].takes[0].changes, 1)
  assert.equal(r.briefs[5].takes[0].move.kind, 'room')
  assert.deepEqual(r.briefs[5].takes[0].move.keys, [38])
  for (const v of ['violin', 'strings', 'cello', 'diziBank', 'dizi', 'guitar']) {
    assert.ok(r[v].zeroVsSlide > 0.001 && r[v].slideVsFixed > 0.001 && r[v].peak > 0, v)
    const [early, mid, ...tail] = r[v].cents
    assert.ok(Math.abs(early - 280) < 40 && Math.abs(mid - 120) < 40, v + ' slide curve')
    const median = tail.map(Math.abs).sort((a, b) => a - b)[1]
    assert.ok(median < 10, v + ' return to pitch · median ' + median + ' cents')
  }
  for (let i = 0; i < 5; i++)
    for (const name of ['fx', 'chain']) assert.ok(Math.abs(r[name + i].dB) < 0.1, name + i)
  assert.equal(r.zero.level, 0)
  assert.equal(r.zero.key, null)
  assert.ok(r.normal.level > 0)
  assert.deepEqual(r.taste[1], [1, 0, 0, 0])
  assert.deepEqual(r.taste[3], [1, -1, 0, 0])
  assert.equal(r.layer.layers, 2)
  assert.ok(r.layer.tuned > 0 && r.layer.soft < 1e-5 && r.layer.strong < 1e-5)
  assert.ok(r.layer.tongue > 0.001 && r.layer.bend > 0.001 && r.layer.attack > 0.001)
  assert.ok(r.insert.proof.pass && r.insert.key > 0 && Math.abs(r.insert.gain - r.insert.trim) < 0.01)
  assert.equal(r.prime.errors, 1)
  assert.ok(r.prime.windows >= 2)
  assert.ok(r.fail.streamed && r.fail.stats.errors === 1 && r.fail.diagnostics.recovered === 1)
  assert.ok(r.fail.vals[0][1] > 0 && r.fail.vals[1][1] === 0 && r.fail.vals[2][1] > 0)
  console.log(
    JSON.stringify({
      scope: r.scoped.length,
      fx: r.chain2.dB,
      proof: r.insert.proof,
      tones: r.layer,
      recovered: r.fail.diagnostics.recovered,
    }),
  )
} finally {
  await browser.close()
}

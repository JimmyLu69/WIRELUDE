// Diagnostic only. No server, saved project, MIDI device or microphone.
// node tests/bench-audio.mjs [--runs=3] [--json]
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
const runs = Number(process.argv.find((k) => k.startsWith('--runs='))?.slice(7) ?? 3)
if (!Number.isInteger(runs) || runs < 1 || runs > 30) throw Error('Use --runs=1 to --runs=30')
const bundle = await build({
  bundle: true,
  write: false,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 import {Engine,exportWav} from './src/audio.ts'
 import {createFrameTracker} from './src/output-safety.ts'
 import {demoProject} from './src/demo.ts'
 import {makeNode,patchSchema} from './src/patch.ts'
 window.bench={Engine,exportWav,demoProject,makeNode,patchSchema,createFrameTracker}
`,
  },
})
const observer = `
class Observer extends AudioWorkletProcessor {
 constructor(options){
   super()
   this.clock=createFrameTracker(sampleRate,options.processorOptions.createdAtFrame)
   this.blocks=0
   this.audible=false
   this.signal=0
   this.peak=0
 }
 process(inputs,outputs){
   const n=outputs[0][0].length
   this.clock.observe(currentFrame,n)
   let first=-1,peak=0
   for(const channel of inputs[0])for(let j=0;j<n;j++){
      const v=Math.abs(channel[j])
      if(v>peak)peak=v
      if(v>1e-5&&(first<0||j<first))first=j
   }
   this.peak=Math.max(this.peak,peak)
   if(first>=0){
     if(!this.audible)this.port.postMessage({onset:currentFrame+first})
     this.signal++
   }
   this.audible=first>=0
   if(!(++this.blocks%16))this.port.postMessage({blocks:this.blocks,...this.clock.counts,frame:currentFrame+n,quantum:n,signal:this.signal,peak:this.peak})
   // The observer writes no audio to the device.
   return true
 }
}
registerProcessor('wirelude-observer',Observer)
`
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  // Fulfil the entire page locally, including the instrument's normal OGG fetch.
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (u.origin !== 'https://wirelude.test') return route.abort()
    if (u.pathname === '/')
      return route.fulfill({ body: '<!doctype html><meta charset=utf-8>', contentType: 'text/html' })
    if (u.pathname === '/instruments/upright.ogg')
      return route.fulfill({ path: resolve('public/instruments/upright.ogg'), contentType: 'audio/ogg' })
    return route.abort()
  })
  await page.goto('https://wirelude.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const data = await page.evaluate(
    async ({ runs, observer }) => {
      const { Engine, exportWav, demoProject, makeNode, patchSchema, createFrameTracker } = window.bench
      const program = `const createFrameTracker = (${createFrameTracker.toString()})\n${observer}`
      const rate = 48000
      const now = () => performance.now()
      const wait = (t) => new Promise((r) => setTimeout(r, t))
      const round = (v) => Math.round(v * 100) / 100
      const pct = (values, q = 0.5) => {
        const a = values.slice().sort((a, b) => a - b)
        if (q === 0.5 && !(a.length % 2)) return round((a[a.length / 2 - 1] + a[a.length / 2]) / 2)
        return round(a[Math.max(0, Math.ceil(q * a.length) - 1)])
      }
      const node = (kind, id, params = {}) => makeNode(kind, id, 0, 0, params)
      const cable = (from, to, port = 'audio') => ({ from, to, port })
      const project = (nodes, cables) => {
        const p = demoProject()
        p.bpm = 120
        for (const track of p.tracks) track.notes = []
        p.patch = patchSchema.parse({ bars: 2, nodes, cables })
        return p
      }
      function solo(kind) {
        return project(
          [node('liveKeys', 'keys'), node(kind, 'voice', { release: 0.04 }), node('output', 'out')],
          [cable('keys', 'voice', 'events'), cable('voice', 'out')],
        )
      }
      function chain(oversampling, latency) {
        const probe = node('noteGrid', 'probe')
        probe.pattern = []
        for (let step = 0; step < 32; step += 4)
          for (const pitch of [47, 58, 66, 79])
            probe.pattern.push({ pitch, step, length: 3.75, velocity: 0.54 })
        const instruments = [
          node('oscillator', 'analog', { unison: 8, wave: 2, filterEnv: 1, release: 0.27, level: 0.19 }),
          node('fmSynth', 'fm', { algorithm: 5, level: 0.1 }),
          node('karplusStrong', 'string', { source: 6, level: 0.13 }),
        ]
        const processors = [
          node('analogTape', 'tape', { oversampling, drive: 9, wow: 0.14, flutter: 0.05 }),
          node('basicEq', 'eq', { mode: 1, band1: 2, band4: -2, band6: 1.5 }),
          node('compressor', 'comp', { mode: 1, lookahead: 3, threshold: -16 }),
          node('pitchShift', 'shift', { latency, ratio: 1.25, mix: 0.5 }),
          node('stereoSpace', 'room'),
          node('freeverb', 'verb', { mode: 1 }),
          node('mastering', 'master'),
          node('output', 'out'),
        ]
        const links = instruments.flatMap((n) => [cable('probe', n.id, 'events'), cable(n.id, 'tape')])
        for (let j = 1; j < processors.length; j++) links.push(cable(processors[j - 1].id, processors[j].id))
        return project([probe, ...instruments, ...processors], links)
      }
      async function live(project, kind) {
        const engine = new Engine()
        const ac = (engine.ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }))
        const ticks = []
        let pending
        try {
          await ac.resume()
          await ac.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(program))
          const meter = new AudioWorkletNode(ac, 'wirelude-observer', {
            outputChannelCount: [2],
            processorOptions: { createdAtFrame: Math.round(ac.currentTime * ac.sampleRate) },
          })
          meter.port.onmessage = ({ data }) => {
            if (data.onset !== undefined) pending?.({ frame: data.onset, received: now() })
            else ticks.push({ ...data, received: now() })
          }
          // Hook the standard master meter before playback. This keeps the
          // regular Engine.play and Engine.trigger paths, with a silent sink.
          engine.audioContext()
          engine.meter.disconnect()
          engine.meter.connect(meter).connect(ac.destination)
          const started = now()
          await engine.play(project)
          const ready = now()
          if (kind) {
            const reports = []
            for (let j = 0; j <= runs; j++) {
              const sample = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(Error('No onset in ' + kind)), 15000)
                pending = (value) => {
                  pending = undefined
                  clearTimeout(timer)
                  resolve(value)
                }
              })
              const at = now(),
                frame = ac.currentTime * rate
              const release = engine.trigger('keys', { pitch: 60, velocity: 0.82, step: 0, length: 1 })
              const hit = await sample
              reports.push({
                source: kind,
                run: j ? 'warm ' + j : 'first',
                setupMs: j ? 0 : round(ready - started),
                triggerToFrameMs: round(((hit.frame - frame) / rate) * 1000),
                notificationMs: round(hit.received - at),
                totalMs: round(hit.received - (j ? at : started)),
                keyUp: !!release?.sustained,
              })
              if (j < runs) {
                await wait(55)
                release?.()
                await wait(210)
              }
            }
            return reports
          }
          await wait(2400)
          const active = ticks.filter((t) => t.received > ready + 180)
          const last = active.at(-1),
            first = active[0]
          if (!last?.signal || !last.peak || active.length < 2) throw Error('Silent or missing callback data')
          const intervals = active.slice(1).map((t, i) => t.received - active[i].received)
          const clockMs = ((last.frame - first.frame) * 1000) / rate
          const wallMs = last.received - first.received
          const stats = ac.playbackStats
          return {
            rate: ac.sampleRate,
            quantum: last.quantum,
            blocks: last.blocks - first.blocks,
            callbackGaps: last.gaps - first.gaps,
            clockResyncs: last.clockResyncs - first.clockResyncs,
            frameDiscontinuities: last.frameDiscontinuities - first.frameDiscontinuities,
            skippedFrames: last.skippedFrames - first.skippedFrames,
            repeatedFrames: last.repeatedFrames - first.repeatedFrames,
            nonSilentBlocks: last.signal - first.signal,
            peak: round(last.peak),
            audioMs: round(clockMs),
            wallMs: round(wallMs),
            notificationPeriodMs: round((16 * last.quantum * 1000) / rate),
            p50Ms: pct(intervals),
            p95Ms: pct(intervals, 0.95),
            maxMs: pct(intervals, 1),
            baseLatencyMs: round(ac.baseLatency * 1000),
            outputLatencyMs: ac.outputLatency == null ? null : round(ac.outputLatency * 1000),
            underruns: stats?.underrunEvents ?? null,
          }
        } finally {
          engine.stop()
          await ac.close()
        }
      }
      const notes = []
      for (const source of ['oscillator', 'acoustic']) notes.push(...(await live(solo(source), source)))
      const realtime = await live(chain(3, 0))
      const offline = []
      const settings = Array.from({ length: 8 }, (_, j) => ({ order: j >> 1, latency: j & 1, times: [] }))
      // Preheat the DSP paths. Rotate run order to reduce ordering bias.
      await exportWav(chain(2, 0))
      for (let j = 0; j < runs; j++)
        for (let i = 0; i < settings.length; i++) {
          const s = settings[(i + 3 * j) % settings.length]
          const patch = chain(s.order, s.latency)
          const start = now()
          const wav = await exportWav(patch)
          const ms = now() - start
          const bytes = await wav.arrayBuffer()
          const pcm = new Int16Array(bytes, 44)
          if (new DataView(bytes).getUint32(24, true) !== rate || pcm.length !== rate * 2 * 4)
            throw Error('Unexpected WAV length')
          const peak = pcm.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
          if (!peak) throw Error('Silent WAV')
          s.peak = round(peak / 32768)
          s.times.push(ms)
        }
      for (const s of settings) {
        const median = pct(s.times)
        offline.push({
          oversampling: 1 << s.order,
          latency: s.latency ? 'Low latency' : 'High quality',
          runs,
          medianMs: median,
          minMs: pct(s.times, 0),
          maxMs: pct(s.times, 1),
          realtimeFactor: round(4000 / median),
          peak: s.peak,
        })
      }
      return { notes, realtime, offline }
    },
    { runs, observer },
  )
  if (errors.length) throw Error(errors.join('\n'))
  const report = { platform: process.platform, browser: browser.version(), ...data }
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else {
    console.log(report.platform, 'Chrome/Chromium', report.browser)
    console.table(data.notes)
    console.table([data.realtime])
    console.table(data.offline)
  }
} finally {
  await browser.close()
}

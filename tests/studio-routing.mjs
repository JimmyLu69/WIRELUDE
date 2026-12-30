import { chromium } from 'playwright'
import { build } from 'esbuild'
const code = await build({
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: 'W',
  stdin: {
    contents:
      "export {buildGraph,prepareGraph} from './src/patchAudio.ts'; export {makeNode,patchSchema,harmonyPatch} from './src/patch.ts'; export {demoProject} from './src/demo.ts'",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ offline: true })
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  console.log(
    await page.evaluate(async () => {
      const { buildGraph, prepareGraph, makeNode, patchSchema, demoProject } = W
      const node = (kind, p = {}, id = kind) => makeNode(kind, id, 0, 0, p)
      const input = node('trackIn'),
        out = node('output')
      const link = (from, to, tap) => ({ from, to, port: 'audio', tap })
      const sr = 48000,
        frames = 36000
      const render = async (nodes, cables, signal, channels = 2, monitor) => {
        const ctx = new OfflineAudioContext(channels, frames, sr)
        const project = {
          ...demoProject(),
          bpm: 120,
          patch: patchSchema.parse({ bars: 1, nodes: [input, ...nodes], cables }),
        }
        const graph = buildGraph(ctx, project, ctx.destination, await prepareGraph(ctx, project), 0, 0, true)
        if (monitor) graph.outputs.get(monitor).connect(ctx.destination)
        const src = ctx.createBufferSource()
        src.buffer = ctx.createBuffer(2, frames, sr)
        for (let c = 0; c < 2; c++) {
          const x = src.buffer.getChannelData(c)
          for (let i = 0; i < x.length; i++) x[i] = signal(i, c)
        }
        src.connect(graph.tracks[0])
        src.start()
        const rendered = await ctx.startRendering()
        graph.stop(ctx.currentTime)
        return Array.from({ length: channels }, (_, i) => rendered.getChannelData(i))
      }
      function check(label, actual, expected, tolerance = 0.0001) {
        if (
          actual.length !== expected.length ||
          actual.some((x, i) => !(Math.abs(x - expected[i]) < tolerance))
        )
          throw Error(label + ' got ' + actual + ' expected ' + expected)
        return actual.map((x) => Number(x.toFixed(5)))
      }
      const stats = {}
      // One test note in the same lead channel. Check actual rendered pitch
      // through the stack, additive oscillator and reverb, not just MIDI.
      const triad = async (root) => {
        const ctx = new OfflineAudioContext(2, frames, sr)
        const project = demoProject()
        project.tracks[2].notes = [{ pitch: 61, velocity: 0.85, step: 0, length: 8 }]
        project.patch = patchSchema.parse({ ...W.harmonyPatch(), harmony: { root, mode: 'Major' } })
        const graph = buildGraph(ctx, project, ctx.destination, await prepareGraph(ctx, project), 0, 0, true)
        const x = (await ctx.startRendering()).getChannelData(0)
        graph.stop(ctx.currentTime)
        if (!x.every(Number.isFinite)) throw Error('Non-finite scale lab output')
        return [60, 61, 64, 65, 67, 68].map((note) => {
          const w = (2 * Math.PI * 440 * 2 ** ((note - 69) / 12)) / sr
          let real = 0,
            imag = 0
          for (let i = 4800; i < 28800; i++) {
            const y = x[i] * (1 - Math.cos((2 * Math.PI * (i - 4800)) / 24000))
            real += y * Math.sin(i * w)
            imag += y * Math.cos(i * w)
          }
          return Math.hypot(real, imag) / 12000
        })
      }
      stats.harmony = [await triad(0), await triad(1)]
      for (const [i, magnitudes] of stats.harmony.entries()) {
        for (const j of [0, 2, 4])
          if (magnitudes[j + i] < 0.0001 || magnitudes[j + i] < 10 * magnitudes[j + 1 - i])
            throw Error('Expected three distinct scale degrees ' + magnitudes)
      }
      const pair = (_, c) => (c ? -0.2 : 0.8)
      const carrier = await render(
        [node('vocoderCarrier', { level: 1 }), out],
        [link('trackIn', 'vocoderCarrier'), link('vocoderCarrier', 'output')],
        pair,
      )
      stats.vocodercarrier = check(
        'carrier L only',
        carrier.map((c) => c[90]),
        [0.8, 0.8],
      )
      const output = (channel, stereo, limit, channels = 6) =>
        render([node('output', { channel, stereo, limit })], [link('trackIn', 'output')], pair, channels)
      stats.output = check(
        'pair',
        (await output(4, 1, 0.45)).map((c) => c[90]),
        [0, 0, 0, 0.45, -0.2, 0],
      )
      check(
        'mono',
        (await output(3, 0, 0)).map((c) => c[90]),
        [0, 0, 0.3, 0, 0, 0],
      )
      check(
        'bounce',
        (await output(4, 1, 0, 2)).map((c) => c[90]),
        [0.8, -0.2],
      )
      const echoes = async (bypass) => {
        const [a] = await render(
          [node('bus'), { ...node('feedback', { time: 0.01, feedback: 0.5, limit: 0.25 }), bypass }, out],
          [
            link('trackIn', 'bus'),
            link('bus', 'feedback'),
            link('feedback', 'output'),
            link('feedback', 'bus', 'Return'),
          ],
          (i) => (i === 128 ? 0.8 : 0),
        )
        // Chrome cuts cycles with one extra render quantum on the delayed edge.
        return [0, 1, 2, 3].map((k) => a[128 + k * (480 + 128)])
      }
      stats.feedback = check('feedback', await echoes(false), [0.8, 0.25, 0.125, 0.0625])
      check('feedback bypass', await echoes(true), [0.8, 0, 0, 0])
      const vinyl = async (deck, speed) => {
        const data = await render(
          [node('vinylControl', { reference: 1000, depth: 1, time: 0.005, deck })],
          [link('trackIn', 'vinylControl')],
          (i, c) => (i > 20000 ? 0 : (c ? Math.sin : Math.cos)((2 * Math.PI * speed * i) / sr) * 0.18),
          2,
          'vinylControl',
        )
        return [data[0][16000], data[0][35000]]
      }
      stats.vinylcontrol = check(
        'speed and stop',
        [...(await vinyl(2, 1250)), ...(await vinyl(2, -1000)), ...(await vinyl(1, 1450))],
        [1.25, 0.0001, -1, 0.0001, 1, 0.0001],
      )
      const cue = (key, step, value) => ({ target: 'bus', key, step, value })
      const route = [link('trackIn', 'bus'), link('bus', 'output')]
      const levels = async (control, bypass = false) => {
        const [a] = await render([{ ...node('bus'), bypass }, out, control], route, () => 0.5)
        return [1, 2, 3, 4].map((i) => a[6000 * i + 20])
      }
      stats.eventcanvas = check(
        'automation',
        await levels({
          ...node('eventCanvas'),
          cues: [cue('gain', 2, 0.2), cue('$enabled', 3, 0), cue('$enabled', 4, 1)],
        }),
        [0.5, 0.1, 0, 0.1],
      )
      stats.songbuilder = check(
        'scene',
        await levels({
          ...node('songBuilder', { arrange: 1 }),
          text: 'A B STOP',
          scenes: [0.5, 1].map((gain, i) => ({
            name: 'scene' + i,
            duration: 3,
            values: [cue('gain', 0, gain)],
          })),
        }),
        [0.25, 0.25, 0.5, 0.5],
      )
      stats.groupcontrol = check(
        'muted group',
        await levels({ ...node('groupControl', { enabled: 0 }), targets: ['bus'] }),
        [0, 0, 0, 0],
      )
      stats.selector = check(
        'open selected bus',
        await levels({ ...node('selector', { active: 0 }), targets: ['bus'] }, true),
        [0.5, 0.5, 0.5, 0.5],
      )
      const test = node('debugAudioSource', { pattern: 4, level: 0.25 })
      const scenes = [4, 2, 4].map((pattern, i) => ({
        name: String(i),
        duration: 2,
        values: [
          { target: test.id, key: 'pattern', step: 0, value: pattern },
          { target: test.id, key: 'level', step: 0, value: i === 2 ? 0.7 : 0.25 },
        ],
      }))
      const song = { ...node('songBuilder', { arrange: 1 }), text: 'A B C STOP', scenes }
      const [dc] = await render([test, out, song], [link(test.id, out.id)], () => 0)
      stats.discrete = check(
        'DC → impulse → DC with shared level',
        [dc[11000], dc[13000], dc[23999], dc[24000]],
        [0.25, 0, 0, 0.7],
      )
      const [idle] = await render(
        [
          { ...test, bypass: true },
          out,
          { ...song, targets: [test.id], params: { ...song.params, arrange: 0 } },
        ],
        [link(test.id, out.id)],
        () => 0,
      )
      check('unarmed scene should not wake a disabled source', [idle[10600]], [0])
      return stats
    }),
  )
} finally {
  await browser.close()
}

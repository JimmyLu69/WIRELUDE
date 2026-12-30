import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const bundle = await build({
  configFile: false,
  logLevel: 'silent',
  build: { write: false, lib: { entry: 'src/patchAudio.ts', formats: ['iife'], name: 'PatchAudio' } },
})
const script = [bundle].flat()[0].output.find((chunk) => chunk.type === 'chunk').code
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ offline: true })
  await page.addScriptTag({ content: script })
  const output = await page.evaluate(async () => {
    const render = async (tap) => {
      const ctx = new OfflineAudioContext(2, 1024, 48000)
      const nodes = [
        { id: 'source', kind: 'trackIn', params: { track: 0, gain: 1 } },
        { id: 'split', kind: 'splitter', params: { channel: 1 } },
        { id: 'master', kind: 'output', params: { gain: 1 } },
      ]
      const cables = [
        { from: 'source', to: 'split', port: 'audio' },
        { from: 'split', to: 'master', port: 'audio', tap },
      ]
      if (tap === 'meter') {
        nodes[1] = { id: 'split', kind: 'audioMeter', params: { smooth: 0.001 } }
        nodes[2].params.gain = 0
        delete cables[1].tap
        cables.push({ from: 'split', to: 'master', port: '@gain' })
      }
      const project = { patch: { nodes, cables }, tracks: [{}], bpm: 120 }
      const graph = window.PatchAudio.buildGraph(ctx, project, ctx.destination, new Map(), 0, 0, true)
      const merger = ctx.createChannelMerger(2)
      for (const [i, v] of [0.75, 0.25].entries()) {
        const src = ctx.createConstantSource()
        src.offset.value = v
        src.connect(merger, 0, i)
        src.start()
      }
      merger.connect(graph.tracks[0])
      const buffer = await ctx.startRendering()
      graph.stop(0)
      return buffer.getChannelData(0)[512]
    }
    return Promise.all(['Left', 'Right', 'Mid', 'Side', undefined, 'meter'].map(render))
  })
  assert.deepEqual(output.slice(0, 5), [0.75, 0.25, 0.5, 0.25, 0.25])
  assert.ok(Math.abs(output[5] - 0.75 * Math.sqrt(0.3125)) < 0.001, 'RMS control with dry audio ' + output[5])
  console.log('Stereo routing verified in ' + browser.version(), output)
} finally {
  await browser.close()
}

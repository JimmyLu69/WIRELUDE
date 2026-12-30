import { build } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const bundle = await build({
  configFile: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'clip-test',
      resolveId(id) {
        if (id.endsWith('clip-harness.ts')) return '\0clips'
      },
      load(id) {
        if (id === '\0clips')
          return [
            "export {makeNode,patchSchema} from '/src/patch.ts'",
            "export {prepareGraph,buildGraph} from '/src/patchAudio.ts'",
            "export {encodeWav} from '/src/audio.ts'",
            "export {bundleSamples,unpackSamples,storeSample} from '/src/samples.ts'",
          ].join('\n')
      },
    },
  ],
  build: { write: false, lib: { entry: 'tests/clip-harness.ts', formats: ['iife'], name: 'Clips' } },
})
const script = [bundle].flat()[0].output.find((c) => c.type === 'chunk').code
const b = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
async function tab() {
  const p = await b.newPage({ offline: true })
  await p.goto(pathToFileURL('tests/effects-host.html').href)
  await p.addScriptTag({ content: script })
  return p
}
try {
  const writer = await tab()
  const doc = await writer.evaluate(async () => {
    const { encodeWav, storeSample, bundleSamples, makeNode, patchSchema } = window.Clips
    const save = async (name, x, y) => {
      const a = new AudioBuffer({ length: 12000, numberOfChannels: 1, sampleRate: 48000 })
      a.getChannelData(0).fill(x, 0, 6000).fill(y, 6000)
      return storeSample(name, encodeWav(a))
    }
    const a = await save('a', 0.25, 0.5),
      b = await save('b', 0.125, 0.125),
      c = await save('c', 0.75, 0.75)
    const canvas = makeNode('sampleCanvas', 'canvas', 0, 0, { level: 1 })
    const pads = makeNode('samplerGrid', 'pads', 0, 0)
    pads.pads = { 0: a, 3: c }
    const clip = { sample: a, offset: 0, portion: 1, level: 1, step: 2, length: 4, lane: 0 }
    canvas.clips = [
      clip,
      { ...clip, step: 4, lane: 1, sample: b },
      { ...clip, step: 8, reverse: true },
      { ...clip, step: 12, length: 4, offset: 0.5, portion: 1, level: 0.5 },
    ]
    const project = {
      tracks: [],
      bpm: 120,
      patch: patchSchema.parse({
        nodes: [canvas, pads, makeNode('output', 'master', 0, 0)],
        cables: [{ from: 'canvas', to: 'master', port: 'audio' }],
        bars: 1,
      }),
    }
    return { project, samples: await bundleSamples(project, project) }
  })
  assert.equal(doc.samples.length, 3)
  await writer.close()
  const reader = await tab()
  const readings = await reader.evaluate(async ({ project, samples }) => {
    const { prepareGraph, buildGraph, unpackSamples, makeNode } = window.Clips
    unpackSamples(samples)
    const render = async (offset = 0) => {
      const ctx = new OfflineAudioContext(2, 96000, 48000)
      const bank = await prepareGraph(ctx, project)
      if (bank.byId.size !== 3) throw Error('Missing embedded samples')
      const graph = buildGraph(ctx, project, ctx.destination, bank, 0, offset, true)
      const out = await ctx.startRendering()
      graph.stop(0)
      return Array.from(
        { length: 16 },
        (_, i) => Math.round(out.getChannelData(0)[i * 6000 + 3000] * 1000) / 1000,
      )
    }
    const full = await render()
    const sought = await render(5)
    project.patch.nodes[0] = {
      ...makeNode('beats', 'canvas', 0, 0, { level: 1, mix: 0.25 }),
      clips: project.patch.nodes[0].clips,
    }
    const blended = await render()
    return { full, sought, blended }
  }, doc)
  assert.deepEqual(
    readings.full,
    [0, 0, 0.25, 0.25, 0.625, 0.625, 0.125, 0.125, 0.5, 0.5, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25],
  )
  assert.deepEqual(readings.sought.slice(0, 11), readings.full.slice(5))
  assert.ok(Math.abs(readings.blended[4] - 0.40625) < 0.001)
  assert.ok(Math.abs(readings.blended[7] - 0.03125) < 0.001)
  console.log(
    'Multi-file canvas, trim, reverse, seek, layers, crossfade and portable sample roundtrip passed in ' +
      b.version(),
  )
} finally {
  await b.close()
}

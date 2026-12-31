import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href)
  const bundle = await build({
    write: false,
    platform: 'browser',
    bundle: true,
    format: 'iife',
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 import {catalog,isolated} from './src/isolated.ts'
 import {renderPlayer} from './src/players.ts'
 import {initialSong,makeClip,makeLane} from './src/production.ts'
 import {demoProject} from './src/demo.ts'
 import {validateProject} from './src/core.ts'
 import {auditionPlan} from './src/ear.ts'
 import {renderSong,PatternCache} from './src/song-render.ts'
 import {barRender} from './src/bar-render.ts'
 import {jamBar} from './src/jam.ts'
 import {codecCheck} from './src/codec-check.ts'
 import {gameLayers,defaultMatrix} from './src/game-score.ts'
 import {exportScenes,sceneDefaults} from './src/scenes.ts'
 import {loopRange} from './src/cuts.ts'
 window.test={catalog,isolated,makeClip,makeLane,initialSong,renderPlayer,demoProject,validateProject,auditionPlan,barRender,renderSong,PatternCache,jamBar,codecCheck,gameLayers,defaultMatrix,exportScenes,sceneDefaults,loopRange}`,
    },
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const {
      catalog,
      isolated,
      makeClip,
      makeLane,
      initialSong,
      renderPlayer,
      demoProject,
      validateProject,
      auditionPlan,
      barRender,
      renderSong,
      PatternCache,
      jamBar,
      codecCheck,
      gameLayers,
      defaultMatrix,
      exportScenes,
      sceneDefaults,
      loopRange,
    } = window.test
    const mk = (bars) => {
      const p = demoProject()
      p.bpm = 120
      p.production = { master: [], timeline: initialSong(p, bars) }
      return validateProject(p)
    }
    const test = (pass, label) => {
      if (!pass) throw Error(label)
    }
    let zones = 0
    for (const id of Object.keys(catalog)) {
      const bank = await isolated(id),
        lane = makeLane(id === 'flutter' ? 'dizi' : id)
      lane.bank = bank
      lane.room = 0
      test(bank.zones.length === catalog[id].zones.length, id + ' zones')
      const notes = bank.zones.map((x, i) => ({ pitch: x.root, velocity: 0.7, length: 1, step: i * 2 }))
      const b = await renderPlayer(lane, notes, 0.125, notes.length * 12000, 48000)
      const data = b.getChannelData(0)
      test(
        data.every(Number.isFinite) &&
          notes.every((_, i) => data.subarray(i * 12000, (i + 1) * 12000).some((x) => Math.abs(x) > 0.001)),
        id + ' silence',
      )
      zones += notes.length
    }
    const p = mk(4),
      lane = makeLane('feltkeys')
    lane.from = 'pad'
    lane.room = 0
    lane.pedal = 1
    lane.clips = [
      {
        ...makeClip(0, 64),
        localNotes: true,
        notes: [16, 20, 24, 28, 30].map((step) => ({ pitch: 69, length: 2, velocity: 0.65, step })),
      },
    ]
    p.production.timeline.lanes = [lane]
    const q = validateProject(p),
      initial = await renderSong(q),
      next = jamBar(q, 1, 'pad', 2)
    const full = await renderSong(next),
      part = await barRender(next, initial, 2, 4, new PatternCache())
    let diff = 0,
      changed = 0
    for (let i = Math.round(4.65 * 48000); i < 5.3 * 48000; i++) {
      diff = Math.max(diff, Math.abs(full.getChannelData(0)[i] - part.getChannelData(0)[i]))
      changed = Math.max(changed, Math.abs(initial.getChannelData(0)[i] - part.getChannelData(0)[i]))
    }
    test(diff < 0.00001 && changed > 0.0001, 'pedal tail ' + diff + ' delta ' + changed)
    const demo = mk(2),
      trials = await auditionPlan(demo, '鼓密一点')
    test(
      trials.every((t) => t.report.sources === 4 && t.report.mask && t.comparedTo.sources === 4),
      'unmeasured stem',
    )
    const codecs = {}
    for (const codec of ['MP3', 'AAC']) {
      if (
        codec === 'AAC' &&
        (!window.AudioEncoder ||
          !(
            await AudioEncoder.isConfigSupported({
              codec: 'mp4a.40.2',
              sampleRate: 48000,
              bitrate: 128000,
              numberOfChannels: 2,
            })
          ).supported)
      )
        continue
      const m = await codecCheck(full, codec)
      codecs[codec] = m.after.integrated - m.before.integrated
      test(Number.isFinite(m.after.truePeak) && Math.abs(codecs[codec]) < 1.3, codec)
    }
    const pack = await gameLayers(demo)
    const loop = loopRange(
      pack,
      pack.layers.map(() => 1),
      1,
      1,
    )
    test(loop.last >= loop.first, 'loop points')
    const bundle = await exportScenes(pack, defaultMatrix, sceneDefaults(2), false, 0.15, [], [1, 2])
    const text = await bundle.text()
    test(
      text.includes('Layers/manifest.json') &&
        text.includes('Scenes/WireludeScenes.cs') &&
        text.includes('studio_status'),
      'game bundle',
    )
    return { zones, diff, codecs, mask: trials[0].report.mask.hz }
  })
  assert.equal(result.zones, 43)
  console.log('Portable tone regions, pedal tail error, codec LU deltas, masking Hz', result)
} finally {
  await browser.close()
}

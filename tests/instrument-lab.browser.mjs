import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { build } from 'esbuild'

// Generated single-tone PCM only. These are boundary probes, not external soundbanks.
function tone(hz) {
  const pcm = Buffer.alloc(24000)
  for (let i = 0; i < 12000; i++)
    pcm.writeInt16LE(Math.round(12000 * Math.sin((i * 2 * Math.PI * hz) / 24000)), i * 2)
  return pcm
}
function chunk(id, ...pieces) {
  const content = Buffer.concat(pieces),
    h = Buffer.alloc(8)
  h.write(id)
  h.writeUInt32LE(content.length, 4)
  return Buffer.concat([h, content])
}
function wav(hz) {
  const fmt = Buffer.alloc(16)
  for (const [at, value] of [
    [0, 1],
    [2, 1],
    [4, 24000],
    [8, 48000],
    [12, 2],
    [14, 16],
  ])
    fmt.writeUInt16LE(value, at)
  return chunk('RIFF', Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('data', tone(hz)))
}
function sf2() {
  const ph = Buffer.alloc(76),
    inst = Buffer.alloc(44),
    sh = Buffer.alloc(138)
  ph.write('Probe')
  ph.write('EOP', 38)
  ph.writeUInt16LE(1, 38 + 24)
  inst.write('Test')
  inst.write('EOI', 22)
  inst.writeUInt16LE(2, 22 + 20)
  const pair = (...rows) =>
    Buffer.concat(
      rows.map(([op, amount]) => {
        const b = Buffer.alloc(4)
        b.writeUInt16LE(op)
        b.writeUInt16LE(amount, 2)
        return b
      }),
    )
  for (let i = 0; i < 2; i++) {
    const at = i * 46,
      offset = 12046 * i
    sh.write('wave' + i, at)
    for (const [p, x] of [
      [20, offset],
      [24, offset + 12000],
      [28, offset + 2400],
      [32, offset + 9600],
      [36, 24000],
    ])
      sh.writeUInt32LE(x, at + p)
    sh[at + 40] = 60
    sh[at + 44] = 1
  }
  sh.write('EOS', 92)
  return chunk(
    'RIFF',
    Buffer.from('sfbk'),
    chunk('LIST', Buffer.from('INFO'), chunk('ifil', pair([2, 1]))),
    chunk(
      'LIST',
      Buffer.from('sdta'),
      chunk('smpl', tone(220), Buffer.alloc(92), tone(440), Buffer.alloc(92)),
    ),
    chunk(
      'LIST',
      Buffer.from('pdta'),
      chunk('phdr', ph),
      chunk('pbag', pair([0, 0], [1, 0])),
      chunk('pmod', Buffer.alloc(10)),
      chunk('pgen', pair([41, 0], [0, 0])),
      chunk('inst', inst),
      chunk('ibag', pair([0, 0], [3, 0], [6, 0])),
      chunk('imod', Buffer.alloc(10)),
      chunk(
        'igen',
        pair([44, 63 * 256 + 1], [54, 1], [53, 0], [44, 127 * 256 + 64], [54, 1], [53, 1], [0, 0]),
      ),
      chunk('shdr', sh),
    ),
  )
}
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client'
import {InstrumentLab} from './src/InstrumentLab.tsx'
import {makeNode,noteStream,patchSchema} from './src/patch.ts'
import {exportWav,encodeWav} from './src/audio.ts'
import {demoProject} from './src/demo.ts'
import {createVoice} from './src/voices.ts'
import * as acoustic from './src/voices-acoustic.ts'
import * as samples from './src/samples.ts'
import * as banks from './src/voices-bank-files.ts'
import {writeSF2} from './src/voices-sf2-export.ts'
import {MidiRouter} from './src/MidiHub.tsx'
import {setLanguage} from './src/i18n.ts'
setLanguage('en',false)
window.api={makeNode,noteStream,patchSchema,exportWav,encodeWav,demoProject,createVoice,acoustic,samples,banks,MidiRouter,writeSF2}
const host=document.createElement('div');document.body.append(host)
const root=createRoot(host)
const engine={audition(render,done){render().then(b=>{window.rendered=b;done()}).catch(done);return ()=>{}}}
const mount=node=>{window.node=node;root.render(<InstrumentLab node={node} span={128} engine={engine} set={change=>mount({...node,...change})} notify={m=>window.error=m}/>)}
mount(makeNode('instrumentBank','bank',0,0))`,
  },
  bundle: true,
  jsx: 'automatic',
  minify: true,
  write: false,
  outdir: 'test-memory',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || 'chrome',
  args: ['--mute-audio'],
})
try {
  const errors = []
  const mount = async () => {
    const page = await browser.newPage({ offline: true })
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url())
    })
    await page.goto(new URL('./effects-host.html', import.meta.url).href)
    await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text })
    page.setDefaultTimeout(5000)
    return page
  }
  const page = await mount()
  const violin = await readFile(new URL('../public/instruments/violin.ogg', import.meta.url), 'base64')
  await page.evaluate((data) => {
    const tag = document.createElement('script')
    tag.id = 'instrument-violin'
    tag.type = 'application/octet-stream'
    tag.textContent = data
    document.body.append(tag)
  }, violin)
  const files = page.locator('input[type=file]')
  await files.setInputFiles([
    { name: 'soft_C4.wav', mimeType: 'audio/wav', buffer: wav(220) },
    { name: 'hard_C4.wav', mimeType: 'audio/wav', buffer: wav(440) },
  ])
  await page.waitForFunction(() => window.node.bank || window.error)
  assert.equal(await page.evaluate(() => window.error), undefined)
  assert.deepEqual(await page.evaluate(() => window.node.bank.zones.map((r) => [r.root, r.velLo, r.velHi])), [
    [60, 1, 63],
    [60, 64, 127],
  ])
  const gain = page.getByLabel('Gain', { exact: true })
  await gain.fill('-3')
  await gain.blur()
  await page.getByText('Add', { exact: true }).click()
  await page.getByText('Preview', { exact: true }).click()
  await page.waitForFunction(() => window.rendered || window.error)
  assert.equal(await page.evaluate(() => !!window.rendered), true)
  await page.evaluate(() => (window.initial = window.node.bank))
  await files.setInputFiles({ name: 'proof.sf2', mimeType: 'application/octet-stream', buffer: sf2() })
  await page.waitForFunction(() => window.node.bank?.name.includes('Probe') || window.error)
  assert.equal(await page.evaluate(() => window.error), undefined)
  const proof = await page.evaluate(async () => {
    const {
      banks,
      samples,
      acoustic,
      createVoice,
      makeNode,
      patchSchema,
      noteStream,
      exportWav,
      demoProject,
      MidiRouter,
    } = window.api
    function check(condition, reason) {
      if (!condition) throw Error(reason)
    }
    function crossings(data, a, b) {
      let n = 0
      for (let j = Math.round(a * 48000) + 1; j < Math.round(b * 48000); j++)
        if (data[j - 1] <= 0 && data[j] > 0) n++
      return Math.round(n / (b - a))
    }
    function level(data, a = 0, b = 1) {
      let sum = 0
      for (let j = Math.round(a * 48000); j < Math.round(b * 48000); j++) sum += data[j] ** 2
      return Math.sqrt(sum / ((b - a) * 48000))
    }
    async function render(node, notes) {
      const ctx = new OfflineAudioContext(2, 48000, 48000),
        map = new Map()
      if (node.kind === 'acoustic') await acoustic.prepareAcoustic(ctx, node.params.instrument)
      for (const id of samples.sampleIds(node)) map.set(id, await samples.decodeSample(ctx, id))
      const u = createVoice(ctx, node, undefined, 120, 0, 0, 4, map)
      u.output.connect(ctx.destination)
      for (const n of notes) u.trigger(...n)
      const data = (await ctx.startRendering()).getChannelData(0)
      u.dispose?.()
      check(data.every(Number.isFinite), 'bad samples')
      return data
    }
    const bank = window.node.bank
    check(window.initial.zones[0].db === -3 && window.node.pedals[0].up === 16, 'UI controls')
    check(
      bank.zones.length === 2 && bank.zones[0].loopStart === 0.1 && bank.zones[1].velLo === 64,
      'sf2 zones',
    )
    const pair = [
      [0, 0.4, 60, 0.4],
      [0.5, 0.4, 60, 0.9],
    ]
    const data = await render(window.node, pair)
    const low = crossings(data, 0.05, 0.35),
      high = crossings(data, 0.55, 0.85)
    check(Math.abs(low - 220) < 5 && Math.abs(high - 440) < 5, 'SF2 velocity routing ' + low + ' / ' + high)
    const serialized = await window.api.writeSF2(bank)
    const reader = await banks.inspectBank([new File([serialized], 'Back.sf2')])
    const reload = await banks.installBank(await reader.load(0))
    const second = await render({ ...window.node, bank: reload }, pair)
    check(
      reload.zones[1].velLo === 64 &&
        reload.zones[0].loopEnd === 0.4 &&
        Math.abs(crossings(second, 0.05, 0.35) - 220) < 5 &&
        Math.abs(crossings(second, 0.55, 0.85) - 440) < 5,
      'SF2 hydra export',
    )
    // Verify a linked pair stays stereo, with deliberate duplicate layers.
    const planar = new AudioBuffer({ sampleRate: 48000, length: 24000, numberOfChannels: 2 })
    for (const channel of [0, 1]) {
      const data = planar.getChannelData(channel)
      for (let j = 0; j < data.length; j++)
        data[j] = 0.24 * Math.sin((2 * Math.PI * (channel ? 660 : 330) * j) / 48000)
    }
    const stereoId = await samples.storeSample('stereo.wav', window.api.encodeWav(planar))
    const layered = { ...bank.zones[0], sample: stereoId }
    const stereoFile = await window.api.writeSF2({
      name: 'Stereo',
      zones: [layered, { ...layered, cents: -9 }],
    })
    const stereoReader = await banks.inspectBank([new File([stereoFile], 'Stereo.sf2')])
    const stereoBank = await banks.installBank(await stereoReader.load(0))
    const stereo = await samples.decodeSample(
      new OfflineAudioContext(2, 1, 48000),
      stereoBank.zones[0].sample,
    )
    check(
      stereoBank.zones.length === 2 &&
        stereoBank.zones[1].cents === -9 &&
        stereo.numberOfChannels === 2 &&
        Math.abs(crossings(stereo.getChannelData(0), 0.1, 0.3) - 330) <= 5 &&
        Math.abs(crossings(stereo.getChannelData(1), 0.1, 0.3) - 660) <= 5,
      'stereo channel identity and layered detune',
    )
    const file = await banks.exportBank(bank)
    const archive = await banks.inspectBank([new File([file], 'Proof.zip')])
    const restored = await banks.installBank(await archive.load(0))
    const again = await render({ ...window.node, bank: restored }, pair)
    check(
      Math.abs(crossings(again, 0.55, 0.85) - 440) < 5 && restored.zones[0].loopStart === 0.1,
      'ZIP routing',
    )
    const clip = (await samples.listSamples()).find((x) => x.name === 'soft_C4.wav').blob
    const sample = new File([clip], 'Test.wav')
    async function parse(text) {
      const info = await banks.inspectBank([new File([text], 'fixture.sfz'), sample])
      return banks.installBank(await info.load(0))
    }
    const sfz = await parse(
      '<global> lovel=1 hivel=127 <group> sample=Test.wav lokey=C4 hikey=C5 pitch_keycenter=C4 <region> seq_length=2 seq_position=1 <region> seq_length=2 seq_position=2 transpose=12 <region> trigger=release',
    )
    const rr = await render({ ...window.node, bank: sfz }, [
      [0, 0.15, 60, 0.7],
      [0.65, 0.15, 60, 0.7],
    ])
    check(
      Math.abs(crossings(rr, 0.025, 0.125) - 220) < 12 &&
        Math.abs(crossings(rr, 0.675, 0.775) - 440) < 12 &&
        level(rr, 0.38, 0.5) > 0.002,
      'SFZ alternates + release',
    )
    const rejects = async (run) => {
      try {
        await run()
      } catch {
        return
      }
      throw Error('Unsafe input accepted')
    }
    await rejects(() => parse('<region> sample=../Test.wav'))
    await rejects(() => parse('#include "bad"\n<region> sample=Test.wav'))
    await rejects(() => parse('<region> sample=Test.wav hikey=35 lokey=70'))
    await rejects(() => parse('<region> sample=Test.wav offset=99999'))
    await rejects(() => window.api.writeSF2(sfz))
    const compressed = new Uint8Array(await serialized.arrayBuffer())
    const mark = compressed.findIndex(
      (_, i) =>
        compressed[i] === 115 &&
        compressed[i + 1] === 109 &&
        compressed[i + 2] === 112 &&
        compressed[i + 3] === 108,
    )
    compressed.set(new TextEncoder().encode('OggS'), mark + 8)
    await rejects(() => banks.inspectBank([new File([compressed], 'compressed.sf2')]))
    await rejects(() => banks.inspectBank([new File(['RIFF'], 'bad.sf2')]))
    await rejects(() => banks.inspectBank([{ name: 'large.sf2', size: 97 * 1024 * 1024 }]))
    for (const index of [8, 76]) {
      const bad = new Uint8Array(await file.arrayBuffer())
      bad[index] ^= 8
      await rejects(() => banks.inspectBank([new File([bad], 'bad.zip')]))
    }
    const note = { step: 0, length: 1, pitch: 60, velocity: 0.9 }
    const keys = { ...makeNode('liveKeys', 'keys', 0, 0), pattern: [note] }
    const patch = patchSchema.parse({
      bars: 1,
      nodes: [keys, { ...window.node, pedals: [{ down: 0, up: 7 }] }, makeNode('output', 'out', 200, 100)],
      cables: [
        { from: 'keys', to: 'bank', port: 'events' },
        { from: 'bank', to: 'out', port: 'audio' },
      ],
    })
    const project = { ...demoProject(), bpm: 120, patch }
    check(noteStream(project).get('bank')[0].length === 7, 'pedal timeline')
    keys.pattern.push({ ...note, step: 3 })
    const retrigger = { ...project, patch: { ...patch, nodes: [keys, ...patch.nodes.slice(1)] } }
    check(noteStream(retrigger).get('bank')[0].length === 3, 'same-key retrigger stops the previous sustain')
    check(
      !patchSchema.safeParse({
        ...patch,
        nodes: [
          keys,
          {
            ...window.node,
            pedals: [
              { down: 1, up: 8 },
              { down: 4, up: 12 },
            ],
          },
          patch.nodes[2],
        ],
      }).success,
      'ambiguous pedal windows rejected',
    )
    const ctx = new OfflineAudioContext(2, 48000, 48000),
      buffers = new Map()
    for (const id of samples.sampleIds(window.node)) buffers.set(id, await samples.decodeSample(ctx, id))
    const voice = createVoice(ctx, window.node, undefined, 120, 0, 0, 4, buffers)
    voice.output.connect(ctx.destination)
    const router = new MidiRouter()
    let release = 0
    router.update({
      project,
      sessionRef: { current: { project } },
      playing: true,
      preview: false,
      engine: {
        getStep: () => 0,
        trigger: (_, n) => {
          const lift = voice.perform(n)
          return () => {
            lift()
            release++
          }
        },
      },
    })
    router.take = { id: 'keys', notes: [], saving: false }
    const send = (...d) => router.receive(new Uint8Array(d.slice(0, 3)), 'midi', d[3])
    send(0x90, 60, 100, 0)
    send(0xb0, 64, 127, 50)
    const first = ctx.suspend(0.2),
      last = ctx.suspend(0.625),
      rendering = ctx.startRendering()
    await first
    send(0x80, 60, 0, 200)
    send(0xb1, 64, 0, 400)
    check(release === 0, 'CC64 must be per channel')
    await ctx.resume()
    await last
    send(0xb0, 64, 0, 625)
    check(release === 1 && router.take.notes[0].length === 5, 'CC64 recording')
    await ctx.resume()
    const live = (await rendering).getChannelData(0)
    const held = level(live, 0.51, 0.6),
      lifted = level(live, 0.7, 0.95)
    check(held > 0.001 && lifted < 0.00001, 'live acoustic sustain and damping')
    voice.dispose()
    router.close()
    const bundle = await samples.bundleSamples(project)
    check(bundle.length === 2, 'bank assets missing from portable project')
    window.portable = { project, bundle }
    await Promise.all([acoustic.preloadAcoustic(2), acoustic.preloadAcoustic(2)])
    check(acoustic.acousticReady(2), 'preload')
    const violin = (options = {}) =>
      makeNode('acoustic', 'ac', 0, 0, { instrument: 2, release: 0.05, ...options })
    const sustained = [[0, 0.7, 69, 0.95]]
    const normal = await render(violin(), sustained)
    const short = await render(violin({ bow: 2 }), sustained)
    const trem = await render(violin({ bow: 3 }), sustained)
    const detache = await render(violin({ bow: 1 }), sustained)
    check(level(normal, 0.3, 0.6) > 0.0001 && level(short, 0.3, 0.6) < 0.00001, 'spiccato')
    const diff = (a, b, from = 0, to = 1) =>
      level(
        a.map((x, i) => x - b[i]),
        from,
        to,
      )
    check(diff(trem, normal) > 0.0001 && diff(detache, normal) > 0.0001, 'bow control')
    const off = await render(violin({ releaseSound: 1 }), sustained)
    check(diff(off, normal, 0, 0.67) === 0 && diff(off, normal, 0.7, 0.8) > 0.00001, 'release timing')
    const duet = [
      [0, 0.55, 64, 0.8],
      [0.31, 0.5, 69, 0.8],
    ]
    const legato = await render(violin({ legato: 1 }), duet)
    const glide = await render(violin({ legato: 1, glide: 0.25 }), duet)
    check(
      diff(legato, await render(violin(), duet)) > 0.0001 && diff(glide, legato) > 0.0001,
      'legato and glide',
    )
    return {
      low,
      high,
      held,
      lifted,
      violin: level(normal, 0.3, 0.6),
      spiccato: level(short, 0.3, 0.6),
      glideDelta: diff(glide, legato),
      releaseDelta: diff(off, normal),
    }
  })
  const portable = await page.evaluate(() => window.portable)
  const fresh = await mount()
  const peak = await fresh.evaluate(async ({ project, bundle }) => {
    const { samples, exportWav, patchSchema } = window.api
    samples.unpackSamples(bundle)
    project.patch = patchSchema.parse(project.patch)
    const ctx = new OfflineAudioContext(2, 1, 48000)
    const audio = await ctx.decodeAudioData(await (await exportWav(project)).arrayBuffer())
    return audio
      .getChannelData(0)
      .slice(30000, 35000)
      .reduce((v, x) => Math.max(v, Math.abs(x)), 0)
  }, portable)
  assert(peak > 0.001, 'missing sustained offline signal ' + peak)
  assert.deepEqual(errors, [])
  console.log({ proof, peak })
} finally {
  await browser.close()
}

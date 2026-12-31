import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHandler } from '../server/api.ts'
import { makeLane, makeClip } from '../src/production.ts'

const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: [
    '--mute-audio',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
try {
  await test('Production audio · every processor and voice, time edits, freeze, packaging, recording and playback', async () => {
    const page = await browser.newPage({ offline: true, locale: 'en-US' })
    const fail = []
    page.on('pageerror', (e) => fail.push(String(e)))
    const source = await build({
      platform: 'browser',
      format: 'iife',
      write: false,
      bundle: true,
      stdin: {
        resolveDir: process.cwd(),
        contents: `
 import {processTake} from './src/extensions.ts'
 import {flac24} from './src/flac.ts'
 import * as fx from './src/production-fx.ts'
 import * as studio from './src/production.ts'
 import * as players from './src/players.ts'
 import * as audio from './src/audio.ts'
 import * as samples from './src/samples.ts'
 import * as song from './src/song-render.ts'
 import * as lab from './src/mix-lab.ts'
 import {inspectSources} from './src/mix-feedback.ts'
 import {demoProject} from './src/demo.ts'
 window.rig={processTake,flac24,inspectSources,...fx,...studio,...players,...audio,...samples,...song,...lab,demoProject}
`,
      },
    })
    await page.goto(pathToFileURL('dist/Wirelude.html').href + '#render')
    await page.addScriptTag({ content: source.outputFiles[0].text })
    const report = await page.evaluate(async () => {
      const {
        makeLane,
        makeClip,
        splitClip,
        stereo,
        inspectSignal,
        processEffect,
        processorNames,
        voices,
        renderPlayer,
        renderSong,
        placeClip,
        storeSample,
        encodeWav,
        bundleSamples,
        Engine,
        demoProject,
        referenceProfile,
        diagnoseProject,
      } = window.rig
      const check = (v, message) => {
        if (!v) throw Error(message)
      }
      const delta = (a, b) => {
        const x = a.getChannelData(0),
          y = b.getChannelData(0)
        let v = 0
        for (let i = 0; i < x.length; i++) v += Math.abs(x[i] - y[i])
        return v / x.length
      }
      const rate = 48000,
        frames = 24000
      const input = stereo(frames)
      for (let i = 0; i < frames / 2; i++)
        for (let j = 0; j < 2; j++)
          input.getChannelData(j)[i] =
            Math.sin((2 * Math.PI * 226 * i) / rate) * (j ? 0.54 : 0.7) + (i === 5100 ? 0.6 : 0)
      // (module (func (export "process") (param f32) (result f32) local.get 0 f32.neg))
      const wasm = Uint8Array.from([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 125, 1, 125, 3, 2, 1, 0, 7, 11, 1, 7, 112, 114, 111, 99,
        101, 115, 115, 0, 0, 10, 7, 1, 5, 0, 32, 0, 140, 11,
      ])
      const wet = await window.rig.processTake(input, wasm.buffer)
      check(
        wet.getChannelData(0).every((n, i) => n === -input.getChannelData(0)[i]),
        'WASM output',
      )
      let trapped = false
      try {
        await window.rig.processTake(input, new ArrayBuffer(2))
      } catch {
        trapped = true
      }
      check(trapped, 'invalid module should be rejected')
      const lossless = new OfflineAudioContext(2, 1, 96000)
      const dry96 = stereo(13001, 96000)
      dry96.copyToChannel(input.getChannelData(0).subarray(0, 13001), 1)
      const roundtrip = await lossless.decodeAudioData(await window.rig.flac24(dry96).file.arrayBuffer())
      check(
        roundtrip.length === dry96.length &&
          roundtrip.sampleRate === 96000 &&
          roundtrip.getChannelData(1).every((v, i) => Math.abs(v - dry96.getChannelData(1)[i]) < 0.00000015),
        'FLAC lossless',
      )
      const timed = demoProject(),
        aLane = makeLane('guitar')
      aLane.clips = [{ ...makeClip(16, 12), notes: [{ pitch: 54, velocity: 0.7, length: 2, step: 0 }] }]
      timed.bpm = 120
      timed.production = {
        master: [],
        timeline: { lanes: [aLane], bars: 2, changes: [{ bar: 1, bpm: 60, beats: 3, unit: 4 }] },
      }
      const bounced = await renderSong(timed, { rate: 96000 })
      check(
        bounced.sampleRate === 96000 &&
          bounced.duration === 5 &&
          bounced.getChannelData(0).findIndex((v) => Math.abs(v) > 1e-4) >= 192000 &&
          inspectSignal('tempo', bounced).peak > 0.01,
        '96 kHz meter change',
      )
      const profile = referenceProfile(input)
      check(profile.bands.every(Number.isFinite) && Number.isFinite(profile.lufs), 'reference')
      const effects = {}
      for (const kind of processorNames) {
        const b = stereo(frames)
        for (let j = 0; j < 2; j++) b.copyToChannel(input.getChannelData(j), j)
        const f = {
          kind,
          frequency: 220,
          threshold: kind === 'denoise' ? -32 : undefined,
          amount: 0.9,
          gain: kind === 'compressor' ? -14 : 6,
          delay: 4,
          at: 0.075,
        }
        processEffect(b, { ...f, bypass: true }, input)
        check(delta(input, b) === 0, 'bypass ' + kind)
        processEffect(b, f, input)
        effects[kind] = delta(input, b)
        check(effects[kind] > 1e-5 && inspectSignal(kind, b).invalid === 0, 'No audible difference ' + kind)
        if (kind === 'freeze')
          check(
            b
              .getChannelData(0)
              .slice(-5000)
              .some((x) => Math.abs(x) > 0.02),
            'lost held signal',
          )
      }
      const solo = async (source, options = {}, pitch = 60, velocity = 0.64) =>
        renderPlayer(
          { ...makeLane(source), room: 0, ...options },
          [{ step: 0, length: 0.83, pitch, velocity }],
          0.15,
          frames,
          rate,
        )
      for (const [source, field, key] of [
        ['feltkeys', 'pedal', 60],
        ['archtop', 'position', 60],
        ['pickedbass', 'noise', 38],
        ['rustykit', 'overhead', 38],
      ]) {
        const a = await solo(source, { [field]: 0 }, key),
          b = await solo(source, { [field]: 1 }, key),
          c = await solo(source, { [field]: 0 }, key, 0.21)
        check(delta(a, b) > 1e-5 && delta(a, c) > 1e-5, 'No change in ' + source + ' ' + field)
      }
      const impulse = stereo(frames)
      impulse.getChannelData(0)[2000] = 0.5
      processEffect(impulse, { kind: 'linearEq', amount: 1, frequency: 1100, gain: 9 })
      const response = impulse.getChannelData(0)
      for (let i = 1; i < 512; i++)
        check(Math.abs(response[2000 + i] - response[2000 - i]) < 1e-6, 'asymmetric eq')
      check(response[2000] > 0.5, 'delayed EQ')
      const click = stereo(frames)
      click.getChannelData(0)[500] = 1
      processEffect(click, { kind: 'deClick', amount: 1 })
      check(click.getChannelData(0)[500] === 0, 'Click not removed')
      const guarded = stereo(frames)
      guarded.copyToChannel(input.getChannelData(0), 0)
      processEffect(guarded, { kind: 'truePeak', amount: 1, ceiling: -9, target: -10 })
      check(inspectSignal('guard', guarded).peak <= 10 ** (-9 / 20) + 1e-5, 'true peak ceiling')
      const notes = [
        { pitch: 60, step: 0, length: 1.2, velocity: 0.62 },
        { pitch: 62, step: 1.5, length: 0.9, velocity: 0.77 },
      ]
      const sounds = {}
      for (const source of voices) {
        const lane = makeLane(source),
          seq = source === 'drumRoom' ? notes.map((x, i) => ({ ...x, pitch: i ? 42 : 46 })) : notes
        const render = () => renderPlayer(lane, seq, 0.125, frames, rate)
        const a = await render()
        sounds[source] = inspectSignal(source, a).peak
        check(sounds[source] > 0.0001 && inspectSignal(source, a).invalid === 0, 'silent ' + source)
        for (const style of {
          guitar: ['hammer', 'pull', 'slide', 'mute', 'pick'],
          electricBass: ['slap', 'pick'],
          violin: ['pizzicato', 'bow'],
          winds: ['breath'],
        }[source] ?? []) {
          lane.style = style
          const b = await render()
          check(delta(a, b) > 1e-7, 'inert ' + source + ' ' + style)
        }
        if (source === 'piano' || source === 'drumRoom') {
          Object.assign(lane, source === 'piano' ? { pedal: 1 } : { bleed: 0.8, overhead: 1, openness: 0 })
          check(delta(a, await render()) > 1e-6, 'inert mics or pedal')
        }
      }
      const clip = makeClip(0, 4)
      for (const reverse of [false, true]) {
        clip.reverse = reverse
        const whole = stereo(frames),
          cut = stereo(frames)
        placeClip(whole, input, clip, 0.125)
        splitClip(clip, 1.5).forEach((c) => placeClip(cut, input, c, 0.125))
        check(delta(whole, cut) === 0, 'split changed PCM')
      }
      const stretched = stereo(frames)
      placeClip(stretched, input, { ...clip, reverse: false, stretch: 2, fadeIn: 1, fadeOut: 1 }, 0.125)
      check(
        stretched.getChannelData(0).at(-1) === 0 && stretched.getChannelData(0)[20143] !== 0,
        'stretch/fade',
      )
      const p = demoProject()
      p.bpm = 120
      const a = makeLane('guitar'),
        b = makeLane('pipe'),
        aux = makeLane('group'),
        bus = makeLane('group')
      a.clips.push({ ...makeClip(0, 16), notes })
      b.clips.push({ ...makeClip(0, 16), notes })
      a.volume = 0.6
      a.pan = -0.15
      a.parent = bus.id
      a.send = aux.id
      aux.parent = bus.id
      a.automation = [
        { step: 0, value: 0.6 },
        { step: 5, value: 1 },
      ]
      b.chain = [{ kind: 'sidechain', key: a.id, frequency: 261, amount: 0.6 }]
      aux.chain = [{ kind: 'reverb', amount: 0.6 }]
      p.production = {
        master: [{ kind: 'saturation', amount: 0.1 }],
        timeline: { bars: 1, lanes: [bus, aux, b, a] },
      }
      const plain = await renderSong(p)
      a.panAutomation = [
        { step: 0, value: -1 },
        { step: 4, value: 1 },
      ]
      a.sendAutomation = [
        { step: 0, value: 0 },
        { step: 2, value: 0.7 },
      ]
      const before = await renderSong(p)
      check(delta(plain, before) > 1e-5, 'automation')
      const raw = await renderSong(p, { lane: a.id, rawLane: true })
      a.frozen = await storeSample('Freeze', encodeWav(raw, 0, true))
      const after = await renderSong(p)
      check(delta(before, after) < 1e-6, 'freeze altered sound ' + delta(before, after))
      check((await bundleSamples(p)).length === 1, 'missing frozen sample')
      const scan = await diagnoseProject(p)
      check(
        scan.rows.some((r) => r.id.includes('sidechain')) && scan.rows.every((r) => !r.invalid),
        'module scan',
      )
      delete a.frozen
      const engine = new Engine()
      await engine.play(p, 4)
      const recording = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Missing monitor recording')), 5000)
        engine.captureMonitor('arm', (audio, step) => {
          clearTimeout(timer)
          resolve({ duration: audio.duration, step, peak: inspectSignal('tap', audio).peak })
        })
        setTimeout(() => engine.captureMonitor('save'), 500)
      })
      engine.stop()
      check(
        recording.duration > 0 && recording.peak > 0 && recording.step > 4,
        'recording ' + JSON.stringify(recording),
      )
      p.production = {
        master: [],
        timeline: {
          bars: 1,
          lanes: Array.from({ length: 36 }, (_, i) => ({
            ...makeLane('guitar'),
            volume: 0.01,
            clips: [{ ...makeClip(0, 4), notes }],
          })),
        },
      }
      const many = await renderSong(p)
      check(inspectSignal('many', many).peak > 0, '36 lanes')
      p.production.timeline = {
        bars: 64,
        lanes: [{ ...makeLane('pipe'), clips: [{ ...makeClip(1008, 16), notes }] }],
      }
      const long = await renderSong(p)
      check(
        long.duration === 128 &&
          long
            .getChannelData(0)
            .subarray(126 * rate)
            .some((v) => Math.abs(v) > 0.0001),
        'long arrangement',
      )
      const longP = structuredClone(p)
      longP.production.timeline.bars = 152
      longP.production.timeline.lanes[0].clips[0].at = 2416
      const extended = await renderSong(longP)
      check(
        extended.duration === 304 &&
          extended
            .getChannelData(0)
            .subarray(302 * rate)
            .some((x) => Math.abs(x) > 0.001),
        'timeline >5min',
      )
      const tracks = Array.from({ length: 11 }, (_, i) => ({
        ...makeLane('guitar'),
        volume: 0.06,
        clips: [{ ...makeClip(0, 8), notes }],
      }))
      p.production.timeline = { bars: 1, lanes: tracks }
      const scanAll = await window.rig.inspectSources(p)
      check(
        scanAll.sources.length === 11 && !scanAll.truncated && scanAll.sources.includes(tracks[10].id),
        'scan all',
      )
      tracks[0].locked = true
      const lab = await window.rig.mixLab(p)
      check(
        lab.variants.length === 3 &&
          lab.variants.every(
            (v) => JSON.stringify(v.edits.at(-1).value.timeline.lanes[0]) === JSON.stringify(tracks[0]),
          ),
        'locked stem modified',
      )
      await engine.play(p)
      const first = engine.getRenderStatus()
      for (let i = 1; i <= 12; i++) {
        tracks[2].pan = i / 20
        tracks[2].volume = i / 30
        engine.update(structuredClone(p))
        await new Promise((r) => setTimeout(r, 10))
      }
      const second = engine.getRenderStatus()
      check(
        first.renders === 11 && second.renders === 11 && second.changes >= 13,
        'reprinted faders ' + JSON.stringify(second),
      )
      tracks[2].clips[0].gain = 0.9
      engine.update(structuredClone(p))
      for (let i = 0; i < 100 && engine.getRenderStatus().renders === 11; i++)
        await new Promise((r) => setTimeout(r, 40))
      check(engine.getRenderStatus().renders === 12, 'single dirty stem')
      engine.stop()
      return { effects, sounds, recording, seconds: extended.duration, scan: scanAll.sources.length, second }
    })
    console.log(report)
    assert.deepEqual(fail, [])
    await page.close()
  })
  await test('MCP branches, merge previews, long transport, paired remote and browser session', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'wirelude-production-'))
    const server = createServer(
      createHandler(dir, async (req, res) => {
        const path =
          req.url === '/'
            ? 'index.html'
            : req.url === '/review-template.html'
              ? 'Wirelude.html'
              : req.url.slice(1)
        if (!/^[a-zA-Z0-9./_-]+$/.test(path) || path.includes('..')) {
          res.writeHead(404)
          res.end()
          return
        }
        try {
          const data = await readFile(join('dist', path))
          res.setHeader(
            'Content-Type',
            path.endsWith('.js')
              ? 'text/javascript'
              : path.endsWith('css')
                ? 'text/css'
                : path.endsWith('.html')
                  ? 'text/html'
                  : 'application/octet-stream',
          )
          res.end(data)
        } catch {
          res.writeHead(404)
          res.end()
        }
      }),
    ).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = String(server.address().port)
    process.env.WIRELUDE_PORT = port
    const root = 'http://127.0.0.1:' + port
    const { startRemote } = await import('../server/remote.ts')
    const remote = startRemote('127.0.0.1', 0)
    await once(remote.server, 'listening')
    const address = 'http://127.0.0.1:' + remote.server.address().port
    const studio = await browser.newPage({ locale: 'en-US' }),
      phone = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const clients = []
    t.after(async () => {
      await Promise.all([studio.close(), phone.close(), ...clients.map((c) => c.close())])
      server.closeAllConnections()
      remote.server.closeAllConnections()
      server.close()
      remote.server.close()
      await rm(dir, { recursive: true, force: true })
    })
    const client = async (name) => {
      const c = new Client({ name, version: '1' })
      clients.push(c)
      await c.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ['--import', 'tsx', 'server/mcp.ts'],
          env: { WIRELUDE_PORT: port, WIRELUDE_DATA_DIR: dir },
        }),
      )
      return async (method, args = {}) => {
        const out = await c.callTool({ name: 'wirelude_' + method, arguments: args }, undefined, {
          timeout: 140000,
        })
        if (out.isError) throw Error(out.content[0].text)
        return JSON.parse(out.content[0].text)
      }
    }
    const [A, B] = await Promise.all([client('agent-A'), client('agent-B')])
    const session = async () => (await fetch(root + '/api/session')).json()
    const s = await session()
    let revision = s.revision
    const lane = makeLane('pipe')
    lane.from = 'lead'
    lane.clips = [makeClip(0, 16)]
    const edit = { op: 'production', value: { timeline: { bars: 1, lanes: [lane] }, master: [] } }
    const result = await A('apply', { revision, edits: [edit], label: 'Test timeline' })
    revision = result.revision
    const startBranch = (rpc, author, field, value) =>
      rpc('branch', {
        revision,
        label: field,
        author,
        edits: [
          { ...edit, value: { ...edit.value, timeline: { bars: 1, lanes: [{ ...lane, [field]: value }] } } },
        ],
      })
    const [a, b] = await Promise.all([startBranch(A, 'A', 'pan', -0.3), startBranch(B, 'B', 'volume', 0.61)])
    assert.equal(a.parent, b.parent)
    assert.equal((await session()).revision, revision)
    const reviewA = await A('versions', { id: a.id, merge: true })
    assert.equal(reviewA.conflicts.length, 0)
    revision = (await A('apply', { revision, label: 'Merge A', edits: reviewA.edits })).revision
    const reviewB = await B('versions', { id: b.id, merge: true })
    assert.equal(reviewB.conflicts.length, 0)
    revision = (await B('propose', { revision, label: 'Audition B', edits: reviewB.edits })).revision
    const pending = await session()
    assert.equal(pending.draft.project.production.timeline.lanes[0].pan, -0.3)
    assert.equal(pending.draft.project.production.timeline.lanes[0].volume, 0.61)
    const ctrl = async (data, token = remote.token) =>
      fetch(address + '/control', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    assert.equal((await ctrl({ command: 'status' }, 'unpaired')).status, 403)
    assert.equal((await ctrl({ command: 'apply', edits: [edit] })).status, 400)
    const change = { command: 'fader', track: lane.id, level: 0.26 }
    assert.equal((await ctrl({ ...change, revision })).status, 400)
    revision = (await B('accept', { revision })).revision
    const errors = []
    studio.on('pageerror', (e) => errors.push(String(e)))
    phone.on('pageerror', (e) => errors.push(String(e)))
    studio.setDefaultTimeout(10000)
    phone.setDefaultTimeout(10000)
    await studio.goto(root + '/#production')
    await studio.locator('.wl-event').first().waitFor()
    await phone.goto(address + '/#' + remote.token)
    await phone.locator('#tracks input').waitFor()
    assert.equal(await phone.locator('#tracks input').inputValue(), '61')
    await phone.locator('#tracks input').fill('26')
    await studio.waitForFunction(async () => (await (await fetch('/api/session')).json()).revision > 0)
    for (let i = 0; i < 30 && (await session()).revision === revision; i++) await studio.waitForTimeout(100)
    assert.equal((await session()).project.production.timeline.lanes[0].volume, 0.26)
    assert.equal((await ctrl({ ...change, revision })).status, 400)
    revision = (await session()).revision
    await studio.locator('.wl-production [title="Play"]').click()
    await phone.locator('#main input').fill('31')
    await studio.waitForFunction(async () => {
      const m = await (await fetch('/api/monitor')).json()
      return m?.playing && m?.level === 0.31
    })
    await phone.locator('[data-c=stop]').click()
    await studio.waitForFunction(async () => !(await (await fetch('/api/monitor')).json()).playing)
    const monitor = await A('monitor')
    assert.equal(monitor.last.level, 0.31)
    await studio.getByRole('button', { name: 'Versions', exact: true }).first().click()
    await studio.locator('.wl-versions').waitFor()
    assert.ok((await studio.locator('.wl-versions').innerText()).includes('Merge A'))
    await studio.setViewportSize({ width: 390, height: 844 })
    assert.ok(await studio.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const review = await A('music', { revision, goal: 'clear', budget: 3 })
    assert.equal(review.roles.length, 8)
    assert.equal(review.score.sections.length, 1)
    assert.ok(review.audio.spectralPeaks > 0 && review.trials.length > 0)
    assert.ok(review.trials.every((t) => !t.accepted || t.safe))
    assert.equal((await session()).revision, revision)
    for (const aspect of ['harmony', 'melody', 'groove', 'arrangement', 'timbre', 'emotion']) {
      const response = await A('analyze_' + aspect, { revision })
      assert.equal(response.revision, revision)
      assert.ok(response[aspect], aspect)
    }
    const critique = await A('critique', { revision })
    assert.ok(Array.isArray(critique.critique) && critique.roles.length === 8)
    const next = await B('improve', { revision, budget: 2, only: [lane.id] })
    assert.ok(next.trials.length > 0 && next.trials.length <= 2)
    assert.ok(next.trials.every((t) => !t.accepted || (t.safe && t.musicalDelta > 0)))
    assert.equal((await session()).revision, revision)
    await assert.rejects(A('compare', { revision }), /No draft/)
    const beforeDraft = await session()
    const proposal = await A('propose', {
      revision,
      label: 'Compare',
      edits: [
        {
          op: 'production',
          value: { ...beforeDraft.project.production, master: [{ kind: 'trim', amount: 1, gain: -3 }] },
        },
      ],
    })
    await assert.rejects(B('analyze_melody', { revision }), /revision/)
    revision = proposal.revision
    const comparison = await B('compare', { revision })
    assert.ok(Math.abs(comparison.comparison.gainsDb[0] + 3) < 0.2)
    assert.ok(Math.abs(comparison.comparison.musicalDelta) < 0.04)
    assert.equal((await session()).revision, revision)
    revision = (await A('reject', { revision })).revision
    assert.deepEqual((await session()).project, beforeDraft.project)
    console.log('9 music tools · same-revision compare, stale guard and proposal rollback')
    const variants = await B('mix', { revision })
    assert.equal(variants.variants.length, 3)
    assert.ok(variants.variants.every((v) => v.verified))
    const scan = await A('diagnose', { revision, profile: true })
    assert.ok(scan.rows.some((r) => r.id === lane.id))
    const long = structuredClone(edit)
    long.value.timeline.bars = 70
    revision = (await A('apply', { revision, label: 'Long analysis', edits: [long] })).revision
    const measured = await A('listen', { revision, passes: 0 })
    assert.ok(measured.before.seconds > 90)
    console.log('Long MCP analysis', measured.before?.seconds, review.trials)
    long.value.timeline.bars = 20
    revision = (await A('apply', { revision, label: 'Extend', edits: [long] })).revision
    await A('playback', { command: 'original', step: 256 })
    await assert.rejects(A('playback', { command: 'original', step: 350 }))
    await A('playback', { command: 'stop' })
    await studio.setViewportSize({ width: 1360, height: 900 })
    const button = (name) =>
      studio.locator('.wl-production').getByRole('button', { name, exact: true }).first()
    await button('Timeline').click()
    await studio.locator('.wl-production [title="Stop"]').click()
    const rect = await studio.locator('.wl-event').first().boundingBox()
    assert.ok(rect)
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2
    await studio.mouse.move(x, y)
    await studio.mouse.down()
    const pixelsPerBar = await studio
      .locator('.wl-ruler button')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width)
    assert(pixelsPerBar > 0)
    await studio.mouse.move(x + pixelsPerBar, y, { steps: 5 })
    await studio.mouse.up()
    const at = async (n) =>
      studio.waitForFunction(
        async (pos) =>
          (await (await fetch('/api/session')).json()).project.production.timeline.lanes[0].clips[0].at ===
          pos,
        n,
      )
    await at(16)
    await studio.locator('.wl-production [title="Undo"]').click()
    await at(0)
    await button('Record take').click()
    await button('Stop recording').waitFor()
    await studio.waitForTimeout(1050)
    await button('Stop recording').click()
    await studio.waitForFunction(() => document.querySelectorAll('.wl-event').length === 2)
    await button('Freeze track').click()
    await button('Unfreeze').waitFor({ timeout: 30000 })
    const privateRevision = (await session()).revision
    await assert.rejects(A('listen', { revision: privateRevision, passes: 0 }), /Enable local/)
    await button('Mix lab').click()
    await studio.locator('.wl-production input[type="checkbox"]').first().check()
    await studio.locator('.wl-production').getByText('Connected', { exact: true }).waitFor()
    const music = await A('music', { revision: privateRevision, budget: 0 })
    assert.ok(music.score.partial && music.audio.barDb.length > 0)
    const local = await A('listen', { revision: privateRevision, passes: 0 })
    assert.ok(local.before.truePeakDbtp != null && local.before.seconds > 0)
    assert.deepEqual(local.files, [])
    await studio.locator('.wl-production input[type="checkbox"]').first().uncheck()
    await studio.waitForTimeout(150)
    await assert.rejects(A('listen', { revision: privateRevision, passes: 0 }), /Enable local/)
    await button('Timeline').click()
    const file = studio.waitForEvent('download', { timeout: 30000 })
    await button('HTML').click()
    const snapshot = join(dir, 'snapshot.html')
    await (await file).saveAs(snapshot)
    const copy = await browser.newPage({ offline: true, locale: 'en-US' })
    copy.on('pageerror', (e) => errors.push(String(e)))
    await copy.goto(pathToFileURL(snapshot).href + '#production')
    await copy.locator('.wl-event').first().waitFor({ timeout: 15000 })
    assert.equal(await copy.locator('.wl-event').count(), 2)
    const wav = copy.waitForEvent('download', { timeout: 30000 })
    await copy.locator('.wl-production [title="Export WAV"]').click()
    const content = await readFile(await (await wav).path())
    assert.equal(content.toString('ascii', 0, 4), 'RIFF')
    assert.ok(content.length > 1e6 && content.subarray(44).some((v) => v !== 0))
    await copy.close()
    assert.deepEqual(errors, [])
    console.log(
      'Branch A + B, draft protection, remote and measured alternatives',
      variants.variants.map((v) => [v.style, v.metrics.inputPeakDbtp]),
    )
  })
} finally {
  await browser.close()
}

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
 import * as fx from './src/production-fx.ts'
 import * as studio from './src/production.ts'
 import * as players from './src/players.ts'
 import * as audio from './src/audio.ts'
 import * as samples from './src/samples.ts'
 import * as song from './src/song-render.ts'
 import * as lab from './src/mix-lab.ts'
 import {demoProject} from './src/demo.ts'
 window.rig={...fx,...studio,...players,...audio,...samples,...song,...lab,demoProject}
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
          input.getChannelData(j)[i] = Math.sin((2 * Math.PI * 220 * i) / rate) * 0.7
      const profile = referenceProfile(input)
      check(profile.bands.every(Number.isFinite) && Number.isFinite(profile.lufs), 'reference')
      const effects = {}
      for (const kind of processorNames) {
        const b = stereo(frames)
        for (let j = 0; j < 2; j++) b.copyToChannel(input.getChannelData(j), j)
        const f = {
          kind,
          frequency: 220,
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
      return { effects, sounds, recording, seconds: long.duration }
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
    const variants = await B('mix', { revision })
    assert.equal(variants.variants.length, 3)
    assert.ok(variants.variants.every((v) => v.verified))
    const scan = await A('diagnose', { revision, profile: true })
    assert.ok(scan.rows.some((r) => r.id === lane.id))
    const long = structuredClone(edit)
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
    await studio.mouse.move(x + 64, y, { steps: 5 })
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

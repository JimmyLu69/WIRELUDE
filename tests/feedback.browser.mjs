// Exercise the real MCP and CLI clients, using a disposable project, not the creator's port.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHandler } from '../server/api.ts'
import { directPatch } from '../src/patch.ts'
import { measureMaster } from '../src/space-meter.ts'
import { applyEdits } from '../src/core.ts'
import { fingerprint, conflicts } from '../src/mix-analysis.ts'

function channels(l, r) {
  return { sampleRate: 48000, numberOfChannels: 2, length: l.length, getChannelData: (i) => (i ? r : l) }
}
const sine = (f, on, off) =>
  Float32Array.from({ length: 48000 }, (_, i) =>
    i < on || i >= off ? 0 : 0.25 * Math.sin((2 * Math.PI * i * f) / 48000),
  )
const one = sine(100, 0, 20000)
const spectra = new Map([
  [
    'bass',
    fingerprint(
      channels(
        one,
        one.map((v) => -v),
      ),
    ),
  ],
  ['lead', fingerprint(channels(one, one))],
  [
    'later',
    fingerprint(
      channels(
        sine(100, 26000, 48000),
        one.map(() => 0),
      ),
    ),
  ],
  [
    'other',
    fingerprint(
      channels(
        sine(6000, 0, 20000),
        one.map(() => 0),
      ),
    ),
  ],
])
const overlaps = conflicts(spectra)
assert.equal(overlaps.length, 1)
assert.ok(overlaps[0].overlapPct > 99 && Math.abs(overlaps[0].hz - 100) < 22)
assert.ok(spectra.get('bass').bands[1].percent > 99)

const work = await mkdtemp(join(tmpdir(), 'wirelude-feedback-'))
const server = createServer(createHandler(work)).listen(0, '127.0.0.1')
await once(server, 'listening')
const port = String(server.address().port)
const env = { WIRELUDE_DATA_DIR: work, WIRELUDE_PORT: port, BROWSER: process.env.BROWSER || 'chrome' }
const rpc = new Client({ name: 'feedback-test', version: '1' })
let browser
const saved = []
try {
  await rpc.connect(
    new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'server/mcp.ts'], env }),
  )
  const call = async (name, args = {}) => {
    const r = await rpc.callTool({ name: 'wirelude_' + name, arguments: args }, undefined, {
      timeout: 150000,
    })
    if (r.isError) throw Error(r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  const cli = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/cli.ts', ...args], {
          env: { ...process.env, ...env },
        })
      ).stdout,
    )
  const { revision, project } = await cli('read')
  const run = await call('listen', {
    revision,
    targetLufs: -20,
    ceilingDb: -2,
    propose: true,
    exportPair: true,
    focus: 'lead',
  })
  assert.equal(run.staged, true)
  assert.equal(run.measuredRevision, revision)
  assert.ok(run.attempts.some((a) => a.accepted))
  assert.ok(run.after.truePeakDbtp < -2 && run.after.clippedSamples === 0)
  assert.ok(Math.abs(run.after.integratedLufs + 20) < 0.4)
  assert.ok(run.conflicts.length > 0)
  assert.equal(run.files.length, 2)
  const matched = []
  for (const file of run.files) {
    assert.equal(dirname(file), resolve(work, 'artifacts'))
    saved.push(file)
    const wav = await readFile(file)
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    const a = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2)
    const l = new Float32Array(a.length / 2),
      r = l.slice()
    for (let i = 0; i < l.length; i++) {
      l[i] = a[2 * i] / 32768
      r[i] = a[2 * i + 1] / 32768
    }
    matched.push(measureMaster(channels(l, r)).integrated)
  }
  assert.ok(Math.abs(matched[0] - matched[1]) < 0.1)
  const pending = await cli('read')
  assert.deepEqual(pending.project, project)
  assert.deepEqual(pending.draft.project, applyEdits(project, run.edits))
  await assert.rejects(call('listen', { revision }), /revision/)
  await assert.rejects(call('listen', { revision: pending.revision, propose: true }), /draft/)
  await assert.rejects(call('listen', { revision: pending.revision, passes: 9 }))
  const checked = await cli('listen', String(pending.revision), '--preview', '--passes', '0')
  assert.deepEqual(checked.before, run.after)
  assert.equal(checked.staged, false)
  const compare = await call('listen', { revision: pending.revision, compare: true })
  assert.deepEqual(compare.before, run.before)
  assert.deepEqual(compare.after, run.after)
  assert.deepEqual(compare.edits, [])
  assert.equal(compare.staged, false)
  assert.equal(compare.pair.matchedLufs, run.pair.matchedLufs)
  const kept = await call('accept', { revision: run.revision })
  await call('undo', { revision: kept.revision })
  assert.deepEqual((await cli('read')).project, project)

  browser = await chromium.launch({ channel: env.BROWSER, headless: true, args: ['--mute-audio'] })
  const p = await browser.newPage({ offline: true, locale: 'en-US' })
  const bugs = []
  p.on('pageerror', (e) => bugs.push(e.message))
  const file = pathToFileURL(resolve('dist/Wirelude.html')).href
  await p.goto(file + '#render')
  const measure = (project, options = {}) =>
    p.evaluate(async ({ project, options }) => (await window.listenWirelude(project, options)).report, {
      project,
      options,
    })
  const silent = await measure({ ...project, tracks: project.tracks.map((t) => ({ ...t, muted: true })) })
  assert.equal(silent.before.integratedLufs, null)
  assert.deepEqual(silent.edits, [])
  const protectedMix = await measure(
    { ...project, tracks: project.tracks.map((t) => ({ ...t, locked: true })) },
    { targetLufs: -24 },
  )
  assert.equal(protectedMix.outcome, 'no-editable-level')
  const quiet = await measure(
    { ...project, tracks: project.tracks.map((t) => ({ ...t, volume: 0.08, locked: t.id === 'bass' })) },
    { targetLufs: -17 },
  )
  assert.ok(quiet.edits.length && !quiet.edits.some((e) => e.track === 'bass'))
  assert.ok(quiet.after.integratedLufs > quiet.before.integratedLufs)
  const patch = directPatch()
  patch.bars = 2
  for (const n of patch.nodes) if (n.params.gain) n.params.gain = 1.5
  const hot = await measure({ ...project, patch, tracks: project.tracks.map((t) => ({ ...t, volume: 1 })) })
  assert.ok(hot.before.overloadFrames > 0 && hot.before.limiterReductionDb > 0 && hot.before.hotspots.length)
  assert.ok(hot.after.inputPeakDbtp <= -1.5 && hot.after.overloadFrames === 0)
  assert.equal(hot.edits[0].id, 'master')
  assert.ok(hot.sources.length === 4)
  const output = patch.nodes.find((n) => n.id === 'master')
  output.params.limit = 0.25
  const clipped = await measure({ ...project, patch }, { targetLufs: -10 })
  assert.deepEqual(clipped.edits, [])
  assert.ok(clipped.warnings.includes('output-hard-clip-enabled'))
  output.params.limit = 0
  output.automation = { gain: [{ step: 0, value: 1.5 }] }
  assert.equal((await measure({ ...project, patch }, { targetLufs: -26 })).edits.length, 0)

  await p.goto('about:blank')
  await p.goto(file + '#mix')
  await p.locator('.mix-check select').first().selectOption('-23')
  await p.locator('.mix-check fieldset button').click()
  const stage = p.locator('.mix-actions .primary')
  await stage.waitFor({ timeout: 90000 })
  await p.locator('.mix-actions [aria-pressed]').first().click()
  await p.locator('.mix-actions [aria-pressed]').last().click()
  await p.keyboard.press('F8')
  await p.waitForFunction(() => !document.querySelector('.mix-actions [aria-pressed=true]'))
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await p.locator('.mix-check').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await stage.click()
  await p.locator('.mix-check').waitFor({ state: 'detached' })
  assert.deepEqual(bugs, [])
  await p.goto('about:blank')
  await p.close()
  console.log(
    'Verified MCP, CLI and offline mix check',
    JSON.stringify({
      matched,
      hot: [hot.before.inputPeakDbtp, hot.after.inputPeakDbtp],
      quiet: [quiet.before.integratedLufs, quiet.after.integratedLufs],
      conflicts: run.conflicts,
    }),
  )
} finally {
  await browser?.close()
  await rpc.close()
  server.closeAllConnections()
  server.close()
  await Promise.all(saved.map((file) => rm(file, { force: true })))
  await rm(work, { recursive: true, force: true })
}

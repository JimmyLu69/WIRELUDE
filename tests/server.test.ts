import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHandler } from '../server/api.ts'
import { Conflict, openStore } from '../server/store.ts'

function tempDir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'wirelude-test-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

async function serve(t: TestContext) {
  const handler = createHandler(tempDir(t), undefined, {
    async getHarnesses() {
      return []
    },
    async askHarness({ prompt }) {
      return { prompt }
    },
  })
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port
  const post = (path: string, data: unknown, headers?: Record<string, string>) =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'content-type': 'application/json', ...headers },
    })
  return { post, url, port: String(address.port) }
}
const edits = [{ op: 'project', name: 'Pending version' }]

test('drafts and history survive restart. Stale edits and agent lock overrides fail atomically', (t) => {
  const path = tempDir(t)
  const initial = openStore(path)
  const { project, revision } = initial.read()
  const pending = initial.dispatch({ type: 'propose', revision, edits })
  assert.deepEqual(pending.project, project)
  const reopened = openStore(path)
  assert.deepEqual(reopened.read(), pending)
  assert.throws(() => reopened.dispatch({ type: 'accept', revision }), Conflict)
  const accepted = reopened.dispatch({ type: 'accept', revision: pending.revision })
  assert.equal(accepted.project.name, edits[0].name)
  const undone = reopened.dispatch({ type: 'undo', revision: accepted.revision })
  assert.deepEqual(undone.project, project)
  const redone = reopened.dispatch({ type: 'redo', revision: undone.revision })
  assert.deepEqual(redone.project, accepted.project)
  const lock = {
    type: 'apply',
    revision: redone.revision,
    edits: [{ op: 'lock', track: 'lead', locked: true }],
  }
  assert.throws(() => reopened.dispatch(lock), /lock/i)
  const locked = reopened.dispatch(lock, true)
  assert.throws(() => reopened.dispatch({ type: 'undo', revision: locked.revision }), /lock/i)
  assert.throws(
    () =>
      reopened.dispatch({
        type: 'apply',
        revision: locked.revision,
        edits: [...edits, { op: 'track', track: 'lead', set: { muted: true } }],
      }),
    /locked/,
  )
  assert.deepEqual(openStore(path).read(), locked)
})

test('user edits invalidate previews and reject results built from earlier revisions', (t) => {
  const store = openStore(tempDir(t))
  const a = store.dispatch({ type: 'propose', revision: 1, edits })
  const b = store.dispatch(
    { type: 'apply', revision: a.revision, edits: [{ op: 'project', bpm: 116 }] },
    true,
  )
  assert.equal(b.draft, null)
  assert.throws(() => store.dispatch({ type: 'accept', revision: a.revision }), Conflict)
  const c = store.dispatch({ type: 'propose', revision: b.revision, edits })
  const d = store.dispatch({ type: 'reject', revision: c.revision })
  assert.equal(d.draft, null)
  assert.deepEqual(d.project, b.project)
  assert.throws(() => store.dispatch({ type: 'accept', revision: c.revision }), Conflict)
})

test('browser model requests require a same-origin studio and current revision', async (t) => {
  const { url, post } = await serve(t)
  const request = { revision: 1, prompt: 'test', provider: 'claude', track: 'lead' }
  const headers = { 'x-wirelude': 'studio', origin: url }
  assert.equal((await post('ask', request)).status, 403)
  assert.equal((await post('ask', request, { ...headers, origin: 'https://example.org' })).status, 403)
  assert.equal((await post('ask', { ...request, revision: 0 }, headers)).status, 409)
  assert.equal((await post('ask', { ...request, unknown: 1 }, headers)).status, 400)
  assert.deepEqual(await (await post('ask', request, headers)).json(), { prompt: 'test' })
  assert.equal((await post('action', { type: 'apply', revision: 1, edits })).status, 200)
  assert.equal((await post('action', { type: 'apply', revision: 1, edits })).status, 409)
})

test('stdio MCP, CLI and SSE share one live session', { timeout: 20_000 }, async (t) => {
  const { url, port } = await serve(t)
  const events = await fetch(url + '/api/events')
  const reader = events.body!.getReader()
  t.after(() => reader.cancel())
  let pending = ''
  async function nextEvent() {
    while (!pending.includes('\n\n')) {
      const { value, done } = await reader.read()
      assert(!done)
      pending += Buffer.from(value).toString('utf8')
    }
    const end = pending.indexOf('\n\n')
    const message = pending.slice(0, end)
    pending = pending.slice(end + 2)
    return message
  }
  assert.match(await nextEvent(), /"revision":1/)
  const client = new Client({ name: 'wirelude-test', version: '1' })
  const env = { WIRELUDE_PORT: port }
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'server/mcp.ts'],
      env,
    }),
  )
  t.after(() => client.close())
  const { tools } = await client.listTools()
  assert.equal(tools.length, 41)
  for (const name of ['wirelude_propose', 'wirelude_apply', 'wirelude_branch']) {
    const tool = tools.find((t) => t.name === name)
    assert(tool)
    const schema = JSON.stringify(tool.inputSchema)
    assert(Buffer.byteLength(schema) < 16 * 1024)
    assert(!schema.includes('"$ref"'))
    for (const op of ['production', 'patch', 'region', 'replace']) assert(schema.includes('"' + op + '"'))
  }
  for (const name of [
    'develop_motif',
    'reharmonize',
    'orchestrate',
    'generate_transition',
    'create_variations',
    'humanize_performance',
    'analyze_structure',
    'check_playability',
    'instruments',
    'performance',
    'analyze_harmony',
    'analyze_melody',
    'analyze_arrangement',
    'analyze_timbre',
    'analyze_groove',
    'analyze_emotion',
    'critique',
    'compare',
    'improve',
    'music',
    'mix',
    'diagnose',
    'design',
    'monitor',
    'timeline',
    'versions',
    'branch',
    'plan',
  ])
    assert.ok(tools.some((t) => t.name === 'wirelude_' + name))
  assert.ok(tools.some((tool) => tool.name === 'wirelude_render'))
  assert.ok(tools.some((tool) => tool.name === 'wirelude_listen'))
  assert.ok(tools.some((tool) => tool.name === 'wirelude_modules'))
  assert.ok(tools.some((tool) => tool.name === 'wirelude_review' && tool.annotations?.readOnlyHint))
  assert.ok(tools.some((tool) => tool.name === 'wirelude_keep'))
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name: 'wirelude_' + name, arguments: args })
  for (const [name, edit] of [
    ['propose', { op: 'patch', value: { nodes: [{}], cables: [] } }],
    ['apply', { op: 'production', value: { master: [{ kind: 'unknown' }] } }],
    ['branch', { op: 'production', value: { master: [], timeline: { bars: 8, lanes: [{}] } } }],
  ] as const) {
    const result = await call(name, { revision: 1, label: 'invalid', author: 'test', edits: [edit] })
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result.content), /Invalid arguments|validation error/i)
  }
  const plan = await call('plan', { revision: 1, brief: 'Lower bass by 3 dB from bar 5 to bar 8' })
  assert.equal(plan.isError, undefined)
  assert.match(JSON.stringify(plan.content), /lastBar/)
  const info = await call('modules', { kind: 'oscillator' })
  assert.match(JSON.stringify(info.content), /@cutoff/)
  assert.match(JSON.stringify(info.content), /Seven skies/)
  assert.match(JSON.stringify((await call('modules', { template: 'chamber' })).content), /convolutionRoom/)
  assert.match(JSON.stringify((await call('modules', { kind: 'acoustic' })).content), /Studio upright/)
  assert.match(JSON.stringify((await call('modules', { kind: 'distortion' })).content), /Wave prism/)
  assert.match(JSON.stringify((await call('modules', { template: 'band' })).content), /drumSynth/)
  assert.match(JSON.stringify((await call('modules', { template: 'harmony' })).content), /diatonicChord/)
  for (const name of [
    'develop_motif',
    'reharmonize',
    'orchestrate',
    'generate_transition',
    'create_variations',
    'humanize_performance',
    'analyze_structure',
    'check_playability',
  ]) {
    const planned = await call(name, { revision: 1, from: 64, to: 128, allowPitch: true })
    assert(!planned.isError, name + ' ' + JSON.stringify(planned.content).slice(0, 120))
    assert.match(JSON.stringify(planned.content), /revision/)
    assert((await call(name, { revision: 0 })).isError)
  }
  const initial = await call('read', { summary: true })
  assert.match(JSON.stringify(initial.content), /totalNotes/)
  assert(!(await call('propose', { revision: 1, edits })).isError)
  assert.match(await nextEvent(), /"revision":2/)
  assert((await call('accept', { revision: 1 })).isError)
  assert(!(await call('playback', { command: 'preview', step: 64 })).isError)
  assert.match(await nextEvent(), /^event: playback\ndata: .*"step":64/)
  const cli = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/cli.ts', ...args], {
          env: { ...process.env, ...env },
        })
      ).stdout,
    )
  assert.equal((await cli('read')).draft.project.name, edits[0].name)
  assert.equal((await cli('accept', '2')).revision, 3)
  const file = join(tempDir(t), 'batch.json')
  writeFileSync(file, JSON.stringify([{ op: 'project', bpm: 102 }]))
  assert.equal((await cli('apply', '3', file)).revision, 4)
  assert.match(JSON.stringify((await call('read', { summary: true })).content), /102/)
  const template = await call('modules', { template: 'synth' })
  assert.ok(Array.isArray(template.content))
  const value = JSON.parse(template.content[0].text)
  const result = await call('apply', { revision: 4, edits: [{ op: 'patch', value }] })
  assert.ok(!result.isError)
  const draft = await call('propose', {
    revision: 5,
    edits: [{ op: 'module', id: 'voice', set: { level: 0.33, cutoff: 1190 } }],
  })
  assert.ok(!draft.isError)
  const keep = await call('keep', { revision: 6, ids: ['mod:voice:cutoff'] })
  assert.ok(!keep.isError && Array.isArray(keep.content))
  const voice = (await cli('read')).project.patch.nodes.find((n: { id: string }) => n.id === 'voice')
  assert.equal(voice.params.cutoff, 1190)
  assert.equal(voice.params.level, value.nodes[1].params.level)
  const harmony = { root: 5, mode: 'Mixolydian' }
  const current = await cli('read')
  assert.match(JSON.stringify((await call('modules', { kind: 'noteSinger' })).content), /Mixolydian/)
  assert.ok(
    !(await call('propose', { revision: current.revision, edits: [{ op: 'harmony', value: harmony }] }))
      .isError,
  )
  const preview = await cli('read')
  assert.equal(preview.project.patch.harmony, undefined)
  assert.deepEqual(preview.draft.project.patch.harmony, harmony)
  assert.ok(!(await call('keep', { revision: preview.revision, ids: ['project:harmony'] })).isError)
  assert.deepEqual((await cli('read')).project.patch.harmony, harmony)
})

test(
  'stdio MCP review and keep commit selected changes atomically and preserve locks',
  { timeout: 20_000 },
  async (t) => {
    const { url, port, post } = await serve(t)
    const client = new Client({ name: 'wirelude-selection-test', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', 'server/mcp.ts'],
        env: { WIRELUDE_PORT: port },
      }),
    )
    t.after(() => client.close())
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name: 'wirelude_' + name, arguments: args })
    async function read(name: string, args: Record<string, unknown> = {}) {
      const result = await call(name, args)
      assert.ok(!result.isError && Array.isArray(result.content))
      return JSON.parse(result.content[0].text)
    }
    const original = await read('review')
    assert.deepEqual(original, { revision: 1, draft: null, changes: [] })
    assert.ok((await call('keep', { revision: 1, ids: ['bass:cutoff'] })).isError)
    const lock = await post(
      'action',
      { type: 'apply', revision: 1, edits: [{ op: 'lock', track: 'lead', locked: true }] },
      { 'x-wirelude': 'studio', origin: url },
    )
    assert.equal(lock.status, 200)
    const base = await read('read')
    assert.equal(base.project.tracks[2].locked, true)
    assert.ok(
      (
        await call('propose', {
          revision: base.revision,
          edits: [{ op: 'track', track: 'lead', set: { cutoff: 320 } }],
        })
      ).isError,
    )
    const proposal = await read('propose', {
      revision: base.revision,
      edits: [
        { op: 'replace', track: 'drums', from: 96, to: 128, notes: [] },
        { op: 'track', track: 'bass', set: { cutoff: 960, pan: 0.42 } },
      ],
    })
    const review = await read('review')
    const { revision } = review
    assert.equal(revision, proposal.revision)
    assert.equal(review.changes.length, 4)
    assert.equal(review.changes[1].bar, 7)
    assert.equal(review.changes[1].id, 'drums:bar:7')
    assert.equal(review.changes[1].label, 'Bar 8 · Drums')
    assert.match(review.changes[1].detail, /notes/)
    assert.ok(review.changes.every((c: object) => !('edit' in c)))
    const ids = ['bass:cutoff', 'drums:bar:7']
    for (const invalid of [
      { revision, ids: [] },
      { revision, ids: [...ids, ids[0]] },
      { revision, ids: [...ids, 'lead:cutoff'] },
      { revision: base.revision, ids },
    ]) {
      assert.ok((await call('keep', invalid)).isError)
      assert.deepEqual(await read('review'), review)
    }
    const kept = await read('keep', { revision, ids })
    assert.equal(kept.revision, revision + 1)
    assert.equal(kept.draft, null)
    const expected = structuredClone(base.project)
    expected.tracks[0].notes = expected.tracks[0].notes.filter((n: { step: number }) => n.step < 112)
    expected.tracks[0].totalNotes = expected.tracks[0].notes.length
    expected.tracks[1].cutoff = 960
    assert.deepEqual((await read('read')).project, expected)
    await read('undo', { revision: kept.revision })
    assert.deepEqual((await read('read')).project, base.project)
  },
)

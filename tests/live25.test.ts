import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHandler } from '../server/api.ts'
import { demoProject } from '../src/demo.ts'
import { jamBar } from '../src/jam.ts'
import { changes } from '../src/cherry.ts'
import { initialSong } from '../src/production.ts'
import { validateProject } from '../src/core.ts'
test('Jam applies independent bars, follows a key and never touches protected notes', () => {
  const src = demoProject()
  src.production = { master: [], timeline: initialSong(src) }
  const p = validateProject(src)
  const a = jamBar(p, 4, 'drums', 1)
  const b = jamBar(p, 5, 'bass', 2, 69, a)
  const rows = changes(p, b)
  assert(rows.some((r) => r.track === 'drums' && r.step! >= 64 && r.step! < 80))
  assert(rows.some((r) => r.track === 'bass' && r.pitch === 45 && r.step! >= 80 && r.step! < 96))
  assert(rows.every((r) => r.step! >= 64 && r.step! < 96 && r.track !== 'lead'))
  assert.deepEqual(p.tracks, src.tracks)
  p.tracks[0].locked = true
  assert.throws(() => jamBar(p, 4, 'drums', 1))
})
test('Isolated doctor counts real tools, flags a stale list, confines each duet CLI to one role', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wirelude-duet-'))
  const requests: string[] = []
  const handler = createHandler(dir, undefined, {
    getHarnesses: async () => [],
    askHarness: async ({ provider, track, prompt }) => {
      requests.push(provider + '/' + track)
      return {
        label: 'Test',
        edits: [
          { op: 'replace', track: prompt.startsWith('wrong') ? 'lead' : track, from: 0, to: 8, notes: [] },
        ],
      }
    },
  })
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('No test server')
  const origin = 'http://127.0.0.1:' + addr.port
  assert.notEqual(addr.port, 4317)
  const call = async (key: string, data?: object) => {
    const res = await fetch(
      origin + '/api/' + key,
      data
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-wirelude': 'studio', origin },
            body: JSON.stringify(data),
          }
        : {},
    )
    assert.equal(res.status, 200)
    return res.json()
  }
  const before = await call('session')
  const ask = { track: 'lead', prompt: 'test', revision: before.revision, duet: true }
  const replies = await call('branches', ask)
  assert(replies.branches.every((x: { version?: unknown }) => x.version))
  assert.deepEqual(requests.sort(), ['claude/bass', 'codex/drums'])
  requests.length = 0
  const band = await call('branches', { ...ask, quartet: true })
  assert.deepEqual(requests.sort(), ['claude/bass', 'claude/pad', 'codex/drums', 'codex/lead'])
  assert.equal(band.branches.filter((b: { version?: unknown }) => b.version).length, 4)
  const post = (key: string, payload: object) =>
    fetch(origin + '/api/' + key, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  assert.equal((await post('game', { state: 4, hp: 0.4 })).status, 200)
  assert(!(await post('game', { state: 5 })).ok)
  assert(!(await post('performance', { revision: -1, lane: 'lane1', action: 'freeze' })).ok)
  assert((await post('performance', { revision: before.revision, lane: 'lane1', action: 'restore' })).ok)
  const bad = await call('branches', { ...ask, prompt: 'wrong' })
  assert(bad.branches.every((x: { error?: string }) => x.error))
  assert.deepEqual(before, await call('session'))
  const doctor = (n: number) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/doctor.mjs', '--tools=' + n], {
      env: { ...process.env, WIRELUDE_PORT: String(addr.port), WIRELUDE_DATA_DIR: dir },
    })
  assert.equal(JSON.parse((await doctor(41)).stdout).ok, true)
  await assert.rejects(doctor(12), /Reconnect/)
  const host = await call('capabilities')
  await post('capabilities', { version: '2.9.1', tools: 41 })
  await assert.rejects(doctor(41), /Reconnect.*wirelude_read/)
  assert.equal((await call('capabilities')).lastMcp.version, '2.9.1')
  await post('capabilities', { version: host.version, tools: 41 })
  assert.equal(JSON.parse((await doctor(41)).stdout).ok, true)
})

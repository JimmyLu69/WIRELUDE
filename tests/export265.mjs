import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { unzipSync } from 'fflate'
import { createHandler } from '../server/api.ts'
const dir = mkdtempSync(join(tmpdir(), 'wirelude-export-'))
const server = createServer(createHandler(dir)).listen(0, '127.0.0.1')
await once(server, 'listening')
const env = {
  WIRELUDE_PORT: String(server.address().port),
  WIRELUDE_DATA_DIR: dir,
  ...(process.env.BROWSER ? { BROWSER: process.env.BROWSER } : {}),
}
const cli = async (...args) =>
  promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/cli.ts', ...args], {
    env: { ...process.env, ...env },
  })
const client = new Client({ name: 'export-test', version: '1' })
try {
  const edits = JSON.parse((await cli('timeline', '2')).stdout)
  const lanes = edits[0].value.timeline.lanes
  lanes.splice(3, 1)
  for (const [i, l] of lanes.entries()) {
    l.clips[0].notes = [
      { step: 0, pitch: [36, 40, 60][i], length: 1, velocity: 0.7 },
      { step: 31, pitch: [38, 43, 67][i], length: 1, velocity: 0.65 },
    ]
  }
  edits.push({ op: 'project', bpm: 93.75 })
  writeFileSync(join(dir, 'notes.json'), JSON.stringify(edits))
  const revision = JSON.parse((await cli('read')).stdout).revision
  await cli('apply', String(revision), join(dir, 'notes.json'))
  const r = revision + 1
  const { stdout, stderr } = await cli('render', String(r))
  const a = JSON.parse(stdout)
  assert.equal(dirname(a.file), join(dir, 'artifacts'))
  assert.match(stderr, /Tracks 1\/3/)
  assert.match(stderr, /100%/)
  assert(Number.isFinite(a.integratedLufs) && Number.isFinite(a.truePeakDbtp))
  assert.equal(readFileSync(a.file).length, 44 + 245760 * 4)
  console.log('PCM', a.seconds, a.integratedLufs, a.truePeakDbtp)
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'server/mcp.ts'], env }),
  )
  const progress = []
  const result = await client.callTool(
    {
      name: 'wirelude_render',
      arguments: { revision: r, game: { bars: 2, introBars: 1, tailSeconds: 2, processed: true } },
    },
    undefined,
    { onprogress: (x) => progress.push(x.progress) },
  )
  assert(!result.isError, JSON.stringify(result.content).slice(0, 480))
  const z = JSON.parse(result.content[0].text)
  assert.equal(dirname(z.file), join(dir, 'artifacts'))
  const files = unzipSync(readFileSync(z.file))
  const m = JSON.parse(new TextDecoder().decode(files['manifest.json']))
  assert.equal(m.processed, true)
  assert.match(m.signalPath, /Post group and master/)
  const separate = JSON.parse((await cli('render', String(r), '--game', '--bars', '1', '--processed')).stdout)
  const printed = unzipSync(readFileSync(separate.file))
  assert.equal(JSON.parse(new TextDecoder().decode(printed['manifest.json'])).processed, true)
  assert.equal(m.loopStartFrame, 122880)
  assert.equal(m.loopEndFrameExclusive, 245760)
  assert.equal(m.tailSeconds, 2)
  assert.equal(m.layers.length, 3)
  assert.equal(files['loop0.wav'].length, 44 + 6 * 122880)
  assert.match(new TextDecoder().decode(files['UnrealCues.csv']), /layer0,2.56,2.56/)
  assert.equal(files['sequence0.wav'].length, 44 + 6 * (245760 + 122880))
  assert.equal(m.sequenceLoopStartFrame, 245760)
  assert.equal(m.sequenceLoopEndFrameExclusive, 368640)
  assert.match(new TextDecoder().decode(files['UnrealCues.csv']), /sequence0,5.12,2.56/)
  assert(files['WireludeScore.cs'] && files['wirelude_score.gd'])
  const init = new TextDecoder()
    .decode(files['WireludeScore.cs'])
    .split('void Start()')[1]
    .split('void Update()')[0]
  assert.match(init, /i<layers\.Length/)
  assert.doesNotMatch(init, /i<players\.Length/)
  assert.match(init, /players\[i\+layers\.Length\]/)
  assert.equal(progress.at(-1), 100)
  assert.equal(progress.indexOf(100), progress.length - 1, 'Saved must be the last notification')
  assert.equal(JSON.parse((await cli('read')).stdout).revision, r)
  console.log('Game', m.layers.length, m.loopStartFrame, m.loopEndFrameExclusive, progress)
} finally {
  await client.close()
  server.close()
  server.closeAllConnections()
  rmSync(dir, { force: true, recursive: true })
}

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { askHarness, getHarnesses } from '../harness.ts'
import { demoProject } from '../src/demo.ts'

// Real pipes and argument parsing, but PATH contains only these offline fixture programs.
const stub = String.raw`
const assert = require('node:assert/strict')
const path = require('node:path')
const args = process.argv.slice(2)
const isCodex = args.includes('exec')
const afterFlag = key => args[args.indexOf(key) + 1]
assert.match(path.basename(process.cwd()), /^wirelude-agent-/)
assert.equal(process.env.WIRELUDE_TEST_SECRET, undefined)
assert.equal(process.env.OPENAI_API_KEY, undefined)
assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
if (isCodex) {
  assert.equal(afterFlag('--sandbox'), 'read-only')
  assert.equal(afterFlag('--web-search'), 'disabled')
  assert.equal(afterFlag('-a'), 'never')
  assert.equal(args.at(-1), '-')
  for (const key of ['--ephemeral', '--ignore-user-config', 'mcp_servers={}', 'shell_tool', 'apps', 'hooks', '--no-subagents']) {
    assert.ok(args.includes(key))
  }
} else {
  assert.ok(args.includes('--safe-mode'))
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(afterFlag('--tools'), '')
  assert.equal(afterFlag('--disallowedTools'), 'mcp__*')
  assert.equal(afterFlag('--max-turns'), '1')
  assert.equal(afterFlag('--permission-mode'), 'dontAsk')
}
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', text => { input += text })
process.stdin.on('end', () => {
  const { selectedTrack, project, revision, prompt } = JSON.parse(input.split('\n').at(-1))
  assert.equal(revision, 7)
  assert.equal(selectedTrack, 'pad')
  assert.equal(project.tracks.length, 4)
  assert.ok(project.tracks[0].notes.length)
  assert.ok(!args.includes(prompt))
  const edit = { op: 'track', track: 'pad', set: { lfoDepth: 0.77 } }
  switch (prompt) {
    case 'invalid': return console.log('Unexpected PRIVATE_LOG')
    case 'failure': console.error('PRIVATE_LOG'); process.exitCode = 1; return
    case 'oversize': return process.stderr.write('x'.repeat(1024 * 1024 + 1))
    case 'unlock': return console.log(JSON.stringify({ edits: [{op: 'lock', track: 'pad', locked: false}] }))
    case 'malformed': return console.log(JSON.stringify({ edits: [{...edit, set: { volume: 2 }}] }))
    case 'empty': return console.log(JSON.stringify({ edits: [] }))
    case 'unchanged': return console.log(JSON.stringify({ edits: [{op: 'project', bpm: project.bpm}] }))
    case 'unknown': return console.log(JSON.stringify({ edits: [edit], PRIVATE_LOG: true }))
  }
  const fence = String.fromCharCode(96).repeat(3)
  console.log(isCodex ? JSON.stringify({ label: 'Shape the pad', edits: [edit] })
    : fence + 'json\n' + JSON.stringify({ edits: [edit] }) + '\n' + fence)
})
`

const oldPath = process.env.PATH
const oldSecret = process.env.WIRELUDE_TEST_SECRET
let root: string
const files: string[] = []
const dirs = new Set<string>()

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'wirelude-stub-'))
  for (const [cli, entry] of [
    ['codex', '@openai/codex/bin/codex.js'],
    ['claude', '@anthropic-ai/claude-code/cli.js'],
  ]) {
    const win = process.platform === 'win32'
    const path = win ? join(root, 'node_modules', entry) : join(root, cli)
    if (win) {
      await mkdir(dirname(path), { recursive: true })
      for (let d = dirname(path); d !== root; d = dirname(d)) dirs.add(d)
      const shim = join(root, cli + '.cmd')
      await writeFile(shim, '@exit /b 1')
      files.push(shim)
    }
    await writeFile(path, (win ? '' : '#!' + process.execPath + '\n') + stub, { mode: 0o700 })
    files.push(path)
  }
  process.env.PATH = root
  process.env.WIRELUDE_TEST_SECRET = 'private'
})

after(async () => {
  if (oldPath === undefined) delete process.env.PATH
  else process.env.PATH = oldPath
  if (oldSecret === undefined) delete process.env.WIRELUDE_TEST_SECRET
  else process.env.WIRELUDE_TEST_SECRET = oldSecret
  for (const f of files) await unlink(f)
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) await rmdir(d)
  if (root && basename(root).startsWith('wirelude-stub-')) await rmdir(root)
})

const request = { provider: 'codex', track: 'pad', revision: 7, prompt: 'Pad\n更有律动 — "$HOME" & |' }

test('both isolated CLI fixtures receive the full project and only return a validated draft', async () => {
  assert.deepEqual(await getHarnesses(), { codex: true, claude: true })
  const p = demoProject()
  const original = structuredClone(p)
  const codex = await askHarness(request, p)
  const claude = await askHarness({ ...request, provider: 'claude' }, p)
  assert.equal(codex.label, 'Shape the pad')
  assert.match(claude.label, /Pad/)
  assert.deepEqual(codex.edits, [{ op: 'track', track: 'pad', set: { lfoDepth: 0.77 } }])
  assert.deepEqual(claude.edits, codex.edits)
  assert.deepEqual(p, original)
})

test('invalid requests cannot choose a binary or arbitrary arguments', async () => {
  for (const patch of [
    { provider: 'custom' },
    { track: 'master' },
    { prompt: '  ' },
    { prompt: 'a'.repeat(4001) },
    { prompt: 'bad\0' },
    { revision: -1 },
    { revision: 1.2 },
    { args: ['--help'] },
  ])
    await assert.rejects(askHarness({ ...request, ...patch }, demoProject()), /Invalid agent request/)
})

test('locked tracks, invalid settings, attempts to unlock and empty changes are never proposed', async () => {
  const project = demoProject()
  project.tracks[3].locked = true
  await assert.rejects(askHarness(request, project), /track lock/)
  for (const prompt of ['unlock', 'malformed', 'empty', 'unchanged']) {
    await assert.rejects(askHarness({ ...request, prompt }, demoProject()), /limits|applicable|not change/)
  }
})

test('errors do not expose CLI logs, model output or process paths and stderr is bounded', async () => {
  for (const prompt of ['invalid', 'unknown', 'failure', 'oversize']) {
    await assert.rejects(askHarness({ ...request, prompt }, demoProject()), (e: Error) => {
      assert.doesNotMatch(e.message, /PRIVATE_LOG|wirelude-(stub|agent)-/)
      assert.match(e.message, prompt === 'oversize' ? /exceeded/ : /failed|valid WIRELUDE/)
      return true
    })
  }
})

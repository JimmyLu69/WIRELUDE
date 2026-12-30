// Optional development check. Use a local Source directory, or --fetch
// for the pinned public reference. Nothing here is used by the player.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root = '.wirelude/reference/Source'
const read = (name) => readFileSync(name, 'utf8').replaceAll('\r\n', '\n')
const { version } = JSON.parse(read('docs/inventory.json'))
assert.equal(version, 'v1.3.0')
const items = Object.assign(
  {},
  ...['effects', 'media', 'performance', 'studio'].map((name) =>
    JSON.parse(read('docs/verify-' + name + '.json')),
  ),
)
assert.equal(Object.keys(items).length, 60)
const expected = JSON.parse(read('docs/reference.json'))
const wanted = ['ModuleFactory.cpp', 'EffectFactory.cpp', ...Object.values(items).map((x) => x.file)]
assert.equal(new Set(wanted).size, 62)
const cache = new Map()
async function check(file) {
  assert.ok(/^[a-zA-Z0-9]+\.cpp$/.test(file))
  const local = join(root, file)
  let content
  if (existsSync(local)) content = read(local)
  else {
    assert.ok(
      process.argv.includes('--fetch'),
      'Missing ' +
        file +
        '. Run node scripts/verify-source.mjs --fetch or supply the unmodified Source directory.',
    )
    const res = await fetch(
      'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/' + version + '/Source/' + file,
      { signal: AbortSignal.timeout(30000) },
    )
    if (!res.ok) throw Error(file + ' ' + res.status)
    content = (await res.text()).replaceAll('\r\n', '\n')
  }
  assert.equal(
    createHash('sha256')
      .update(content.replace(/^\uFEFF/, ''))
      .digest('hex'),
    expected[file],
    file + ' differs from ' + version,
  )
  if (!existsSync(local)) {
    mkdirSync(root, { recursive: true })
    writeFileSync(local, content, { flag: 'wx' })
  }
  cache.set(file, content)
}
for (let i = 0; i < wanted.length; i += 5) await Promise.all(wanted.slice(i, i + 5).map(check))
for (const [id, { file }] of Object.entries(items)) {
  const which = id === 'freeverb' ? 'EffectFactory.cpp' : 'ModuleFactory.cpp'
  const line = cache
    .get(which)
    .split('\n')
    .find((l) => l.includes(', ' + id + ',') || l.includes('"' + id + '"'))
  assert.ok(line?.includes(file.slice(0, -4)), id + ' registration differs from ' + file)
}
console.log(version + ' · 62 source hashes and 60 registered class mappings verified')

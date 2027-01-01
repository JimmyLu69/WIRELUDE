// Validate version metadata without touching the tree or contacting GitHub.
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
const version = pkg.version
const tag = 'v' + version
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
assert.equal(pkg.license, 'GPL-3.0-only')
assert.match(read('LICENSE'), /GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/)
assert.equal(lock.version, version)
assert.equal(lock.packages[''].version, version)
const launch = read('.codex/config.toml').split('[mcp_servers.wirelude]')[1]?.split(/^\[/m)[0]
assert.equal(
  launch?.match(/^env\s*=\s*\{\s*WIRELUDE_MCP_RELEASE\s*=\s*"([^"]+)"\s*\}$/m)?.[1],
  version,
  'Refresh the Codex MCP launch settings for this release',
)
assert.equal(lock.packages[''].license, pkg.license)
const notes = read('CHANGELOG.md')
const releases = [...notes.matchAll(/^## \[([^\]]+)\] - (\d{4}-\d\d-\d\d)$/gm)]
assert.equal(releases[0]?.[1], version, 'Latest CHANGELOG.md entry must match package.json')
assert.equal(new Set(releases.map((m) => m[1])).size, releases.length, 'Duplicate release')
const body = notes
  .slice(releases[0].index + releases[0][0].length, releases[1]?.index)
  .split(/^\[[\d.]+\]:/m)[0]
  .trim()
assert.ok(body.length > 40, 'Release notes are empty')
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, tag)
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const excluded =
  /(^|\/)(?:\.wirelude|node_modules|__pycache__|\.venv|dist|artifacts|recordings|samples)(?:\/|$)|(^|\/)\.env(?:$|\.)|\.(?:p12|pfx|key|pem|wav|flac|mp3|midi?|docx|zip|log|pyc)$|^WIRELUDE(-standalone)?\.md$/i
// Only enumerated banks with source credits, licensing and matching hashes.
const banks = JSON.parse(read('public/instruments/manifest.json'))
assert.equal(banks.license, 'CC0-1.0')
const oggs = Object.keys(banks.files).map((key) => 'public/instruments/' + key)
const isolated = JSON.parse(read('src/isolated.json'))
const licenses = read('public/isolated/CREDITS.txt')
for (const [id, v] of Object.entries(isolated)) {
  assert.ok(
    /^[a-z]+$/.test(id) &&
      ['CC0 1.0', 'CC BY 4.0'].includes(v.license) &&
      licenses.includes(v.url) &&
      licenses.includes(id + '.ogg'),
  )
  const path = 'public/isolated/' + id + '.ogg'
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), v.hash)
  oggs.push(path)
}
assert.deepEqual(files.filter((p) => /\.ogg$/i.test(p)).sort(), oggs.slice().sort())
for (const path of files) {
  if (oggs.includes(path) && path.startsWith('public/isolated/')) continue
  if (oggs.includes(path)) {
    const meta = banks.files[path.slice('public/instruments/'.length)]
    assert.equal(
      createHash('sha256').update(readFileSync(path)).digest('hex'),
      meta.sha256,
      'Unexpected instrument bank ' + path,
    )
    continue
  }
  assert.ok(!excluded.test(path), 'Local data in release: ' + path)
  const text = read(path)
  assert.ok(
    !/(?:gh[pousr]_[\w]{35,}|github_pat_[a-zA-Z0-9_]{32,}|sk-(?:proj-)?[\w-]{36,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https:\/\/[^\s/@]+:[^\s/@]+@github\.com)/.test(
      text,
    ),
    'Review potential credentials in ' + path,
  )
}
if (process.argv.includes('--notes')) {
  const url = 'https://github.com/' + process.env.GITHUB_REPOSITORY + '/blob/' + tag + '/'
  writeFileSync('release-notes.md', body.replaceAll('](docs/', '](' + url + 'docs/') + '\n')
}
console.log(tag + ' · versions, license, changelog and ' + files.length + ' tracked paths checked')

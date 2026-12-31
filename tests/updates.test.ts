import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import { newer, releaseVersion, releases } from '../src/updates.ts'
import { archiveFor, installArchive, verifiedFiles } from '../server/updates.ts'
import { installedVersion } from '../server/installed.ts'

const valid = { tag_name: 'v2.10.0', draft: false, prerelease: false }
function fixture(extra: Record<string, string> = {}) {
  const v = '2.10.0'
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'wirelude', version: v }),
    'server/index.ts': 'x',
    'server/mcp.ts': 'y',
    'node_modules/tsx/package.json': '{}',
    'dist/index.html': 'studio',
    'dist/Wirelude.html': 'portable',
    ...extra,
  }
  const bytes = zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, value]) => ['WIRELUDE-v' + v + '/' + path, Buffer.from(value)]),
    ),
  )
  const name = 'WIRELUDE-v' + v + '.zip'
  const info = {
    ...valid,
    assets: [
      {
        name,
        browser_download_url: releases + '/download/v' + v + '/' + name,
        digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      },
    ],
  }
  return { bytes, asset: archiveFor(info), info }
}
test('Updater orders numeric versions and accepts stable releases only', () => {
  assert(newer('2.10.0', '2.9.9'))
  assert(!newer('2.9.9', '2.10.0'))
  assert(!newer('2.6.3', '2.6.3'))
  assert(!newer('3.0.0-rc.1', '2.6.3'))
  assert.throws(() => releaseVersion({ ...valid, prerelease: true }))
  assert.throws(() => releaseVersion({ ...valid, draft: true }))
  assert.throws(() => releaseVersion({ ...valid, tag_name: 'v2.10.0/bad' }))
})
test('Updater checks origin, digest and archive boundaries before extraction', () => {
  const { bytes, asset, info } = fixture()
  info.assets[0].browser_download_url = 'https://example.invalid/untrusted.zip'
  assert.throws(() => archiveFor(info))
  bytes[88] ^= 1
  assert.throws(() => verifiedFiles(asset, bytes), /digest/)
  const bad = fixture({ '../outside': 'x' })
  assert.throws(() => verifiedFiles(bad.asset, bad.bytes), /path/)
})
test('Staged release becomes active only after a successful build', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wirelude-installer-test-'))
  try {
    const { bytes, asset } = fixture()
    await assert.rejects(
      installArchive(asset, bytes, home, async () => {
        throw Error('failed build')
      }),
    )
    assert(!existsSync(join(home, 'current')))
    await installArchive(asset, bytes, home, async () => {})
    assert.equal(installedVersion(home, '2.6.3'), '2.10.0')
    assert.equal(installedVersion(home, '2.11.0'), undefined)
    const newer = fixture({ 'package.json': '{}' })
    await assert.rejects(installArchive(newer.asset, newer.bytes, home, async () => {}))
    assert.equal(readFileSync(join(home, 'current'), 'utf8'), '2.10.0')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

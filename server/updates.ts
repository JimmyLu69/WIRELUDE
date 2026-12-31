import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, rename, rm, readFile, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { unzipSync } from 'fflate'
import { newer, releaseAPI, releases, releaseVersion } from '../src/updates.ts'
import { installHome, installedVersion, runningVersion } from './installed.ts'

const limit = 128 * 1024 * 1024
export function archiveFor(info: unknown) {
  const v = releaseVersion(info as Parameters<typeof releaseVersion>[0])
  const name = 'WIRELUDE-v' + v + '.zip'
  const url = releases + '/download/v' + v + '/' + name
  const assets = (
    info as { assets?: Array<{ name: string; browser_download_url: string; digest: string; size: number }> }
  ).assets
  const asset = assets?.find((a) => a.name === name && a.browser_download_url === url)
  if (
    !asset ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > limit
  )
    throw Error('Missing verified WIRELUDE package')
  return { version: v, url, digest: asset.digest, size: asset.size }
}
type Archive = ReturnType<typeof archiveFor>
async function latest() {
  const response = await fetch(releaseAPI, {
    redirect: 'error',
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw Error('Release information unavailable')
  return archiveFor(await response.json())
}
async function download(asset: Archive) {
  const r = await fetch(asset.url, { signal: AbortSignal.timeout(120000) })
  if (!r.ok || !r.body || !r.url.startsWith('https://')) throw Error('Download failed')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > asset.size) throw Error('Unexpected download size')
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}
export function verifiedFiles(asset: Archive, bytes: Uint8Array) {
  if (
    bytes.length !== asset.size ||
    'sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest
  )
    throw Error('Release digest mismatch')
  const prefix = 'WIRELUDE-v' + asset.version + '/'
  let size = 0,
    count = 0
  const files = unzipSync(bytes, {
    filter(entry) {
      const name = entry.name
      if (
        !name.startsWith(prefix) ||
        /[\\:\x00-\x1f]/.test(name) ||
        name.split('/').some((x) => x === '..' || x === '.' || /[. ]$/.test(x))
      )
        throw Error('Unexpected archive path')
      if (++count > 15000 || (size += entry.originalSize) > 512 * 1024 * 1024)
        throw Error('Archive too large')
      return !name.endsWith('/')
    },
  })
  return Object.entries(files).map(([path, data]) => ({ path: path.slice(prefix.length), data }))
}
function npm(cwd: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    // Only fixed commands, in an isolated directory containing a verified release.
    const cli =
      process.env.npm_execpath ||
      (process.platform === 'win32'
        ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
        : undefined)
    const child = spawn(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, {
      cwd,
      windowsHide: true,
      stdio: 'ignore',
      timeout: 240000,
    })
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(Error('Update build failed'))))
  })
}
export async function installArchive(
  asset: Archive,
  bytes: Uint8Array,
  home: string,
  build: (cwd: string) => Promise<void>,
) {
  const files = verifiedFiles(asset, bytes)
  await mkdir(home, { recursive: true })
  const tmp = await mkdtemp(join(home, 'staging-'))
  const pointer = join(home, 'next-' + randomUUID())
  try {
    for (const { path, data } of files) {
      const file = join(tmp, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, data, { flag: 'wx' })
    }
    const pkg = JSON.parse(await readFile(join(tmp, 'package.json'), 'utf8'))
    if (pkg.name !== 'wirelude' || pkg.version !== asset.version) throw Error('Release metadata mismatch')
    await build(tmp)
    for (const f of [
      'dist/index.html',
      'dist/Wirelude.html',
      'server/index.ts',
      'server/mcp.ts',
      'node_modules/tsx/package.json',
    ])
      if (!(await stat(join(tmp, f))).size) throw Error('Incomplete build')
    await writeFile(pointer, asset.version, { flag: 'wx' })
    await rename(tmp, join(home, asset.version))
    await rename(pointer, join(home, 'current'))
  } finally {
    await rm(pointer, { force: true })
    await rm(tmp, { recursive: true, force: true })
  }
}
let installing = false
export async function buildRelease(cwd: string) {
  await npm(cwd, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev'])
  await npm(cwd, ['run', 'build', '--ignore-scripts'])
}
export async function manageUpdate(expected?: string) {
  const asset = await latest()
  const installed = installedVersion()
  if (!expected || asset.version === installed) return { version: asset.version, installed }
  if (expected !== asset.version || !newer(expected, installed ?? runningVersion))
    throw Error('Check for updates again')
  if (installing) throw Error('Update already in progress')
  installing = true
  try {
    await installArchive(asset, await download(asset), installHome, buildRelease)
    return { version: asset.version, installed: asset.version }
  } finally {
    installing = false
  }
}

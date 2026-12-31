import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { newer } from '../src/updates.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
export const runningVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string
const data = resolve(process.env.WIRELUDE_DATA_DIR || join(root, '.wirelude'))
// A release belongs to this installation, never to an imported project.
export const installHome = join(
  homedir(),
  '.wirelude-releases',
  createHash('sha256').update(data).digest('hex').slice(0, 24),
)
export function installedVersion(home = installHome, base = runningVersion) {
  try {
    const v = readFileSync(join(home, 'current'), 'utf8').trim()
    if (!newer(v, base)) return
    const d = join(home, v)
    if (JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).version !== v) return
    if (
      [
        'dist/index.html',
        'dist/Wirelude.html',
        'server/index.ts',
        'server/mcp.ts',
        'node_modules/tsx/package.json',
      ].every((f) => existsSync(join(d, f)))
    )
      return v
  } catch {
    /* No staged release, or a user rolled back by removing the pointer. */
  }
}
// Load the entire new runtime together on a fresh start. Never hot-swap an active session.
export async function useInstalled(entry: 'index' | 'mcp') {
  if (process.env.WIRELUDE_SOURCE === '1') return false
  const v = installedVersion()
  if (!v) return false
  process.env.WIRELUDE_DATA_DIR = data
  await import(pathToFileURL(join(installHome, v, 'server', entry + '.ts')).href)
  return true
}

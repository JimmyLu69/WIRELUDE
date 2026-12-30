import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const port = Number(process.env.WIRELUDE_PORT || 4317)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid WIRELUDE_PORT.')
const url = 'http://127.0.0.1:' + port
async function online() {
  try {
    const reply = await fetch(url + '/api/session', { signal: AbortSignal.timeout(1500), redirect: 'error' })
    if (!reply.ok) return false
    const body = await reply.json()
    return body.project?.version === 1 && body.project?.tracks?.length === 4
  } catch {
    return false
  }
}
function open() {
  const browser =
    process.env.WIRELUDE_APP === '1' &&
    [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((dir) => [
        join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ])
      .find(existsSync)
  const p = spawn(browser || join(process.env.SystemRoot, 'explorer.exe'), [browser ? '--app=' + url : url], {
    stdio: 'ignore',
    detached: true,
  })
  p.unref()
}
if (await online()) open()
else {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--prod'], {
    stdio: ['inherit', 'pipe', 'inherit'],
  })
  child.stdout.pipe(process.stdout)
  child.stdout.once('data', open)
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 0
}

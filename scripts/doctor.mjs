import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { baseURL } from '../server/port.ts'
import { installedVersion } from '../server/installed.ts'
const workspace = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const version = (process.env.WIRELUDE_SOURCE !== '1' && installedVersion()) || workspace
const client = new Client({ name: 'Wirelude doctor', version })
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      args: ['--import', 'tsx', 'server/mcp.ts'],
    }),
  )
  const { tools } = await client.listTools()
  const server = client.getServerVersion()
  const visible = process.argv.find((x) => x.startsWith('--tools='))?.split('=')[1]
  const host = await fetch(baseURL + '/api/capabilities', {
    redirect: 'error',
    signal: AbortSignal.timeout(2000),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  const missing = [
    'read',
    'plan',
    'analyze_structure',
    'create_variations',
    'music',
    'branch',
    'keep',
  ].filter((name) => !tools.some((t) => t.name === 'wirelude_' + name))
  // A fresh stdio probe can succeed while the last client to read the studio
  // still has an older process with the exact same tool count.
  const last = host?.lastMcp
  const stale = last && (last.version !== host.version || last.tools !== host.tools)
  const ok =
    host?.version === version &&
    server?.version === version &&
    host.tools === tools.length &&
    !stale &&
    !missing.length &&
    (!visible || Number(visible) === tools.length)
  console.log(
    JSON.stringify({
      workspace,
      ...(version !== workspace ? { installed: version } : {}),
      stdio: server?.version,
      tools: tools.length,
      clientVisible: visible ? Number(visible) : undefined,
      host: host?.version ?? null,
      lastRead: host?.lastMcp ?? null,
      missing,
      ok,
    }),
  )
  if (!ok) {
    console.error(
      !host || host.version !== version
        ? 'Start or restart the studio from this checkout.'
        : stale
          ? 'Reconnect the client that last read the studio. Run wirelude_read in that client and check connection.compatible.'
          : 'Reconnect the wirelude MCP server and refresh the tool list in the client.',
    )
    process.exitCode = 1
  }
} finally {
  await client.close()
}

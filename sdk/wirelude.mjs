// Node 22+ SDK. No access tokens, browser automation or model vendor required.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
export async function connect({ port = 4317, name = 'Studio SDK' } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
  const client = new Client({ name, version: '2.0.0' })
  await client.connect(
    new StdioClientTransport({
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      command: process.execPath,
      args: ['--import', 'tsx', 'server/mcp.ts'],
      env: { WIRELUDE_PORT: String(port) },
    }),
  )
  async function call(name, args = {}) {
    const reply = await client.callTool({ name: 'wirelude_' + name, arguments: args }, undefined, {
      timeout: 360000,
    })
    if (reply.isError) throw Error(reply.content[0].text)
    return JSON.parse(reply.content[0].text)
  }
  return {
    read: (filter = {}) => call('read', filter),
    music: (revision, options = {}) => call('music', { ...options, revision }),
    propose: async (revision, label, edits) => {
      const s = await call('read')
      if (s.revision !== revision || s.draft) throw Error('Read and review the new session before proposing')
      return call('propose', { revision, label, edits })
    },
    call,
    close: () => client.close(),
  }
}
// Create declarative racks using JS without executing extension code on the audio thread.
export function rack(name, author, license, effects) {
  if (
    !name ||
    !author ||
    !license ||
    !Array.isArray(effects) ||
    effects.length > 24 ||
    effects.some((e) => e.key || e.ir)
  )
    throw Error('Provide credited effects without private assets or sidechain IDs')
  return JSON.stringify({ format: 'wirelude-rack/1', name, author, license, effects }, null, 2)
}

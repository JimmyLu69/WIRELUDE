// Node 22+ SDK. No access tokens, browser automation or model vendor required.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export async function connect({ port = 4317, name = 'Studio SDK' } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
  const client = new Client({ name, version })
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
    analyze: (aspect, revision, options = {}) => {
      if (!['harmony', 'melody', 'arrangement', 'timbre', 'groove', 'emotion'].includes(aspect))
        throw Error('Unknown analysis')
      return call('analyze_' + aspect, { ...options, revision })
    },
    developMotif: (revision, options = {}) => call('develop_motif', { ...options, revision }),
    reharmonize: (revision, options = {}) => call('reharmonize', { ...options, revision }),
    orchestrate: (revision, options = {}) => call('orchestrate', { ...options, revision }),
    generateTransition: (revision, options = {}) => call('generate_transition', { ...options, revision }),
    createVariations: (revision, options = {}) => call('create_variations', { ...options, revision }),
    humanizePerformance: (revision, options = {}) => call('humanize_performance', { ...options, revision }),
    analyzeStructure: (revision, options = {}) => call('analyze_structure', { ...options, revision }),
    checkPlayability: (revision, options = {}) => call('check_playability', { ...options, revision }),
    instruments: (options = {}) => call('instruments', options),
    performance: (revision, options = {}) => call('performance', { ...options, revision }),
    direct: (revision, director, shape = false) => call('music', { revision, director, shape }),
    feedbackLoop: (revision) => call('music', { revision, feedbackLoop: true }),
    critique: (revision, options = {}) => call('critique', { ...options, revision }),
    improve: (revision, options = {}) => call('improve', { ...options, revision }),
    compare: (revision, options = {}) => call('compare', { ...options, revision }),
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

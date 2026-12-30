import { readFileSync } from 'node:fs'
import { playback, readSession, writeSession } from './client.ts'

const usage = `node --import tsx server/cli.ts <command>
  compare <revision>                    Compare current draft with committed mix
  music <revision> [goal] [passes]       Analyze score and render candidates (0–8)
  read                                  Current session including notes and pending draft
  propose <revision> <edits> [label]    Stage one batch for A/B listening
  apply <revision> <edits> [label]      Commit a batch immediately
  accept|reject <revision>              Commit or discard the pending draft
  undo|redo <revision>                  Move through committed edits
  playback play|stop|original|preview [step]
  template chamber                      Print the acoustic ensemble patch
  modules [kind]                        List modules or get one module's ports and parameters
  listen <revision> [--propose|--preview|--compare] [--export] [--target -16] [--ceiling -1.5] [--passes 0..3] [--focus bass]
                                       Measure, adjust and re-render. No session writes without --propose.
  render <revision> [preview]           Export current project or draft to artifacts/

edits = a JSON array, its file path, or - for stdin. Steps are absolute sixteenths (0–127).
Read again after a conflict. Browser playback requires a click on Play first.`

async function main([command, arg, data, ...rest]: string[]) {
  if (!command || ['help', '--help', '-h'].includes(command)) return usage
  if (command === 'read' && arg === undefined) return readSession()
  if (command === 'template' && arg === 'chamber' && !data)
    return (await import('../src/chamber.ts')).chamberPatch()
  if (command === 'modules') {
    const { specs, inputs, outlet, taps } = await import('../src/patch.ts')
    if (!arg) return Object.keys(specs)
    if (!specs[arg]) throw Error('Unknown module')
    return {
      ...specs[arg],
      ...(await import('../src/sounds.ts')).soundInfo(arg),
      inputs: inputs(arg),
      outlet: outlet(arg),
      taps: taps(arg),
    }
  }
  if (command === 'playback' && arg && !rest.length)
    return playback(arg, data === undefined ? undefined : Number(data))
  const revision = Number(arg)
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error(usage)
  const author = 'CLI'
  switch (command) {
    case 'compare':
      return (await import('./render.ts')).analyzeStudio(revision, 'music', {}, true)
    case 'music': {
      const goal = data ?? 'balanced',
        budget = Number(rest[0] ?? 0)
      if (
        !['balanced', 'warm', 'clear', 'punch', 'natural'].includes(goal) ||
        !Number.isInteger(budget) ||
        budget < 0 ||
        budget > 8
      )
        throw Error(usage)
      return (await import('./render.ts')).analyzeStudio(revision, 'music', { goal, budget })
    }
    case 'listen': {
      const opts: Record<string, unknown> = { revision }
      const flags = data === undefined ? [] : [data, ...rest]
      const names = new Map([
        ['--target', 'targetLufs'],
        ['--ceiling', 'ceilingDb'],
        ['--passes', 'passes'],
        ['--focus', 'focus'],
      ])
      while (flags.length) {
        const flag = flags.shift()!
        if (flag === '--compare' || flag === '--propose' || flag === '--preview' || flag === '--export')
          opts[flag === '--export' ? 'exportPair' : flag.slice(2)] = true
        else {
          const key = names.get(flag)
          if (!key || !flags.length) throw Error(usage)
          const value = flags.shift()!
          opts[key] = key === 'focus' ? value : Number(value)
        }
      }
      const { listen, listenSchema } = await import('./render.ts')
      return listen(listenSchema.parse(opts), author)
    }
    case 'render':
      if (rest.length || (data !== undefined && data !== 'preview')) throw Error(usage)
      return (await import('./render.ts')).bounce(revision, data === 'preview')
    case 'apply':
    case 'propose': {
      if (!data) throw new Error(usage)
      const json = data.trimStart().startsWith('[') ? data : readFileSync(data === '-' ? 0 : data, 'utf8')
      const edits = (await import('../src/core.ts')).parseEdits(JSON.parse(json.trim()))
      return writeSession({ type: command, revision, author, edits, label: rest.join(' ') || undefined })
    }
    case 'undo':
    case 'redo':
    case 'accept':
    case 'reject':
      if (data !== undefined) throw new Error(usage)
      return writeSession({ type: command, revision, author })
    default:
      throw new Error(usage)
  }
}

try {
  const result = await main(process.argv.slice(2))
  console.log(typeof result === 'string' ? result : JSON.stringify(result))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

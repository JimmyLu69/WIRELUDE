import { readFileSync } from 'node:fs'
import { playback, readSession, writeSession, request } from './client.ts'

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
  timeline [bars]                       Empty band timeline as a production edit (1–1024 bars, default 8)
  render <revision> [preview] [--game] [--bars 40] [--intro 2] [--tail 4] [--processed] [--out folder]
                                       WAV with levels, or game ZIP. Intro in bars, tail in seconds.

edits = a JSON array, its file path, or - for stdin. Pattern steps 0–127. Timeline in sixteenths up to 16384 steps in 4/4, subject to a 20-minute limit.
Read again after a conflict. Browser playback requires a click on Play first.`

async function main([command, arg, data, ...rest]: string[]) {
  if (!command || ['help', '--help', '-h'].includes(command)) return usage
  if (command === 'timeline') {
    const bars = Number(arg ?? 8)
    if (data || !Number.isInteger(bars) || bars < 1 || bars > 1024) throw Error(usage)
    const { makeLane, makeClip } = await import('../src/production.ts')
    const lanes = (['rustykit', 'pickedbass', 'archtop', 'feltkeys'] as const).map((id, i) => ({
      ...makeLane(id),
      pan: [0, 0, -0.55, 0.45][i],
      volume: 0.72,
      clips: [{ ...makeClip(0, bars * 16), localNotes: true }],
    }))
    return [{ op: 'production', value: { master: [], timeline: { bars, lanes } } }]
  }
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
      const start = Date.now()
      const progress = setInterval(
        () => console.error('Analyzing audio · ' + Math.round((Date.now() - start) / 1000) + 's'),
        5000,
      )
      try {
        const result = budget
          ? await (await import('./render.ts')).analyzeStudio(revision, 'music', { goal, budget })
          : await request<object>('score-report', { revision, goal })
              .then((r) => ({ revision, ...r }))
              .catch(async (e) => {
                if (!/personal samples|Not found/i.test(e.message)) throw e
                return (await import('./render.ts')).analyzeStudio(revision, 'music', { goal, budget })
              })
        console.error(
          '100% Analysis complete · ' +
            (Date.now() - start) +
            ' ms' +
            ('analysisCache' in result ? ' · ' + result.analysisCache : ''),
        )
        return result
      } finally {
        clearInterval(progress)
      }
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
    case 'render': {
      const flags = data == null ? [] : [data, ...rest]
      const game: { bars?: number; introBars?: number; tailSeconds?: number; processed?: boolean } = {}
      let zip = false,
        out: string | undefined,
        preview = false
      while (flags.length) {
        const f = flags.shift()
        if (f === 'preview' || f === '--preview') preview = true
        else if (f === '--game') zip = true
        else if (f === '--processed') game.processed = true
        else if (f === '--out' && flags[0]) out = flags.shift()
        else if (f === '--bars' && flags.length) game.bars = Number(flags.shift())
        else if (f === '--intro' && flags.length) game.introBars = Number(flags.shift())
        else if (f === '--tail' && flags.length) game.tailSeconds = Number(flags.shift())
        else throw Error(usage)
      }
      if (!zip && Object.keys(game).length)
        throw Error('Use --game with --bars, --intro, --tail or --processed')
      return (await import('./render.ts')).bounce(revision, preview, {
        game: zip ? game : undefined,
        out,
        progress: (n, line) => console.error(n + '% ' + line),
      })
    }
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

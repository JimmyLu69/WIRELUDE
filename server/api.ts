import { readFileSync } from 'node:fs'
const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .version as string
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { conductor } from '../src/conductor.ts'
import { specs } from '../src/patch.ts'
import { z } from 'zod'
import { IDS, type Project } from '../src/types.ts'
import { Conflict, openStore } from './store.ts'
import { versions } from './versions.ts'
import { manageUpdate } from './updates.ts'

const ask = z
  .object({
    provider: z.enum(['codex', 'claude']),
    prompt: z.string().trim().min(1).max(4000),
    revision: z.number().int().nonnegative(),
    track: z.enum(IDS),
  })
  .strict()
const playback = z
  .object({
    command: z.enum(['play', 'stop', 'preview', 'original']),
    step: z.number().int().min(0).max(16383).optional(),
  })
  .strict()

interface Harness {
  getHarnesses(): Promise<unknown>
  askHarness(input: z.infer<typeof ask>, project: Project): Promise<unknown>
}

function json(res: ServerResponse, data: unknown, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new Error('Expected Content-Type application/json.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) throw new Error('Request exceeds 8 MiB.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export function createHandler(directory: string, web?: RequestListener, harness?: Harness): RequestListener {
  const store = openStore(directory)
  const history = versions(directory)
  // Reports never contain PCM. Private, draft and candidate renders bypass this endpoint.
  const reports = new Map<string, { work: Promise<object>; expires: number }>()
  let monitor: unknown = null
  let preferences: { at: number; roles: Record<string, string> } | undefined
  const clients = new Set<ServerResponse>()
  let analyzer: ServerResponse | undefined
  const pending = new Map<string, (error?: string, data?: unknown) => void>()
  let asking = false
  let lastMcp: { version: string; tools: number; at: number } | undefined
  function capabilities() {
    return { version: appVersion, tools: 41, lastMcp }
  }
  let game: { state: number; hp: number; phase: number; intensity: number; at: number } | undefined
  function broadcast(data: unknown, event?: string) {
    const message = (event ? `event: ${event}\n` : '') + `data: ${JSON.stringify(data)}\n\n`
    for (const client of clients) {
      if (client.writableLength > 2 * 1024 * 1024) client.destroy()
      else client.write(message)
    }
  }

  return async (req, res) => {
    const { host, origin } = req.headers
    // A local CLI sends no Origin. Browser requests, including the model endpoint, must stay same-origin.
    if (
      !host ||
      !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) ||
      (origin !== undefined && origin !== 'http://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      return json(res, { error: 'Local requests only.' }, 403)
    }
    const path = req.url?.split('?')[0] ?? '/'
    if (!path.startsWith('/api/')) {
      if (web) return web(req, res)
      return json(res, { error: 'Not found.' }, 404)
    }
    try {
      if (req.method === 'GET') {
        if (path === '/api/capabilities') return json(res, capabilities())
        if (path === '/api/game') return json(res, game && Date.now() - game.at < 5000 ? game : { state: -1 })
        if (path === '/api/versions') return json(res, history.list())
        if (path === '/api/preferences')
          return json(res, preferences && Date.now() - preferences.at < 60000 ? preferences.roles : {})
        if (path === '/api/monitor') return json(res, monitor)
        if (path === '/api/modules') return json(res, specs)
        if (path === '/api/session') return json(res, store.read())
        if (path === '/api/harnesses' && harness) return json(res, await harness.getHarnesses())
        if (path === '/api/analysis-link') {
          if (analyzer) return json(res, { error: 'Another tab is already measuring' }, 409)
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          res.write('event: ready\ndata: {}\n\n')
          analyzer = res
          const timer = setInterval(() => res.write(': ping\n\n'), 15000)
          res.on('close', () => {
            clearInterval(timer)
            if (analyzer === res) analyzer = undefined
            for (const finish of pending.values()) finish('Studio disconnected')
          })
          return
        }
        if (path === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store, no-transform',
            Connection: 'keep-alive',
          })
          clients.add(res)
          res.write(`data: ${JSON.stringify(store.read())}\n\n`)
          const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 20_000)
          res.on('close', () => {
            clearInterval(heartbeat)
            clients.delete(res)
          })
          return
        }
      }
      if (req.method === 'POST') {
        const studio = req.headers['x-wirelude'] === 'studio'
        if (
          path === '/api/updates' &&
          studio &&
          origin === 'http://' + host &&
          req.headers['sec-fetch-site'] === 'same-origin'
        ) {
          const data = z
            .object({ install: z.string().max(32).optional() })
            .strict()
            .parse(await readBody(req))
          return json(res, await manageUpdate(data.install))
        }
        if (path === '/api/score-report' && !origin) {
          const { revision, goal } = z
            .object({
              revision: z.number().int().nonnegative(),
              goal: z.enum(['balanced', 'warm', 'clear', 'punch', 'natural']),
            })
            .strict()
            .parse(await readBody(req))
          const { readOnlyAnalysis, rendererBuild } = await import('./render.ts')
          const build = await rendererBuild()
          const session = store.read()
          if (revision !== session.revision) throw Error('Stale revision')
          const key = JSON.stringify([revision, goal, build])
          for (const [k, r] of reports) if (r.expires < Date.now()) reports.delete(k)
          let entry = reports.get(key)
          const hit = !!entry
          if (!entry) {
            if (reports.size >= 5) reports.delete(reports.keys().next().value!)
            const next = { work: readOnlyAnalysis(session.project, goal), expires: Infinity }
            reports.set(key, next)
            next.work.then(
              () => {
                next.expires = Date.now() + 120000
              },
              () => {
                if (reports.get(key) === next) reports.delete(key)
              },
            )
            entry = next
          }
          const result = await entry.work
          if (build !== (await rendererBuild()) || revision !== store.read().revision)
            throw Error('Stale revision or changed renderer')
          return json(res, { ...result, analysisCache: hit ? 'hit' : 'miss' })
        }
        if (path === '/api/capabilities' && !origin) {
          const report = z
            .object({ version: z.string().max(40), tools: z.number().int().min(1).max(500) })
            .strict()
            .parse(await readBody(req))
          lastMcp = { ...report, at: Date.now() }
          return json(res, capabilities())
        }
        if (path === '/api/game/status' && studio) {
          const value = z
            .object({
              state: z.number().int().min(-1).max(4),
              phase: z.number().int().min(0).max(3),
              hp: z.number().min(0).max(1),
              intensity: z.number().min(0).max(1),
            })
            .strict()
            .parse(await readBody(req))
          game = { ...value, at: Date.now() }
          return json(res, { ok: true })
        }
        if (path === '/api/game' && !origin) {
          const data = z
            .object({
              state: z.number().int().min(0).max(4),
              intensity: z.number().min(0).max(1).optional(),
              hp: z.number().min(0).max(1).optional(),
            })
            .strict()
            .parse(await readBody(req))
          broadcast(data, 'game')
          return json(res, { listeners: clients.size })
        }
        if (path === '/api/performance' && !origin) {
          const cmd = z
            .object({
              revision: z.number().int(),
              action: z.enum(['freeze', 'restore']),
              lane: z.string().min(1).max(80),
            })
            .strict()
            .parse(await readBody(req))
          if (cmd.revision !== store.read().revision) throw Error('Stale revision')
          broadcast(cmd, 'performance')
          return json(res, {
            requested: cmd,
            listeners: clients.size,
            check: 'Read performance again to confirm frozen status and errorDb.',
          })
        }
        if (path === '/api/measure') {
          const task = z
            .object({
              revision: z.number().int(),
              mode: z.enum(['mix', 'listen', 'diagnose', 'music']),
              preview: z.boolean().optional(),
              compare: z.boolean().optional(),
              options: z.record(z.unknown()),
            })
            .strict()
            .parse(await readBody(req))
          if (!analyzer)
            throw Error(
              'Enable local sample analysis in Production → Mix lab in the browser holding these samples.',
            )
          if (pending.size) throw Error('An analysis is already pending')
          if (store.read().revision !== task.revision) throw new Conflict('Stale revision')
          const id = crypto.randomUUID()
          const finish = (error?: string, data?: unknown) => {
            clearTimeout(timer)
            pending.delete(id)
            if (res.destroyed) return
            if (store.read().revision !== task.revision) return json(res, { error: 'Stale analysis' }, 409)
            if (error) return json(res, { error }, 400)
            return json(res, data)
          }
          const timer = setTimeout(() => finish('Browser analysis timed out'), 290000)
          pending.set(id, finish)
          res.on('close', () => {
            clearTimeout(timer)
            pending.delete(id)
          })
          analyzer.write('data: ' + JSON.stringify({ ...task, id }) + '\n\n')
          return
        }
        if (path === '/api/measurement' && studio) {
          const { id, error, result } = z
            .object({ id: z.string(), error: z.string().optional(), result: z.unknown().optional() })
            .strict()
            .parse(await readBody(req))
          const finish = pending.get(id)
          if (!finish) throw Error('Measurement expired')
          finish(error, result)
          return json(res, { ok: true })
        }
        if (path === '/api/versions') {
          const input = await readBody(req)
          return json(res, history.handle(input, store.read()))
        }
        if (path === '/api/preferences' && studio) {
          const { roles } = z
            .object({
              roles: z.record(
                z.enum(['balanced', 'warm', 'clear', 'natural', 'punch']),
                z.enum([
                  'Producer',
                  'Composer',
                  'Arranger',
                  'Sound designer',
                  'Performer',
                  'Mix engineer',
                  'Mastering',
                ]),
              ),
            })
            .strict()
            .parse(await readBody(req))
          preferences = { at: Date.now(), roles }
          return json(res, { ok: true })
        }
        if (path === '/api/monitor' && studio) {
          const report = z
            .object({
              revision: z.number().int(),
              peak: z.number(),
              gaps: z.number(),
              underruns: z.number().optional(),
              economy: z.boolean().optional(),
              incidentCount: z.number().int().optional(),
              frameDiscontinuities: z.number().optional(),
              spikes: z.number().optional(),
              incidents: z
                .array(
                  z
                    .object({
                      at: z.number(),
                      gaps: z.number(),
                      underruns: z.number().optional(),
                      clock: z.number().optional(),
                    })
                    .strict(),
                )
                .max(8)
                .optional(),
              racks: z
                .array(
                  z
                    .object({
                      id: z.string().max(80),
                      mean: z.number(),
                      peak: z.number(),
                      invalid: z.number(),
                      stage: z.string().max(512),
                      stageMs: z.number(),
                      blocks: z.number(),
                      frozen: z.boolean(),
                      budgetPct: z.number(),
                      errorDb: z.number().optional(),
                    })
                    .strict(),
                )
                .max(128)
                .optional(),
              latencyMs: z.number().nonnegative().optional(),
              render: z
                .object({
                  mode: z.enum(['stems', 'print', 'graph', 'idle']),
                  stream: z
                    .object({
                      windows: z.number().int(),
                      cacheHits: z.number().int(),
                      late: z.number().int(),
                      errors: z.number().int(),
                    })
                    .optional(),
                  renders: z.number().int(),
                  changes: z.number().int(),
                })
                .optional(),
              clockResyncs: z.number(),
              reductionDb: z.number(),
              step: z.number(),
              playing: z.boolean(),
              warning: z.boolean(),
              level: z.number(),
              rate: z.number(),
            })
            .strict()
            .parse(await readBody(req))
          monitor = { ...report, received: Date.now() }
          return json(res, { ok: true })
        }
        if (path === '/api/action') {
          const input = await readBody(req)
          const before = store.read()
          const session = store.dispatch(input, studio)
          try {
            history.record(before, session)
          } catch (error) {
            console.error('Version backup failed', error)
          }
          broadcast(session)
          return json(res, session)
        }
        if (path === '/api/sync') {
          const pulse = z
            .object({
              bpm: z.number().min(60).max(180),
              beat: z.number().nonnegative().finite(),
              at: z.number().finite(),
              running: z.boolean(),
              source: z.enum(['master', 'midi', 'link']),
            })
            .strict()
            .parse(await readBody(req))
          broadcast(pulse, 'sync')
          return json(res, { listeners: clients.size })
        }
        if (path === '/api/level') {
          const value = z
            .object({ level: z.number().min(0).max(1) })
            .strict()
            .parse(await readBody(req))
          broadcast(value, 'level')
          return json(res, { listeners: clients.size })
        }
        if (path === '/api/playback') {
          const raw = await readBody(req)
          if ((raw as { command?: unknown } | null)?.command === 'samplePlayer') {
            const input = z
              .object({
                command: z.literal('samplePlayer'),
                id: z.string().min(1).max(128),
                address: z.enum(['/wheel/z', '/wheel/x', '/Fader/x']),
                value: z.number().finite(),
              })
              .strict()
              .parse(raw)
            broadcast(input, 'samplePlayer')
            return json(res, { listeners: clients.size })
          }
          const input = playback.parse(raw)
          if (input.command === 'preview' && !store.read().draft) throw new Conflict('No draft to preview.')
          const s = store.read()
          const p = input.command === 'preview' ? s.draft?.project : s.project
          if (
            (input.step ?? 0) >=
            (p?.production?.timeline ? conductor(p.production.timeline, p.bpm).span : 128)
          )
            throw Error('Playback step exceeds song length')
          broadcast(input, 'playback')
          return json(res, { listeners: clients.size })
        }
        if (path === '/api/branches' && harness) {
          if (!studio || !origin) return json(res, { error: 'Use the local studio for model requests.' }, 403)
          const input = ask
            .omit({ provider: true })
            .extend({ duet: z.boolean().optional(), quartet: z.boolean().optional() })
            .parse(await readBody(req))
          const current = store.read()
          if (current.revision !== input.revision || asking)
            throw new Conflict('Refresh the project and wait for any pending agents.')
          asking = true
          try {
            // Capture one base for both providers. Neither result replaces the active draft.
            const branches = await Promise.all(
              (input.duet && input.quartet
                ? (['codex', 'claude', 'codex', 'claude'] as const)
                : (['codex', 'claude'] as const)
              ).map(async (provider, index) => {
                try {
                  const { duet, quartet, ...prompt } = input
                  const role = (['drums', 'bass', 'lead', 'pad'] as const)[index]
                  const output = z.object({ label: z.string(), edits: z.array(z.unknown()).min(1) }).parse(
                    await harness.askHarness(
                      {
                        ...prompt,
                        provider,
                        ...(duet
                          ? {
                              track: role,
                              prompt:
                                prompt.prompt +
                                '\nOnly edit notes on ' +
                                role +
                                '. Use replace or transpose.',
                            }
                          : {}),
                      },
                      current.project,
                    ),
                  )
                  if (
                    duet &&
                    !output.edits.every(
                      (e) =>
                        z
                          .object({ op: z.enum(['replace', 'transpose']), track: z.literal(role) })
                          .safeParse(e).success,
                    )
                  )
                    throw Error('Use only ' + role + ' notes in this take')
                  const version = history.handle(
                    {
                      action: 'save',
                      revision: current.revision,
                      edits: output.edits,
                      label: output.label.slice(0, 100),
                      author: quartet ? provider + ' · ' + role : provider,
                    },
                    current,
                  )
                  return { provider, role, version }
                } catch (e) {
                  return { provider, error: e instanceof Error ? e.message : 'Agent unavailable' }
                }
              }),
            )
            return json(res, { branches })
          } finally {
            asking = false
          }
        }
        if (path === '/api/ask' && harness) {
          if (!studio || !origin) return json(res, { error: 'Use the local studio for model requests.' }, 403)
          const input = ask.parse(await readBody(req))
          const current = store.read()
          if (input.revision !== current.revision)
            throw new Conflict('Project changed. Read the session again.')
          if (asking) throw new Conflict('An agent is already working on this project.')
          asking = true
          try {
            const reply = await harness.askHarness(input, current.project)
            if (input.revision !== store.read().revision)
              throw new Conflict('Project changed while the agent was working.')
            return json(res, reply)
          } finally {
            asking = false
          }
        }
      }
      return json(res, { error: 'Unknown endpoint.' }, 404)
    } catch (error) {
      const message =
        error instanceof z.ZodError
          ? error.issues
              .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(' '))
              .join('. ')
          : error instanceof Error
            ? error.message
            : 'Invalid request.'
      return json(res, { error: message }, error instanceof Conflict ? 409 : 400)
    }
  }
}

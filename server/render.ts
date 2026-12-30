import { chromium, type Page } from 'playwright'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { request, readSession, writeSession } from './client.ts'
import { conductor } from '../src/conductor.ts'
import { validateProject } from '../src/core.ts'
import { stepsFor } from '../src/patch.ts'
import { sampleIds } from '../src/samples.ts'
import { productionSamples } from '../src/production.ts'

import { z } from 'zod'
import { IDS, type Project } from '../src/types.ts'
import { songClock } from '../src/songClock.ts'
import type { MixReport } from '../src/mix-feedback.ts'

export const listenSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    targetLufs: z.number().min(-30).max(-10).optional(),
    ceilingDb: z.number().min(-9).max(-1.2).optional(),
    passes: z.number().int().min(0).max(3).optional(),
    focus: z.enum(IDS).optional(),
    preview: z.boolean().optional(),
    compare: z.boolean().optional(),
    propose: z.boolean().optional(),
    exportPair: z.boolean().optional(),
  })
  .strict()

const root = fileURLToPath(new URL('../', import.meta.url))

async function sessionFor(revision: number, preview: boolean, propose = false) {
  const s = await readSession()
  if (s.revision !== revision) throw Error('Read the current revision before rendering')
  if (preview && !s.draft) throw Error('No draft to measure')
  if (propose && s.draft) throw Error('Review the existing draft before proposing a mix')
  const p = validateProject(preview ? s.draft?.project : s.project)
  const personal =
    !!p.production?.timeline?.lanes.some((l) => l.pack && !l.frozen) ||
    productionSamples(p).length > 0 ||
    !!p.patch?.nodes.some((n) => !n.bypass && sampleIds(n).length)
  if (p.patch?.nodes.some((n) => !n.bypass && ['plugin', 'input'].includes(n.kind)))
    throw Error('Record or bypass live sources first.')
  const seconds = p.production?.timeline
    ? conductor(p.production.timeline, p.bpm).duration
    : (songClock(p.patch)?.duration ?? (stepsFor(p.patch) * 15) / p.bpm)
  if (seconds > 1200)
    throw Error('Agent WAV export is limited to twenty minutes. Use the studio for longer projects.')
  return { p, seconds, personal }
}
async function withRenderer<T>(work: (tab: Page) => Promise<T>) {
  const html = join(root, 'dist', 'index.html')
  const index = await readFile(html, 'utf8').catch(() => {
    throw Error('Run npm run build to prepare the renderer.')
  })
  const script = index.match(/<script [^>]*src="(\/assets\/[\w-]+\.js)"/)?.[1]
  if (!script) throw Error('Missing studio player. Rebuild the studio.')
  const bundle = await readFile(join(root, 'dist', script.slice(1)))
  let browser
  for (const channel of [...new Set([process.env.BROWSER || 'chrome', 'msedge', 'chromium', undefined])]) {
    try {
      browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] })
      break
    } catch {
      /* next browser */
    }
  }
  if (!browser) throw Error('Headless render requires Chrome, Edge or Playwright Chromium.')
  try {
    const tab = await browser.newPage({ offline: true })
    tab.setDefaultTimeout(60000)
    // The portable HTML embeds every recording. Load only the requested banks
    // from the same build, inside an offline origin with a closed asset list.
    const origin = 'http://localhost'
    await tab.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname
      if (
        url.origin !== origin ||
        !/^\/(index\.html|mark\.svg|assets\/[\w-]+\.(js|css|woff2?)|instruments\/[a-z]+\.ogg)$/.test(path)
      )
        return route.abort()
      // Pin a matched HTML/JS pair. The render entry needs no CSS, fonts or editor assets.
      if (path === '/index.html')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><meta charset="UTF-8"><div id="root"></div><script type="module" src="' +
            script +
            '"></script>',
        })
      if (path === script) return route.fulfill({ contentType: 'text/javascript', body: bundle })
      const file = join(root, 'dist', path.slice(1))
      await route.fulfill({ path: file }).catch(() => route.abort())
    })
    await tab.addInitScript(() => Object.assign(window, { __WIRELUDE_PORTABLE__: true }))
    await tab.goto(origin + '/index.html#render', { waitUntil: 'commit', timeout: 12000 })
    await tab.waitForFunction(() => Object.hasOwn(window, 'renderWirelude'), undefined, { timeout: 15000 })
    return await work(tab)
  } finally {
    await browser.close()
  }
}

// Six read-only views can share one analysis. Never cache private audio, drafts or trial renders.
let recent: { key: string; at: number; report: object } | undefined
export async function analyzeStudio(
  revision: number,
  mode: 'mix' | 'diagnose' | 'music',
  options: object = {},
  compare = false,
) {
  const { p, personal } = await sessionFor(revision, false)
  const other = compare ? await sessionFor(revision, true) : undefined
  if (personal || other?.personal) {
    const report = await request<object>('measure', { mode, revision, options, compare })
    if ((await readSession()).revision !== revision) throw Error('Stale revision after measurement')
    return { revision, ...report }
  }
  if (other) options = { ...options, compareWith: other.p }
  const key =
    !compare && mode === 'music' && 'budget' in options && options.budget === 0
      ? JSON.stringify([revision, p, options, (await stat(join(root, 'dist', 'index.html'))).mtimeMs])
      : ''
  if (key && recent?.key === key && Date.now() - recent.at < 30000) return { revision, ...recent.report }
  const result = await withRenderer((tab) =>
    tab.evaluate(
      async ({ p, mode, options }) => {
        const run = (
          window as Window & { studioAnalysis?: (p: Project, mode: string, opts: object) => Promise<object> }
        ).studioAnalysis
        if (!run) throw Error('Rebuild the studio')
        return run(p, mode, options)
      },
      { p, mode, options },
    ),
  )
  if ((await readSession()).revision !== revision) throw Error('Stale revision after analysis')
  if (key) recent = { key, report: result, at: Date.now() }
  return { revision, ...result }
}

export async function bounce(revision: number, preview = false) {
  const { p, seconds, personal } = await sessionFor(revision, preview)
  if (personal) throw Error('Export private audio in the studio')
  return withRenderer(async (tab) => {
    const base64 = await tab.evaluate(async (project) => {
      const render = (window as Window & { renderWirelude?: (p: unknown) => Promise<string> }).renderWirelude!
      return render(project)
    }, p)
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.length < 48) throw Error('Invalid WAV output')
    let sum = 0,
      peak = 0
    for (let i = 44; i < bytes.length; i += 2) {
      const x = bytes.readInt16LE(i) / 32768
      sum += x * x
      peak = Math.max(peak, Math.abs(x))
    }
    const directory = join(root, 'artifacts')
    await mkdir(directory, { recursive: true })
    const file = join(
      directory,
      'wirelude-r' + revision + '-' + (preview ? 'draft' : 'main') + '-' + randomUUID().slice(0, 8) + '.wav',
    )
    await writeFile(file, bytes, { flag: 'wx' })
    return {
      revision,
      preview,
      file,
      seconds,
      sampleRate: 48000,
      channels: 2,
      peak,
      rms: Math.sqrt(sum / ((bytes.length - 44) / 2)),
    }
  })
}

export async function listen(input: z.input<typeof listenSchema>, author: string) {
  const {
    revision,
    preview = false,
    propose = false,
    compare = false,
    ...options
  } = listenSchema.parse(input)
  if (compare && (preview || propose || options.focus || options.passes))
    throw Error('Use compare alone with an existing draft, optionally with exportPair')
  if (propose && (preview || options.passes === 0))
    throw Error('A proposal requires the committed mix and at least one check')
  const { p, personal } = await sessionFor(revision, preview, propose)
  const other = compare ? await sessionFor(revision, true) : undefined
  const compareWith = other?.p
  if ((personal || other?.personal) && options.exportPair) throw Error('Export private audio in the studio')
  const result =
    personal || other?.personal
      ? await request<{ report: MixReport; a?: string; b?: string }>('measure', {
          mode: 'listen',
          revision,
          preview,
          compare,
          options,
        })
      : await withRenderer((tab) =>
          tab.evaluate(
            async ({ p, options }) => {
              const fn = (
                window as Window & {
                  listenWirelude?: (
                    p: Project,
                    o: unknown,
                  ) => Promise<{ report: MixReport; a?: string; b?: string }>
                }
              ).listenWirelude
              if (!fn) throw Error('Rebuild the WIRELUDE renderer with npm run build')
              return fn(p, options)
            },
            { p, options: { ...options, compareWith } },
          ),
        )
  const { report } = result
  if ((await readSession()).revision !== revision)
    throw Error('Session changed during mix check. Read again.')
  const files: string[] = []
  if (result.a && result.b) {
    const directory = join(root, 'artifacts')
    await mkdir(directory, { recursive: true })
    const prefix = 'mix-r' + revision + '-' + randomUUID().slice(0, 8)
    for (const [suffix, audio] of [
      ['A', result.a],
      ['B', result.b],
    ]) {
      const file = join(directory, prefix + '-' + suffix + '.wav')
      await writeFile(file, Buffer.from(audio, 'base64'), { flag: 'wx' })
      files.push(file)
    }
  }
  const staged =
    propose && report.edits.length
      ? await writeSession({ revision, type: 'propose', label: 'Mix check', edits: report.edits, author })
      : null
  return {
    revision: staged?.revision ?? revision,
    measuredRevision: revision,
    staged: !!staged,
    preview,
    files,
    ...report,
  }
}

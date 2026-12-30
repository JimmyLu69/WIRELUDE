import { chromium, type Page } from 'playwright'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdir, writeFile, access } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { readSession, writeSession } from './client.ts'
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
  if (
    productionSamples(p).length ||
    p.patch?.nodes.some(
      (n) => !n.bypass && (sampleIds(n).length || n.kind === 'plugin' || n.kind === 'input'),
    )
  )
    throw Error('Render from the studio for browser samples. Record or bypass live sources first.')
  const seconds = p.production?.timeline
    ? (p.production.timeline.bars * 240) / p.bpm
    : (songClock(p.patch)?.duration ?? (stepsFor(p.patch) * 15) / p.bpm)
  if (seconds > 90)
    throw Error('Agent WAV export is limited to 90 seconds. Use the studio for longer projects.')
  return { p, seconds }
}
async function withRenderer<T>(work: (tab: Page) => Promise<T>) {
  const html = join(root, 'dist', 'Wirelude.html')
  await access(html).catch(() => {
    throw Error('Run npm run build to prepare the renderer.')
  })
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
    await tab.goto(pathToFileURL(html).href + '#render')
    await tab.waitForFunction(() => Object.hasOwn(window, 'renderWirelude'), undefined, { timeout: 8000 })
    return await work(tab)
  } finally {
    await browser.close()
  }
}

export async function analyzeStudio(revision: number, mode: 'mix' | 'diagnose', options: object = {}) {
  const { p } = await sessionFor(revision, false)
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
  return { revision, ...result }
}

export async function bounce(revision: number, preview = false) {
  const { p, seconds } = await sessionFor(revision, preview)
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
  const { p } = await sessionFor(revision, preview, propose)
  const compareWith = compare ? (await sessionFor(revision, true)).p : undefined
  const result = await withRenderer((tab) =>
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

import { chromium } from 'playwright'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdir, writeFile, access } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { readSession } from './client.ts'
import { validateProject } from '../src/core.ts'
import { stepsFor } from '../src/patch.ts'
import { sampleIds } from '../src/samples.ts'

const root = fileURLToPath(new URL('../', import.meta.url))

export async function bounce(revision: number, preview = false) {
  const s = await readSession()
  if (s.revision !== revision) throw Error('Read the current revision before rendering')
  const p = validateProject(preview ? s.draft?.project : s.project)
  if (
    p.patch?.nodes.some(
      (n) => !n.bypass && (sampleIds(n).length || n.kind === 'plugin' || n.kind === 'input'),
    )
  )
    throw Error('Render from the studio for browser samples. Record or bypass live sources first.')
  const seconds = (stepsFor(p.patch) * 15) / p.bpm
  if (seconds > 90)
    throw Error('Agent WAV export is limited to 90 seconds. Use the studio for longer projects.')
  const html = join(root, 'dist', 'Wirelude.html')
  await access(html).catch(() => {
    throw Error('Run npm run build to prepare the renderer.')
  })
  let browser
  for (const channel of ['chrome', 'msedge', undefined]) {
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
  } finally {
    await browser.close()
  }
}

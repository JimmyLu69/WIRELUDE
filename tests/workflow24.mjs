import { changes } from '../src/cherry.ts'
import { connect } from '../sdk/wirelude.mjs'
import { chromium } from 'playwright'
import { mkdtemp, readFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHandler } from '../server/api.ts'

const dir = await mkdtemp(join(tmpdir(), 'wirelude-v24-'))
await mkdir('artifacts', { recursive: true })
const server = createServer(
  createHandler(dir, async (req, res) => {
    const name = req.url === '/' ? 'index.html' : req.url.slice(1)
    if (!/^[a-zA-Z0-9.\/_-]+$/.test(name) || name.includes('..')) return res.writeHead(404).end()
    try {
      const bytes = await readFile(join('dist', name))
      res.setHeader(
        'Content-Type',
        name.endsWith('.js')
          ? 'text/javascript'
          : name.endsWith('.css')
            ? 'text/css'
            : name.endsWith('.html')
              ? 'text/html'
              : 'application/octet-stream',
      )
      res.end(bytes)
    } catch {
      res.writeHead(404).end()
    }
  }),
).listen(0, '127.0.0.1')
await once(server, 'listening')
const root = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1420, height: 900 } })
const errors = []
page.setDefaultTimeout(15000)
page.on('pageerror', (e) => errors.push(e.message))

try {
  const port = server.address().port
  assert.notEqual(port, 4317)
  const m = await connect({ port })
  try {
    const { initialSong } = await import('../src/production.ts')
    const base = await m.read()
    await m.propose(base.revision, 'Notes', [
      { op: 'transpose', track: 'lead', from: 0, to: 16, semitones: 1 },
    ])
    const coarse = await m.call('review')
    const fine = await m.call('review', { notes: true })
    assert.equal(coarse.changes.length, 1)
    assert(fine.changes.length > 2)
    await m.call('keep', { revision: fine.revision, ids: [fine.changes[0].id] })
    await m.call('undo', { revision: (await m.read()).revision })
    const restored = await m.read()
    const p = restored.project
    const timeline = initialSong(p)
    await m.call('apply', {
      revision: restored.revision,
      label: 'QA fixture',
      edits: [{ op: 'production', value: { timeline, master: [] } }],
    })
    const st = await m.read()
    const prompt = '保留主旋律，给最后四小节的鼓做三个版本'
    const branch = await m.call('branch', {
      revision: st.revision,
      label: 'Drum option',
      author: 'Agent A',
      brief: prompt,
    })
    assert.equal(branch.branches.length, 3)
    console.log(
      'versions created',
      branch.branches.map((r) => r.label),
    )
    const id = branch.branches[0].id
    const merge = await m.call('versions', { id, merge: true })
    assert.equal(merge.conflicts.length, 0)
    const scoped = await m.call('create_variations', {
      revision: st.revision,
      parts: ['drums'],
      section: 'chorus',
      preserveMelody: true,
    })
    assert(scoped.plans.length)
    await m.propose(st.revision, 'chorus', scoped.plans[0].edits)
    const review = await m.call('review')
    assert(review.changes.length > 0 && review.changes.every((c) => c.track === 'drums' && c.step >= 128))
    await m.call('reject', { revision: review.revision })
    console.log('MCP scoped chorus and review OK')
    await page.goto(root + '/#production')
    const ui = page.locator('.wl-production')
    const button = (name) => ui.getByRole('button', { name, exact: true }).first()
    await button('Versions').click()
    await ui.locator('input[maxlength="400"]').fill(prompt)
    await button('Create variations × 3').click()
    await ui
      .getByText(/主旋律.*layers/)
      .first()
      .waitFor()
    await ui.locator('progress').waitFor({ state: 'hidden' })
    const list = await m.call('versions', {})
    assert(list.versions.filter((a) => a.parent).length >= 6)
    assert.deepEqual((await m.read()).project, st.project)
    console.log('UI local branches OK', errors)
    await ui
      .getByText(/主旋律.*layers/)
      .first()
      .click()
    await button('Listen').click()
    await ui.locator('progress').waitFor({ state: 'hidden', timeout: 30000 })
    await button('Merge changes').click()
    await page.locator('.agent .changes input').first().waitFor()
    const diff = await m.call('review')
    assert(diff.changes.length && diff.changes.every((c) => c.track === 'drums' && c.step >= 192))
    const one = diff.changes[0]
    await m.call('keep', { revision: diff.revision, ids: [one.id] })
    const applied = await m.read()
    const local = applied.project.production.timeline.lanes[0].clips[1].patternNotes
    assert.deepEqual(Object.keys(local), ['drums'])
    const count = changes(st.project, applied.project)
    assert.equal(count.length, 1)
    await m.call('undo', { revision: applied.revision })
    assert.deepEqual((await m.read()).project, st.project)
    assert.deepEqual(errors, [])
    console.log('preview, merge, keep one note, undo OK')
  } finally {
    await m.close()
  }
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
}

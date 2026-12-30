import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connect } from '../sdk/wirelude.mjs'
import { address, zones } from '../src/packs.ts'

// The caller owns an isolated temporary HTTP studio with an uncommitted blind-test take.
export async function verifyClients(page, port, get) {
  const a = await connect({ port, name: 'Reviewer' })
  let b
  try {
    b = await connect({ port, name: 'Arranger' })
    const current = await a.read()
    assert.ok(current.draft)
    const pair = await b.compare(current.revision)
    assert.ok(pair.comparison.gainsDb.every((db) => db <= 0))
    await b.call('reject', { revision: current.revision })
    const { revision, project } = await get()
    await assert.rejects(() => a.improve(current.revision), /revision/i)
    await assert.rejects(() => a.compare(revision), /draft/i)
    for (const aspect of ['harmony', 'melody', 'groove', 'arrangement', 'timbre', 'emotion']) {
      const view = await a.analyze(aspect, revision)
      assert.equal(view.revision, revision)
      assert.ok(view[aspect])
    }
    const outline = await b.analyzeStructure(revision)
    assert.ok(outline.music.phrases.length)
    assert.ok((await a.checkPlayability(revision)).transitions)
    const proposed = await b.createVariations(revision, { from: 0, to: 16, seed: 3 })
    assert.equal(proposed.verified, false)
    assert.equal((await get()).revision, revision)
    const instruments = await a.call('instruments', { pack: 'tenorSax', pitch: 60, style: 'breath' })
    assert.equal(instruments.sample, 'vibrato')
    const performance = await b.call('performance', { revision })
    assert.equal(performance.revision, revision)
    const director = await a.direct(revision, 'Create variations', true)
    assert(director.trials.length > 0 && director.trials.length <= 3 && director.plan.length)
    assert(director.trials.every((x) => x.edits.length && x.report.peak < 5 && !x.project))
    const loop = await a.feedbackLoop(revision)
    assert(Number.isFinite(loop.before.lufs) && Number.isFinite(loop.before.peak))
    assert(Array.isArray(loop.edits) && typeof loop.approved === 'boolean')
    if (loop.approved)
      assert(loop.after && (loop.delta.changed || loop.restoredHeadroom) && loop.edits.length)
    await assert.rejects(() => b.improve(revision, { feedbackLoop: true, only: ['bass'] }), /alone/)
    const erhu = await a.instruments({ pack: 'erhuCC0', pitch: 69, style: 'staccato' })
    assert.equal(erhu.sample, 'staccato')
    assert.equal(erhu.library.recordings, 170)
    console.log(
      'MCP round-trip listening (LUFS)',
      loop.before.lufs,
      loop.after?.lufs,
      loop.approved,
      'erhu',
      erhu.sample,
    )
    assert.deepEqual((await get()).project, project)
    const phrase = await b.call('improve', { revision, development: true, budget: 3 })
    assert.ok(phrase.score.music.arc.length)
    assert.ok(phrase.trials.every((t) => t.levelMatchedDeltaDb.length === phrase.score.sections.length))
    const critique = await a.critique(revision)
    assert.equal(critique.roles.length, 8)
    const result = await b.improve(revision, {
      goal: 'natural',
      budget: 3,
      only: [project.production.timeline.lanes[0].id],
    })
    assert.ok(result.trials.length && result.trials.length <= 3)
    assert.deepEqual((await get()).project, project)
    assert.equal((await a.read()).revision, revision)
    const trial = result.trials.find((t) => t.safe && t.edits.length)
    assert.ok(trial)
    await a.propose(revision, 'Scoped audition', trial.edits)
    await assert.rejects(() => b.propose(revision, 'Concurrent', trial.edits), /review/i)
    const draft = await b.read()
    assert.ok(draft.draft)
    assert.ok((await b.compare(draft.revision)).comparison.draftSafe)
    await b.call('reject', { revision: draft.revision })
    assert.deepEqual((await get()).project, project)
    console.log(
      'Two independent MCP clients, six views, critique, bounded improvement, compare, stale and draft checks OK',
    )
    const dir = process.env.WIRELUDE_PACK_DIR
    if (!dir) return
    const hashes = new Map(zones('grand').map((z) => [address('grand', z.file[0]), z.file[1]]))
    let loads = 0
    await page.route('https://raw.githubusercontent.com/**', async (route) => {
      const hash = hashes.get(route.request().url())
      if (!hash) return route.abort()
      const body = await readFile(join(dir, hash))
      loads++
      await route.fulfill({
        body,
        contentType: 'audio/flac',
        headers: { 'Access-Control-Allow-Origin': '*' },
      })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('http://127.0.0.1:' + port + '/#production')
    await page.reload()
    const ui = page.locator('.wl-production')
    await ui.locator('nav button').nth(0).click()
    const shelf = ui.locator('.wl-packs')
    if (!(await shelf.evaluate((el) => el.open))) await shelf.locator(':scope > summary').click()
    await shelf.getByRole('checkbox', { name: 'On demand' }).check()
    await shelf.getByRole('button', { name: 'Use instrument' }).click()
    await page.waitForFunction(async () =>
      (await (await fetch('/api/session')).json()).project.production.timeline.lanes.some(
        (l) => l.pack === 'grand',
      ),
    )
    const playing = await b.read()
    await assert.rejects(() => a.analyze('timbre', playing.revision), /sample analysis/i)
    assert.equal(loads, 0)
    await ui.getByRole('button', { name: 'Coach', exact: true }).first().click()
    const share = ui.getByRole('checkbox', { name: /Allow local MCP sample analysis/ })
    await share.check()
    await ui.getByText('Connected', { exact: true }).first().waitFor()
    const detail = await a.analyze('timbre', playing.revision)
    assert.ok(detail.timbre.brightness > 0 && loads > 0)
    assert.ok(!JSON.stringify(detail).includes('data:audio'))
    const first = loads
    const repeat = await b.analyze('timbre', playing.revision)
    assert.equal(loads, first)
    assert.equal(detail.timbre.brightness, repeat.timbre.brightness)
    await share.uncheck()
    assert.deepEqual((await a.read()).project, playing.project)
    console.log('Linked browser pack measurements, consent and cached replay OK', first)
  } finally {
    if (b) await b.close()
    await a.close()
  }
}

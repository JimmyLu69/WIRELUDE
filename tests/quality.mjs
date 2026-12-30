import { build } from 'esbuild'
import { chromium } from 'playwright'
import { writeFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const code = await build({
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {challenge,challenges} from './src/challenges.ts'
import {musicReview} from './src/music-critic.ts'
import {applyEdits} from './src/core.ts'
import {scoreMap,harmony} from './src/score-map.ts'
import {recognize} from './tests/recognition.mjs'
import {printMix} from './src/mix-feedback.ts'
import {renderSong,clearVoiceCache} from './src/song-render.ts'
window.quality={recognize,harmony,challenge,challenges,musicReview,applyEdits,scoreMap,printMix,renderSong,clearVoiceCache}`,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage()
  await page.route('https://quality.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>Quality</title>' }),
  )
  await page.goto('https://quality.test/')
  await page.context().setOffline(true)
  await page.addScriptTag({ content: code.outputFiles[0].text })
  const rows = []
  const tasks = await page.evaluate(() => window.quality.challenges)
  assert.equal(tasks.length, 100)
  const recognition = await page.evaluate(() => window.quality.recognize(window.quality))
  console.log(JSON.stringify(recognition))
  for (const task of tasks) {
    const row = await page.evaluate(async (task) => {
      const { challenge, musicReview, applyEdits, scoreMap, renderSong, clearVoiceCache } = window.quality
      const require = (ok, what) => {
        if (!ok) throw Error(what)
      }
      try {
        const { project: p, options: o } = challenge(task),
          initial = JSON.stringify(p)
        const { lanes } = p.production.timeline
        clearVoiceCache()
        const start = performance.now()
        const wav = await renderSong(p)
        const offline = (wav.duration * 1000) / Math.max(0.01, performance.now() - start)
        const warmAt = performance.now()
        await renderSong(p)
        const warm = (wav.duration * 1000) / Math.max(0.01, performance.now() - warmAt)
        const check = await musicReview(p, o)
        require(JSON.stringify(p) === initial, 'mutated baseline')
        require(check.roles.length === 8 && check.trials.length <= o.budget, 'budget')
        require(check.score.sections.length === p.production.timeline.bars, 'form')
        require(!check.score.partial, 'coverage')
        const silent = task.fixture === 'silence'
        require(silent
          ? check.before.integratedLufs === null
          : check.before.integratedLufs !== null, 'measurement')
        if (task.fixture === 'locked' || silent)
          require(check.edits.length === 0 && check.trials.length === 0, 'abstention')
        else require(check.trials.length > 0, 'no trial')
        if (task.fixture === 'bars') require(check.score.sections[1].repeatOf === 1, 'recurrence')
        if (lanes.some((l) => l.from === 'drums') && !silent)
          require(check.score.music.groove.kicks > 0, 'groove')
        if (task.fixture === 'drums') require(!check.score.inferredKey, 'drums are unpitched')
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
        for (const trial of check.trials) {
          if (trial.accepted) require(trial.safe && trial.musicalDelta > 0, 'invalid win')
          if (!trial.edits.length) continue
          const after = applyEdits(p, trial.edits)
          for (const [i, l] of lanes.entries()) {
            const a = after.production.timeline.lanes[i]
            if (l.locked || (o.only && !o.only.includes(l.id))) require(same(l, a), 'protected lane')
            if (o.to) {
              require(same(
                l.clips[0].notes.filter((n) => n.step >= o.to),
                a.clips[0].notes.filter((n) => n.step >= o.to),
              ), 'range')
            }
            require(same(
              l.clips.map((c) => c.notes.map((n) => n.pitch)),
              a.clips.map((c) => c.notes.map((n) => n.pitch)),
            ), 'pitch preservation')
          }
          if (o.only || o.to || lanes.some((l) => l.locked))
            require(same(after.production.master, p.production.master), 'master lock')
        }
        const selected = check.edits.length > 0
        if (selected) {
          const after = applyEdits(p, check.edits),
            score = scoreMap(after)
          require(score.sections.length === check.score.sections.length, 'length')
          require(check.best.inputPeakDbtp <= -1.48 &&
            !check.best.overloadFrames &&
            !check.best.clippedSamples, 'postcondition')
          require(!same(p.production.timeline, after.production.timeline) ||
            after.production.master.some((f) => f.kind !== 'trim'), 'gain only')
        }
        const winner = check.trials.findLast((t) => t.accepted)
        return {
          id: task.id,
          pass: true,
          selected,
          role: winner?.role ?? null,
          delta: winner?.musicalDelta ?? 0,
          stop: check.stop,
          rounds: check.trials.length,
          rejectedUnsafe: check.trials.filter((t) => !t.safe).length,
          lufs: check.best.integratedLufs,
          peak: check.best.inputPeakDbtp,
          ms: check.elapsedMs,
          warm: Math.round(warm * 10) / 10,
          offline: Math.round(offline * 10) / 10,
        }
      } catch (e) {
        return { id: task.id, pass: false, error: String(e) }
      }
    }, task)
    rows.push(row)
    if (!row.pass || rows.length % 10 === 0) console.log(JSON.stringify(row))
  }
  const good = rows.filter((r) => r.pass)
  const pct = (key, q) => good.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(q * (good.length - 1))]
  const byGoal = Object.fromEntries(
    [...new Set(tasks.map((t) => t.goal))].map((goal) => {
      const slice = good.filter((t) => t.id.startsWith(goal + '-'))
      const found = slice.filter((t) => t.selected)
      return [
        goal,
        {
          eligible: slice.filter((t) => t.rounds).length,
          selected: found.length,
          meanDelta: found.length
            ? Number((found.reduce((n, v) => n + v.delta, 0) / found.length).toFixed(4))
            : null,
        },
      ]
    }),
  )
  const summary = {
    version,
    browser: browser.version(),
    tasks: rows.length,
    passed: good.length,
    eligible: good.filter((r) => r.rounds > 0).length,
    selected: good.filter((r) => r.selected).length,
    rejectedUnsafe: good.reduce((n, r) => n + r.rejectedUnsafe, 0),
    p50ms: pct('ms', 0.5),
    p99ms: pct('ms', 0.99),
    warmMedian: pct('warm', 0.5),
    offlineMedian: pct('offline', 0.5),
    offlineMin: pct('offline', 0),
    humanVotes: 0,
    preference: null,
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile(
    process.argv[2] || 'artifacts/quality.json',
    JSON.stringify({ summary, recognition, byGoal, rows }, null, 2) + '\n',
  )
  console.log(JSON.stringify(summary))
  assert.equal(good.length, 100)
  assert.ok(summary.selected > 0)
  for (const group of Object.values(recognition)) assert.deepEqual(group.errors, [])
} finally {
  await browser.close()
}

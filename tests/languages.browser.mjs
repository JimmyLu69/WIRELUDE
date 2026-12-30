// Exercise the bundled, file:// player in a fresh browser profile. The real
// project, history, language preference and running studio stay untouched.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const locales = [
  'zh-Hans',
  'zh-Hant',
  'ja',
  'ko',
  'fr',
  'es',
  'pt',
  'de',
  'nl',
  'pl',
  'ar',
  'he',
  'id',
  'yue',
  'vi',
  'bn',
  'th',
  'hi',
  'en',
]
const read = (code) =>
  JSON.parse(readFileSync(new URL('../src/locales/' + code + '.json', import.meta.url), 'utf8')).map((line) =>
    line.split('|'),
  )
const source = read('en')
function dictionary(code) {
  const rows = read(code)
  assert.deepEqual(
    rows.map((r) => r.length),
    source.map((r) => r.length),
    code + ' dictionary shape',
  )
  const words = rows.flat()
  assert.ok(
    words.every((word) => word.trim()),
    code + ' has empty UI text',
  )
  return Object.fromEntries(source.flat().map((key, i) => [key, words[i]]))
}

const channel = process.env.BROWSER || process.env.WIRELUDE_BROWSER || 'chrome'
const file = pathToFileURL(resolve(process.env.WIRELUDE_LAYOUT_HTML || 'dist/Wirelude.html')).href
const desktop = { width: 1440, height: 960 }
const mobile = { width: 390, height: 844 }
const browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true, viewport: desktop, locale: 'en-US' })
  page.setDefaultTimeout(5500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/i.test(r.url())) errors.push('Unexpected network request ' + r.url())
  })
  const picker = page.locator('select#studio-language')
  const menu = page.locator('.project-open')
  const openMenu = async () => {
    if (!(await picker.isVisible())) await menu.click()
    await picker.waitFor()
  }
  const closeMenu = async () => {
    if (await picker.isVisible()) await menu.click()
    await picker.waitFor({ state: 'hidden' })
  }
  const settle = () =>
    page.evaluate(async () => {
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    })
  const saved = () => page.evaluate(() => localStorage.getItem('wirelude.portable.v1:' + location.pathname))
  async function translated(code, t) {
    await page.locator('.lanes').waitFor()
    await page.waitForFunction((code) => localStorage.getItem('wirelude.language') === code, code)
    await settle()
    const { lang, dir } = await page.locator('html').evaluate((html) => ({ lang: html.lang, dir: html.dir }))
    assert.ok(lang === code || lang.startsWith(code + '-'), code + ' html.lang was ' + lang)
    assert.equal(dir, ['he', 'ar'].includes(code) ? 'rtl' : 'ltr', code + ' document direction')
    assert.equal(await page.locator('.transport-buttons .play').getAttribute('aria-label'), t.Play, code)
    assert.equal((await page.locator('.view-mode h2').textContent()).trim(), t.Arrangement, code)
    assert.equal(await page.locator('.lane').count(), 4)
    assert.equal(await page.locator('.readouts input[type=number]').inputValue(), '137')
  }
  async function layout(code, view) {
    await settle()
    const metrics = await page.evaluate((view) => {
      const outside = []
      const module = document.querySelector('.modules .module')
      if (module && module.offsetWidth < 145) outside.push(['module width', module.offsetWidth])
      const tap = document.querySelector('.readouts button')
      if (tap && tap.scrollWidth > tap.clientWidth + 1)
        outside.push(['tap', tap.scrollWidth, tap.clientWidth])
      const check = (el, label) => {
        const r = el.getBoundingClientRect()
        if (r.width && r.height && (r.left < -1 || r.right > innerWidth + 1))
          outside.push([label, Math.floor(r.left), Math.ceil(r.right)])
      }
      for (const sel of [
        '.app',
        '.workspace',
        '.project-menu',
        '#studio-language',
        '.arrangement',
        '.lanes',
        '.rack',
        '.pt',
        '.pt-stage',
        '.pt-library',
      ]) {
        const area = document.querySelector(sel)
        if (area) check(area, sel)
      }
      for (const sel of ['header', '.arr-top', '.rack-top', '.pt-top']) {
        const area = document.querySelector(sel)
        if (!area || !area.clientWidth) continue
        check(area, sel)
        if (['scroll', 'auto'].includes(getComputedStyle(area).overflowX)) continue
        if (area.scrollWidth > area.clientWidth + 1) outside.push([sel, area.scrollWidth, area.clientWidth])
      }
      const music = document.querySelector(view)
      const positions =
        view === '.lanes'
          ? [...music.querySelectorAll('.wl-ruler > div')]
          : [music.querySelector('[data-kind=trackIn]'), music.querySelector('[data-kind=output]')]
      const x = positions.map((el) => el.getBoundingClientRect().left)
      return {
        overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth,
        outside,
        direction: getComputedStyle(music).direction,
        x,
      }
    }, view)
    const test = code + ' ' + view + ' at ' + page.viewportSize().width + 'px'
    assert.equal(metrics.direction, 'ltr', test + ' music direction')
    assert.equal(metrics.x.length, view === '.lanes' ? 8 : 2, test)
    assert.ok(
      metrics.x.every((x, i) => !i || x > metrics.x[i - 1]),
      test + ' order ' + metrics.x,
    )
    if (metrics.overflow > 1 || metrics.outside.length) errors.push(test + ' ' + JSON.stringify(metrics))
  }
  async function search(code, t) {
    const input = page.locator('.pt-search input')
    await input.waitFor()
    assert.equal(await input.getAttribute('placeholder'), t['Find module'], code + ' search prompt')
    const result = page.locator('.pt-list button span')
    for (const query of new Set([t['FM Synth'], 'FM Synth', 'fmSynth'])) {
      // The initial unfiltered list would also contain the instrument.
      await input.fill('wirelude-no-such-module-1973')
      await result.first().waitFor({ state: 'detached' })
      await input.fill(query)
      await result.first().waitFor()
      const names = (await result.allTextContents()).map((s) => s.trim())
      assert.ok(
        names.some((name) => name.includes(t['FM Synth'])),
        code + ' search ' + query + ' → ' + names,
      )
    }
    await input.clear()
  }

  await page.goto(file)
  await page.locator('.lanes').waitFor()
  await openMenu()
  assert.deepEqual(
    await picker.locator('option').evaluateAll((options) => options.map((o) => o.value).sort()),
    [...locales].sort(),
  )
  await closeMenu()
  // Persist a non-default session through a real user edit. Checking the whole
  // raw value catches changes to notes, settings, history and revision alike.
  const tempo = page.locator('.readouts input[type=number]')
  await tempo.fill('137')
  await tempo.press('Enter')
  await page.waitForFunction(
    () => JSON.parse(localStorage.getItem('wirelude.portable.v1:' + location.pathname))?.project?.bpm === 137,
  )
  const baseline = await saved()
  assert.ok(baseline && JSON.parse(baseline).undo.length > 0)

  for (const code of locales) {
    const t = dictionary(code)
    await openMenu()
    await picker.selectOption(code)
    await translated(code, t)
    assert.equal(await saved(), baseline, code + ' switch edited the session')
    await page.reload()
    await translated(code, t)
    await page.setViewportSize(mobile)
    await openMenu()
    assert.equal(await picker.inputValue(), code, code + ' persisted selection')
    await page.locator('.project-menu').getByText(t['New project'], { exact: true }).waitFor()
    await picker.scrollIntoViewIfNeeded()
    await layout(code, '.lanes')
    await closeMenu()
    await page.setViewportSize(desktop)
    await layout(code, '.lanes')
    await page.locator('.pt-enter').click()
    await page.locator('.pt-stage').waitFor()
    await layout(code, '.pt-stage')
    await search(code, t)
    await page.setViewportSize(mobile)
    await layout(code, '.pt-stage')
    await page.setViewportSize(desktop)
    await page.locator('.pt-back').click()
    await page.locator('.lanes').waitFor()
    assert.equal(await saved(), baseline, code + ' navigation or module search edited the session')
    console.log(
      code,
      '· translated UI, reload, 390/1440 px, music direction, module search and session verified',
    )
  }
  // Keep a real draft and a running audio clock throughout the switch.
  const edit = 'Add a drum fill in bar 8'
  await page.locator('.quick button').filter({ hasText: edit }).click()
  await page.locator('.draft h3').waitFor()
  const draft = await saved()
  assert.equal(JSON.parse(draft).draft.label, edit)
  const clock = page.locator('.clock')
  const play = page.locator('.transport-buttons .play')
  if ((await play.getAttribute('aria-label')) === 'Play') await play.click()
  await page.waitForFunction(() => document.querySelector('.clock').textContent !== '01.01.01')
  for (const code of locales) {
    const t = dictionary(code)
    await openMenu()
    await picker.selectOption(code)
    await closeMenu()
    assert.equal(await play.getAttribute('aria-label'), t.Pause, code + ' paused during a language change')
    assert.equal((await page.locator('.draft h3').textContent()).trim(), t[edit], code + ' draft')
    assert.ok(!(await page.locator('.draft').textContent()).match(/\{\w+\}/u), code + ' missed a placeholder')
    assert.equal(await saved(), draft, code + ' modified a pending draft')
  }
  const now = await clock.textContent()
  await page.waitForFunction((previous) => document.querySelector('.clock').textContent !== previous, now)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await page.locator('.draft .decisions .subtle').click()
  await page.locator('.draft').waitFor({ state: 'hidden' })
  console.log('Running transport and an unmodified drum draft survived all language changes')
  assert.deepEqual(errors, [])
  console.log('Offline languages verified in ' + channel + ' ' + browser.version())
} finally {
  await browser.close()
}

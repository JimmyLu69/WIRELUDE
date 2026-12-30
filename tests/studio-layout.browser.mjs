// Real, fully offline production entry. Nothing is written into the user's browser profile.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const channel = process.env.BROWSER || process.env.WIRELUDE_BROWSER || 'chrome'
const studio = pathToFileURL(resolve(process.env.WIRELUDE_LAYOUT_HTML || 'dist/Wirelude.html')).href
const browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] })
try {
  const desktop = { width: 1440, height: 960 }
  const page = await browser.newPage({
    locale: 'en-US',
    offline: true,
    viewport: desktop,
    colorScheme: 'light',
  })
  const issues = []
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/i.test(r.url())) issues.push('Offline request to ' + r.url())
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const ready = async () => {
    await page.locator('.lanes').waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator('.lane').count(), 4)
  }
  const reload = async () => {
    await page.reload()
    await ready()
  }
  const idle = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
  async function run(label, query = label) {
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    const search = palette.getByRole('combobox', { name: 'Search commands' })
    await search.fill(query)
    const option = palette.getByRole('option', { name: label, exact: true })
    assert.equal(await option.getAttribute('aria-selected'), 'true', 'Top result for ' + query)
    assert.notEqual(await option.getAttribute('aria-disabled'), 'true', label)
    await search.press('Enter')
    await palette.waitFor({ state: 'detached' })
  }
  async function appearance(preference, resolved) {
    await page.waitForFunction(
      ([stored, theme]) =>
        document.documentElement.dataset.theme === theme &&
        localStorage.getItem('wirelude.appearance') === stored,
      [preference, resolved],
    )
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), resolved)
    return page.locator('.app').evaluate((el) => getComputedStyle(el).color)
  }
  const bounds = async (locator) => {
    const rect = await locator.boundingBox()
    assert.ok(rect && rect.width > 0 && rect.height > 0, 'Expected visible ' + locator)
    return rect
  }
  async function drag(area, fromX, fromY, toX, toY) {
    const rect = await bounds(area)
    await page.mouse.move(rect.x + fromX * rect.width, rect.y + fromY * rect.height)
    await page.mouse.down()
    await page.mouse.move(rect.x + toX * rect.width, rect.y + toY * rect.height, { steps: 10 })
    await page.mouse.up()
    await idle()
  }
  async function checkWidths(view) {
    const sizes = [
      [320, 740],
      [390, 844],
      [768, 1024],
      [1024, 768],
      [1280, 800],
      [1440, 960],
    ]
    const log = []
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      await idle()
      const metrics = await page.evaluate(() => {
        const clipped = []
        const extent = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth)
        for (const selector of [
          '.app',
          '.app > header',
          '.workspace',
          '.workspace > main',
          '.arrangement',
          '.lanes',
          '.rack',
          '.pt',
          '.pt-stage',
        ]) {
          const box = document.querySelector(selector)
          if (!box || box.getClientRects().length === 0) continue
          const rect = box.getBoundingClientRect()
          if (rect.left < -1 || rect.right > innerWidth + 1)
            clipped.push([selector, Math.round(rect.left), Math.round(rect.right)])
        }
        // The patch canvas and racks have their own intentional scroll and zoom.
        // The chrome around the workspace must stay within the viewport.
        for (const selector of ['header', '.arr-top', '.rack-top', '.pt-top']) {
          const box = document.querySelector(selector)
          if (!box || !box.clientWidth) continue
          if (['scroll', 'auto'].includes(getComputedStyle(box).overflowX)) continue
          if (box.scrollWidth > box.clientWidth + 1)
            clipped.push([selector + ' content', box.scrollWidth, box.clientWidth])
          for (const el of box.querySelectorAll('button')) {
            const r = el.getBoundingClientRect()
            if (!r.width || !r.height || !el.checkVisibility()) continue
            let scrollable = false
            for (let p = el.parentElement; p && p !== box; p = p.parentElement)
              if (['scroll', 'auto'].includes(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth)
                scrollable = true
            if (scrollable) continue
            const name = el.ariaLabel || el.title || el.textContent
            if (r.left < -1 || r.right > innerWidth + 1)
              clipped.push([name, Math.round(r.left), Math.round(r.right)])
          }
        }
        return { extent, clipped }
      })
      log.push([width, metrics.extent])
      if (metrics.extent > width + 1 || metrics.clipped.length)
        issues.push(view + ' at ' + width + 'px ' + JSON.stringify(metrics))
    }
    console.log(view + ' viewport / document widths', log)
  }

  await page.goto(studio)
  await ready()
  const padColor = () =>
    page
      .locator('.lane')
      .nth(3)
      .locator('.track-icon')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim())
  const light = await appearance('system', 'light')
  assert.equal(await padColor(), '#b5366a')
  await run('Dark appearance')
  const dark = await appearance('dark', 'dark')
  assert.equal(await padColor(), '#f99cbe')
  assert.notEqual(dark, light, 'Appearance must change the rendered foreground')
  await reload()
  assert.equal(await appearance('dark', 'dark'), dark)
  await page.emulateMedia({ colorScheme: 'dark' })
  await run('Light appearance')
  assert.equal(await appearance('light', 'light'), light)
  await reload()
  assert.equal(await appearance('light', 'light'), light)
  await run('System appearance', '跟随系统')
  await appearance('system', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await appearance('system', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await appearance('system', 'dark')
  await reload()
  await appearance('system', 'dark')
  console.log('Palette and appearance · explicit overrides, reload and live system changes passed')

  const click = button('Metronome')
  assert.equal(await click.getAttribute('aria-pressed'), 'false')
  await click.click()
  assert.equal(await click.getAttribute('aria-pressed'), 'true')
  await button('Metronome settings').click()
  const volume = page.getByRole('slider', { name: 'Metronome level' })
  const level = Number(await volume.inputValue())
  await volume.press(level < 100 ? 'ArrowRight' : 'ArrowLeft')
  assert.equal(Math.abs(Number(await volume.inputValue()) - level), 1)
  await volume.press('Escape')
  await run('Toggle metronome', '节拍器')
  assert.equal(await click.getAttribute('aria-pressed'), 'false')

  const ruler = page.getByRole('slider', { name: 'Arrangement ruler' })
  const range = button('Clear loop range')
  const loop = button('Loop')
  if ((await loop.getAttribute('aria-pressed')) === 'true') await loop.click()
  await drag(ruler, 1.2 / 8, 0.5, 3.7 / 8, 0.5)
  assert.match(await range.innerText(), /2\s*[–-]\s*4/)
  assert.equal(await loop.getAttribute('aria-pressed'), 'true')
  await drag(ruler, 6.4 / 8, 0.5, 4.1 / 8, 0.5)
  assert.match(await range.innerText(), /5\s*[–-]\s*7/)
  await checkWidths('Arrangement with loop')
  await button('Notes').click()
  assert.equal(await page.locator('.piano').getAttribute('data-bar'), '4', 'Edit the first selected bar')
  await button('Devices').click()
  await range.click()
  await page.locator('.wl-ruler-range').waitFor({ state: 'detached' })
  await ruler.focus()
  await ruler.press('Home')
  await ruler.press('ArrowRight')
  assert.equal(await page.locator('.clock').innerText(), '01.02.01')
  await ruler.press('Shift+Enter')
  await range.waitFor()
  await run('Clear loop range')
  await range.waitFor({ state: 'detached' })
  console.log('Metronome and integrated ruler · click level, gesture, keyboard seek and loop controls passed')

  await button('Notes').click()
  await button('Next bar').click()
  await button('Loop this bar').click()
  assert.equal(await button('Loop this bar').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.piano').getAttribute('data-bar'), '1')
  assert.equal(await page.locator('.wl-ruler-selected').innerText(), '2')
  await button('Play').click()
  await page.waitForFunction(
    () =>
      document.querySelector('.clock').textContent.startsWith('02.') &&
      parseFloat(document.querySelector('.piano').style.getPropertyValue('--cursor')) > 0,
  )
  await button('Stop').click()
  await button('Loop this bar').click()
  await range.waitFor({ state: 'detached' })
  await button('Devices').click()
  const agent = page.locator('aside.agent')
  const editor = page.locator('.workspace > main')
  const width = (await bounds(editor)).width
  await button('Hide agent').click()
  await agent.waitFor({ state: 'hidden' })
  assert.ok((await bounds(editor)).width > width + 100, 'Hiding Agent should give the rack more room')
  await button('Open agent').click()
  await agent.waitFor()
  assert.ok(Math.abs((await bounds(editor)).width - width) < 2)
  const divider = page.getByRole('separator', { name: 'Resize arrangement' })
  const old = (await bounds(page.locator('.arrangement'))).height
  const split = Number(await divider.getAttribute('aria-valuenow'))
  const offset = Number(await divider.getAttribute('aria-valuemax')) - split > 5 ? 42 : -42
  const grip = await bounds(divider)
  await drag(divider, 0.5, 0.5, 0.5, 0.5 + offset / grip.height)
  const next = Number(await divider.getAttribute('aria-valuenow'))
  assert.ok((next - split) * Math.sign(offset) > 2, 'Divider should move several percentage points')
  assert.ok(
    ((await bounds(page.locator('.arrangement'))).height - old) * Math.sign(offset) > 20,
    'Rack divider must resize the arrangement',
  )
  await reload()
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), next, 'Split persists after reload')
  await divider.dblclick()
  assert.equal(
    Number(await divider.getAttribute('aria-valuenow')),
    split,
    'Double click restores default split',
  )
  console.log('Agent and rack · collapse, restore, split, reload and reset passed')
  await checkWidths('Arrangement')
  await run('Patch')
  await page.locator('.pt-stage').waitFor()
  for (const [scheme, expected] of [
    ['light', 'rgb(24, 95, 195)'],
    ['dark', 'rgb(125, 186, 255)'],
  ]) {
    await page.emulateMedia({ colorScheme: scheme })
    await appearance('system', scheme)
    const module = page.locator('.pt-node[data-kind="trackIn"]').first()
    await module.waitFor()
    await page.waitForFunction((color) => {
      const port = document.querySelector('.pt-node[data-kind="trackIn"] .pt-port.out')
      return port && getComputedStyle(port).color === color
    }, expected)
    for (const selector of ['.pt-node-title > .pt-glyph', '.pt-port.out', '.pt-lane-preview']) {
      assert.equal(
        await module.locator(selector).evaluate((el) => getComputedStyle(el).color),
        expected,
        selector,
      )
    }
    assert.equal(
      await page
        .locator('.pt-line')
        .first()
        .evaluate((el) => getComputedStyle(el).stroke),
      expected,
    )
  }
  const synth = page.locator('.pt-node[data-kind="fmSynth"]')
  const before = await synth.count()
  await run('Add FM Synth', 'fm synth')
  await page.waitForFunction(
    (n) => document.querySelectorAll('.pt-node[data-kind="fmSynth"]').length === n + 1,
    before,
  )
  await page.locator('.pt-node.selected[data-kind="fmSynth"]').waitFor()
  await checkWidths('Patch')
  await run('Arrangement')
  await ready()
  assert.deepEqual(issues, [])
  console.log(
    'Offline production layout, module insertion and workspace navigation passed in ' +
      channel +
      ' ' +
      browser.version(),
  )
} finally {
  await browser.close()
}

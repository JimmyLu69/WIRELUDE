import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root =
  process.argv[2] ?? execFileSync(process.execPath, ['scripts/web.mjs'], { encoding: 'utf8' }).trim()
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('https://reference.test/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/' || path.endsWith('.ogg'))
      return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) })
    return route.abort()
  })
  await page.goto('https://reference.test/')
  const results = await page.evaluate(async () => {
    const ctx = new OfflineAudioContext(2, 1, 44100)
    const get = async (url) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
    const result = []
    for (const [id, { hash, zones }] of Object.entries(
      JSON.parse(document.querySelector('#wl-takes').textContent),
    )) {
      const all = await get('/instruments/' + id + '.ogg')
      for (const slot of new Set([0, Math.floor(zones.length / 2), zones.length - 1])) {
        const [off, len, start] = zones[slot]
        const chunk = await get('/takes/' + hash + '/' + id + '-' + slot + '.ogg')
        let peak = 0
        for (let c = 0; c < 2; c++) {
          const l = all.getChannelData(c),
            r = chunk.getChannelData(c)
          for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(l[start + i] - r[off + i]))
        }
        result.push({ id, slot, peak })
      }
    }
    return result
  })
  console.log(results.length, 'stereo takes compared', results.filter((x) => x.peak !== 0).slice(0, 6))
  assert.ok(results.length >= 42 && results.every((x) => x.peak < 1e-6))
} finally {
  await browser.close()
}

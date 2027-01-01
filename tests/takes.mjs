import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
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
    if (path === '/' || path.endsWith('.ogg') || path.endsWith('.bin'))
      return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) })
    return route.abort()
  })
  await page.goto('https://reference.test/')
  const bundle = await build({
    entryPoints: ['src/sample-stream.ts'],
    globalName: 'streamTest',
    bundle: true,
    write: false,
    format: 'iife',
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const results = await page.evaluate(async () => {
    const ctx = new OfflineAudioContext(2, 1, 44100)
    const get = async (url) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
    const result = []
    for (const [id, { hash, zones, bodies, mid, head, attacks, cuts }] of Object.entries(
      JSON.parse(document.querySelector('#wl-takes').textContent),
    )) {
      const all = await get('/instruments/' + id + '.ogg')
      for (const slot of new Set([
        0,
        Math.floor(zones.length / 2),
        zones.length - 1,
        ...(bodies ? [bodies.findIndex((x) => x >= 0)] : []),
      ])) {
        const [off, len, start] = zones[slot]
        const chunk = await get('/takes/' + hash + '/' + id + '-' + slot + '.ogg')
        let peak = 0
        for (let c = 0; c < 2; c++) {
          const l = all.getChannelData(c),
            r = chunk.getChannelData(c)
          for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(l[start + i] - r[off + i]))
        }
        result.push({ id, slot, peak })
        if (cuts && slot === Math.floor(zones.length / 2)) {
          const url = '/takes/' + hash + '/' + id + '-'
          const getBytes = async (path) => (await fetch(url + path + '.bin')).arrayBuffer()
          const header = await getBytes('v4')
          let prior
          for (const frames of cuts.filter((n) => n + 3072 < len)) {
            const payload = await getBytes(slot + '-p4-' + frames)
            const bytes = await new Blob([header, payload]).arrayBuffer()
            if (prior) {
              const cascade = window.streamTest.completeTake(prior, await getBytes(slot + '-d4-' + frames))
              const original = new Uint8Array(bytes)
              if (
                cascade.byteLength !== bytes.byteLength ||
                new Uint8Array(cascade).some((x, i) => x !== original[i])
              )
                throw Error('delta ' + id)
            }
            prior = bytes
            const decoded = await ctx.decodeAudioData(bytes.slice(0))
            let error = 0
            for (let c = 0; c < 2; c++) {
              const a = chunk.getChannelData(c),
                b = decoded.getChannelData(c)
              for (let j = off; j < off + frames; j++) error = Math.max(error, Math.abs(a[j] - b[j]))
            }
            result.push({ id, slot, stage: 'packet', frames, peak: error })
          }
          if (prior) {
            const restored = window.streamTest.completeTake(prior, await getBytes(slot + '-d4-0'))
            const orig = new Uint8Array(await (await fetch(url + slot + '.ogg')).arrayBuffer())
            if (restored.byteLength !== orig.length || new Uint8Array(restored).some((v, i) => v !== orig[i]))
              throw Error('tail ' + id)
          }
        }
        if (bodies?.[slot] >= 0) {
          const url = '/takes/' + hash + '/' + id + '-' + slot
          const bytes = async (suffix) => (await fetch(url + suffix)).arrayBuffer()
          const initial = await bytes('-a2.ogg')
          const body = window.streamTest.completeTake(initial, await bytes('-am3.bin'))
          const full = window.streamTest.completeTake(body, await bytes('-mf3.bin'))
          const original = new Uint8Array(await bytes('.ogg'))
          if (full.byteLength !== original.length || new Uint8Array(full).some((v, i) => v !== original[i]))
            throw Error('packet mismatch ' + id)
          for (const [stage, data, offset, n] of [
            ['attack', initial, attacks[slot], head],
            ['body', body, bodies[slot], mid],
          ]) {
            const decoded = await ctx.decodeAudioData(data)
            let error = 0
            for (let c = 0; c < 2; c++) {
              const left = all.getChannelData(c),
                right = decoded.getChannelData(c)
              for (let j = 0; j < n; j++)
                error = Math.max(error, Math.abs(left[start + j] - right[offset + j]))
            }
            result.push({ id, slot, stage, peak: error })
          }
        }
      }
    }
    return result
  })
  console.log(results.length, 'stereo takes compared', results.filter((x) => x.peak !== 0).slice(0, 6))
  assert.ok(results.some((x) => x.stage === 'body'))
  assert.ok(results.some((x) => x.stage === 'packet'))
  assert.ok(results.length >= 42 && results.every((x) => x.peak < 1e-6))
} finally {
  await browser.close()
}

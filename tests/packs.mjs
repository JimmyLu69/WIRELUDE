// Supply a local directory of pinned blobs to avoid a network request. With
// --fetch, only missing one-shot recordings from the catalog are retrieved.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { join } from 'node:path'
const dir = process.env.WIRELUDE_PACK_DIR || 'artifacts/pack-sources'
const download = process.argv.includes('--fetch')
const checkAll = process.argv.includes('--decode')
const index = JSON.parse(readFileSync('src/pack-index.json', 'utf8'))
const urls = new Map()
for (const pack of Object.values(index)) {
  for (const [file, hash, n] of pack.files) {
    const url =
      'https://raw.githubusercontent.com/' +
      pack.repo +
      '/' +
      pack.ref +
      '/' +
      file.split('/').map(encodeURIComponent).join('/')
    urls.set(url, { hash, n })
  }
}
const verify = (d, hash, n) => {
  assert.equal(d.length, n)
  const digest = createHash('sha1')
    .update('blob ' + n + '\0')
    .update(d)
    .digest('hex')
  assert.equal(digest, hash)
  assert.ok(['RIFF', 'fLaC'].includes(d.subarray(0, 4).toString()))
}
if (download) mkdirSync(dir, { recursive: true })
async function get(url) {
  const { hash, n } = urls.get(url)
  const file = join(dir, hash)
  if (!existsSync(file) && download) {
    for (let tries = 0; tries < 3; tries++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(60000) })
        if (!r.ok) throw Error('HTTP ' + r.status)
        const d = Buffer.from(await r.arrayBuffer())
        verify(d, hash, n)
        writeFileSync(file, d)
        break
      } catch (e) {
        if (tries === 2) throw e
      }
    }
  }
  const buf = readFileSync(file)
  verify(buf, hash, n)
  return buf
}
if (download || checkAll) {
  const tasks = [...urls.keys()]
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (tasks.length) await get(tasks.pop())
    }),
  )
}
const bundle = await build({
  platform: 'browser',
  format: 'iife',
  write: false,
  bundle: true,
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import * as library from './src/packs.ts'
import {renderPlayer} from './src/players.ts'
import {makeLane} from './src/production.ts'
window.lab={...library,renderPlayer,makeLane}`,
  },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage()
  await page.route('https://packs.test/**', (r) =>
    r.fulfill({ body: '<title>Packs</title>', contentType: 'text/html' }),
  )
  let hits = 0
  await page.route('https://raw.githubusercontent.com/**', async (r) => {
    try {
      const buf = await get(r.request().url())
      hits++
      await r.fulfill({
        body: buf,
        contentType: 'application/octet-stream',
        headers: { 'Access-Control-Allow-Origin': '*' },
      })
    } catch (e) {
      console.error(String(e).slice(0, 170))
      await r.abort()
    }
  })
  await page.goto('https://packs.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const stats = {}
  for (const pack of Object.keys(index)) {
    const report = await page.evaluate(async (p) => {
      const { makeLane, renderPlayer, packSource, consent, installed, forgetPack, plan, zones } = window.lab
      const lane = { ...makeLane(packSource[p]), pack: p, noise: 0.22, pedal: 0.5, room: 0.2 }
      const pitch =
        p === 'virtuosity' ? 38 : p === 'upright' ? 45 : p === 'psaltery' || p === 'ocarina' ? 72 : 60
      const notes = Array.from({ length: 14 }, (_, i) => ({ pitch, step: i, length: 0.82, velocity: 0.72 }))
      let protectedRead = false
      const render = () => renderPlayer(lane, notes, 0.125, 120000, 48000)
      try {
        await render()
      } catch (e) {
        protectedRead = String(e).includes('on-demand')
      }
      if (!protectedRead) throw Error('Pack must require permission')
      consent(p, true)
      const b = await render()
      if(p==='tenorSax'){
        const attack=async(style)=> (await renderPlayer(lane,[{pitch:60,length:3.6,velocity:.7,step:0,style}],.125,36000,48000)).getChannelData(0)
        const breath=await attack('breath'),legato=await attack('legato')
        const distance=breath.reduce((s,v,i)=>s+(v-legato[i])**2,0)/breath.length
        if(!(distance>1e-7))throw Error('Identical wind attacks')
      }
      const measure = async (velocity) => {
        const b = await renderPlayer(lane, [{ pitch, step: 0, length: 5, velocity }], 0.125, 48000, 48000)
        let sum = 0,
          peak = 0,
          onset = -1
        for (let i = 0; i < 48000; i++) {
          const x = Math.max(Math.abs(b.getChannelData(0)[i]), Math.abs(b.getChannelData(1)[i]))
          if (x > 0.003 && onset === -1) onset = i / 48
          peak = Math.max(peak, x)
          sum += x * x
        }
        return { rmsDb: 10 * Math.log10(sum / 48000), peak, onsetMs: onset }
      }
      const soft = await measure(0.2),
        loud = await measure(0.85)
      const files = await installed(p)
      consent(p, false)
      const a = await render()
      const x = b.getChannelData(0),
        y = a.getChannelData(0)
      let peak = 0,
        tail = 0,
        drift = 0
      for (let i = 0; i < x.length; i++) {
        drift = Math.max(drift, Math.abs(x[i] - y[i]))
        peak = Math.max(peak, Math.abs(x[i]))
        if (i > 74400) tail = Math.max(tail, Math.abs(x[i]))
      }
      await forgetPack(p)
      return {
        soft,
        loud,
        files,
        peak,
        tail,
        drift,
        cleared: await installed(p),
        count: zones(p).length,
        planned: plan(p, lane, { ...notes[0], v: 0.72, style: 'natural' }, 0).length,
      }
    }, pack)
    console.log(pack, JSON.stringify(report))
    assert.ok(
      report.files > 0 &&
        report.peak > 0.0001 &&
        report.tail > 0.0001 &&
        report.drift < 0.000001 &&
        report.cleared === 0,
    )
    assert.ok(
      report.loud.peak > 0.02 &&
        report.loud.peak < 1 &&
        report.loud.onsetMs >= 0 &&
        report.loud.onsetMs <= 150,
      'Attack ' + pack,
    )
    assert.ok(report.loud.rmsDb > report.soft.rmsDb + 2, 'Dynamics ' + pack)
    stats[pack] = report
  }
  if (checkAll) {
    for (const name of Object.keys(index)) {
      const audit = await page.evaluate(async (name) => {
        const { address, zones } = window.lab
        const files = zones(name).map((z) => address(name, z.file[0]))
        const ctx = new OfflineAudioContext(2, 1, 48000)
        let frames = 0,
          decoded = 0,
          quiet = 0
        await Promise.all(
          Array.from({ length: 3 }, async () => {
            while (files.length) {
              const url = files.pop()
              const data = await (await fetch(url)).arrayBuffer()
              const b = await ctx.decodeAudioData(data)
              if (!b.length) throw Error('Empty ' + url)
              let peak = 0
              for (let c = 0; c < b.numberOfChannels; c++) {
                const x = b.getChannelData(c)
                for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
              }
              if (!Number.isFinite(peak)) throw Error('Invalid ' + url)
              if (peak < 1e-5) quiet++
              decoded++
              frames += b.length
            }
          }),
        )
        return { decoded, frames, quiet }
      }, name)
      console.log(name, JSON.stringify(audit))
      assert.equal(audit.quiet, 0)
      assert.equal(audit.decoded, index[name].files.length)
      stats[name].audit = audit
    }
  }
  writeFileSync(process.env.WIRELUDE_PACK_REPORT || join(dir, 'report.json'), JSON.stringify({ hits, stats }, null, 2))
} finally {
  await browser.close()
}

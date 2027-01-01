// Run locally. Each browser form is anonymous. Do not store or print listener tokens.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
const score = z.number().int().min(1).max(5).nullable()
const row = z.object({
  listener: z.string().uuid(),
  id: z.string().min(1).max(80),
  version: z.string().min(1).max(32),
  side: z.enum(['A', 'B']),
  style: score,
  difference: score,
  musicality: score,
})
const sheet = z.array(row).min(2).max(256)
export function summarize(sheets) {
  if (!sheets.length) throw Error('Provide one exported JSON form per listener')
  const seen = new Set()
  let expected
  const groups = new Map()
  for (const sheetData of sheets) {
    const rows = sheet.parse(sheetData)
    const listener = rows[0].listener
    if (seen.has(listener) || rows.some((r) => r.listener !== listener))
      throw Error('Duplicate or mixed listener token')
    seen.add(listener)
    const ids = [...new Set(rows.map((r) => r.id))]
    const versions = [...new Set(rows.map((r) => r.version))]
    const signature = JSON.stringify([ids.sort(), versions.sort()])
    if (versions.length !== 2 || (expected && expected !== signature))
      throw Error('Mismatched listening panels')
    expected = signature
    for (const id of ids) {
      const pair = rows.filter((r) => r.id === id)
      if (pair.length !== 2 || pair[0].side === pair[1].side || pair[0].version === pair[1].version)
        throw Error('Incomplete or duplicate A/B pair')
      for (const v of pair) {
        const key = JSON.stringify([id, v.version])
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(v)
      }
    }
  }
  const round = (n) => Number(n.toFixed(2))
  return [...groups.values()].map((rows) => {
    const { id, version } = rows[0]
    const pass = rows.filter((r) => r.style >= 4 && r.difference >= 4).length
    const music = rows.flatMap((r) => (r.musicality == null ? [] : [r.musicality]))
    return {
      id,
      version,
      listeners: rows.length,
      pass,
      uncertain: rows.filter((r) => r.style == null || r.difference == null).length,
      percent: round((100 * pass) / rows.length),
      targetMet: pass * 4 >= 3 * rows.length,
      musicality: music.length ? round(music.reduce((a, b) => a + b, 0) / music.length) : null,
    }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sheets = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, 'utf8')))
  console.log(JSON.stringify(summarize(sheets), null, 2))
}

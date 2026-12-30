import { clamp, mask, mod, readPitch } from './events-kit.ts'

// Store offsets into the original text so a brush stroke never rewrites another lane,
// its accidental spelling, or the separators and comments in a hand-edited pattern.
export function drumRows(text: string) {
  const rows = text.split(/[;\n]+/).slice(0, 32)
  let end = 0
  return rows.flatMap((row) => {
    const start = text.indexOf(row, end)
    end = start + row.length
    const [key, body = ''] = row.split(':')
    const pitch = readPitch(key.trim())
    const first = start + key.length + 1
    const cells = Array.from(body.matchAll(/[\dXxo.-]/g), (m) => first + m.index).slice(0, 512)
    return cells.length && pitch >= 0 && pitch <= 127 ? [{ label: key.trim(), pitch, cells }] : []
  })
}
export function strength(symbol: string) {
  return mask(symbol)[0] || 0
}
export function paintCells(text: string, indices: number[], symbol: string) {
  const chars = text.split('')
  for (const i of indices) if (i >= 0 && i < chars.length) chars[i] = symbol
  return chars.join('')
}
export function ringPhase(x: number, y: number, count: number) {
  const angle = Math.atan2(x, -y) / (2 * Math.PI)
  return (Math.round(mod(angle * count, 1) * 10000) % 10000) / 10000
}
export function sliderTokens(text: string) {
  return Array.from(text.matchAll(/[^,\s|]+/g))
    .slice(0, 512)
    .flatMap((m) => {
      const [stamp, pitch, weight = '1'] = m[0].split(':')
      const at = +stamp,
        velocity = +weight
      const note = readPitch(pitch ?? '')
      return at >= 0 && at < 1 && note >= 0 && note <= 127 && Number.isFinite(velocity)
        ? [{ index: m.index, raw: m[0], at, velocity: clamp(velocity, 0, 1), pitch, note }]
        : []
    })
}
export type Dot = ReturnType<typeof sliderTokens>[number]
export function writeDot(text: string, dot: Dot | undefined, x: number, y: number, pitch: string) {
  const position = clamp(Math.round(x * 10000), 0, 9999) / 10000
  const velocity = clamp(Math.round((1 - y) * 100), 1, 100) / 100
  const token = position + ':' + pitch + ':' + velocity
  return dot
    ? text.slice(0, dot.index) + token + text.slice(dot.index + dot.raw.length)
    : text + (text ? ' ' : '') + token
}

import type { Processor } from './production.ts'
// Apply the pickup geometry to a copy, never to the shared room or user IR.
export function positionIR(ir: AudioBuffer, p: Processor) {
  const distance = p.micDistance ?? 0,
    axis = p.micAngle ?? 0
  if ((!distance && !axis) || p.kind === 'cabStack') return ir
  const rate = ir.sampleRate,
    delay = Math.round(rate * 0.018 * distance)
  const out = new AudioBuffer({
    length: ir.length + delay,
    numberOfChannels: ir.numberOfChannels,
    sampleRate: rate,
  })
  const top = Math.min(rate * 0.45, 18000 * 2 ** (-2.8 * axis - distance))
  const k = 1 - Math.exp((-2 * Math.PI * top) / rate)
  for (let c = 0; c < ir.numberOfChannels; c++) {
    const x = ir.getChannelData(c),
      y = out.getChannelData(c)
    let v = 0
    for (let i = 0; i < x.length; i++) {
      v += k * (x[i] - v)
      const direct = Math.max(0, 1 - i / (rate * 0.04))
      y[i + delay] = v * (1 - 0.7 * distance * direct)
    }
  }
  return out
}
// Synthesized stereo image-source responses. Dimensions in metres, RT60 in seconds.
export const spaces = {
  booth: [3, 2.8, 2.6, 0.25, 0.32],
  studio: [7, 5, 3.8, 0.56, 0.5],
  gallery: [16, 8, 6, 1.2, 0.62],
  chamber: [11, 8, 6, 1.7, 0.42],
  hall: [28, 18, 12, 2.45, 0.5],
  chapel: [31, 13, 19, 4.3, 0.35],
}
export type Space = keyof typeof spaces
const memo = new Map<string, AudioBuffer>()
export function roomIR(ctx: BaseAudioContext, id: Space) {
  const sr = ctx.sampleRate,
    tag = id + '_' + sr
  const cached = memo.get(tag)
  if (cached) return cached
  const [w, d, h, decay, hf] = spaces[id]
  const out = ctx.createBuffer(2, Math.ceil((decay + 0.09) * sr), sr)
  let seed = 234812
  for (let ch = 0; ch < 2; ch++) {
    const a = out.getChannelData(ch),
      ear = w * 0.51 + (ch ? 0.095 : -0.095)
    const distance = (x: number, y: number, z: number) => Math.hypot(x - ear, y - d * 0.58, z - 1.4)
    const source = [w * 0.35, d * 0.23, 1.55]
    const direct = distance(source[0], source[1], source[2])
    for (let i = -3; i <= 3; i++)
      for (let j = -3; j <= 3; j++)
        for (let k = -2; k <= 2; k++) {
          const n = Math.abs(i) + Math.abs(j) + Math.abs(k)
          if (!n || n > 5) continue
          const image = (m: number, size: number, v: number) => m * size + (m % 2 ? size - v : v)
          const path = distance(image(i, w, source[0]), image(j, d, source[1]), image(k, h, source[2]))
          const t = Math.round(Math.max(0.001, (path - direct) / 343) * sr)
          if (t < a.length) a[t] += ((j % 2 ? -1 : 1) * 0.76 ** n) / (1 + path * 0.28)
        }
    const pre = Math.round(sr * (0.008 + Math.min(0.05, w * 0.0015)))
    let low = 0
    for (let i = pre; i < a.length; i++) {
      const t = (i - pre) / sr
      const noise = (seed = (Math.imul(1664525, seed) + 1013904223) | 0) / 2147483648
      low += ((noise - low) * hf) / (1 + (3 * t) / decay)
      a[i] += 0.025 * low * Math.min(1, t / 0.015) * Math.exp((-6.91 * t) / decay)
    }
  }
  if (memo.size >= 6) memo.delete(memo.keys().next().value!)
  memo.set(tag, out)
  return out
}

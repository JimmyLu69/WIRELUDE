import { z } from 'zod'
import { pulseEstimate } from './hearing.ts'
export const ratio = z.number().finite().min(0).max(1)
export const meters = ['4/4', '3/4', '6/8'] as const
export const rhythmSchema = z
  .object({
    swing: z.number().min(0.5).max(0.75),
    triplet: ratio,
    meter: z.enum(meters),
    certainty: ratio,
    accents: z.array(ratio).length(4),
    speed: z.array(z.number().min(0.5).max(2)).length(8),
    alternative: z.number().int().min(30).max(400).nullable(),
  })
  .strict()
export type Rhythm = z.infer<typeof rhythmSchema>

export const mean = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0)
const limit = (x: number) => Math.min(1, Math.max(0, x))
export type Hit = { time: number; strength: number }
function regular(gaps: number[]) {
  const center = gaps.reduce((a, b) => a + b, 0) / gaps.length
  return { center, fit: mean(gaps.map((g) => Math.exp(-(((g - center) / (0.018 + 0.045 * center)) ** 2)))) }
}
function grid(hits: Hit[]) {
  const gaps = hits.slice(1).map((h, i) => h.time - hits[i].time)
  if (gaps.length < 3) return null
  const single = regular(gaps)
  const pairs = regular(gaps.slice(1).map((v, i) => v + gaps[i]))
  const even = (_v: number, i: number) => i % 2 === 0
  const odd = (_v: number, i: number) => i % 2 !== 0
  const a = mean(gaps.filter(even)),
    b = mean(gaps.filter(odd))
  const power = hits.map((h) => h.strength)
  const left = mean(power.filter(even)),
    right = mean(power.filter(odd))
  const ratio = Math.max(a, b) / (a + b)
  // Fast ternary or sixteenth grids need periodic accent evidence.
  const accent = (count: number) => {
    const bins = Array.from({ length: count }, (_, i) => mean(power.filter((_, j) => j % count === i)))
    return Math.max(...bins) / (mean(bins) || 1)
  }
  if (single.fit > 0.72 && single.center < 0.295 && hits.length >= 9) {
    const division =
      accent(3) > Math.max(1.22, accent(2)) ? 3 : single.center < 0.147 && accent(4) > 1.2 ? 4 : 0
    if (division && division * single.center >= 0.295 && division * single.center <= 1) {
      const strengths = Array.from({ length: division }, (_, i) =>
        mean(power.filter((_, j) => j % division === i)),
      )
      const offset = strengths.indexOf(Math.max(...strengths))
      return {
        bpm: Math.min(200, Math.round(60 / (single.center * division))),
        confidence: single.fit,
        swing: 0.5,
        sync: 0,
        main: power.filter((_, i) => i % division === offset),
        division,
      }
    }
  }
  const strong = power.filter(left >= right ? even : odd),
    soft = power.filter(left >= right ? odd : even)
  const alternating = mean(soft.map((v, i) => +(strong[i] > 1.25 * v))) > 0.68
  const paired =
    pairs.fit > 0.73 &&
    pairs.center <= 1.01 &&
    pairs.center >= 0.295 &&
    (ratio > 0.55 ||
      (alternating && Math.max(left, right) > 1.35 * Math.min(left, right)) ||
      60 / single.center > 203)
  if (!paired && (single.fit < 0.69 || single.center < 0.295 || single.center > 1.01)) return null
  const step = paired ? pairs.center : single.center
  const phase = paired && (ratio > 0.55 ? b > a : right > left) ? 1 : 0
  const main = paired ? power.filter(phase ? odd : even) : power
  const weak = paired ? power.filter(phase ? even : odd) : []
  const sync = mean(weak.map((v, i) => limit((v / (main[i] || mean(main)) - 1) * 1.25)))
  return {
    bpm: Math.max(60, Math.min(200, Math.round(60 / step))),
    confidence: limit((paired ? pairs : single).fit),
    swing: paired && ratio > 0.515 ? Math.min(0.75, ratio) : 0.5,
    sync,
    main,
    division: paired ? 2 : 1,
  }
}

// A strong hit can mask a quiet subdivision in the slower peak follower.
// Look for local high-frequency attacks against the previous 30 ms and only
// accept the extra candidates when they support a regular grid.
function subdivisions(audio: AudioBuffer, events: number[], spliced: boolean) {
  if (events.length < 4) return events
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  const hop = Math.round(audio.sampleRate * 0.01)
  const detected: number[] = [],
    power: number[] = []
  for (let i = 0; i < x.length; i += hop) {
    let sum = 0
    for (let j = Math.max(1, i); j < Math.min(x.length, i + hop); j++)
      sum += (x[j] - x[j - 1]) ** 2 + (y[j] - y[j - 1]) ** 2
    const t = i / audio.sampleRate
    if (
      power.length >= 3 &&
      sum > Math.max(hop * 0.000018, mean(power.slice(-3)) * 5) &&
      t - (detected.at(-1) ?? -1) > 0.07
    )
      detected.push(t)
    power.push(sum)
  }
  const all = events
    .concat(detected.filter((t) => events.every((e) => Math.abs(e - t) > 0.068)))
    .sort((a, b) => a - b)
  const assess = (times: number[]) => grid(times.map((time) => ({ time, strength: 1 })))
  if (spliced)
    return Array.from({ length: 8 }, (_, i) => {
      const group = all.filter((t) => Math.floor(t / 4) === i)
      return assess(group) ? group : events.filter((t) => Math.floor(t / 4) === i)
    }).flat()
  return assess(all) ? all : events
}

export function beatMap(audio: AudioBuffer, onsets: number[], spliced: boolean) {
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  onsets = subdivisions(audio, onsets, spliced)
  const hits = onsets.map((time) => {
    const j = Math.round(time * audio.sampleRate)
    let strength = 0
    for (let k = j; k < Math.min(x.length, j + audio.sampleRate * 0.035); k++)
      strength = Math.max(strength, Math.abs(x[k]), Math.abs(y[k]))
    return { time, strength }
  })
  const groups = spliced
    ? Array.from({ length: 8 }, (_, i) => hits.filter((h) => Math.floor(h.time / 4) === i))
    : [hits]
  const grids = groups.map(grid).filter((g) => g != null)
  const fallback = pulseEstimate(onsets.map((t) => (spliced ? t + Math.floor(t / 4) * 3 : t)))
  const local = Array.from({ length: 8 }, (_, i) => {
    if (spliced) return grid(groups[i])
    const period = audio.duration / 8
    const section = hits.filter((h) => h.time >= i * period - 0.005 && h.time < (i + 1) * period - 0.005)
    return grid(section)
  })
  const measured = local.filter((g) => g != null)
  // Preserve sustained tempo changes. Short ambiguous bins default to the global grid.
  const variable =
    measured.length >= 4 &&
    Math.max(...measured.map((g) => g.bpm)) / Math.min(...measured.map((g) => g.bpm)) > 1.06
  const primary = variable ? measured : grids
  const bpm = primary.length ? Math.round(mean(primary.map((g) => g.bpm))) : (fallback?.bpm ?? null)
  const confidence = primary.length ? mean(primary.map((g) => g.confidence)) : (fallback?.confidence ?? 0)
  const swing = primary.length ? mean(primary.map((g) => g.swing)) : 0.5
  const sync = primary.length
    ? mean(primary.map((g) => g.sync))
    : mean(
        groups.flatMap((h) => {
          if (!bpm || !h.length) return []
          const beat = 60 / bpm,
            avg = mean(h.map((a) => a.strength))
          return h.map(({ time, strength }) => {
            const t = (time - h[0].time) / beat
            return Math.abs(t - Math.round(t)) > 0.16 ? limit(strength / avg - 0.68) : 0
          })
        }),
      )
  const speed = local.map((g) => (variable && g && bpm ? Math.min(2, Math.max(0.5, g.bpm / bpm)) : 1))
  const triplet = mean(primary.map((g) => +(g.division === 3)))
  const main = primary.flatMap((g) => g.main)
  const peak = Math.max(1e-9, ...main)
  const accents = Array.from({ length: 4 }, (_, i) => limit(mean(main.filter((_, j) => i === j % 4)) / peak))
  // Compare accent cycles within a continuous passage, independent of starting phase.
  const cycles = [2, 3, 4].map((n) =>
    mean(
      primary.map(({ main }) => {
        if (main.length < 2 * n) return 0
        const bins = Array.from({ length: n }, (_, i) => mean(main.filter((_, j) => j % n === i)))
        return (Math.max(...bins) - mean(bins)) / (mean(main) || 1)
      }),
    ),
  )
  const compound = triplet > 0.5 && cycles[0] > 0.11 && cycles[0] >= cycles[1]
  const waltz = triplet < 0.5 && cycles[1] > 0.15 && cycles[1] > cycles[2] * 1.2
  const meter = compound ? '6/8' : waltz ? '3/4' : '4/4'
  const certainty = limit(confidence * (compound ? cycles[0] * 3 : waltz ? cycles[1] * 2 : cycles[2] * 2))
  const alternative = bpm ? (bpm >= 120 ? Math.round(bpm / 2) : bpm * 2) : null
  const rhythm: Rhythm = {
    swing: Math.max(0.5, swing),
    triplet,
    meter,
    certainty,
    accents,
    speed,
    alternative,
  }
  return { bpm, confidence, sync, rhythm }
}

import { z } from 'zod'
import { pulseEstimate } from './hearing.ts'
import { spectrum } from './voices-analog.ts'
export const ratio = z.number().finite().min(0).max(1)
export const meters = ['4/4', '3/4', '6/8'] as const
export const rhythmSchema = z
  .object({
    division: z.number().int().min(1).max(4).optional(),
    feel: z
      .object({
        offsets: z.array(z.number().min(-0.1).max(0.1)).length(4),
        weights: z.array(ratio).length(4),
        bassDelay: z.number().min(-0.1).max(0.1).optional(),
      })
      .strict()
      .optional(),
    swing: z.number().min(0.5).max(0.75),
    triplet: ratio,
    meter: z.enum(meters),
    manualMeter: z.boolean().optional(),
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
  // A four-way candidate must explain accents that a two-way grid cannot.
  // Compare phase means over complete cycles, independently of starting phase.
  const accent = (n: number) => {
    const full = power.slice(0, Math.floor(power.length / n) * n)
    const ranked = Array.from({ length: n }, (_, i) => mean(full.filter((_, j) => j % n === i))).sort(
      (a, b) => b - a,
    )
    return (ranked[0] - ranked[1]) / (ranked[0] || 1)
  }
  if (single.fit > 0.72 && single.center < 0.295 && hits.length >= 9) {
    const candidates = [2, 3, 4].filter((d) => d * single.center >= 0.295 && d * single.center <= 1.005)
    const best = candidates.sort((a, b) => accent(b) - accent(a))[0]
    const division = best && best > 2 && accent(best) > 0.27 ? best : 0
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
        phase: offset,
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
    phase,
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
  const assess = (times: number[]) =>
    times.length >= 4 &&
    (regular(times.slice(1).map((v, i) => v - times[i])).fit > 0.72 ||
      regular(times.slice(2).map((v, i) => v - times[i])).fit > 0.83 ||
      grid(times.map((time) => ({ time, strength: 1 }))))
  if (spliced)
    return Array.from({ length: 8 }, (_, i) => {
      const group = all.filter((t) => Math.floor(t / 4) === i)
      return assess(group) ? group : events.filter((t) => Math.floor(t / 4) === i)
    }).flat()
  return assess(all) ? all : events
}

// Low-resolution envelope of the original waveform keeps long accent cycles
// continuous while the expensive pitch analysis stays under 32 seconds.
function continuousCycles(audio: AudioBuffer) {
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  const hits: Hit[] = []
  const hop = Math.round(0.01 * audio.sampleRate)
  let previous = 0
  for (let i = 0; i < x.length; i += hop) {
    let peak = 0
    for (let j = i; j < Math.min(x.length, i + hop); j += 4)
      peak = Math.max(peak, Math.abs(x[j]), Math.abs(y[j]))
    const time = i / audio.sampleRate
    if (peak > Math.max(0.0005, previous * 2.3) && time - (hits.at(-1)?.time ?? -1) > 0.068)
      hits.push({ time, strength: peak })
    else if (hits.length && time - hits.at(-1)!.time < 0.026)
      hits.at(-1)!.strength = Math.max(hits.at(-1)!.strength, peak)
    previous = Math.max(peak, previous * 0.65)
  }
  return Array.from({ length: Math.ceil(audio.duration / 18) }, (_, i) =>
    grid(hits.filter((h) => Math.floor(h.time / 18) === i)),
  )
    .filter((g) => g != null)
    .filter((g) => g.main.length >= 8)
}
// Soft bass notes can carry the meter without producing broadband peaks.
// Compare the rise of individual low partials across continuous windows.
// A single accent every bar is not enough to establish its subdivisions.
export function harmonicPulse(x: Float32Array, y: Float32Array, rate: number) {
  if (rate < 2000 || x.length !== y.length) return
  const stride = Math.max(1, Math.round(rate / 4000))
  const hop = Math.round(rate / 100)
  const n = 256,
    window = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
  const width = Math.min(800, Math.floor((x.length / 4 - stride * n) / hop))
  // Count the analysis window itself in the minimum duration. At 15 s
  // four quarters each contain ~368 usable hops plus the FFT window.
  if (x.length < rate * 15) return
  const band = Math.min(32, Math.floor((220 * n * stride) / rate))
  const input = new Float64Array(n)
  // Sample a second and third phase inside each quarter when there is
  // room. Do not let a small trim replace the only four accent votes.
  const block = width * hop + stride * n
  const shift = Math.min(Math.floor(rate * 1.4), Math.floor((x.length / 4 - block) / 2))
  const phases = shift >= rate / 2 ? [0, -shift, shift] : [0]
  const sections = Array.from({ length: 4 * phases.length }, (_, k) => {
    const first = Math.floor((((k % 4) + 0.5) * x.length) / 4 - block / 2) + phases[Math.floor(k / 4)]
    const prev = [new Float64Array(band), new Float64Array(band)]
    const flux = new Float64Array(width)
    for (let frame = 0; frame < width; frame++) {
      for (let i = 0, pos = first + frame * hop; i < n; i++) {
        let sum = 0
        for (let j = 0; j < stride; j++, pos++) sum += x[pos] + y[pos]
        input[i] = (window[i] * sum) / stride
      }
      const { real, imag } = spectrum(input)
      let power = 0
      const last = prev[frame % 2]
      for (let j = 2; j < band; j++) {
        const amp = Math.hypot(real[j], imag[j])
        power += Math.max(0, amp - last[j]) ** 2
        last[j] = amp
      }
      if (frame >= 2) flux[frame] = Math.sqrt(power)
    }
    const v = flux.map((z, i) => {
      let base = 0
      for (let j = Math.max(i - 12, 0); j <= Math.min(width - 1, i + 12); j++) base += flux[j]
      return Math.max(0, z - (0.68 * base) / 25)
    })
    const onset = v.map((z, i) => (2 * z + (v[i - 1] ?? 0) + (v[i + 1] ?? 0)) / 4)
    const energy = onset.reduce((a, b) => a + b * b, 0)
    const cache = new Map<number, number>()
    return (lag: number) => {
      if (energy < 1e-9) return 0
      if (!cache.has(lag)) {
        let sum = 0
        for (let i = lag; i < width; i++) sum += onset[i] * onset[i - lag]
        cache.set(lag, (sum / energy) * Math.min(1.7, width / (width - lag)))
      }
      return cache.get(lag)!
    }
  })
  const candidate = (bpm: number) => {
    const beat = (60 * rate) / (hop * bpm)
    const strengths = sections.map((corr) => {
      const at = (b: number) => corr(Math.round(b * beat))
      const slope = (b: number) => at(b) - 0.5 * (at(b - 0.21) + at(b + 0.21))
      const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map(slope)
      const three = (c + f) * 0.5 - (b + d) * 0.5
      const pulse = (2 * a + b + c + d + e) / 6
      const score = pulse + 0.25 * Math.max(0, three) + 0.18 * Math.min(a, b)
      return { score, three, inner: (a + b) / 2, paired: b - a }
    })
    return {
      bpm,
      strengths,
      score: mean(strengths.map((v) => v.score)),
      three: mean(strengths.map((v) => v.three)),
    }
  }
  const list = Array.from({ length: 121 }, (_, i) => candidate(60 + i)).sort((a, b) => b.score - a.score)
  // A strong once-per-bar bass can win at half-bar speed. Prefer three
  // beats only if the intervening attacks also agree across the recording.
  const pair = list[0]
  const triple = list.find(
    (v) =>
      Math.abs(v.bpm - 1.5 * pair.bpm) <= 1 &&
      v.score > 0.74 * pair.score &&
      ((v.three > 0.1 && v.strengths.filter((s) => s.three > 0.05).length >= 3 * phases.length) ||
        (phases.length > 1 &&
          pair.three < -0.06 &&
          v.three > 0.075 &&
          v.strengths.filter((s) => s.three > 0.06).length >= 0.4 * sections.length)),
  )
  const best =
    triple && mean(pair.strengths.map((v) => v.paired)) > (phases.length > 1 ? 0.055 : 0.08) ? triple : pair
  if (
    best.score < 0.12 ||
    new Set(best.strengths.flatMap((v, i) => (v.score > 0.08 && v.inner > 0.025 ? [i % 4] : []))).size < 3
  )
    return
  return {
    bpm: best.bpm,
    confidence: Math.min(0.68, 0.22 + best.score),
    meter: best === triple || best.three > 0.1 ? ('3/4' as const) : ('4/4' as const),
  }
}

// Sparse attacks in separate four-second excerpts can agree on an alias.
// Cross-check the pulse on longer, continuous regions. A replacement needs
// independent support from energy and high-frequency changes.
export function verifyLongPulse(
  x: Float32Array,
  y: Float32Array,
  rate: number,
  current: number,
  variable = false,
) {
  const hop = Math.round(rate * 0.01)
  const span = Math.min(2200, Math.floor(x.length / hop / 4))
  if (span < 800) return current
  const bands = Array.from({ length: 3 }, () => new Float64Array(4 * span))
  for (let k = 0; k < 4; k++) {
    const start = Math.floor(((k + 0.5) * x.length) / 4 - (span * hop) / 2)
    let last = 0,
      low = 0
    const alpha = 1 - Math.exp((-2 * Math.PI * 165 * 3) / rate)
    for (let i = 0; i < span; i++) {
      let power = 0,
        foundation = 0,
        edge = 0
      const at = start + i * hop
      for (let j = at; j < at + hop; j += 3) {
        const value = x[j] + y[j]
        low += alpha * (value - low)
        foundation += low * low
        power += value * value
        edge += (value - last) ** 2
        last = value
      }
      bands[0][k * span + i] = Math.sqrt(power)
      bands[1][k * span + i] = Math.sqrt(edge)
      bands[2][k * span + i] = Math.sqrt(foundation)
    }
  }
  const best = bands.map((level) => {
    let total = 0
    for (let i = level.length - 1; i >= 0; i--) {
      level[i] = i % span < 2 ? 0 : Math.max(0, level[i] - level[i - 2])
      total += level[i] ** 2
    }
    const cache = new Map<number, number>()
    function support(bpm: number) {
      let score = 0
      for (let beat = 1; beat <= 4; beat++) {
        const lag = Math.round((60 * rate * beat) / (hop * bpm))
        if (!cache.has(lag)) {
          let sum = 0
          for (let k = 0; k < 4; k++)
            for (let i = k * span + lag; i < (k + 1) * span; i++) sum += level[i] * level[i - lag]
          cache.set(lag, sum / Math.max(total, 1e-9))
        }
        score += cache.get(lag)!
      }
      return score / 4
    }
    const old = support(current)
    let value = current,
      score = old
    for (let bpm = 55; bpm <= 200; bpm++) {
      const next = support(bpm)
      if (next > score) {
        value = bpm
        score = next
      }
    }
    if (score <= 0.24 || score <= old * 1.3) return current
    if (variable) {
      // A global pulse must also explain each active region. A real
      // accelerando or two different tempi must keep the regional map.
      let votes = 0
      for (let k = 0; k < 4; k++) {
        const local = (bpm: number) => {
          let sum = 0
          for (let j = 1; j <= 4; j++) {
            const lag = Math.round((60 * rate * j) / (hop * bpm))
            for (let i = k * span + lag; i < (k + 1) * span; i++) sum += level[i] * level[i - lag]
          }
          return sum
        }
        if (local(value) > 1.1 * local(current)) votes++
      }
      if (votes < 3) return current
    }
    return value
  })
  // Require independent support. Do not equate octave aliases for tempo changes.
  return (
    best.find((v) => v >= 60 && v !== current && best.filter((q) => Math.abs(q - v) <= 1).length >= 2) ??
    current
  )
}
// Align each subdivision to its two adjacent beats. This removes tempo drift
// from timing residuals and keeps the stored profile independent of note order.
function feelMap(groups: Hit[][], division: number, audio: AudioBuffer) {
  const offsets = Array.from({ length: 4 }, () => [] as number[])
  const weights = offsets.map(() => [] as number[])
  const lag: number[] = []
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  for (const hits of groups) {
    const g = grid(hits)
    if (!g || g.division !== division) continue
    for (let i = g.phase; i + division < hits.length; i += division) {
      const duration = hits[i + division].time - hits[i].time
      if (Math.abs((duration * g.bpm) / 60 - 1) > 0.15) continue
      for (let j = 0; j < division; j++) {
        const h = hits[i + j]
        const residual = (h.time - hits[i].time) / duration - (division === 2 && j ? g.swing : j / division)
        offsets[j].push(Math.max(-0.1, Math.min(0.1, residual)))
        weights[j].push(h.strength)
      }
      // Compare bass onsets with broadband attacks over +/- 10% of a beat.
      const step = Math.max(1, Math.floor(0.005 * audio.sampleRate))
      const center = Math.round(hits[i].time * audio.sampleRate)
      const half = Math.round((0.1 * duration * audio.sampleRate) / step) * step
      let prior = 0,
        peak = 0,
        at = 0,
        low = 0
      for (let k = center - half; k <= center + half; k += step) {
        let energy = 0
        for (let j = Math.max(0, k); j < Math.min(x.length, k + step); j++) {
          low += (1 - Math.exp(-1100 / audio.sampleRate)) * ((x[j] + y[j]) * 0.5 - low)
          energy += low ** 2
        }
        if (energy - prior > peak) {
          peak = energy - prior
          at = k
        }
        prior = energy
      }
      if (peak > step * (hits[i].strength * 0.12) ** 2) lag.push((at - center) / audio.sampleRate / duration)
    }
  }
  const levels = weights.map(mean),
    max = Math.max(...levels, 1e-8)
  const trim = (v: number) => (Math.abs(v) < 0.015 ? 0 : Math.max(-0.1, Math.min(0.1, v)))
  return {
    offsets: offsets.map((a) => (a.length >= 3 ? trim(mean(a)) : 0)),
    weights: levels.map((v) => limit(v / max)),
    bassDelay: lag.length >= 4 ? trim(lag.sort((a, b) => a - b)[Math.floor(lag.length / 2)]) : 0,
  }
}
// Search near the coarse tempo using the high-frequency onset envelope.
// The second and third harmonics can support a pulse even when syncopation
// cancels its fundamental. Only continuous passages reach this stage.
// Use independent onsets in the bass, midrange and cymbal bands to
// arbitrate conflicting pulse hypotheses. No filename or score hints.
export function bandPulse(x: Float32Array, y: Float32Array, rate: number) {
  const stride = Math.max(1, Math.round(rate / 12000))
  const n = 512,
    hop = Math.round(rate / 200),
    hz = rate / hop
  const frames = Math.floor((Math.min(rate * 32, x.length) - n * stride) / hop)
  if (frames < 10 * hz || rate < 4000) return
  const w = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)))
  const buf = new Float64Array(n),
    last = new Float64Array(n / 2)
  const flux = Array.from({ length: 3 }, () => new Float64Array(frames))
  const bins = Int8Array.from({ length: n / 2 }, (_, i) => {
    const f = (i * rate) / stride / n
    return f < 30 ? -1 : f < 240 ? 0 : f < 2200 ? 1 : 2
  })
  for (let i = 0; i < frames; i++) {
    for (let j = 0, at = i * hop; j < n; j++) {
      let sum = 0
      for (let k = 0; k < stride; k++, at++) sum += x[at] + y[at]
      buf[j] = (sum * w[j]) / (2 * stride)
    }
    const { real, imag } = spectrum(buf)
    for (let k = 1; k < bins.length; k++) {
      const e = Math.log1p(Math.hypot(real[k], imag[k]) * n * 10)
      if (i >= 4 && bins[k] >= 0 && e > last[k]) flux[bins[k]][i] += e - last[k]
      last[k] = e
    }
  }
  const bands = flux.map((f) => {
    const cumulative = new Float64Array(frames + 1)
    for (let i = 0; i < frames; i++) cumulative[i + 1] = cumulative[i] + f[i]
    const env = f.map((v, i) =>
      Math.max(
        0,
        0.5 * v +
          0.25 * ((f[i - 1] ?? 0) + (f[i + 1] ?? 0)) -
          (cumulative[Math.min(i + 21, frames)] - cumulative[Math.max(0, i - 20)]) / 41,
      ),
    )
    const power = env.reduce((s, v) => s + v * v, 0)
    const lags = new Map<number, number>()
    return (lag: number) => {
      const delay = Math.round(lag)
      if (!lags.has(delay)) {
        let value = 0
        for (let i = delay; i < frames; i++) value += env[i] * env[i - delay]
        lags.set(delay, value / Math.max(1e-7, power))
      }
      return lags.get(delay)!
    }
  })
  const candidates = Array.from({ length: 141 }, (_, i) => {
    const bpm = 60 + i,
      period = (60 * hz) / bpm
    const support = bands.map((corr) => mean([1, 2, 3, 4].map((k) => corr(k * period))))
    return { bpm, score: mean(support), support }
  }).sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (best.score < 0.13 || best.support.filter((s) => s > 0.09).length < 2) return
  const fast = candidates.find((v) => Math.abs(v.bpm - 2 * best.bpm) <= 2 && v.score > 0.6 * best.score)
  const pick = best.bpm <= 82 && fast ? fast : best
  // At a slow dotted beat the half-beat alias can win in the bass.
  // Check both thirds independently in at least two frequency bands.
  const period = (60 * hz) / best.bpm
  const ternary =
    bands.filter(
      (corr, i) =>
        Math.min(corr(period / 3), corr((2 * period) / 3)) >
        Math.max(0.5 * best.support[i], 1.2 * corr(period / 2), 0.14),
    ).length >= 2
  return { ...pick, alternate: pick === best ? fast?.bpm : best.bpm, peak: best.score, ternary }
}

export function refinePulse(audio: AudioBuffer, bpm: number) {
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  const hop = Math.round(audio.sampleRate * 0.005)
  const flux: number[] = []
  let last = 0
  for (let i = 1; i < x.length; i += hop) {
    let d = 0
    for (let j = i; j < Math.min(i + hop, x.length); j++) d += (x[j] - x[j - 1]) ** 2 + (y[j] - y[j - 1]) ** 2
    flux.push(Math.max(0, Math.sqrt(d) - last))
    last = Math.sqrt(d)
  }
  const min = Math.max(...flux) * 0.052
  const events = flux.flatMap((e, i) =>
    e > min && e > (flux[i - 1] ?? 0) && e >= (flux[i + 1] ?? 0)
      ? [{ t: (i * hop) / audio.sampleRate, e }]
      : [],
  )
  if (events.length < 10) return bpm
  const score = (rate: number) => {
    const power = [1, 2, 3].map((mult) => {
      let x = 0,
        y = 0,
        w = 0
      for (const hit of events) {
        const phase = (hit.t * rate * mult * Math.PI) / 30
        x += Math.cos(phase) * hit.e
        y += Math.sin(phase) * hit.e
        w += hit.e
      }
      return Math.hypot(x, y) / w
    })
    return power[0] * 0.55 + Math.max(power[1], power[2]) * 0.45
  }
  let best = bpm,
    confidence = score(bpm) + 0.05
  for (let b = Math.max(60, Math.ceil(bpm * 0.945)); b <= Math.min(200, bpm * 1.055); b++) {
    const p = score(b)
    if (p > Math.max(0.37, confidence)) {
      best = b
      confidence = p
    }
  }
  return best
}
// Recover a quiet repeating subdivision when broadband note attacks obscure
// the grid. Keep time and phase independent of the generated score. Require
// reproducible peaks in multiple separate beats before reporting evidence.
export function recoverFeel(
  audio: AudioBuffer,
  bpm: number,
  r: Rhythm,
  diagnostics?: { mixed: boolean },
): Rhythm {
  if ((audio.duration * bpm) / 60 < 7 || r.accents.some(Boolean) || r.speed.some((v) => v !== 1)) return r
  const x = audio.getChannelData(0),
    y = audio.getChannelData(1)
  const period = 60 / bpm,
    grain = Math.round(audio.sampleRate * 0.006)
  const flux: number[] = []
  let prev = 0
  for (let i = 0; i < x.length; i += grain) {
    let energy = 0
    for (let j = Math.max(i, 1); j < Math.min(i + grain, x.length); j++)
      energy += (x[j] - x[j - 1]) ** 2 + (y[j] - y[j - 1]) ** 2
    const current = Math.sqrt(energy / grain)
    flux.push(Math.max(0, current - prev))
    prev = current
  }
  const max = Math.max(...flux)
  const hits = flux.flatMap((v, i) =>
    v > max * 0.045 && v > (flux[i - 1] ?? 0) && v >= (flux[i + 1] ?? 0)
      ? [{ beat: (i * grain) / audio.sampleRate / period, v }]
      : [],
  )
  if (hits.length < 7) return r
  const cycles = Math.floor(audio.duration / period)
  const near = (phase: number) =>
    hits.filter((h) => Math.abs(h.beat - phase - Math.round(h.beat - phase)) < 0.061)
  const strength = (phase: number) => near(phase).reduce((sum, h) => sum + h.v, 0)
  const candidates = Array.from({ length: 48 }, (_, i) => i / 48)
  const phase = candidates.sort((a, b) => strength(b) - strength(a))[0]
  const bin = (offset: number) =>
    Array.from({ length: cycles }, (_, i) =>
      Math.max(
        0,
        ...near(phase + offset)
          .filter((h) => Math.round(h.beat - phase - offset) === i)
          .map((h) => h.v),
      ),
    )
  const main = bin(0),
    power = mean(main)
  const present = (a: number[]) => a.filter((v) => v > 0).length / cycles
  if (
    present(main) < 0.56 ||
    power < max * 0.08 ||
    strength(phase) < hits.reduce((s, h) => s + h.v, 0) * 0.22
  )
    return r
  const stable = (a: number[]) => present(a) > 0.31 && mean(a) > power * 0.072
  const thirds = stable(bin(1 / 3)) && stable(bin(2 / 3))
  const fourths = stable(bin(0.25)) && stable(bin(0.75)) && stable(bin(0.5))
  const delay = candidates
    .filter((v) => v >= 0.45 && v <= 0.72)
    .sort((a, b) => strength(phase + b) - strength(phase + a))[0]
  const weak = bin(delay)
  // A single late peak in the reverb tail needs stronger evidence
  // than two mutually supporting subdivisions.
  const halves = stable(weak) && mean(weak) > power * 0.11
  const swing = thirds || fourths ? 0.5 : halves ? Math.max(0.5, delay) : r.swing
  const accents = (n: number) => Array.from({ length: n }, (_, i) => mean(main.filter((_, j) => j % n === i)))
  const contrast = (n: number) => (cycles >= 3 * n ? (Math.max(...accents(n)) - power) / power : 0)
  const two = contrast(2),
    three = contrast(3),
    four = contrast(4)
  // A phrase may accent every second downbeat. If both halves of the
  // four-beat cycle alternate in the same direction, test their shared
  // two-beat contrast before attributing it to a different meter.
  const [a, b, c, d] = accents(4)
  const alternating =
    cycles >= 12 && (Math.min(a, c) > 1.08 * Math.max(b, d) || Math.min(b, d) > 1.08 * Math.max(a, c))
  // A straight backbeat can carry an independent triplet figure.
  // Compare the cycle and its offbeats before declaring compound time.
  const straight =
    fourths &&
    (four > two * 1.25 || (cycles >= 24 && four > 0.32 && four >= two && four >= three * 1.6)) &&
    four > three &&
    mean([mean(bin(0.25)), mean(bin(0.5)), mean(bin(0.75))]) >=
      0.55 * mean([mean(bin(1 / 3)), mean(bin(2 / 3))])
  if (diagnostics) diagnostics.mixed = thirds && fourths
  const ternary = thirds && !straight
  const division = ternary ? 3 : fourths ? 4 : halves ? 2 : 1
  const weights = Array.from({ length: 4 }, (_, i) =>
    i >= division ? 0 : mean(bin(division === 2 && i ? swing : i / division)),
  )
  const normalize = (a: number[]) => a.map((v) => limit(v / Math.max(...a, 1e-9)))
  const paired = ternary && two > 0.13 && (two >= three || alternating)
  const meter = paired ? '6/8' : three > 0.18 && three > 1.24 * four ? '3/4' : '4/4'
  const evidence = paired ? (alternating ? Math.min(two * 2, four) : two) : meter === '3/4' ? three : four
  return {
    ...r,
    division,
    accents: normalize(meter === '3/4' ? [...accents(3), accents(3)[0]] : accents(4)),
    swing,
    triplet: +ternary,
    meter,
    certainty: Math.min(0.65, evidence * present(main)),
    feel: { offsets: [0, 0, 0, 0], weights: normalize(weights), bassDelay: r.feel?.bassDelay ?? 0 },
  }
}
export function beatMap(audio: AudioBuffer, onsets: number[], spliced: boolean, whole?: AudioBuffer) {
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
  // One isolated octave error among stable windows is not a tempo ramp.
  // Require support from the independent onset pulse. Two dissenting
  // sections can be a real change and stay in the map.
  const agreement = measured.filter((g) => fallback && Math.abs(g.bpm - fallback.bpm) <= 2)
  const isolatedAlias =
    spliced &&
    fallback &&
    agreement.length >= 1 &&
    agreement.length === measured.length - 1 &&
    measured.some((g) => Math.abs(Math.abs(Math.log2(g.bpm / fallback.bpm)) - 1) < 0.055)
  // Preserve sustained tempo changes. Short ambiguous bins default to the global grid.
  const variable =
    !isolatedAlias &&
    !(grids.length === 1 && !spliced && grids[0].confidence > 0.86) &&
    measured.length >= 4 &&
    Math.max(...measured.map((g) => g.bpm)) / Math.min(...measured.map((g) => g.bpm)) > 1.06
  const primary = isolatedAlias ? agreement : variable ? measured : grids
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
  const continuous = whole
    ? continuousCycles(whole).filter((g) => !bpm || Math.abs(g.bpm - bpm) / bpm < 0.09)
    : []
  const meterGroups = continuous.length ? continuous : primary
  const main = meterGroups.flatMap((g) => g.main)
  const peak = Math.max(1e-9, ...main)
  const accents = Array.from({ length: 4 }, (_, i) => limit(mean(main.filter((_, j) => i === j % 4)) / peak))
  // Compare accent cycles within a continuous passage, independent of starting phase.
  const cycles = [2, 3, 4].map((n) =>
    mean(
      meterGroups.map(({ main }) => {
        if (main.length < 2 * n) return 0
        const bins = Array.from({ length: n }, (_, i) => mean(main.filter((_, j) => j % n === i)))
        return (Math.max(...bins) - mean(bins)) / (mean(main) || 1)
      }),
    ),
  )
  // Alternating strong/weak beats survive phrase-wide fades.
  const alternating = mean(
    meterGroups.map(({ main }) => {
      const pairs = main.slice(1).map((b, i) => (main[i] - b) * (-1) ** i)
      const threshold = mean(main) * 0.18
      return Math.max(mean(pairs.map((x) => +(x > threshold))), mean(pairs.map((x) => +(x < -threshold))))
    }),
  )
  const compound =
    triplet > 0.5 &&
    cycles[0] > 0.11 &&
    cycles[0] >= cycles[1] &&
    (cycles[0] * 1.12 >= cycles[2] || alternating > 0.74)
  const waltz = triplet < 0.5 && cycles[1] > 0.15 && cycles[1] > cycles[2] * 1.2
  const meter = compound ? '6/8' : waltz ? '3/4' : '4/4'
  const certainty = limit(confidence * (compound ? cycles[0] * 3 : waltz ? cycles[1] * 2 : cycles[2] * 2))
  const alternative = bpm ? (bpm >= 120 ? Math.round(bpm / 2) : bpm * 2) : null
  const division = [1, 2, 3, 4].sort(
    (a, b) => primary.filter((g) => g.division === b).length - primary.filter((g) => g.division === a).length,
  )[0]
  const rhythm: Rhythm = {
    division,
    feel: feelMap(groups, division, audio),
    swing: Math.max(0.5, swing),
    triplet,
    meter,
    certainty,
    accents: waltz
      ? Array.from({ length: 4 }, (_, i) => limit(mean(main.filter((_, j) => j % 3 === i % 3)) / peak))
      : accents,
    speed,
    alternative,
  }
  return { bpm, confidence, sync, rhythm }
}

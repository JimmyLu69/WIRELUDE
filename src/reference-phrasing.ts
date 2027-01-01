import { z } from 'zod'
import { mean, ratio } from './reference-rhythm.ts'
import { motifIndex, peakGrid } from './reference-distance.ts'
import { spectrum } from './voices-analog.ts'

// Only the unordered measurements below belong in portable styles.
export const phrasingSchema = z
  .object({
    clarity: ratio,
    center: ratio,
    span: ratio,
    motion: ratio,
    leaps: ratio,
    turns: ratio,
    short: ratio,
    burst: ratio,
  })
  .strict()
export const colorSchema = z
  .object({ hollow: ratio, brilliance: ratio, decay: ratio, lowPulse: ratio })
  .strict()
export const backingSchema = z
  .object({
    contrary: ratio.optional(),
    turnover: ratio.optional(),
    hammer: ratio.optional(),
    bow: ratio.optional(),
    reed: ratio.optional(),
    layers: ratio.optional(),
    sustain: ratio.optional(),
    bassMotion: ratio.optional(),
    offbeat: ratio.optional(),
    pulse: ratio.optional(),
    kit: ratio.optional(),
    lock: ratio.optional(),
    texture: ratio.optional(),
    reply: ratio.optional(),
    shuffle: ratio.optional(),
    // Per-region statistics. 0.5 is neutral timing or energy slope.
    bassLag: ratio.optional(),
    lowGate: ratio.optional(),
    kitAccent: ratio.optional(),
    airGate: ratio.optional(),
    spread: ratio.optional(),
    swell: ratio.optional(),
    breath: ratio.optional(),
  })
  .strict()
export const expressionSchema = z
  .object({ slide: ratio, vibrato: ratio, separation: ratio, accent: ratio, rake: ratio })
  .strict()
export type Phrasing = z.infer<typeof phrasingSchema>
export const shortGap = (seconds: number) => seconds > 0 && seconds < 0.215
const unit = (x: number) => Math.max(0, Math.min(1, x))
const window = Float64Array.from({ length: 1024 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 1024))
const quantile = (sorted: number[], q: number) => sorted[Math.floor(q * (sorted.length - 1))] ?? 0

type BandFrame = { low: number; high: number; level: number; chunk: number }
function pulse(frames: BandFrame[], dt: number) {
  // A quieter hi-hat or bass attack can get lost in broadband energy.
  // Only trust a periodic pulse spanning several cycles in a continuous excerpt.
  if (frames.length * dt < 5 || frames.at(-1)?.chunk !== 0) return
  const hits = frames.map((f, i) => {
    const prev = frames[i - 1]
    return prev
      ? Math.max(0, f.low - prev.low) +
          Math.max(0, f.high - prev.high) * 3 +
          0.35 * Math.max(0, f.level - prev.level)
      : 0
  })
  const max = Math.max(...hits)
  const taps = hits
    .map((v, i) => ({ at: i * dt, w: v }))
    .filter(({ w }, i) => w > max * 0.086 && w >= hits[i - 1] && w > hits[i + 1])
  if (taps.length < 10 || taps.at(-1)!.at - taps[0].at < 4.5) return
  let best = 0,
    bpm = 0,
    phase = 0
  const total = taps.reduce((a, t) => a + t.w, 0),
    tau = 2 * Math.PI
  for (let b = 60; b <= 195; b++) {
    let x = 0,
      y = 0
    for (const tap of taps) {
      const angle = (tap.at * b * tau) / 60
      x += Math.cos(angle) * tap.w
      y += Math.sin(angle) * tap.w
    }
    const strength = Math.hypot(x, y) / total
    if (strength > best) {
      best = strength
      bpm = b
      phase = Math.atan2(y, x) / tau
    }
  }
  if (best < 0.46) return
  const frac = taps.map((t) => ({ offset: ((((t.at * bpm) / 60 - phase) % 1) + 1) % 1, w: t.w }))
  const weak = frac.filter((t) => t.offset > 0.32 && t.offset < 0.77)
  const weight = weak.reduce((s, t) => s + t.w, 0)
  const swing =
    weak.length >= 4 && weight > 0.074 * total ? weak.reduce((s, t) => s + t.w * t.offset, 0) / weight : 0.5
  return {
    bpm,
    confidence: Math.min(0.75, best),
    swing: Math.max(0.5, Math.min(swing, 0.72)),
    sync: weight / total,
  }
}

// A counter-rhythm can cancel in the full-band onset envelope. Only
// resolve a missing or half-time estimate when two bands independently
// maintain the same cycle. Compute periods within continuous windows.
function pairedPulse(frames: BandFrame[], dt: number) {
  function rate(band: 'low' | 'high') {
    const aids = frames.map((f) => f[band])
    const threshold = Math.max(...aids) * 0.25
    const gaps: number[] = []
    let prev = -1,
      peak = 0
    for (let i = 1; i + 1 < frames.length; i++) {
      if (aids[i] < threshold || aids[i] < aids[i - 1] || aids[i] <= aids[i + 1]) continue
      if (prev >= 0 && frames[i].chunk === frames[prev].chunk) {
        const gap = (i - prev) * dt
        if (gap < 0.18 && aids[i] < peak) continue
        if (gap >= 0.18) gaps.push(gap)
      }
      prev = i
      peak = aids[i]
    }
    if (gaps.length < 7) return
    const period = mean(gaps)
    const jitter = mean(gaps.map((g) => Math.abs(g - period)))
    if (period < 0.31 || period > 0.99 || jitter > Math.max(dt, period * 0.042)) return
    return period
  }
  const high = rate('high'),
    low = rate('low')
  if (
    !high ||
    !low ||
    Math.abs(high - low) > 0.018 ||
    mean(frames.map((f) => f.high)) < 0.02 * mean(frames.map((f) => f.level))
  )
    return
  return { bpm: Math.round(120 / (high + low)), confidence: 0.77, swing: 0.5, sync: 0 }
}

type Observation = BandFrame & {
  a: number
  midi: number
  top: number
  voices: number
  clarity: number
  even: number
  odd: number
  upper: number
  partials: number[]
  strengths: number[]
}
type Change = { i: number; pitch: number; delta: number; gap: number }
// Ignore unstable bins, octave flicker and silent gaps. Never compare across
// a join between distant excerpts of a long file.
function ridge(frames: Observation[], level: number, dt: number, band: 'midi' | 'top') {
  const changes: Change[] = []
  const lines: number[][] = []
  let last = -1
  for (let i = 0; i + 1 < frames.length; i++) {
    const f = frames[i],
      g = frames[i + 1]
    if (
      f.chunk !== g.chunk ||
      f.a < level * 0.079 ||
      g.a < level * 0.079 ||
      f.clarity < 0.096 ||
      g.clarity < 0.096 ||
      Math.abs(f[band] - g[band]) > 0.77
    )
      continue
    // A single loud hit can briefly displace the upper voice of a chord.
    if (f.voices >= 2 && (frames[i + 2]?.chunk !== f.chunk || Math.abs(f[band] - frames[i + 2][band]) > 0.86))
      continue
    const pitch = Math.round((f[band] + g[band]) / 2)
    const prev = changes.at(-1)
    const reset = last < 0 || frames[last].chunk !== f.chunk || (i - last) * dt > 0.48
    last = i
    if (reset) lines.push([])
    else if (prev && (pitch === prev.pitch || Math.abs(f[band] - frames[prev.i][band]) < 0.78)) continue
    const gap = prev && !reset ? (i - prev.i) * dt : 0
    changes.push({ i, pitch, gap, delta: gap ? pitch - prev!.pitch : 0 })
    lines.at(-1)!.push(pitch)
  }
  return { changes, lines }
}
function phrasing(
  stable: Observation[],
  changes: Change[],
  count: number,
  dt: number,
  band: 'midi' | 'top',
): Phrasing {
  const register = stable.map((f) => f[band]).sort((a, b) => a - b)
  const gaps = changes.filter((c) => c.gap > 0 && c.gap < 1.35)
  const deltas = gaps.filter((c) => Math.abs(c.delta) < 13)
  const pairs = changes.slice(1).flatMap(({ delta }, i) => {
    const prev = changes[i].delta
    return !prev || !delta || Math.max(Math.abs(delta), Math.abs(prev)) > 12 ? [] : [+(delta * prev < 0)]
  })
  return {
    clarity:
      unit(stable.length / Math.max(1, count)) * unit(deltas.length / Math.min(7, Math.max(2, count * dt))),
    center: unit((quantile(register, 0.53) - 48) / 36),
    span: unit((quantile(register, 0.9) - quantile(register, 0.1)) / 24),
    motion: unit(gaps.length / Math.max(dt, count * dt) / 6),
    leaps: mean(deltas.map((c) => +(Math.abs(c.delta) >= 5))),
    turns: mean(pairs),
    short: mean(gaps.map((c) => +shortGap(c.gap))),
    burst: mean(gaps.map((c) => +(c.gap < 0.122))),
  }
}
// Look at the bass envelope separately from brighter attacks. Store the
// fraction of offbeats, never a kick sequence or a sample-aligned onset map.
// Measure motion between two simultaneous ridges rather than counting
// pitches from a chord as successive solo notes. Retain only rates.
function sectionEvidence(group: Observation[], dt: number, level: number) {
  const gap = Math.max(2, Math.round(0.18 / dt))
  const active = group.filter((f) => f.a > 0.12 * level && f.clarity > 0.1)
  if (active.length < 8) return {}
  const motion: number[] = [],
    turnover: number[] = []
  for (let i = gap; i < group.length; i += 2) {
    const a = group[i - gap],
      b = group[i]
    if (a.chunk !== b.chunk || Math.min(a.a, b.a) < level * 0.12 || Math.min(a.voices, b.voices) < 2) continue
    const base = b.midi - a.midi,
      top = b.top - a.top
    if (Math.abs(top) > 12 || Math.abs(base) > 12) continue
    if (Math.abs(base) > 0.8 && Math.abs(top) > 0.8) motion.push(+(base * top < 0))
    turnover.push(+!a.partials.slice(0, 3).some((p) => b.partials.slice(0, 3).includes(p)))
  }
  const ex = expression(group, level, dt)
  const h = mean(active.map((f) => unit((f.odd - f.even) * 5)))
  const b = mean(active.map((f) => unit(Math.min(f.even * 2.3, (f.odd + f.upper) * 4))))
  return {
    contrary: motion.length >= 3 ? mean(motion) : undefined,
    turnover: turnover.length >= 6 ? mean(turnover) : undefined,
    hammer: unit(1.5 * ex.separation + 0.36 * (1 - b) + 0.22 * (1 - ex.rake) - 0.27 * ex.vibrato),
    bow: unit(0.5 * ex.vibrato * (1 - ex.separation) + 0.36 * b + 0.14 * ex.slide),
    reed: unit(h * 1.5 + 0.23 * (1 - b) + 0.26 * mean(active.map((f) => +(f.voices <= 1)))),
  }
}
function accompaniment(group: Observation[], dt: number, bpm: number | null, level: number) {
  const live = group.filter((f) => f.a > level * 0.08)
  const bottom = group.map((f) => f.low)
  const peak = Math.max(...bottom, 0)
  const novelty = group.map((f, i) => Math.max(0, f.low - (i ? bottom[i - 1] : f.low)))
  const attacks = novelty.flatMap((n, i) =>
    n > peak * 0.14 && peak > level * 0.075 && n > novelty[i - 1] && n >= novelty[i + 1] ? [i] : [],
  )
  const air = group.map((f, i) => (i ? Math.max(0, f.high - group[i - 1].high) : 0))
  const limit = Math.max(level * 0.012, 0.21 * Math.max(...air))
  const clicks = air.flatMap((v, i) => (v > limit && v >= air[i - 1] && v > air[i + 1] ? [i] : []))
  const period = 60 / (bpm ?? 100)
  const beats = (group.length * dt) / period
  let x = 0,
    y = 0
  const tau = Math.PI * 2
  if (bpm)
    for (let i = 1; i < group.length; i++) {
      const a = group[i],
        b = group[i - 1]
      const w = Math.max(0, a.high - b.high) * 3 + Math.max(0, a.level - b.level)
      const phase = (tau * i * dt) / period
      x += Math.cos(phase) * w
      y += Math.sin(phase) * w
    }
  const phase = Math.atan2(y, x) / tau
  // Compare low attacks with their nearest bright transient, retaining a
  // robust median only. Do not encode the beat-by-beat onset sequence.
  const lags = attacks
    .flatMap((t) => {
      let closest = Infinity
      for (const c of clicks) if (Math.abs(c - t) < Math.abs(closest)) closest = t - c
      return Math.abs(closest) * dt < Math.min(0.075, period * 0.13) ? [(closest * dt) / period] : []
    })
    .sort((a, b) => a - b)
  const decay = (series: number[], hits: number[]) => {
    const jump = Math.max(1, Math.round(Math.min(0.14, period * 0.28) / dt))
    const values = hits.flatMap((i) =>
      series[i] > 0 && i + jump < series.length ? [unit(series[i + jump] / series[i])] : [],
    )
    return values.length > 2 ? mean(values) : undefined
  }
  const bright = clicks.map((i) => air[i]).sort((a, b) => a - b)
  const lowGate = decay(bottom, attacks)
  const airGate = decay(
    group.map((f) => f.high),
    clicks,
  )
  const third = Math.max(1, Math.floor(group.length / 3))
  const power = (f: Observation[]) => mean(f.map((v) => v.level))
  const opening = power(group.slice(0, third)),
    closing = power(group.slice(-third))
  const chordal = live.filter((f) => f.voices >= 2 && f.top > f.midi)
  const clear = group.filter((f) => f.a > level * 0.1 && f.clarity > 0.1)
  const levels = live.map((f) => f.level).sort((a, b) => a - b)
  return {
    bassLag: bpm && lags.length >= 3 ? unit(0.5 + quantile(lags, 0.5) * 4) : undefined,
    lowGate,
    airGate,
    kitAccent:
      bright.length >= 4 ? unit(1 - quantile(bright, 0.25) / (quantile(bright, 0.9) || 1)) : undefined,
    spread: chordal.length >= 4 ? mean(chordal.map((f) => unit((f.top - f.midi) / 24))) : undefined,
    swell:
      opening + closing > level * 0.08
        ? unit(0.5 + (0.5 * (closing - opening)) / (closing + opening))
        : undefined,
    breath: clear.length >= 6 ? unit(1 - clear.length / group.length) : undefined,
    kit: unit(clicks.length / Math.max(1, beats * 3)),
    lock: mean(attacks.map((t) => +clicks.some((c) => Math.abs(t - c) <= 2))),
    texture: mean(live.map((f) => unit((f.voices - 1) / 2) * (1 - f.clarity))),
    reply: mean(live.map((f) => +(f.top - f.midi > 3 && f.voices >= 2))),
    ...(bpm && clicks.length >= 4
      ? {
          shuffle: mean(
            clicks.slice(1).map((c, i) => {
              const fraction = ((c - clicks[i]) * dt) / period
              return +(Math.abs(fraction - 1 / 3) < 0.056 || Math.abs(fraction - 2 / 3) < 0.055)
            }),
          ),
        }
      : {}),
    layers: mean(live.map((f) => unit((f.voices - 1) / 3))),
    sustain: unit(quantile(levels, 0.25) / (quantile(levels, 0.85) || 1)),
    bassMotion: unit(attacks.length / Math.max(1, beats * 1.5)),
    offbeat:
      bpm && Math.hypot(x, y) > level * 0.38
        ? mean(
            attacks.map((i) => {
              const p = (i * dt) / period - phase
              return +(Math.abs(p - Math.round(p)) > 0.24)
            }),
          )
        : 0,
    pulse: unit((mean(novelty) / (mean(bottom) || 1)) * 6) * unit(peak / (level * 0.25)),
  }
}

// Estimate how notes are played only on stable, continuous frames. These
// values are proxies for gestures in a mix, not isolated instrument tracks.
function expression(frames: Observation[], level: number, dt: number) {
  const edges: number[] = [],
    slides: number[] = [],
    vibrations: number[] = [],
    rakes: number[] = [],
    dynamics: number[] = []
  const hop = Math.round(0.16 / dt)
  for (let i = hop; i < frames.length; i += 2) {
    const f = frames[i],
      a = frames[i - hop]
    if (a.chunk !== f.chunk || f.a < level * 0.095 || f.clarity < 0.12) continue
    dynamics.push(f.a)
    if (f.a > 1.6 * a.a) edges.push(+(a.a < f.a * 0.25))
    if (f.voices >= 3) rakes.push(+(a.voices === 1 && frames[i - 2].voices === 2))
    if (a.a < level * 0.095 || a.voices > 2 || f.voices > 2) continue
    const line = frames.slice(i - hop, i + 1).map((g) => g.midi)
    const diffs = line.slice(1).map((n, j) => n - line[j])
    const span = Math.max(...line) - Math.min(...line)
    if (span > 4 || span < 0.08) continue
    const travel = diffs.reduce((v, d) => v + Math.abs(d), 0)
    slides.push(
      +(
        span > 0.75 &&
        Math.abs(f.midi - a.midi) > travel * 0.87 &&
        Math.max(...diffs.map(Math.abs)) < span * 0.65
      ),
    )
    vibrations.push(
      +(
        span > 0.14 &&
        span < 0.86 &&
        travel > 1.48 * span &&
        travel < 3 * span &&
        Math.abs(f.midi - a.midi) < span * 0.55
      ),
    )
  }
  dynamics.sort((a, b) => a - b)
  return {
    slide: unit(mean(slides) * 4),
    vibrato: unit(mean(vibrations) * 3),
    separation: mean(edges),
    accent: unit(1 - quantile(dynamics, 0.22) / (quantile(dynamics, 0.88) || 1)),
    rake: unit(mean(rakes) * 8),
  }
}

// Track a moving inner voice across held backing and upper harmonics.
function innerLines(frames: Observation[], level: number) {
  const result: number[][] = []
  let last = -100
  for (let i = 1; i + 1 < frames.length; i++) {
    const f = frames[i]
    if (
      f.a < level * 0.08 ||
      f.voices < 2 ||
      frames[i + 1].chunk !== f.chunk ||
      frames[i - 1].chunk !== f.chunk
    )
      continue
    const reset = i - last > 12 || frames[last]?.chunk !== f.chunk
    const prior = reset ? f.top - 6 : result.at(-1)!.at(-1)!
    const choice = f.partials
      .slice(0, 4)
      .filter(
        (n) =>
          n < f.top - 1 &&
          n > f.top - 16 &&
          frames[i - 1].partials.includes(n) &&
          frames[i + 1].partials.includes(n),
      )
      .sort((a, b) => Math.abs(a - prior) - Math.abs(b - prior))[0]
    if (choice === undefined) continue
    if (reset) result.push([])
    if (reset || prior !== choice) result.at(-1)!.push(choice)
    last = i
  }
  return result.filter((line) => line.length >= 5)
}
// Work at ~12 kHz and cap the number of frames independently of input rate.
// Only a prominent, locally stable upper partial votes. An octave ambiguity in
// a dense mix must not be treated as a reliable transcription.
export function phraseStats(view: AudioBuffer, spliced: boolean, tempo: number | null = null) {
  const x = view.getChannelData(0),
    y = view.getChannelData(1)
  const stride = Math.max(1, Math.round(view.sampleRate / 12000))
  const size = window.length,
    step = Math.round(view.sampleRate * 0.024),
    hz = view.sampleRate / (stride * size)
  const frame = new Float64Array(size),
    bins = new Float64Array(size / 2)
  const frames: Observation[] = []
  const first = Math.ceil(155 / hz),
    last = Math.floor(1190 / hz)
  for (let start = 0; start + stride * size < view.length; start += step) {
    const chunk = spliced ? Math.floor(start / (view.sampleRate * 4)) : 0
    if (spliced && start + stride * size > (chunk + 1) * view.sampleRate * 4) continue
    let left = 0,
      right = 0
    for (let j = start; j < start + size * stride; j += stride) {
      left += x[j] * x[j]
      right += y[j] * y[j]
    }
    const ch = left >= right ? x : y
    for (let i = 0; i < size; i++) {
      let v = 0
      for (let a = 0; a < stride; a++) v += ch[start + i * stride + a]
      frame[i] = (window[i] * v) / stride
    }
    const { real, imag } = spectrum(frame)
    let low = 0,
      high = 0,
      level = 0,
      peak = first
    for (let j = 2; j < bins.length; j++) {
      const e = real[j] ** 2 + imag[j] ** 2
      bins[j] = Math.sqrt(e)
      if (j < first) low += e
      if (j * hz > 2200) high += e
      if (j >= first && j <= last) {
        if (bins[j] > bins[peak]) peak = j
        level += e
      }
    }
    const a = bins[peak],
      l = bins[peak - 1],
      r = bins[peak + 1]
    // A peak at the search boundary may only be the shoulder of a
    // stronger bass partial. Quadratic interpolation requires a local maximum.
    const refine = (bin: number, left: number, center: number, right: number) =>
      center >= left && center >= right
        ? bin + (0.5 * (left - right)) / (left - 2 * center + right || 1)
        : bin
    const k = refine(peak, l, a, r)
    function partial(n: number) {
      const b = Math.round(k * n)
      return b > 0 && b + 1 < bins.length ? Math.max(bins[b - 1], bins[b], bins[b + 1]) / (a || 1) : 0
    }
    const midi = 69 + 12 * Math.log2(Math.max(1, k * hz) / 440)
    // Follow an upper voice even when the loudest component is a chord.
    // Reject integer harmonics and favor well-supported upper peaks.
    const peaks: number[] = []
    let top = peak
    for (let j = first; j <= last; j++) {
      if (bins[j] < a * 0.32 || bins[j] <= bins[j - 1] || bins[j] < bins[j + 1]) continue
      if (peaks.some((root) => Math.abs(j - root * Math.round(j / root)) < 1.6 && j / root > 1.7)) continue
      peaks.push(j)
      if (j > top && bins[j] > a * 0.4) top = j
    }
    // Retain several simultaneous local maxima for private, short-lived
    // verification. A quiet answering voice need not win the whole frame.
    const partials: number[] = []
    for (let j = first; j <= last; j++)
      if (bins[j] >= a * 0.105 && bins[j] > bins[j - 1] && bins[j] >= bins[j + 1]) partials.push(j)
    partials.sort((a, b) => bins[b] - bins[a])
    const u = bins[top - 1],
      v = bins[top],
      w = bins[top + 1]
    const fine = refine(top, u, v, w)
    frames.push({
      chunk,
      top: 69 + 12 * Math.log2(Math.max(1, fine * hz) / 440),
      voices: peaks.length,
      strengths: partials.slice(0, 6).map((j) => bins[j]),
      partials: partials
        .slice(0, 6)
        .map((j) =>
          Math.round(69 + 12 * Math.log2((refine(j, bins[j - 1], bins[j], bins[j + 1]) * hz) / 440)),
        ),
      low: Math.sqrt(low),
      high: Math.sqrt(high),
      level: Math.sqrt(level),
      a,
      midi,
      clarity: (a * a) / (level || 1),
      even: partial(2),
      odd: partial(3),
      upper: partial(4),
    })
  }
  const level = quantile(
    frames.map((f) => f.level).sort((a, b) => a - b),
    0.92,
  )
  const stable = frames.filter((f) => f.a > level * 0.079 && f.clarity > 0.103)
  if (stable.length < 12 || level < 0.00003) return
  const dt = step / view.sampleRate
  const prominent = ridge(frames, level, dt, 'midi')
  const upper = ridge(frames, level, dt, 'top')

  const paired = tempo === null || tempo <= 96 ? pairedPulse(frames, dt) : undefined
  const double = tempo && paired && Math.abs(paired.bpm - 2 * tempo) <= 2
  const steady = double ? paired : tempo === null ? (paired ?? pulse(frames, dt)) : undefined
  const guard = motifIndex([...prominent.lines, ...upper.lines, ...innerLines(frames, level)])
  guard.grid = peakGrid(
    frames.map((f) => ({
      chunk: f.chunk,
      peaks: f.a > level * 0.034 ? f.partials : [],
      strengths: f.strengths,
    })),
    dt,
    steady?.bpm ?? tempo,
  )
  const groups = Array.from({ length: 8 }, () => [] as Observation[])
  for (const [i, f] of frames.entries()) groups[Math.floor((i * 8) / frames.length)].push(f)
  // Individual bars can have too few bass or cymbal hits. Collect actual
  // attacks across a short contiguous phrase before declaring them absent.
  // Do not infer any values for silent bars or across a break.
  const backing = groups.map((group, i) => {
    const bpm = steady?.bpm ?? tempo
    const local = { ...accompaniment(group, dt, bpm, level), ...sectionEvidence(group, dt, level) }
    if (
      spliced ||
      local.swell == null ||
      [local.bassLag, local.lowGate, local.airGate, local.kitAccent].every((v) => v != null)
    )
      return local
    const sustained = (q: Observation[] | undefined) => q && q.some((f) => f.a > level * 0.12)
    const phrase = groups
      .slice(i - Number(!!sustained(groups[i - 1])), i + 1 + Number(!!sustained(groups[i + 1])))
      .flat()
    const nearby = accompaniment(phrase, dt, bpm, level)
    for (const key of ['bassLag', 'lowGate', 'airGate', 'kitAccent'] as const) {
      if (local[key] != null || nearby[key] == null) continue
      if (key === 'bassLag' && !(local.lock > 0)) continue
      if (key === 'lowGate' && !group.some((f) => f.low > level * 0.075)) continue
      if ((key === 'airGate' || key === 'kitAccent') && !local.kit) continue
      local[key] = nearby[key]
    }
    return local
  })
  const stacked = mean(backing.map((b) => b.layers)) > 0.28
  const band = stacked && upper.changes.length >= 4 ? 'top' : 'midi'
  const track = band === 'top' ? upper : prominent
  const summary = phrasing(stable, track.changes, frames.length, dt, band)
  const temper = (p: Phrasing, layers: number) => {
    // Several simultaneous voices make the loudest ridge less trustworthy.
    const ambiguity = layers * (1 - mean(stable.map((f) => f.clarity)))
    p.clarity *= 1 - ambiguity * 0.52
    p.leaps *= 1 - ambiguity * 0.73
    p.burst *= 1 - ambiguity * 0.65
    p.motion *= 1 - ambiguity * 0.5
    return p
  }
  temper(summary, mean(backing.map((b) => b.layers)))
  const lines = groups
    .map((group, k) =>
      phrasing(
        group.filter((f) => f.a > level * 0.079 && f.clarity > 0.103),
        track.changes.filter((c) => Math.floor((c.i * 8) / frames.length) === k),
        group.length,
        dt,
        band,
      ),
    )
    .map((p, i) => temper(p, backing[i].layers))
  const tails: number[] = []
  for (const { i } of prominent.changes) {
    const f = frames[i]
    if (
      i + 6 >= frames.length ||
      frames[i + 6].chunk !== f.chunk ||
      Math.abs(frames[i + 6].midi - f.midi) >= 0.8
    )
      continue
    const up = Math.max(f.a, frames[i + 1].a, frames[i + 2].a)
    tails.push(unit(1 - frames[i + 6].a / up))
  }
  const tones = stable.filter((f) => f.a > level * 0.19)
  const stat = (fun: (f: (typeof stable)[number]) => number) => mean(tones.map(fun))
  const color = {
    hollow: stat((f) => unit((f.odd - f.even - 0.025) * 5.2)),
    brilliance: stat((f) => unit(Math.min(f.even * 2.3, (f.odd + f.upper) * 4))),
    decay: mean(tails),
    lowPulse: unit(mean(frames.map((f) => f.low)) / (level || 1)),
  }
  return {
    phrasing: summary,
    expression: expression(frames, level, dt),
    lines,
    color,
    backing,
    guard,
    steady: color.lowPulse > 0.16 || (paired && color.lowPulse > 0.055) ? steady : undefined,
  }
}
// This theme is generated without a source contour. Rotate its answer on
// a return and invert the interval direction in the contrasting phrase.
export function themeShape(seed: (bar: number, stream: number) => () => number, drive: number) {
  const random = seed(0, 82 + drive)
  let sign = random() < 0.5 ? -1 : 1
  const calls = Array.from({ length: 4 }, (_, i) => {
    if (i && random() < 0.61) sign *= -1
    return sign * (random() < 0.28 ? 4 : 2)
  })
  return (bar: number, beat: number) => {
    const phrase = bar % 8
    const index = bar % 2 ? 3 - beat : beat
    const answer = bar % 2 ? -1 : 1
    const reverse = phrase === 4 || phrase === 5
    const change = phrase >= 2 && beat > 1
    return calls[(index + (change ? 1 : 0)) % 4] * answer * (reverse ? -1 : 1)
  }
}
// Sketch a two-bar question and answer from unordered performance habits.
// Pitch direction, accents, rests and scale degrees come from this take's seed.
// Bar pairs share a motif, with a shorter response and a contrasting middle.
export function phrasePlan(
  p: Phrasing,
  bar: number,
  beats: number,
  seed: (bar: number, stream: number) => () => number,
  density: number,
  swung: number,
  drive: number,
  position = bar,
) {
  const pair = bar % 2,
    bridge = bar % 8 === 4 || bar % 8 === 5
  // Reuse the question on each return, but let the answer, breath
  // and second half of each phrase develop beyond the first two bars.
  const opening = bar % 4 === 0
  const roll = seed(opening ? (bridge ? 2 : 0) : 8 + position, 31 + drive)
  const vary = seed(position, 57 + drive)
  const pivot = seed(Math.floor(bar / 8) % 2, 42 + drive)
  const low = Math.max(51, Math.min(67, Math.round(48 + 34 * p.center - 6 - 6 * p.span)))
  const high = Math.min(88, low + Math.max(9, Math.round(12 + 10 * p.span)))
  let sign = pivot() > 0.5 ? 1 : -1
  const anchor = (pair ? -1 : 1) * sign
  const breath = position % 4 === 3 ? (drive === 1 ? 1 : 2) : pair && vary() < 0.54 ? 1 : 0
  const activity = unit(p.motion * 0.48 + p.short * 0.16 + density * 0.36 + drive * 0.13)
  const plan = []
  for (let beat = 0; beat < beats; beat++) {
    const lift = beat > 0 && roll() < p.turns
    if (lift) sign *= -1
    const leap = roll() < p.leaps
    const space =
      beat >= Math.max(1, beats - breath) || (beat !== 0 && roll() < 0.065 + (1 - activity) * 0.42)
    const offset = beat > 0 && roll() < 0.06 + swung * 0.76
    const grace = roll() < p.burst * activity * 0.83
    const split = !offset && roll() < (activity * 0.55 + drive * 0.19) * (beat === beats - 1 ? 0.42 : 1)
    // Change the tail on the reprise while keeping its opening rhythm.
    const response = bar % 4 >= 2 && beat >= Math.floor(beats / 2)
    if (response && vary() < 0.64) sign *= -1
    const jump = sign * (leap ? 3 + Math.floor(roll() * 4) : 1 + Math.floor(roll() * 2))
    plan.push({
      low,
      high,
      space,
      offset,
      split: response && !offset && vary() < 0.41 ? !split : split,
      grace,
      jump,
      anchor,
      gate: unit(0.98 - 0.49 * p.short + roll() * 0.18),
    })
  }
  return plan
}

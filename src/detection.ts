import type { Note } from './types'
import { degrees, vocalModes } from './harmony.ts'
import { scaleMelody } from './scaleBank.ts'
import { clamp, LIMIT, note } from './events-kit'

// Analyze the user's mono sample once. Patterns stay editable and never require a live microphone.
export function detectEvents(
  kind: string,
  buf: Float32Array,
  rate: number,
  bpm: number,
  options?: Record<string, number>,
  tuning = 440,
): Note[] {
  if (
    !buf.length ||
    !Number.isFinite(rate) ||
    rate < 3000 ||
    rate > 384000 ||
    !Number.isFinite(bpm) ||
    bpm <= 0
  )
    return []
  if (kind === 'audioToPulse') {
    if (options && options.threshold > 0) {
      const gate = makePeakGate(options.threshold, options.release)
      const out: Note[] = []
      for (let i = 0; i < buf.length && out.length < LIMIT; i++) {
        if (gate.step(Math.abs(buf[i]), 1 / rate))
          out.push(note(((i / rate) * bpm) / 15, options.pitch ?? 36, options.width ?? 0.25, 1))
      }
      return out
    }
    return attacks(buf, rate, bpm / 15, options?.release)
  }
  if (kind === 'noteSinger')
    return options?.analysis === 1
      ? scaleMelody(buf, rate, bpm, options, tuning)
      : melody(buf, rate, bpm / 15)
  return []
}

export function makePeakGate(threshold: number, release = 50) {
  const limit = Math.max(0.001, threshold)
  let peak = 0,
    fill = 0,
    interval = -1,
    decay = 1
  // A brief peak hold prevents the zero crossings of a sustained tone from
  // rearming the trigger. Track how much of a long meter frame is below the cut.
  return {
    step(magnitude: number, seconds: number) {
      if (!(seconds > 0)) return false
      if (seconds !== interval) {
        interval = seconds
        decay = 2 ** (-seconds / 0.01)
      }
      const old = peak
      peak = Math.max(Number.isFinite(magnitude) ? magnitude : 0, peak * decay)
      const wasReady = fill < 0.01
      if (peak >= limit) fill = Math.min(1, fill + seconds * 1000)
      else {
        const tail = old > limit ? 0.01 * Math.log2(old / limit) : 0
        fill = Math.max(0, fill - (1000 * Math.max(0, seconds - tail)) / Math.max(0.01, release))
      }
      return wasReady && fill >= 0.01
    },
    get armed() {
      return fill < 0.01
    },
  }
}
const vocalScales = vocalModes.map(degrees)
export function vocalPitch(pitch: number, p: Record<string, number>) {
  const scale = vocalScales[p.scale] ?? vocalScales[0]
  const root = p.root ?? 0
  const source = Math.round(pitch)
  for (let d = 0; d <= 6; d++)
    for (const key of [source - d, source + d]) {
      if (scale.includes((((key - root) % 12) + 12) % 12))
        return key + (p.transpose ?? 0) + 12 * (p.octave ?? 0)
    }
  return source
}
function attacks(buf: Float32Array, rate: number, stepsPerSecond: number, release = 50): Note[] {
  const hop = Math.max(1, Math.round(rate * 0.005))
  const count = Math.ceil(buf.length / hop)
  const level = new Float32Array(count)
  let peak = 0
  for (let frame = 0; frame < count; frame++) {
    const start = frame * hop,
      end = Math.min(start + hop, buf.length)
    let power = 0
    for (let i = start; i < end; i++) power += (buf[i] || 0) ** 2
    level[frame] = Math.sqrt(power / (end - start))
    peak = Math.max(peak, level[frame])
  }
  if (!Number.isFinite(peak) || peak < 0.002) return []
  const result: Note[] = []
  let envelope = 0,
    last = -Infinity
  for (let i = 0; i < count && result.length < LIMIT; i++) {
    const x = level[i]
    // Compare against a decaying peak. A single sustained tone should produce one attack.
    if (i - last >= release / 5 && x > Math.max(peak * 0.04, envelope * 1.6, 0.002)) {
      let max = x
      for (let j = i + 1; j < Math.min(i + 6, count); j++) max = Math.max(max, level[j])
      result.push(note(((i * hop) / rate) * stepsPerSecond, 36, 0.25, Math.sqrt(max / peak)))
      last = i
    }
    envelope = Math.max(x, envelope * 0.9)
  }
  return result
}

// YIN-style normalized lag differences. Pick the first strong periodic minimum and
// interpolate its position between samples to avoid octave and rounding errors.
function fundamental(samples: Float32Array, start: number, window: number, rate: number, diff: Float64Array) {
  const minLag = Math.max(2, Math.floor(rate / 1200))
  const maxLag = Math.min(diff.length - 1, Math.floor(rate / 65))
  let cumulative = 0
  diff[0] = 1
  for (let lag = 1; lag <= maxLag; lag++) {
    let delta = 0
    for (let j = start; j < start + window; j++) {
      const d = samples[j] - samples[j + lag]
      delta += d * d
    }
    cumulative += delta
    diff[lag] = cumulative > 1e-12 ? (delta * lag) / cumulative : 1
    const k = lag - 1
    if (k < minLag || diff[k] >= 0.16 || diff[k - 1] < diff[k] || diff[k + 1] < diff[k]) continue
    const a = diff[k - 1],
      b = diff[k],
      c = diff[k + 1]
    const epsilon = a + c - 2 * b
    const shift = epsilon > 0 ? clamp((a - c) / (2 * epsilon), -0.5, 0.5) : 0
    const frequency = rate / (k + shift)
    return Math.round(69 + 12 * Math.log2(frequency / 440))
  }
  return -1
}

function melody(buf: Float32Array, rate: number, stepsPerSecond: number): Note[] {
  // The useful voice range needs only a fraction of the source bandwidth.
  const stride = Math.max(1, Math.floor(rate / 6000))
  const hz = rate / stride
  const data = new Float32Array(Math.floor(buf.length / stride))
  let peak = 0
  for (let i = 0; i < data.length; i++) {
    let sum = 0
    for (let k = 0; k < stride; k++) sum += buf[i * stride + k] || 0
    data[i] = sum / stride
    peak = Math.max(peak, Math.abs(data[i]))
  }
  if (!Number.isFinite(peak) || peak < 0.004) return []
  const hop = Math.round(hz * 0.01),
    window = Math.round(hz * 0.025)
  const diff = new Float64Array(Math.floor(hz / 65) + 1)
  const pitches: number[] = [],
    energy: number[] = []
  const floor = Math.max(0.002, peak * 0.018)
  let max = floor
  for (let t = 0; t + window + diff.length <= data.length; t += hop) {
    let e = 0
    for (let i = t; i < t + window; i++) e += data[i] ** 2
    const level = Math.sqrt(e / window)
    max = Math.max(max, level)
    pitches.push(level < floor ? -1 : fundamental(data, t, window, hz, diff))
    energy.push(level)
  }
  // Suppress isolated detector errors without bridging a real rest.
  const stable = pitches.map((pitch, i) =>
    i > 0 && i + 1 < pitches.length && pitches[i - 1] === pitches[i + 1] ? pitches[i - 1] : pitch,
  )
  const result: Note[] = []
  for (let i = 0; i < stable.length && result.length < LIMIT;) {
    const pitch = stable[i]
    let end = i + 1,
      level = energy[i]
    while (end < stable.length && stable[end] === pitch) {
      level = Math.max(level, energy[end])
      end++
    }
    if (pitch >= 0 && pitch <= 127 && end - i >= 3) {
      const center = (window + diff.length) / 2
      const from = i === 0 ? 0 : i * hop + center
      const to = end === stable.length ? data.length : end * hop + center
      const step = (from / hz) * stepsPerSecond
      const length = ((to - from) / hz) * stepsPerSecond
      result.push(note(step, pitch, length, clamp(level / max, 0.01, 1)))
    }
    i = end
  }
  return result
}

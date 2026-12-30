import { degrees, vocalModes } from './harmony.ts'
import type { Note } from './types.ts'

// One resonator per scale degree. Run below audio rate because the highest
// analysis bin is below 800 Hz. A short box filter precedes decimation.
export function scaleBank(rate: number, p: Record<string, number>, tuning = 440) {
  const stride = Math.max(1, Math.floor(rate / 12000)),
    sr = rate / stride
  const intervals = degrees(vocalModes[p.scale])
  const count = Math.min(40, 4 * intervals.length)
  const bins = Array.from({ length: count }, (_, i) => {
    const pitch = 24 + p.root + 12 * Math.floor(i / intervals.length) + intervals[i % intervals.length]
    const w = (2 * Math.PI * tuning * 2 ** ((pitch - 69) / 12)) / sr
    const alpha = Math.sin(w) / (2 * (40 + 2 * (count - i)))
    return {
      pitch,
      k: alpha / (1 + alpha),
      a: (2 * Math.cos(w)) / (1 + alpha),
      b: (1 - alpha) / (1 + alpha),
      y1: 0,
      y2: 0,
      peak: 0,
    }
  })
  let x1 = 0,
    x2 = 0,
    sum = 0,
    phase = 0
  const decay = Math.exp(-1 / (sr * 0.05))
  function push(x: Float32Array, from = 0, to = x.length) {
    for (let i = from; i < to; i++) {
      sum += x[i]
      if (++phase < stride) continue
      const value = sum / stride,
        delta = value - x2
      x2 = x1
      x1 = value
      sum = phase = 0
      for (let j = 0; j < count; j++) {
        const band = bins[j]
        const y = band.k * delta + band.a * band.y1 - band.b * band.y2
        band.y2 = band.y1
        band.y1 = y
        band.peak = Math.max(Math.abs(y), band.peak * decay)
      }
    }
    let winner = bins[0]
    for (const band of bins)
      if (band.peak > winner.peak) {
        const octave = (band.pitch - winner.pitch) % 12 === 0
        if (!octave || band.peak >= 2 * winner.peak) winner = band
      }
    return winner.peak > Math.max(0.0001, p.threshold ?? 0.01) ? winner.pitch : undefined
  }
  return { bins, push }
}

export function scaleMelody(
  buf: Float32Array,
  rate: number,
  bpm: number,
  p: Record<string, number>,
  tuning: number,
) {
  const bank = scaleBank(rate, p, tuning)
  const hop = Math.ceil(rate * 0.01),
    factor = bpm / (15 * rate)
  const out: Note[] = []
  let open: Note | undefined
  let candidate: number | undefined,
    repeats = 0
  for (let i = 0; i < buf.length && out.length < 4096; i += hop) {
    const end = Math.min(i + hop, buf.length)
    let peak = 0
    for (let j = i; j < end; j++) peak = Math.max(peak, Math.abs(buf[j]))
    const observed = bank.push(buf, i, end)
    const pitch = peak <= Math.max(0.0001, p.threshold ?? 0.01) ? undefined : observed
    if (pitch !== candidate) {
      candidate = pitch
      repeats = 0
    }
    ++repeats
    if (repeats === 3 && open?.pitch !== candidate) {
      const step = Math.max(0, i - 2 * hop) * factor
      if (open) open.length = Math.max(0.001, step - open.step)
      open = candidate == null ? undefined : { pitch: candidate, velocity: 80 / 127, length: 0.001, step }
      if (open) out.push(open)
    }
    if (open) open.length = end * factor - open.step
  }
  return out
}

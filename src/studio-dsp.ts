import type { Processor } from './production.ts'
import { measureMaster } from './space-meter.ts'
const db = (x: number) => 10 ** (x / 20)
const tau = Math.PI * 2
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(x, b))
export const rooms = ['plate', 'spring', 'hall', 'chamber', 'shimmer']
export const dynamics = ['fet', 'opto', 'vca', 'variMu']

// A lossless Householder junction followed by damped, decaying delay lines.
// The spring has a dispersive all-pass, shimmer crossfades two octave taps.
function space(l: Float32Array, r: Float32Array, sr: number, p: Processor) {
  const spring = p.kind === 'spring',
    plate = p.kind === 'plate',
    shimmer = p.kind === 'shimmer'
  const scale = spring ? 0.33 : plate ? 0.66 : p.kind === 'chamber' ? 0.81 : 1.37
  const lines = [0.0231, 0.0313, 0.0417, 0.0531, 0.0267, 0.0371, 0.0483, 0.0597].map((d, i) => {
    const length = Math.round(sr * d * scale) | 1
    return {
      y: new Float32Array(length),
      gain: 10 ** ((-3 * length) / (sr * (p.decay ?? (plate ? 1.8 : spring ? 1.2 : 2.7)))),
      lp: 0,
      ap: 0,
      phase: i / 8,
    }
  })
  const a = 1 - Math.exp((-tau * (p.frequency ?? (plate ? 9200 : spring ? 3400 : 5500))) / sr)
  for (let i = 0; i < l.length; i++) {
    let sum = 0,
      left = 0,
      right = 0
    for (let k = 0; k < 8; k++) {
      const b = lines[k],
        n = b.y.length
      let z = b.y[i % n]
      if (spring) {
        const y = b.ap - z * 0.7
        b.ap = z + 0.7 * y
        z = y
      } else if (shimmer) {
        const u = (b.phase + i / n) % 1,
          w = Math.abs(2 * u - 1)
        z =
          0.65 * z +
          0.35 *
            ((1 - w) * b.y[(i + Math.floor(u * n)) % n] + w * b.y[(i + Math.floor(((u + 0.5) % 1) * n)) % n])
      }
      b.lp += a * (z - b.lp)
      sum += b.lp
      if (k % 2) right += b.lp * (k < 4 ? 1 : -1)
      else left += b.lp * (k < 4 ? -1 : 1)
    }
    for (let k = 0; k < 8; k++) {
      const b = lines[k]
      b.y[i % b.y.length] = (k % 2 ? r[i] : l[i]) * 0.41 + (sum * 0.25 - b.lp) * b.gain
    }
    l[i] += p.amount * (left * 0.48 - l[i] * 0.36)
    r[i] += p.amount * (right * 0.48 - r[i] * 0.36)
  }
}
// Linear interpolation into a 4x nonlinear stage, then a centred 33-tap lowpass.
// Pad and trim the FIR lookahead so parallel paths stay aligned.
const kernel = Float64Array.from({ length: 33 }, (_, i) => {
  const x = i - 16
  return (
    (x ? Math.sin(0.225 * Math.PI * x) / (Math.PI * x) : 0.225) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 16))
  )
})
function drive(row: Float32Array, sr: number, p: Processor) {
  const taps = new Float64Array(64),
    d = db(p.gain ?? 6) * 2.3
  const a = 1 - Math.exp((-tau * 190) / (sr * 4)),
    b = 1 - Math.exp((-tau * 2850) / (sr * 4))
  let low = 0,
    mid = 0
  for (let i = 0; i < row.length + 4; i++) {
    const x = row[i] ?? 0,
      step = ((row[i + 1] ?? 0) - x) / 4
    for (let j = 0; j < 4; j++) {
      const v = x + j * step
      low += a * (v - low)
      mid += b * (v - mid)
      const h = (4 * i + j) & 63
      taps[h] =
        0.53 * Math.tanh(low * d * 0.67) +
        0.43 * Math.tanh((mid - low) * d) +
        0.34 * Math.tanh((v - mid) * d * 1.36)
      if (!j && i >= 4) {
        let wet = 0
        for (let k = 0; k < 33; k++) wet += taps[(h - k) & 63] * kernel[k]
        row[i - 4] += p.amount * (wet - row[i - 4])
      }
    }
  }
}

function correction(x: Float32Array, sr: number, p: Processor) {
  // Windowed overlap-add. Only transpose frames with a clear periodic peak.
  const frame = Math.round(sr * 0.064),
    hop = Math.floor(frame / 4),
    y = new Float32Array(x.length)
  for (let i = -3 * hop; i < x.length; i += hop) {
    let best = 0.75,
      lag = 0
    const step = Math.max(1, Math.round(sr / 8000))
    for (let k = Math.floor(sr / 1100); k < sr / 65; k += step) {
      let dot = 0,
        energy = 0
      for (let j = Math.max(0, i); j < Math.min(x.length - k, i + frame - k); j += step) {
        dot += x[j] * x[j + k]
        energy += x[j] ** 2 + x[j + k] ** 2
      }
      const score = (2 * dot) / (energy + 1e-8)
      if (score > best) {
        best = score
        lag = k
      } else if (lag && score < best - 0.04) break
    }
    const midi = lag ? 69 + 12 * Math.log2(sr / (lag * 440)) : 0
    const factor = 2 ** (((Math.round(midi) - midi) * p.amount) / 12)
    for (let j = Math.max(0, -i); j < Math.min(4 * hop, x.length - i); j++) {
      const pos = i + 2 * hop + (j - 2 * hop) * factor,
        k = Math.floor(pos)
      y[i + j] +=
        (0.25 - 0.25 * Math.cos((tau * j) / (4 * hop))) *
        ((x[k] ?? 0) * (k + 1 - pos) + (x[k + 1] ?? 0) * (pos - k))
    }
  }
  x.set(y)
}
function master(b: AudioBuffer, p: Processor) {
  const m = measureMaster(b)
  const gain = Math.min((p.ceiling ?? -1.2) - m.truePeak, (p.target ?? -16) - m.integrated, 12)
  if (!Number.isFinite(gain)) return
  const g = db(gain * p.amount)
  for (let ch = 0; ch < 2; ch++) {
    const row = b.getChannelData(ch)
    for (let i = 0; i < row.length; i++) row[i] *= g
  }
}
export function processRack(buf: AudioBuffer, p: Processor, key?: AudioBuffer) {
  const sr = buf.sampleRate,
    l = buf.getChannelData(0),
    r = buf.getChannelData(1),
    mix = p.amount
  if (p.kind === 'trim') {
    const gain = 1 + mix * (db(p.gain ?? 0) - 1)
    for (let i = 0; i < l.length; i++) {
      l[i] *= gain
      r[i] *= gain
    }
    return true
  }
  if (rooms.includes(p.kind)) {
    space(l, r, sr, p)
    return true
  }
  if (p.kind === 'truePeak') {
    master(buf, p)
    return true
  }
  if (dynamics.includes(p.kind)) {
    const [attack, release, ratio, knee] = (
      {
        fet: [0.36, 65, 8, 1],
        opto: [13, 420, 3, 9],
        vca: [4, 105, 4, 3],
        variMu: [25, 275, 2, 14],
      } as Record<string, number[]>
    )[p.kind]
    const a = 1 - Math.exp(-1000 / ((p.attack ?? attack) * sr)),
      b = 1 - Math.exp(-1000 / ((p.release ?? release) * sr))
    const kl = key?.getChannelData(0) ?? l,
      kr = key?.getChannelData(1) ?? r
    let env = 0
    for (let i = 0; i < l.length; i++) {
      const detector = Math.max(Math.abs(kl[i] ?? 0), Math.abs(kr[i] ?? 0))
      env += (detector - env) * (detector > env ? a : p.kind === 'opto' ? b / (1 + env) : b)
      const diff = 20 * Math.log10(env + 1e-8) - (p.threshold ?? -18)
      const above = diff < -knee / 2 ? 0 : diff > knee / 2 ? diff : (diff + knee / 2) ** 2 / (2 * knee)
      const g = db((p.gain ?? 0) - above * (1 - 1 / (p.ratio ?? ratio)))
      l[i] += mix * (l[i] * g - l[i])
      r[i] += mix * (r[i] * g - r[i])
    }
    return true
  }
  if (p.kind === 'monoBass' || p.kind === 'midSide') {
    const a = 1 - Math.exp((-tau * (p.frequency ?? 130)) / sr),
      g = db(p.gain ?? -3)
    let bass = 0
    for (let i = 0; i < l.length; i++) {
      const s = (l[i] - r[i]) * 0.5
      bass += a * (s - bass)
      const change = (p.kind === 'monoBass' ? -bass : s * (g - 1)) * mix
      l[i] += change
      r[i] -= change
    }
    return true
  }
  if (!['multidrive', 'pitchCorrect', 'deClick', 'dePlosive', 'deEss', 'tape'].includes(p.kind)) return false
  for (const x of [l, r]) {
    if (p.kind === 'multidrive') {
      drive(x, sr, p)
      continue
    }
    if (p.kind === 'pitchCorrect') {
      correction(x, sr, p)
      continue
    }
    const orig = p.kind === 'tape' ? x.slice() : x
    let low = 0,
      env = 0,
      h = 0
    const a = 1 - Math.exp((-tau * (p.frequency ?? (p.kind === 'deEss' ? 5100 : 125))) / sr),
      g = db(p.gain ?? 4)
    for (let i = 0; i < x.length; i++) {
      const v = x[i]
      let wet = v
      if (p.kind === 'tape') {
        const t = i / sr
        const pos = i + sr * (0.00039 * Math.sin(tau * 0.68 * t) + 0.000067 * Math.sin(tau * 7.6 * t)),
          k = Math.floor(pos)
        const m = (orig[k] ?? 0) * (k + 1 - pos) + (orig[k + 1] ?? 0) * (pos - k)
        h += 0.28 * (Math.tanh(m * g + h * 0.19) - h)
        wet = h * 0.75
      } else if (p.kind === 'deClick') {
        if (i > 0 && i < x.length - 1) {
          const adjacent = (x[i - 1] + x[i + 1]) * 0.5
          if (Math.abs(v - adjacent) > 0.06 + Math.abs(x[i - 1] - x[i + 1]) * 0.78) wet = adjacent
        }
      } else {
        low += a * (v - low)
        const s = p.kind === 'deEss' ? v - low : low
        env += (Math.abs(s) - env) * (Math.abs(s) > env ? 0.079 : 0.001)
        wet = v - s * clamp(1 - db(p.threshold ?? -24) / (env + 1e-7), 0, 0.92)
      }
      x[i] += mix * (wet - v)
    }
  }
  return true
}

// User cabinet or room IR. OfflineAudioContext compensates the render quantum.
export async function convolve(b: AudioBuffer, ir: AudioBuffer, p: Processor) {
  if (ir.duration > 12) throw Error('Choose an impulse response under 12 seconds')
  const ctx = new OfflineAudioContext(2, b.length, b.sampleRate)
  const source = ctx.createBufferSource(),
    conv = ctx.createConvolver()
  source.buffer = b
  conv.buffer = ir
  source.connect(conv).connect(ctx.destination)
  source.start()
  const wet = await ctx.startRendering()
  for (let ch = 0; ch < 2; ch++) {
    const x = b.getChannelData(ch),
      y = wet.getChannelData(ch)
    for (let i = 0; i < x.length; i++) x[i] += p.amount * (y[i] - x[i])
  }
}

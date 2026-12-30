import { measureMaster, peakEstimator } from './space-meter.ts'
import type { Processor } from './production.ts'
const db = (n: number) => 10 ** (n / 20)
// Complementary bands sum to dry at unity. Each detector links both channels,
// then a 4x reconstructed peak detector drives a look-ahead limiter.
export function multiband(buffer: AudioBuffer, p: Processor) {
  const sr = buffer.sampleRate,
    L = buffer.getChannelData(0),
    R = buffer.getChannelData(1)
  const a = 1 - Math.exp((-2 * Math.PI * 145) / sr),
    b = 1 - Math.exp((-2 * Math.PI * 3200) / sr)
  const bands = new Float64Array(6),
    env = new Float64Array(3)
  const lo = [0, 0],
    hi = [0, 0],
    ch = [L, R]
  const attack = 1 - Math.exp(-1000 / ((p.attack ?? 8) * sr)),
    release = 1 - Math.exp(-1000 / ((p.release ?? 150) * sr))
  const threshold = db(p.threshold ?? -20)
  for (let i = 0; i < L.length; i++) {
    for (let c = 0; c < 2; c++) {
      const s = ch[c][i]
      lo[c] += a * (s - lo[c])
      hi[c] += b * (s - hi[c])
      bands[c * 3] = lo[c]
      bands[c * 3 + 1] = hi[c] - lo[c]
      bands[c * 3 + 2] = s - hi[c]
    }
    const center = (bands[0] + bands[3]) * 0.5
    bands[0] = bands[3] = center
    for (let k = 0; k < 3; k++) {
      const peak = Math.max(Math.abs(bands[k]), Math.abs(bands[k + 3]))
      env[k] += (peak - env[k]) * (peak > env[k] ? attack : release)
      const g = Math.min(1, (threshold / (env[k] + 1e-9)) ** (1 - 1 / (p.ratio ?? 2.2)))
      bands[k] *= g
      bands[k + 3] *= g
    }
    for (let c = 0; c < 2; c++)
      ch[c][i] += p.amount * (bands[c * 3] + bands[c * 3 + 1] + bands[c * 3 + 2] - ch[c][i])
  }
  const meter = measureMaster(buffer),
    aim = (p.target ?? -16) - meter.integrated
  const makeup = db(Math.max(-24, Math.min(12, Number.isFinite(aim) ? aim * p.amount : 0)))
  const max = db(p.ceiling ?? -1.2)
  const detect = peakEstimator()
  const delay = Math.ceil(sr * 0.003)
  const ring = new Float32Array(delay + 1),
    q = new Int32Array(delay + 2)
  let front = 0,
    tail = 0,
    level = 1
  for (let j = 0; j < L.length + delay + 8; j++) {
    const v = detect((L[j] ?? 0) * makeup, (R[j] ?? 0) * makeup)
    while (tail !== front && q[front] < j - delay) front = (front + 1) % q.length
    while (tail !== front) {
      const prev = (tail + q.length - 1) % q.length
      if (ring[q[prev] % ring.length] > v) break
      tail = prev
    }
    ring[j % ring.length] = v
    q[tail] = j
    tail = (tail + 1) % q.length
    const i = j - delay - 8
    if (i < 0) continue
    const want = Math.min(1, max / (ring[q[front] % ring.length] + 1e-10))
    level = want < level ? want : level + (want - level) * release
    L[i] *= makeup * level
    R[i] *= makeup * level
  }
  const residual = measureMaster(buffer).truePeak - (p.ceiling ?? -1.2)
  if (residual > 0) for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= db(-residual - 0.005)
}
// First-order image sources for six walls in a rectangular room. The listener
// sits at 55% depth with a pair of ears 18 cm apart.
export function reflections(buffer: AudioBuffer, p: Processor) {
  const sr = buffer.sampleRate
  const dimensions = [5 + 8 * (p.width ?? 0.4), 6 + 10 * (p.depth ?? 0.5), 3 + 4 * (p.height ?? 0.42)]
  const origin = [dimensions[0] * (0.22 + 0.56 * (p.mic ?? 0.31)), dimensions[1] * 0.25, 1.4]
  const mono = buffer.getChannelData(0).slice(),
    right = buffer.getChannelData(1)
  for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (mono[i] + right[i])
  for (let c = 0; c < 2; c++) {
    const out = buffer.getChannelData(c)
    const ear = [dimensions[0] * 0.5 + (c ? 0.09 : -0.09), dimensions[1] * 0.55, 1.6]
    for (let wall = 0; wall < 6; wall++) {
      const mirror = origin.slice(),
        axis = wall % 3
      mirror[axis] = (wall < 3 ? 0 : dimensions[axis] * 2) - mirror[axis]
      const d = Math.hypot(...mirror.map((v, k) => v - ear[k]))
      const delay = Math.round((sr * d) / 343)
      const gain = (p.amount * 0.74) / (1 + 0.48 * d)
      let filtered = 0
      const f = 1 - Math.exp((-2 * Math.PI * (p.frequency ?? 6500)) / (sr * (1 + 0.04 * d)))
      for (let i = delay; i < out.length; i++) {
        filtered += f * (mono[i - delay] - filtered)
        out[i] += gain * filtered
      }
    }
  }
}
export function rejectHum(x: Float32Array, rate: number, p: Processor) {
  const base = p.frequency ?? 50
  for (let k = 1; k <= 6 && k * base < rate * 0.46; k++) {
    const w = (2 * Math.PI * k * base) / rate,
      c = -2 * Math.cos(w),
      a = Math.sin(w) / (2 * (p.q ?? 16))
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0
    for (let i = 0; i < x.length; i++) {
      const v = x[i],
        y = (v + c * x1 + x2 - c * y1 - (1 - a) * y2) / (1 + a)
      x2 = x1
      x1 = v
      y2 = y1
      y1 = y
      x[i] += p.amount * (y - v)
    }
  }
}

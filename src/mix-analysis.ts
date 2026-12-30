import { spectrum } from './voices-analog.ts'
import { measureMaster } from './space-meter.ts'
import type { OutputStats } from './audio.ts'

export const edges = [0, 60, 180, 500, 2000, 7000, 24000]
export const db = (gain: number) => 20 * Math.log10(gain)
export const rounded = (v: number) => Math.round(v * 100) / 100
const finite = (v: number) => (Number.isFinite(v) ? rounded(v) : null)
const size = 4096
const windowGain = Float64Array.from(
  { length: size },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
)
type Bin = { power: number[]; moment: number[]; time: number }
export type Fingerprint = ReturnType<typeof fingerprint>

// Combine channel powers, never sum channels before the FFT (antiphase signals matter).
// Each fingerprint keeps half-octave bins for comparison and six broad bands for display.
export function fingerprint(buffer: AudioBuffer) {
  const rate = buffer.sampleRate
  const curve = new Float64Array(size)
  const frames: Bin[] = []
  const bins = Array.from({ length: 26 }, (_, i) => 31.25 * 2 ** (i / 2))
  const energy = Array<number>(edges.length - 1).fill(0)
  const map = binsFor(rate, bins)
  const hop = Math.max(size / 2, Math.ceil(buffer.length / 1200))
  for (let pos = 0; pos < buffer.length; pos += hop) {
    const power = Array<number>(bins.length).fill(0)
    const moment = power.slice()
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const track = buffer.getChannelData(ch)
      for (let i = 0; i < size; i++) curve[i] = (track[pos + i - size / 2] ?? 0) * windowGain[i]
      const { real, imag } = spectrum(curve)
      for (let k = 1; k < real.length; k++) {
        const p = (real[k] ** 2 + imag[k] ** 2) / (0.75 * buffer.numberOfChannels)
        power[map[k].index] += p
        moment[map[k].index] += (p * k * rate) / size
        energy[map[k].band] += p
      }
    }
    frames.push({ power, moment, time: pos / rate })
  }
  const sum = energy.reduce((a, b) => a + b, 0)
  return {
    frames,
    bins,
    bands: energy.map((e, i) => ({
      low: edges[i],
      high: edges[i + 1],
      percent: sum ? rounded((e * 100) / sum) : 0,
    })),
  }
}
function binsFor(rate: number, bins: number[]) {
  return Array.from({ length: size / 2 }, (_, i) => {
    const hz = (i * rate) / size
    const index = bins.findIndex((v) => hz < v * 2 ** 0.25)
    const band = edges.findIndex((v) => hz < v) - 1
    return { index: index < 0 ? bins.length - 1 : index, band: band < 0 ? edges.length - 2 : band }
  })
}

export type Overlap = {
  a: string
  b: string
  hz: number
  seconds: number
  sharedDb: number
  overlapPct: number
  balanceDb: number
}
export function conflicts(stems: Map<string, Fingerprint>) {
  const rows: Overlap[] = []
  const ids = [...stems.keys()]
  for (const [i, a] of ids.entries())
    for (const b of ids.slice(i + 1)) {
      const one = stems.get(a)!,
        two = stems.get(b)!
      const shared = one.bins.map(() => 0),
        hz = shared.slice(),
        peak = shared.slice(),
        times = shared.slice()
      let total = 0,
        levelA = 0,
        levelB = 0
      const n = Math.min(one.frames.length, two.frames.length)
      for (let j = 0; j < n; j++) {
        const l = one.frames[j],
          r = two.frames[j]
        for (let k = 0; k < shared.length; k++) {
          const x = l.power[k],
            y = r.power[k],
            p = Math.min(x, y)
          levelA += x
          levelB += y
          if (p < 1e-6 || p < 0.032 * Math.max(x, y)) continue
          shared[k] += p
          hz[k] += (p * (l.moment[k] / x + r.moment[k] / y)) / 2
          total += p
          if (p > peak[k]) {
            peak[k] = p
            times[k] = l.time
          }
        }
      }
      // Require simultaneous energy in both sources, within 15 dB, not just similar averages.
      const ratio = (2 * total) / (levelA + levelB)
      if (!total || ratio < 0.08) continue
      const bin = shared.indexOf(Math.max(...shared))
      rows.push({
        a,
        b,
        hz: Math.round(hz[bin] / shared[bin]),
        seconds: rounded(times[bin]),
        sharedDb: rounded(db(Math.sqrt(total / n))),
        overlapPct: rounded(100 * ratio),
        balanceDb: rounded(db(Math.sqrt(levelA / levelB))),
      })
    }
  return rows.sort((a, b) => b.sharedDb - a.sharedDb).slice(0, 10)
}

export function measureMix(buffer: AudioBuffer, stats: OutputStats) {
  const m = measureMaster(buffer),
    l = buffer.getChannelData(0),
    r = buffer.getChannelData(1)
  let ll = 0,
    rr = 0,
    lr = 0,
    dl = 0,
    dr = 0,
    clipped = 0,
    flatTops = 0
  const run = [0, 0]
  for (let i = 0; i < l.length; i++) {
    ll += l[i] * l[i]
    rr += r[i] * r[i]
    lr += l[i] * r[i]
    dl += l[i]
    dr += r[i]
    for (let c = 0; c < 2; c++) {
      const row = c ? r : l
      if (Math.abs(row[i]) >= 32766 / 32767) clipped++
      run[c] = Math.abs(row[i]) > 0.5 && row[i] === row[i - 1] ? run[c] + 1 : 0
      if (run[c] === 5) flatTops++
    }
  }
  const rms = db(Math.sqrt((ll + rr) / (l.length * 2)))
  return {
    seconds: rounded(buffer.duration),
    sampleRate: buffer.sampleRate,
    integratedLufs: finite(m.integrated),
    truePeakDbtp: finite(m.truePeak),
    samplePeakDbfs: finite(m.samplePeak),
    rmsDbfs: finite(rms),
    crestDb: finite(m.samplePeak - rms),
    correlation: finite(lr / Math.sqrt(ll * rr)),
    dcOffsetDbfs: finite(db(Math.max(Math.abs(dl), Math.abs(dr)) / l.length)),
    clippedSamples: clipped,
    flatTopRuns: flatTops,
    inputPeakDbtp: finite(db(stats.truePeak)),
    peakSeconds: rounded(stats.peakFrame / stats.sampleRate),
    limiterReductionDb: rounded(stats.reductionDb),
    overloadFrames: stats.overloads,
    hotspots: stats.hotspots
      .slice(0, 8)
      .map((h) => ({ seconds: rounded(h.frame / stats.sampleRate), dbtp: finite(db(h.peak)) })),
    bands: fingerprint(buffer).bands,
  }
}

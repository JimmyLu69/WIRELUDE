import { fingerprint, rounded } from './mix-analysis.ts'
export type Profile = { bass: number; air: number; crest: number; width: number; motion: number }
export const profileKeys = ['bass', 'air', 'crest', 'width', 'motion'] as const
export const scales = [25, 18, 6, 0.24, 4]
export function soundProfile(b: AudioBuffer, bands = fingerprint(b).bands): Profile {
  const l = b.getChannelData(0),
    r = b.getChannelData(b.numberOfChannels - 1)
  let peak = 0,
    energy = 0,
    side = 0
  const windows: number[] = []
  const hop = Math.ceil(0.25 * b.sampleRate)
  for (let start = 0; start < b.length; start += hop) {
    let block = 0
    for (let i = start; i < Math.min(b.length, start + hop); i++) {
      peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
      block += l[i] ** 2 + r[i] ** 2
      side += (l[i] - r[i]) ** 2
    }
    energy += block
    if (block / hop > 1e-9) windows.push(10 * Math.log10(block / hop))
  }
  windows.sort((a, b) => a - b)
  return {
    bass: rounded(bands[1].percent + bands[2].percent),
    air: rounded(bands[4].percent + bands[5].percent),
    width: energy ? rounded(Math.sqrt(side / (2 * energy))) : 0,
    crest: peak ? rounded(20 * Math.log10(peak / Math.sqrt(energy / (2 * b.length)))) : 0,
    motion: windows.length
      ? rounded(windows[Math.floor(0.9 * windows.length)] - windows[Math.floor(0.1 * windows.length)])
      : 0,
  }
}
export function profileDelta(a: Profile, b: Profile) {
  return profileKeys.map((k, i) => rounded(Math.max(-3, Math.min(3, (b[k] - a[k]) / scales[i]))))
}
export function distance(a: Profile, b: Profile) {
  return rounded(Math.sqrt(profileDelta(a, b).reduce((s, v) => s + v * v, 0) / 5))
}
export function pulseEstimate(onsets: number[]) {
  if (onsets.length < 4) return null
  const gaps = onsets
    .slice(1)
    .map((t, i) => t - onsets[i])
    .filter((t) => t > 0.1 && t < 2)
  if (gaps.length < 3) return null
  const scores = Array.from({ length: 141 }, (_, i) => {
    const bpm = i + 60
    const mean =
      gaps.reduce((s, t) => {
        const cycles = (t * bpm) / 60
        const candidate = [0.25, 0.5, 1, 2, 3, 4].map(
          (mult) =>
            Math.exp(-(((cycles - mult) / 0.055) ** 2)) * (mult === 1 ? 1 : mult === 0.5 ? 0.8 : 0.62),
        )
        return s + Math.max(...candidate)
      }, 0) / gaps.length
    return { bpm, confidence: rounded(mean) }
  }).sort((a, b) => b.confidence - a.confidence || Math.abs(a.bpm - 120) - Math.abs(b.bpm - 120))
  const best = scores[0]
  if (best.confidence < 0.5) return null
  return {
    ...best,
    alternative: scores.find((s) => Math.abs(s.bpm - best.bpm) > 8 && s.confidence >= best.confidence - 0.18)
      ?.bpm,
  }
}

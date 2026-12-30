import { spectrum as fft } from './voices-analog.ts'
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
export function spectrum(b: AudioBuffer) {
  const n = 4096,
    energy = Array<number>(8).fill(0),
    block = new Float64Array(n)
  // Compare distributions, not gain. Include both channels and give the whole file a vote.
  const count = Math.min(96, Math.max(1, Math.ceil(b.length / n)))
  for (let ch = 0; ch < Math.min(2, b.numberOfChannels); ch++) {
    const x = b.getChannelData(ch)
    for (let i = 0; i < count; i++) {
      const start = Math.round((Math.max(0, x.length - n) * i) / Math.max(1, count - 1))
      for (let j = 0; j < n; j++)
        block[j] = (x[start + j] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * j) / n))
      const { real, imag } = fft(block)
      for (let k = 1; k < real.length; k++) {
        const hz = (k * b.sampleRate) / n
        if (hz < 30 || hz > 16000) continue
        const bin = clamp(Math.round(Math.log2(hz / 63)), 0, 7)
        energy[bin] += real[k] ** 2 + imag[k] ** 2
      }
    }
  }
  const total = energy.reduce((s, x) => s + x, 0)
  if (!(total > 1e-12)) throw Error('No signal')
  return energy.map((e) => 10 * Math.log10(1e-8 + e / total))
}
export function matchBands(a: number[], b: number[], strength = 0.65) {
  const raw = a.map((x, i) => clamp(b[i] - x, -14, 14) * clamp((Math.max(x, b[i]) + 72) / 24, 0, 1))
  return raw.map(
    (x, i) =>
      Math.round(
        10 * clamp(strength * (0.7 * x + 0.15 * (raw[i - 1] ?? x) + 0.15 * (raw[i + 1] ?? x)), -9, 9),
      ) / 10,
  )
}

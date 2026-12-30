import type { Processor } from './production.ts'
export const stageKinds = ['deEss', 'bandComp', 'grainDelay', 'djFilter', 'modalBody', 'studioDrive']
// Pure factory, also embedded in the worklet. Keep all state outside the block loop.
export function makeStage(sr: number, p: Processor) {
  const k = p.kind,
    mix = p.amount
  const low = new Float64Array(2),
    high = new Float64Array(2),
    env = new Float64Array(3)
  const lanes = new Float64Array(6)
  const cutoff = Math.min(sr * 0.45, p.frequency ?? (k === 'deEss' ? 5100 : k === 'modalBody' ? 220 : 1200))
  const a = 1 - Math.exp((-2 * Math.PI * (k === 'bandComp' ? 155 : cutoff)) / sr),
    b = 1 - Math.exp((-2 * Math.PI * 3400) / sr)
  const attack = 1 - Math.exp(-1000 / ((p.attack ?? (k === 'deEss' ? 0.32 : 8)) * sr)),
    release = 1 - Math.exp(-1000 / ((p.release ?? 85) * sr))
  const threshold = 10 ** ((p.threshold ?? (k === 'deEss' ? -24 : -22)) / 20),
    power = 1 - 1 / (p.ratio ?? 3)
  const drive = 10 ** ((p.gain ?? 9) / 20)
  const width = p.width ?? 0.34
  const period = Math.max(128, Math.round((p.at ?? 0.235) * sr))
  const grain = Math.max(64, Math.floor(0.072 * sr)),
    ringSize = k === 'grainDelay' ? Math.min(sr * 2, period) + grain * 2 + 1 : 1
  const line = [new Float32Array(ringSize), new Float32Array(ringSize)]
  const delay = Math.min(sr * 2, period)
  const modes = [1, 2.008, 3.02, 4.19, 5.54, 7.7].filter((v) => v * cutoff < sr * 0.48)
  const radius = Math.exp(-6.91 / (sr * (p.decay ?? 0.85)))
  const resonances = modes.map((v) => 2 * radius * Math.cos((2 * Math.PI * cutoff * v) / sr))
  const z1 = new Float64Array(12),
    z2 = new Float64Array(12)
  // 4x drive. Low-pass the saturated waveform before decimation. Delay dry by
  // the same 16 sub-samples as the FIR centre.
  const coeff = new Float64Array(33)
  let sum = 0
  for (let j = 0; j < 33; j++) {
    const x = j - 16
    coeff[j] =
      (x === 0 ? 0.22 : Math.sin(Math.PI * 0.22 * x) / (Math.PI * x)) *
      (0.42 - 0.5 * Math.cos((Math.PI * j) / 16) + 0.08 * Math.cos((Math.PI * j) / 8))
    sum += coeff[j]
  }
  const fir = [new Float64Array(64), new Float64Array(64)],
    dry = [new Float64Array(8), new Float64Array(8)]
  let frame = 0
  const bias = p.cabinet === 'bright' ? 0.24 : p.cabinet === 'closed' ? -0.13 : 0.06
  const dc = Math.tanh(bias)
  return (l: Float32Array, r: Float32Array, n: number) => {
    for (let i = 0; i < n; i++, frame++) {
      for (let ch = 0; ch < 2; ch++) {
        const out = ch ? r : l,
          x = out[i]
        let wet = x
        if (k === 'bandComp' || k === 'djFilter' || k === 'deEss') {
          low[ch] += a * (x - low[ch])
          const top = x - low[ch]
          if (k === 'bandComp') {
            high[ch] += b * (x - high[ch])
            lanes[3 * ch] = low[ch]
            lanes[3 * ch + 1] = high[ch] - low[ch]
            lanes[3 * ch + 2] = x - high[ch]
            continue
          }
          if (k === 'djFilter') wet = (p.gain ?? -1) > 0 ? top : low[ch]
          else {
            const s = Math.abs(top)
            env[ch] += (s - env[ch]) * (s > env[ch] ? attack : release)
            wet = x - top * Math.max(0, Math.min(0.92, 1 - threshold / (env[ch] + 1e-7)))
          }
        } else if (k === 'modalBody') {
          wet = 0
          for (let j = 0; j < modes.length; j++) {
            const q = ch * 6 + j
            const y = x + resonances[j] * z1[q] - radius * radius * z2[q]
            wet += ((y - z2[q]) * (1 - radius) * 1.8) / modes[j]
            z2[q] = z1[q]
            z1[q] = y
          }
          wet = Math.tanh(wet)
        } else if (k === 'grainDelay') {
          const head = frame % ringSize,
            phase = frame % grain
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * phase) / grain)
          const pos = head - delay + ringSize * 2
          const v1 = line[ch][(pos - Math.round(phase * width)) % ringSize]
          const v2 = line[ch][(pos - Math.round(((phase + grain / 2) % grain) * width)) % ringSize]
          wet = w * v1 + (1 - w) * v2
          line[ch][head] = x + Math.tanh(wet) * (p.depth ?? 0.35) * 0.92
        } else if (k === 'studioDrive') {
          const bank = fir[ch],
            head = (frame * 4) & 63
          dry[ch][frame & 7] = x
          for (let j = 0; j < 4; j++) {
            const s = low[ch] + (x - low[ch]) * (j + 1) * 0.25
            bank[head + j] = Math.tanh(s * drive + bias) - dc
          }
          low[ch] = x
          wet = 0
          for (let q = 0; q < 33; q++) wet += coeff[q] * bank[(head + 3 - q) & 63]
          wet /= sum * Math.max(1, Math.sqrt(drive))
          out[i] = dry[ch][(frame - 4) & 7] * (1 - mix) + wet * mix
          continue
        }
        out[i] = x + (wet - x) * mix
      }
      if (k === 'bandComp') {
        let left = 0,
          right = 0
        for (let j = 0; j < 3; j++) {
          const peak = Math.max(Math.abs(lanes[j]), Math.abs(lanes[3 + j]))
          env[j] += (peak - env[j]) * (peak > env[j] ? attack : release)
          const g = Math.min(1, (threshold / (env[j] + 1e-9)) ** power)
          left += g * lanes[j]
          right += g * lanes[3 + j]
        }
        l[i] += (left - l[i]) * mix
        r[i] += (right - r[i]) * mix
      }
    }
  }
}

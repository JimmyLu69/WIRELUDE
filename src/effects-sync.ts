import type { LoopSnapshot } from './effects-loop-control.ts'

const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const flats = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

// Project keys are free-form labels. Leave non-musical labels untouched.
function transposeKey(key: string, steps: number) {
  const found = /^([a-g])([#b♯♭]?)(\s.*|m|min(?:or)?|maj(?:or)?)?$/i.exec(key.trim())
  if (!found) return
  const flat = ['b', '♭'].includes(found[2])
  const pitch = 'C D EF G A B'.indexOf(found[1].toUpperCase()) + (flat ? -1 : found[2] ? 1 : 0)
  const name = (flat ? flats : names)[(pitch + steps + 36) % 12] + (found[3] || '')
  return name.length <= 32 ? name : undefined
}

export type LoopTempo = { base: number; bpm: number; ratio: number; steps: number; key?: string }
export function loopTempo(base: number, target: number, key: string, snap = true): LoopTempo | undefined {
  if (![base, target].every((v) => Number.isInteger(v) && v >= 60 && v <= 200)) return
  const interval = 12 * Math.log2(target / base)
  if (!snap) return { base, bpm: target, ratio: target / base, steps: interval }
  const low = Math.ceil(12 * Math.log2(59.5 / base))
  const high = Math.floor(12 * Math.log2(200.499 / base))
  const steps = Math.max(low, Math.min(high, Math.round(interval)))
  const ratio = 2 ** (steps / 12)
  return { base, bpm: Math.round(base * ratio), ratio, steps, key: transposeKey(key, steps) }
}

// The transport accepts whole BPM. Read at the exact pitch ratio, then correct
// the fractional tempo error with short overlapping heads before each boundary.
// Both channels share all read offsets, and the saved cycle closes on the beat.
export async function retimeLoop(audio: LoopSnapshot, plan: LoopTempo): Promise<LoopSnapshot> {
  const { left, right, rate } = audio
  const { ratio, base, bpm } = plan
  if (ratio === 1) return audio
  const length = Math.round((left.length * base) / bpm)
  if (length < 64 || length > Math.min(rate * 96, 4700000))
    throw Error('Retimed loop exceeds recording bounds.')
  const ctx = new OfflineAudioContext(2, length, rate)
  const source = ctx.createBuffer(2, left.length, rate)
  source.getChannelData(0).set(left)
  source.getChannelData(1).set(right)
  const drift = left.length / length - ratio
  const chunks = Math.abs(drift * length) < 1 ? 1 : Math.ceil(length / (2 * rate))
  const fade = Math.min(Math.round(rate * 0.022), Math.floor(length / (chunks * 5)))
  const t = (frame: number) => frame / rate
  for (let i = 0; i <= chunks; i++) {
    const anchor = Math.round((length * i) / chunks)
    const start = i === 0 ? 0 : anchor - 2 * fade
    const end = i === chunks ? length : Math.round((length * (i + 1)) / chunks) - fade
    const head = ctx.createBufferSource()
    head.buffer = source
    head.playbackRate.value = ratio
    const mix = ctx.createGain()
    if (i > 0) mix.gain.setValueAtTime(0, t(start)).linearRampToValueAtTime(1, t(start + fade))
    if (i < chunks) mix.gain.setValueAtTime(1, t(end - fade)).linearRampToValueAtTime(0, t(end))
    head.connect(mix).connect(ctx.destination)
    head.start(t(start), t(start * ratio + anchor * drift))
    head.stop(t(end))
  }
  const out = await ctx.startRendering()
  return { rate, left: out.getChannelData(0), right: out.getChannelData(1) }
}

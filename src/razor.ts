import type { PatchNode, Unit } from './patchTypes.ts'
import type { Note } from './types.ts'
import { clamp } from './events-kit.ts'

export const maxHarmonics = 320
export const bankSize = 16
// The first bank is exactly the original project format: 16 gains then 16 cents.
// Unused trailing banks are implicit, so editing a legacy patch keeps it compact.
function readBank(text: string, tuning: boolean, size?: number) {
  const tokens = text
    .trim()
    .split(/[,\s|]+/)
    .filter(Boolean)
  return Array.from({ length: size ?? (tokens.length > 32 ? maxHarmonics : bankSize) }, (_, i) => {
    const column = i + bankSize * (Math.floor(i / bankSize) + Number(tuning))
    const v = Number(tokens[column])
    if (!Number.isFinite(v)) return tuning ? 0 : 1
    return tuning ? clamp(v, -100, 100) : clamp(v, -1, 1)
  })
}
export function manualPartials(text = '', size?: number) {
  return readBank(text, false, size)
}
export function partialDetunes(text = '', size?: number) {
  return readBank(text, true, size)
}
export function writeHarmonics(levels: number[], cents: number[]) {
  let last = maxHarmonics - 1
  while (last >= bankSize && (levels[last] ?? 1) === 1 && !cents[last]) last--
  const parts: number[] = []
  for (let i = 0; i <= last; i += bankSize) {
    for (let j = i; j < i + bankSize; j++) parts.push(levels[j] ?? 1)
    if (i + bankSize <= last || cents.slice(i, i + bankSize).some(Boolean)) {
      for (let j = i; j < i + bankSize; j++) parts.push(cents[j] ?? 0)
    }
  }
  return parts.map((v) => Number(v.toFixed(6))).join(' ')
}

function included(k: number, pattern: number) {
  if (pattern === 1) return (k & (k - 1)) === 0
  if (pattern === 2) {
    // Keep the root as well as prime-numbered partials.
    for (let i = 2; i * i <= k; i++) if (!(k % i)) return false
    return true
  }
  return !pattern || (k - 1) % (pattern - 1) === 0
}

export function coefficients(node: PatchNode, fundamental = 55, nyquist = 24000) {
  const p = node.params
  const manual = manualPartials(node.text, p.partials)
  const tuning = partialDetunes(node.text, p.partials)
  const imag = new Float32Array(Math.round(p.partials) + 1)
  let sum = 0
  for (let k = 1; k < imag.length; k++) {
    if (p.manual) imag[k] = manual[k - 1]
    else {
      if (!included(k, p.series)) continue
      let color = 1,
        fixed = 0
      const frequency = fundamental * k * 2 ** (tuning[k - 1] / 1200)
      for (let band = 1; band <= 3; band++) {
        const center = p['peakHz' + band]
        if (center > 0) {
          if (frequency < nyquist) {
            const width = p['width' + band] * 100
            const offset = Math.abs(frequency - center) / width
            fixed += p['gain' + band] / (1 + Math.exp(2 * offset - Math.PI))
          }
          continue
        }
        const distance = (k - p['peak' + band]) / p['width' + band]
        color += p['gain' + band] * Math.exp(-0.5 * distance * distance)
      }
      const sign = p.invertEvery > 1 && k % p.invertEvery === 1 ? -1 : 1
      const even = k % 2 ? 1 : p.even
      const shaped = (color * even * manual[k - 1]) / Math.pow(k, p.rolloff)
      imag[k] = sign * (shaped + fixed * even * manual[k - 1])
    }
    sum += Math.abs(imag[k])
  }
  // Manual mode can attenuate a lone partial without normalization undoing the edit.
  if (sum > (p.manual ? 1 : 0)) for (let k = 1; k < imag.length; k++) imag[k] /= sum
  // Taper after normalization so a single partial can still be attenuated.
  if (p.harshnessCut > 0)
    for (let k = 1; k < imag.length; k++) {
      const hz = fundamental * k * 2 ** (tuning[k - 1] / 1200)
      imag[k] *= clamp((nyquist - hz) / p.harshnessCut, 0, 1)
    }
  return imag
}

type Spectrum = {
  nyquist: number
  read: (bins: Float32Array) => number
}
export const spectra = new Map<string, Spectrum>()
export function spectrumBin(frequency: number, nyquist: number, width: number) {
  return clamp(Math.round(((width - 1) * Math.log2(frequency / 16)) / Math.log2(nyquist / 16)), 0, width - 1)
}
export function profile(node: PatchNode, fundamental: number, nyquist: number) {
  const gains = coefficients(node, fundamental, nyquist)
  const cents = partialDetunes(node.text, gains.length - 1)
  const bins = new Float32Array(1000)
  for (let k = 1; k < gains.length; k++) {
    const frequency = fundamental * k * 2 ** (cents[k - 1] / 1200)
    if (frequency >= nyquist) continue
    const bin = spectrumBin(frequency, nyquist, bins.length)
    if (Math.abs(gains[k]) > Math.abs(bins[bin])) bins[bin] = gains[k]
  }
  return bins
}

// Group equal detunings into one band-limited oscillator. Only independently
// tuned partials require dedicated sines and each is checked against Nyquist.
export function razorUnit(ctx: BaseAudioContext, node: PatchNode): Unit {
  const p = node.params
  const output = ctx.createGain()
  output.gain.value = p.level
  const nyquist = ctx.sampleRate / 2
  const cents = partialDetunes(node.text, p.partials)
  const fixedHz = p.harshnessCut > 0 || (!p.manual && (p.peakHz1 || p.peakHz2 || p.peakHz3))
  const cache = new Map<number, ReturnType<typeof buildWaves>>()
  function buildWaves(frequency: number) {
    const gains = coefficients(node, frequency, nyquist)
    const groups = new Map<number, number[]>()
    for (let k = 1; k < gains.length; k++) {
      if (!gains[k]) continue
      const detune = cents[k - 1]
      if (!groups.has(detune)) groups.set(detune, [])
      groups.get(detune)!.push(k)
    }
    const waves = [...groups].map(([tuning, harmonics]) => {
      const ratio = 2 ** (tuning / 1200)
      const first = harmonics[0]
      if (harmonics.length === 1) return { ratio: ratio * first, weight: gains[first], lowest: ratio * first }
      const terms = new Float32Array(harmonics.at(-1)! + 1)
      for (const k of harmonics) terms[k] = gains[k]
      const wave = ctx.createPeriodicWave(new Float32Array(terms.length), terms, {
        disableNormalization: true,
      })
      return { ratio, lowest: ratio * first, weight: 1, wave }
    })
    return { gains, waves }
  }
  const active = new Set<{
    draw: (now: number, bins: Float32Array) => boolean
    stop: () => void
    bend: (value: number) => void
  }>()
  const spectrum: Spectrum = {
    nyquist,
    read(bins) {
      bins.fill(0)
      const now = ctx.currentTime
      let count = 0
      for (const voice of active) if (voice.draw(now, bins)) count++
      return count
    },
  }
  if (!('startRendering' in ctx)) spectra.set(node.id, spectrum)
  function play(time: number, length: number, pitch: number, velocity: number, n?: Note) {
    const root = 440 * 2 ** ((pitch - 69) / 12)
    const key = fixedHz ? root : 0
    let bank = cache.get(key)
    if (!bank) {
      bank = buildWaves(root)
      if (cache.size >= 16) cache.delete(cache.keys().next().value!)
      cache.set(key, bank)
    }
    const { gains, waves } = bank
    const target = n?.bend ?? 0
    const glide = (n?.bendTime ?? 0) / 1000
    const start = glide ? (n?.bendStart ?? target) : target
    let liveBend: number | undefined
    const amp = ctx.createGain()
    const pan = ctx.createStereoPanner()
    const sources: OscillatorNode[] = []
    const firstAudible = root * 2 ** (Math.min(start, target) / 12)
    for (const { ratio, lowest, wave, weight } of waves) {
      if (lowest * firstAudible >= nyquist) continue
      const src = ctx.createOscillator()
      if (wave) src.setPeriodicWave(wave)
      // Keep the fundamental below the AudioParam ceiling even on downward bends.
      src.frequency.value = Math.min(nyquist, root * ratio)
      const shift = Math.max(0, 1200 * Math.log2((root * ratio) / nyquist))
      src.detune.setValueAtTime(100 * start + shift, time)
      if (glide) src.detune.linearRampToValueAtTime(100 * target + shift, time + glide)
      if (weight === 1) src.connect(amp)
      else {
        const mix = ctx.createGain()
        mix.gain.value = weight
        src.connect(mix).connect(amp)
      }
      sources.push(src)
    }
    if (!sources.length) return () => {}
    pan.pan.value = n?.pan ?? 0
    amp.connect(pan).connect(output)
    const a = amp.gain
    a.setValueAtTime(0, time)
    a.linearRampToValueAtTime(velocity, time + p.attack)
    a.linearRampToValueAtTime(velocity * p.sustain, time + p.attack + p.decay)
    let off = Infinity
    function release(at: number) {
      if (Number.isFinite(off)) return
      off = at
      // Pin the sustain end explicitly. A ramp after cancelAndHoldAtTime
      // alone can start at the end of decay on a scheduled offline note.
      const elapsed = Math.max(0, at - time)
      a.cancelScheduledValues(at)
      if (elapsed <= p.attack) a.linearRampToValueAtTime((velocity * elapsed) / p.attack, at)
      else if (elapsed <= p.attack + p.decay) {
        const decay = (elapsed - p.attack) / p.decay
        a.linearRampToValueAtTime(velocity * (1 - (1 - p.sustain) * decay), at)
      } else a.setValueAtTime(velocity * p.sustain, at)
      a.linearRampToValueAtTime(0, at + p.release)
      for (const voice of sources) voice.stop(at + p.release + 0.002)
    }
    const voice = {
      draw(now: number, bins: Float32Array) {
        if (now < time || now >= off + p.release || !a.value) return false
        const bend =
          liveBend ?? (glide ? start + (target - start) * Math.min(1, (now - time) / glide) : target)
        const f = root * 2 ** (bend / 12)
        const level = a.value * output.gain.value
        for (let k = 1; k < gains.length; k++) {
          if (!gains[k]) continue
          const Hz = f * k * 2 ** (cents[k - 1] / 1200)
          if (Hz >= nyquist) continue
          const bin = spectrumBin(Hz, nyquist, bins.length)
          const v = gains[k] * level
          if (Math.abs(v) > Math.abs(bins[bin])) bins[bin] = v
        }
        return true
      },
      bend(value: number) {
        if (Number.isFinite(off)) return
        liveBend = value
        for (const src of sources) {
          src.detune.cancelAndHoldAtTime(ctx.currentTime)
          src.detune.setTargetAtTime(100 * value, ctx.currentTime, 0.008)
        }
      },
      stop() {
        for (const src of sources) {
          src.onended = null
          src.stop()
          src.disconnect()
        }
        amp.disconnect()
        pan.disconnect()
      },
    }
    active.add(voice)
    sources[0].onended = () => {
      active.delete(voice)
      amp.disconnect()
      pan.disconnect()
    }
    for (const src of sources) src.start(time)
    if (Number.isFinite(length)) release(time + length)
    return () => {
      if (active.has(voice)) release(ctx.currentTime)
    }
  }
  return {
    output,
    params: { level: output.gain },
    trigger: play,
    perform: (n) => play(ctx.currentTime, Infinity, n.pitch, n.velocity, n),
    expression(_pressure, _wheel, bend) {
      if (bend !== undefined) for (const voice of active) voice.bend(bend)
    },
    dispose() {
      if (spectra.get(node.id) === spectrum) spectra.delete(node.id)
      for (const voice of active) voice.stop()
      active.clear()
      output.disconnect()
    },
  }
}

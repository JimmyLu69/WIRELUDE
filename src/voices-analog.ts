import type { ModuleSpec } from './patchTypes'
import { bank, choice, clip, control, gain, gate, hz, random, shape, tau } from './voices-tools'

export const analogParams: ModuleSpec['params'] = {
  unison: choice('Unison', ['Classic', '1', '2', '3', '4', '5', '6', '7', '8'], 2),
  width: control('Width', 0.35),
  pulseWidth: control('Pulse width', 0.5, 0.01, 0.99, 0.001),
  soften: control('Soften', 0),
  shuffle: control('Shuffle', 0, 0, 0.99, 0.001),
  phase: control('Phase', 0, 0, 360, 1, '°'),
  multiplier: control('Multiplier', 1, 0.125, 8, 0.001),
  sync: choice('Sync', ['Off', 'Ratio', 'Frequency']),
  syncRatio: control('Sync ratio', 2, 0.1, 10, 0.01),
  syncHz: control('Sync frequency', 200, 10, 999.9, 0.1, 'Hz'),
  filterEnv: choice('Filter envelope', ['Off', 'On']),
  floor: control('Minimum cutoff', 100, 10, 20000, 1, 'Hz'),
  filterAttack: control('Filter attack', 0.004, 0.001, 2, 0.001, 's'),
  filterDecay: control('Filter decay', 0.25, 0.001, 4, 0.001, 's'),
  filterSustain: control('Filter sustain', 0.22),
  filterRelease: control('Filter release', 0.25, 0.001, 4, 0.001, 's'),
  velocityLevel: control('Velocity to level', 1),
  velocityTime: control('Velocity to envelope', 0, -1, 1),
}

// Phase is measured in cycles. Alternating long/short periods and hard
// sync both repeat after TWO periods of the master oscillator.
export function cycleSample(phase: number, wave: number, pulse: number, soften: number, shuffle: number) {
  let x = phase + (wave === 1 ? 0.25 : 0)
  x -= Math.floor(x / 2) * 2
  x = x <= 1 + shuffle ? x / (1 + shuffle) : (x - 1 - shuffle) / (1 - shuffle)
  x -= Math.floor(x)
  if (wave === 3) {
    if (!soften) return x <= pulse ? 1 : -1
    const u = (x + 1 - 0.5 * pulse) % 1
    return clip((4 * Math.abs(u - 0.5) - 2 + 2 * pulse) / soften)
  }
  let y: number
  if (wave === 0) y = Math.sin(tau * x)
  else if (wave === 1) y = 4 * Math.abs(x - 0.5) - 1
  else {
    const corner = 1 - soften
    y = x < corner ? (2 * x) / corner - 1 : 1 - (2 * (x - corner)) / soften
    if (wave === 4) y = -y
  }
  return pulse === 0.5 ? y : 2 * ((y + 1) * 0.5) ** (0.2 * 25 ** pulse) - 1
}

// Generate a periodic spectrum once per shape. The platform chooses a
// band-limited table on pitch changes. Omitting bin zero removes DC bias.
export function spectrum(samples: Float64Array) {
  const n = samples.length,
    re = samples.slice(),
    im = new Float64Array(n)
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (j > i) {
      const t = re[i]
      re[i] = re[j]
      re[j] = t
    }
  }
  for (let stride = 2; stride <= n; stride *= 2) {
    const a = Math.cos(tau / stride),
      b = -Math.sin(tau / stride)
    for (let i = 0; i < n; i += stride) {
      let x = 1,
        y = 0
      for (let j = i; j < i + stride / 2; j++) {
        const k = j + stride / 2,
          u = re[k] * x - im[k] * y,
          v = re[k] * y + im[k] * x
        re[k] = re[j] - u
        im[k] = im[j] - v
        re[j] += u
        im[j] += v
        const prev = x
        x = prev * a - y * b
        y = prev * b + y * a
      }
    }
  }
  const real = new Float32Array(n / 2),
    imag = new Float32Array(n / 2)
  for (let i = 1; i < n / 2; i++) {
    real[i] = (2 * re[i]) / n
    imag[i] = (-2 * im[i]) / n
  }
  return { real, imag }
}

type Settings = Record<string, number>
const tables = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>()
function waveform(ctx: BaseAudioContext, p: Settings, ratio: number, phase: number) {
  const key = [p.wave, p.pulseWidth, p.soften, p.shuffle, ratio, phase].join(':')
  let cache = tables.get(ctx)
  if (!cache) {
    cache = new Map()
    tables.set(ctx, cache)
  }
  const existing = cache.get(key)
  if (existing) return existing
  const input = Float64Array.from({ length: 4096 }, (_, i) =>
    cycleSample((i * ratio) / 2048 + phase, p.wave, p.pulseWidth, p.soften, p.shuffle),
  )
  const { real, imag } = spectrum(input)
  const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: true })
  if (cache.size >= 96) cache.delete(cache.keys().next().value!)
  cache.set(key, wave)
  return wave
}

export function createAnalog(ctx: BaseAudioContext, p: Settings, helpers: ReturnType<typeof bank>) {
  const { play, unit, output, gesture, dc } = helpers
  const fine = dc(p.detune, 'detune')
  const cutoff = dc(p.cutoff, 'cutoff')
  // Q on a Web Audio low pass is resonance in dB. Convert the linear Q
  // used by the filter controls and keep the cable input in the same units.
  const resonance = dc(p.resonance, 'resonance')
  const q = resonance
    .connect(gain(ctx, 0.05))
    .connect(shape(ctx, (x) => 20 * Math.log10(Math.max(0.1, 20 * x)), 8193))
  const count = p.unison
  const seed = random(963)
  const factors = Array.from({ length: count }, (_, i) =>
    count === 1 ? 0 : i === 0 ? 1 : i === 1 ? 0 : seed(),
  )
  let noise: AudioBuffer | undefined
  if (p.wave === 5) {
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const samples = noise.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = seed()
  }
  return unit((time, duration, pitch, velocity, note) => {
    const scale = Math.max(
      0.001,
      1 - (p.velocityTime < 0 ? -p.velocityTime * velocity : p.velocityTime * (1 - velocity)),
    )
    const tail = p.release * scale
    const end = time + duration + tail
    const voice = gesture(time, duration + tail, output, note, true)
    const amp = gate(
      ctx,
      time,
      duration,
      1 - p.velocityLevel * (1 - velocity),
      p.attack * scale,
      tail,
      p.decay * scale,
      p.sustain,
    )
    const filter = ctx.createBiquadFilter()
    filter.frequency.value = 0
    filter.Q.value = 0
    q.connect(filter.Q)
    const wheel = gain(ctx, 1)
    voice.wheel!.connect(gain(ctx, -0.9)).connect(wheel.gain)
    let filtering: AudioNode = wheel
    let filterGain: AudioParam | undefined
    if (p.filterEnv) {
      const low = dc(p.floor)
      const env = gate(
        ctx,
        time,
        duration,
        1,
        p.filterAttack * scale,
        p.filterRelease * scale,
        p.filterDecay * scale,
        p.filterSustain,
      )
      filterGain = env.gain
      filtering = env
      cutoff.connect(env)
      low.connect(gain(ctx, -1)).connect(env)
      low.connect(wheel)
      env.connect(wheel)
      low.stop(end)
    } else cutoff.connect(wheel)
    // MIDI key-up can occur in attack or decay. Hold the instantaneous
    // envelope values before releasing, instead of imposing a fixed fade.
    helpers.onRelease((at) => {
      for (const [param, length] of [
        [amp.gain, tail],
        [filterGain, p.filterRelease * scale],
      ] as const) {
        if (!param) continue
        const value = param.value
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(at)
        else {
          param.cancelScheduledValues(at)
          param.setValueAtTime(value, at)
        }
        param.linearRampToValueAtTime(value * 0.12, at + length * 0.55)
        param.linearRampToValueAtTime(0, at + length)
      }
      return tail
    })
    wheel.connect(filter.frequency)
    amp.connect(filter).connect(voice.input)
    const base = hz(pitch) * p.multiplier
    const ratio = p.sync === 1 ? p.syncRatio : p.sync === 2 ? p.syncHz / base : 1
    const phases = p.phase / 360
    let remaining = count
    for (let i = 0; i < count; i++) {
      const factor = factors[i]
      const pan = ctx.createStereoPanner()
      pan.pan.value = count === 1 ? 0 : p.width * (i === 0 ? -1 : i === 1 ? 1 : factor)
      const weight = (i < 2 ? 1 : 1 - 0.5 * factor) / count
      const src = noise ? ctx.createBufferSource() : ctx.createOscillator()
      if ('buffer' in src) {
        src.buffer = noise!
        src.loop = true
      } else {
        src.frequency.value = base * 0.5
        src.setPeriodicWave(waveform(ctx, p, ratio, p.sync ? 0 : phases * (1 + i / count)))
      }
      const drift = p.spread * factor
      src.detune.value = drift
      if (drift) voice.pressure!.connect(gain(ctx, -drift)).connect(src.detune)
      fine.connect(src.detune)
      voice.cents.connect(src.detune)
      src.connect(gain(ctx, weight)).connect(pan).connect(amp)
      play(src, time, end, noise ? 1 + seed() * 0.95 : undefined, () => {
        fine.disconnect(src.detune)
        if (--remaining === 0) {
          q.disconnect(filter.Q)
          cutoff.disconnect(filtering)
        }
      })
    }
  })
}

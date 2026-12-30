import type { ModuleSpec, ParamSpec, PatchNode, Unit } from './patchTypes.ts'
import type { EffectGraph } from './effects-loop-control.ts'

const n = (
  label: string,
  min: number,
  max: number,
  initial: number,
  step = 0.01,
  unit?: string,
): ParamSpec => ({ label, min, max, initial, step, unit })

export const spaceSpecs: Record<string, ModuleSpec> = {
  convolutionRoom: {
    name: 'Convolution room',
    group: 'Delay',
    inputs: ['audio'],
    description:
      'Model early reflections and a diffuse tail, or choose an impulse response from the sample library.',
    params: {
      length: n('Room length', 3, 45, 12, 0.1, 'm'),
      width: n('Room width', 2.5, 35, 8, 0.1, 'm'),
      height: n('Room height', 2.2, 22, 5, 0.1, 'm'),
      position: n('Source position', 0.1, 0.9, 0.36),
      decay: n('Tail', 0.2, 5, 1.7, 0.01, 's'),
      damp: n('Damping', 0, 1, 0.48),
      early: n('Early reflections', 0, 2, 1),
      predelay: n('Pre-delay', 0, 0.3, 0.012, 0.001, 's'),
      lowcut: n('High-pass', 10, 1200, 90, 1, 'Hz'),
      tone: n('Low-pass', 500, 20000, 12000, 1, 'Hz'),
      trim: n('Wet level', 0, 2, 1),
      mix: n('Wet', 0, 1, 0.31),
    },
    modulatable: ['predelay', 'lowcut', 'tone', 'trim', 'mix'],
  },
  stereoSpace: {
    name: 'Stereo space',
    group: 'Effects',
    inputs: ['audio'],
    description: 'Position the source with travel time, head shadow, air absorption and room reflections.',
    params: {
      azimuth: n('Azimuth', -180, 180, 24, 1, '°'),
      elevation: n('Elevation', -75, 75, 0, 1, '°'),
      distance: n('Distance', 0.3, 20, 1.6, 0.01, 'm'),
      spread: n('Source width', 0, 140, 36, 1, '°'),
      head: n('Head shadow', 0, 1, 0.79),
      air: n('Air absorption', 0, 1, 0.35),
      room: n('Early reflections', 0, 1, 0.16),
      level: n('Level', 0, 4, 1),
    },
    modulatable: ['azimuth', 'elevation', 'distance', 'spread', 'head', 'air', 'room', 'level'],
  },
  mastering: {
    name: 'Mastering',
    group: 'Dynamics',
    inputs: ['audio'],
    description: 'Shape tone and stereo width before a linked lookahead limiter with loudness metering.',
    params: {
      input: n('Input gain', -18, 18, 1.5, 0.1, 'dB'),
      bass: n('Bass', -6, 6, 0, 0.1, 'dB'),
      treble: n('Treble', -6, 6, 0, 0.1, 'dB'),
      width: n('Width', 0, 2, 1),
      mono: n('Bass mono', 0, 400, 90, 1, 'Hz'),
      glue: n('Glue', 0, 1, 0.2),
      ceiling: n('Ceiling', -12, 0, -1, 0.1, 'dB'),
      lookahead: n('Lookahead', 1, 20, 5, 0.1, 'ms'),
      release: n('Release', 20, 750, 120, 1, 'ms'),
    },
    modulatable: ['input', 'bass', 'treble', 'width', 'mono', 'glue', 'ceiling', 'release'],
  },
}

type Params = PatchNode['params']
const speed = 343
// Rectangular image-source model. Times are relative to the direct sound,
// which stays outside the convolver. The listener has a 17.5 cm ear spacing.
export function reflections(p: Params, ear: number) {
  const room = [p.width, p.length, p.height]
  const source = [room[0] * p.position, room[1] * 0.29, 1.42]
  const listener = [room[0] * 0.54 + ear * 0.0875, room[1] * 0.68, 1.24]
  const range = (point: number[]) => Math.hypot(...point.map((v, i) => v - listener[i]))
  const direct = range(source)
  const taps: { seconds: number; order: number; gain: number }[] = []
  for (let x = -4; x <= 4; x++)
    for (let y = -4; y <= 4; y++)
      for (let z = -4; z <= 4; z++) {
        const order = Math.abs(x) + Math.abs(y) + Math.abs(z)
        if (!order || order > 4) continue
        const image = [x, y, z].map((n, i) => n * room[i] + (n % 2 ? room[i] - source[i] : source[i]))
        const d = range(image)
        const pan = (image[0] - listener[0]) / d
        const material = Math.pow(0.88 - 0.27 * p.damp, order) * Math.pow(0.89, Math.abs(z))
        taps.push({
          seconds: (d - direct) / speed,
          order,
          gain: ((material * direct) / d) * (1 + 0.35 * ear * pan),
        })
      }
  return taps.sort((a, b) => a.seconds - b.seconds)
}

function power(a: Float32Array) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * a[i]
  return sum
}

export function roomImpulse(ctx: BaseAudioContext, p: Params) {
  const rate = ctx.sampleRate
  const volume = p.length * p.width * p.height
  const area = 2 * (p.length * p.width + p.width * p.height + p.length * p.height)
  const meanFreeTime = (4 * volume) / (area * speed)
  const onset = Math.min(0.065, meanFreeTime * 1.4)
  const length = Math.ceil((p.decay + onset + 0.04) * rate)
  const buffer = ctx.createBuffer(2, length, rate)
  const tail = new Float32Array(length)
  for (const ch of [0, 1]) {
    const data = buffer.getChannelData(ch)
    for (const tap of reflections(p, ch ? 1 : -1)) {
      const f = tap.seconds * rate,
        start = Math.floor(f),
        frac = f - start
      const pole = Math.exp((-2 * Math.PI * (16000 / (1 + tap.order * p.damp * 1.6))) / rate)
      let amp = tap.gain * (1 - pole) * Math.pow(0.001, tap.seconds / p.decay)
      for (let i = start; i < Math.min(length - 1, start + 64); i++) {
        data[i] += amp * (1 - frac)
        data[i + 1] += amp * frac
        amp *= pole
      }
    }
    // Seeded diffuse field. Air and wall losses shorten the high-frequency
    // decay while the bass band retains the user-selected T60.
    const begin = Math.floor(onset * rate)
    const lowPole = 1 - Math.exp((-2 * Math.PI * 270) / rate)
    const midPole = 1 - Math.exp((-2 * Math.PI * 3800) / rate)
    const loss = Math.pow(0.001, 1 / (p.decay * rate))
    const midLoss = Math.pow(loss, 1 + p.damp * 0.42)
    const highLoss = Math.pow(loss, 1 + p.damp * 3.8)
    const rise = Math.max(0.004, meanFreeTime) * rate
    let l = 1,
      m = 1,
      h = 1,
      low = 0,
      mid = 0,
      seed = 756159 + ch * 873427
    for (let i = begin; i < length; i++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      const noise = seed / 2147483648
      low += lowPole * (noise - low)
      mid += midPole * (noise - mid)
      const envelope = Math.min(1, (i - begin) / rise, (length - 1 - i) / (0.03 * rate))
      tail[i] = envelope * (low * l + (mid - low) * m + (noise - mid) * h * (1 - 0.83 * p.damp))
      l *= loss
      m *= midLoss
      h *= highLoss
    }
    const dryGain = (0.44 * p.early) / Math.sqrt(Math.max(0.00001, power(data)))
    const lateGain = 0.68 / Math.sqrt(Math.max(0.00001, power(tail)))
    for (let i = 0; i < length; i++) data[i] = data[i] * dryGain + tail[i] * lateGain
  }
  return buffer
}

const cache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()
function model(ctx: BaseAudioContext, p: Params) {
  const key = [p.length, p.width, p.height, p.position, p.damp, p.decay, p.early].join(',')
  const rooms = cache.get(ctx) ?? new Map<string, AudioBuffer>()
  cache.set(ctx, rooms)
  let ir = rooms.get(key)
  if (!ir) {
    ir = roomImpulse(ctx, p)
    if (rooms.size >= 4) rooms.delete(rooms.keys().next().value!)
    rooms.set(key, ir)
  }
  return ir
}

// The shared sample library can cache a decode at the preview sample rate.
// A convolver requires an exact rate match. Convert the impulse locally with
// a windowed-sinc phase table, scaling the tap area for the new time base.
const conversions = new WeakMap<AudioBuffer, Map<number, AudioBuffer>>()
function matchedIR(ctx: BaseAudioContext, ir: AudioBuffer) {
  if (ir.sampleRate === ctx.sampleRate) return ir
  const cache = conversions.get(ir) ?? new Map<number, AudioBuffer>()
  const hit = cache.get(ctx.sampleRate)
  if (hit) return hit
  const step = ir.sampleRate / ctx.sampleRate
  const fc = Math.min(1, 1 / step)
  const radius = 16,
    phases = 512
  const kernel = new Float32Array(radius * 2 * phases)
  for (let i = 0; i < phases; i++) {
    let sum = 0
    const idx = i * radius * 2
    for (let j = 0; j < radius * 2; j++) {
      const x = j - radius + 1 - i / phases
      const a = (Math.PI * x) / radius
      const window = 0.42 + 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a)
      const h = window * (x === 0 ? fc : Math.sin(Math.PI * x * fc) / (Math.PI * x))
      kernel[idx + j] = h
      sum += h
    }
    for (let j = 0; j < radius * 2; j++) kernel[idx + j] *= step / sum
  }
  const result = ctx.createBuffer(
    ir.numberOfChannels,
    Math.max(1, Math.round(ir.length / step)),
    ctx.sampleRate,
  )
  for (let c = 0; c < ir.numberOfChannels; c++) {
    const from = ir.getChannelData(c),
      to = result.getChannelData(c)
    for (let i = 0; i < to.length; i++) {
      const where = i * step,
        index = Math.floor(where)
      const id = Math.floor((where - index) * phases) * radius * 2
      const start = index - radius + 1
      let y = 0
      const stop = Math.min(2 * radius, from.length - start)
      for (let j = Math.max(0, -start); j < stop; j++) y += from[start + j] * kernel[id + j]
      to[i] = y
    }
  }
  cache.set(ctx.sampleRate, result)
  if (cache.size > 2) cache.delete(cache.keys().next().value!)
  conversions.set(ir, cache)
  return result
}

export const irError = 'Use a mono, stereo or four-channel impulse response up to 10 seconds.'
export function validImpulse(buffer: AudioBuffer) {
  return [1, 2, 4].includes(buffer.numberOfChannels) && buffer.duration <= 10
}
export function convolution(ctx: BaseAudioContext, node: PatchNode, graph: EffectGraph): Unit {
  const p = node.params
  const custom = node.sample ? graph.byId?.get(node.sample) : undefined
  if (node.sample && (!custom || !validImpulse(custom))) throw Error(irError)
  const convolver = ctx.createConvolver()
  convolver.normalize = false
  convolver.buffer = custom ? matchedIR(ctx, custom) : model(ctx, p)
  const input = ctx.createGain(),
    output = ctx.createGain()
  const hp = ctx.createBiquadFilter(),
    lp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  lp.type = 'lowpass'
  hp.Q.value = lp.Q.value = -3.0103
  const delay = ctx.createDelay(0.31)
  const dry = ctx.createGain(),
    wet = ctx.createGain(),
    trim = ctx.createGain()
  const amount = ctx.createConstantSource(),
    invert = ctx.createGain()
  const bounded = ctx.createWaveShaper()
  bounded.curve = new Float32Array([0, 0, 1])
  const params = {
    mix: amount.offset,
    lowcut: hp.frequency,
    tone: lp.frequency,
    predelay: delay.delayTime,
    trim: trim.gain,
  }
  for (const [key, v] of Object.entries(params)) v.value = p[key]
  // Preserve sparse custom impulses. Trim sustained, high-energy recordings
  // to avoid excessive gain if a long source was loaded by accident.
  const normal = ctx.createGain()
  if (custom) {
    let energy = 1
    for (let i = 0; i < custom.numberOfChannels; i++)
      energy = Math.max(energy, power(custom.getChannelData(i)))
    normal.gain.value = 1 / Math.sqrt(energy * (custom.numberOfChannels === 4 ? 2 : 1))
  }
  wet.gain.value = 0
  dry.gain.value = 1
  invert.gain.value = -1
  amount.connect(bounded).connect(wet.gain)
  bounded.connect(invert).connect(dry.gain)
  amount.start()
  input.connect(dry).connect(output)
  const direct = ctx.createGain(),
    center = ctx.createGain()
  if (custom) input.connect(delay)
  else {
    // A hard-panned source still excites both walls. Retain some side
    // energy so antiphase programme material cannot cancel completely.
    center.channelCount = 1
    center.channelCountMode = 'explicit'
    center.gain.value = 0.58
    direct.gain.value = 0.42
    input.connect(direct).connect(delay)
    input.connect(center).connect(delay)
  }
  delay.connect(convolver).connect(normal).connect(hp).connect(lp).connect(trim).connect(wet).connect(output)
  return {
    input,
    output,
    params,
    dispose() {
      amount.stop()
      for (const source of [
        input,
        output,
        amount,
        invert,
        bounded,
        delay,
        convolver,
        normal,
        hp,
        lp,
        dry,
        wet,
        trim,
        direct,
        center,
      ])
        source.disconnect()
    },
  }
}

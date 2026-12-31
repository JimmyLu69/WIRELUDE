import { frameTrackerSource } from './output-safety.ts'
import { tapeWorklet } from './effects-tape.ts'
import { attachMix, mixWorklet } from './effects-mix.ts'
import { toneWorklet } from './effects-tone.ts'
import { isLoop, attachLoop, loopOptions, type EffectGraph } from './effects-loop-control.ts'
import { loopWorklet } from './effects-loops.ts'
import { roomWorklet } from './effects-room.ts'
import { spaceWorklet } from './space-worklet.ts'
import { attachMaster } from './space-meter.ts'
import { filterWorklet } from './effects-filters.ts'
import type { PatchNode, Unit } from './patchTypes.ts'
import { effectSpecs } from './effects-specs.ts'
import { pitchWorklet } from './effects-pitch.ts'
import { spectralWorklet } from './effects-spectral.ts'
import { timeWorklet } from './effects-memory.ts'
import { formulaWorklet } from './formula-worklet.ts'
import { routerWorklet } from './audioRouter.ts'

// Only algorithms that require per-sample history run on the worklet thread.
// The source is embedded so both a portable HTML copy and a Vite build work
// without a second request, import(), eval, a worker service or a server.
const toneKinds = ['compressor', 'distortion', 'delay']
const filterKinds = ['basicEq', 'biquad', 'butterworth', 'multiTapDelay']
const kernels = [
  'dynamicEq',
  'bandCompressor',
  'stereoSpace',
  'mastering',
  'analogTape',
  ...filterKinds,
  ...toneKinds,
  'freeverb',
  'bitcrush',
  'freqDelay',
  'gate',
  'sidechain',
  'pitchShift',
  'granulator',
  'looper',
  'looperRecorder',
  'looperRewriter',
  'bufferShuffler',
  'stutter',
  'vocoder',
  'fftVocoder',
  'autoTalent',
  'pitchChorus',
  'multiband',
  'fftToAdditive',
  'freqDomainBoilerplate',
  'loopStorer',
  'slowLayers',
]
const harmonyVoices = 8
const registry = new WeakMap<BaseAudioContext, Promise<void>>()
const ready = new WeakSet<BaseAudioContext>()

export function prepareEffects(ctx: BaseAudioContext): Promise<void> {
  if (!ctx.audioWorklet) return Promise.resolve()
  let pending = registry.get(ctx)
  if (!pending) {
    const descriptions = Object.fromEntries(
      kernels.map((kind) => [
        kind,
        Object.entries(effectSpecs[kind].params).map(([name, p]) => ({
          name,
          defaultValue: p.initial,
          minValue: p.min,
          maxValue: p.max,
          automationRate: filterKinds.includes(kind) && kind !== 'basicEq' ? 'a-rate' : 'k-rate',
        })),
      ]),
    )
    // AudioParam events use the same clock as source nodes in offline renders.
    // Avoid timing-dependent message delivery for simultaneous chord notes.
    for (let voice = 0; voice < harmonyVoices; voice++) {
      for (const [name, maxValue] of [
        ['pitch', 127],
        ['velocity', 1],
      ] as const) {
        descriptions.pitchChorus.push({
          name: name + voice,
          defaultValue: 0,
          minValue: 0,
          maxValue,
          automationRate: 'k-rate',
        })
      }
    }
    const url =
      typeof location !== 'undefined' && location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' +
          encodeURIComponent('const descriptions = ' + JSON.stringify(descriptions) + ';\n' + source)
        : URL.createObjectURL(
            new Blob(['const descriptions = ', JSON.stringify(descriptions), ';\n', source], {
              type: 'text/javascript',
            }),
          )
    pending = ctx.audioWorklet
      .addModule(url)
      .then(() => {
        ready.add(ctx)
      })
      .catch((error: unknown) => {
        registry.delete(ctx)
        throw error
      })
      .finally(() => URL.revokeObjectURL(url))
    registry.set(ctx, pending)
  }
  return pending
}

export function customEffect(
  ctx: BaseAudioContext,
  node: PatchNode,
  bpm: number,
  graph: EffectGraph = {},
): Unit | undefined {
  const kind = node.kind
  if (filterKinds.includes(kind) && !node.params.mode) return
  if (toneKinds.includes(kind) && !node.params.mode) return
  if (!kernels.includes(kind)) return
  if (!ready.has(ctx))
    throw new Error(
      'Enable AudioWorklet in a secure context or open the offline copy to use ' + effectSpecs[kind].name,
    )
  const hasSide = effectSpecs[kind].inputs?.includes('side')
  const liveMix = (kind === 'dynamicEq' || kind === 'bandCompressor') && !('startRendering' in ctx)
  const kernel = new AudioWorkletNode(ctx, 'wirelude-' + kind, {
    numberOfInputs: hasSide ? 2 : 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: {
      createdAtFrame: Math.round(ctx.currentTime * ctx.sampleRate),
      kind,
      bpm,
      liveMix,
      alignedGraph: !!graph.patch,
      initial: { ...node.params },
      ...loopOptions(node, graph, bpm),
    },
    parameterData: { ...node.params },
  })
  const params: Record<string, AudioParam> = {}
  kernel.parameters.forEach((param, name) => {
    params[name] = param
  })
  const detach = liveMix
    ? attachMix(node.id, kernel)
    : isLoop(kind)
      ? attachLoop(ctx, node, kernel)
      : kind === 'mastering'
        ? attachMaster(ctx, node.id, kernel)
        : undefined
  const unit: Unit = {
    input: kernel,
    output: kernel,
    params,
    dispose() {
      detach?.()
      kernel.port.postMessage('stop')
      kernel.port.close()
      kernel.disconnect()
    },
  }
  if (hasSide) {
    unit.side = ctx.createGain()
    unit.side.connect(kernel, 0, 1)
  }
  if (kind === 'freqDelay')
    unit.trigger = (time, _, pitch) => {
      params.frequency.setValueAtTime(440 * Math.pow(2, (pitch - 69) / 12), time)
    }
  if (kind === 'autoTalent') {
    unit.trigger = (time, _, pitch, velocity) => {
      if (velocity > 0) params.note.setValueAtTime(Math.round(pitch) % 12, time)
    }
  }
  if (kind === 'pitchChorus') {
    const classic = !node.params.polyphony
    const count = classic ? 5 : harmonyVoices
    const until = new Array<number>(count).fill(-1)
    const generation = new Array<number>(count).fill(0)
    const pitches = new Array<number>(count).fill(-1)
    const end = (index: number, time: number) => {
      generation[index]++
      until[index] = time
      const level = params['velocity' + index]
      level.cancelScheduledValues(time)
      level.setValueAtTime(0, time)
    }
    const noop = () => {}
    const begin = (time: number, duration: number, pitch: number, velocity: number) => {
      if (velocity <= 0) {
        const index = pitches.findIndex((p, i) => p === pitch && until[i] > time)
        if (index >= 0) end(index, time)
        return noop
      }
      const index = classic ? until.findIndex((t) => t <= time) : until.indexOf(Math.min(...until))
      if (index < 0) return noop
      pitches[index] = pitch
      const stamp = ++generation[index]
      const note = params['pitch' + index]
      const level = params['velocity' + index]
      note.cancelScheduledValues(time)
      level.cancelScheduledValues(time)
      note.setValueAtTime(Math.max(0, Math.min(127, pitch)), time)
      level.setValueAtTime(classic ? 1 : Math.min(1, velocity), time)
      until[index] = time + Math.max(0.005, duration)
      if (Number.isFinite(duration)) level.setValueAtTime(0, until[index])
      return () => {
        if (generation[index] === stamp) end(index, ctx.currentTime)
      }
    }
    unit.trigger = begin
    unit.perform = (n) => begin(ctx.currentTime, Infinity, n.pitch, n.velocity)
  }
  if (kind === 'bufferShuffler')
    unit.trigger = (time, duration, pitch) => {
      params.slice.setValueAtTime(pitch % node.params.slices, time)
      params.slice.setValueAtTime(node.params.slice, time + duration)
    }
  return unit
}

const source = String.raw`
${frameTrackerSource}
const tau = 2 * Math.PI,
  sr = sampleRate
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const wrap = (x, n) => x - n * Math.floor(x / n)
function read(a, i, n = a.length) {
  i = wrap(i, n)
  const base = Math.floor(i)
  return a[base] + (a[(base + 1) % n] - a[base]) * (i - base)
}

// Radix-2 transform. All working buffers and window tables are reused.
class Spectrum {
  constructor(n = 1024) {
    this.a = new Float32Array(n)
    this.b = new Float32Array(n)
    this.out = new Float32Array(n)
    this.ar = new Float32Array(n)
    this.ai = new Float32Array(n)
    this.br = new Float32Array(n)
    this.bi = new Float32Array(n)
    this.cos = new Float32Array(n)
    this.sin = new Float32Array(n)
    this.win = new Float32Array(n)
    for (let j = 0; j < n; j++) {
      this.win[j] = Math.sin((Math.PI * j) / n)
      this.cos[j] = Math.cos((tau * j) / n)
      this.sin[j] = Math.sin((tau * j) / n)
    }
    this.pos = 0
  }
  fft(x, y, sign) {
    const n = x.length
    for (let i = 1, j = 0; i < n; i++) {
      let m = n >> 1
      while (j & m) {
        j ^= m
        m >>= 1
      }
      j ^= m
      if (i < j) {
        let tmp = x[j]
        x[j] = x[i]
        x[i] = tmp
        tmp = y[j]
        y[j] = y[i]
        y[i] = tmp
      }
    }
    for (let span = 2; span <= n; span *= 2) {
      const half = span / 2
      for (let base = 0; base < n; base += span) {
        for (let j = 0; j < half; j++) {
          const k = (j * n) / span,
            u = base + j,
            v = u + half
          const co = this.cos[k],
            si = sign * this.sin[k]
          const re = co * x[v] - si * y[v],
            im = co * y[v] + si * x[v]
          x[v] = x[u] - re
          y[v] = y[u] - im
          x[u] += re
          y[u] += im
        }
      }
    }
  }
  sample(a, b, width) {
    const pos = this.pos
    const y = this.out[pos]
    this.a[pos] = a
    this.b[pos] = b
    this.out[pos] = 0
    this.pos = (pos + 1) & 1023
    if ((this.pos & 255) === 0) this.frame(Math.round(width))
    return y
  }
  frame(width) {
    const n = 1024
    const { ar, ai, br, bi, pos } = this
    ai.fill(0)
    bi.fill(0)
    for (let i = 0; i < n; i++) {
      const r = (pos + i) & 1023
      ar[i] = this.a[r] * this.win[i]
      br[i] = this.b[r] * this.win[i]
    }
    this.fft(ar, ai, -1)
    this.fft(br, bi, -1)
    // Copy the modulator's spectral envelope onto the carrier. Preserve the
    // carrier phases and conjugate symmetry for a real-valued synthesis.
    br[0] = bi[0] = br[n / 2] = bi[n / 2] = 0
    for (let i = 1; i < n / 2; i += width) {
      const end = Math.min(i + width, n / 2)
      let ea = 0,
        eb = 0.001
      for (let j = i; j < end; j++) {
        ea += ar[j] * ar[j] + ai[j] * ai[j]
        eb += br[j] * br[j] + bi[j] * bi[j]
      }
      const gain = Math.min(24, Math.sqrt(ea / eb))
      for (let j = i; j < end; j++) {
        br[j] *= gain
        bi[j] *= gain
        br[n - j] = br[j]
        bi[n - j] = -bi[j]
      }
    }
    this.fft(br, bi, 1)
    for (let i = 0; i < n; i++) this.out[(pos + i) & 1023] += (br[i] * this.win[i]) / (2 * n)
  }
}

${pitchWorklet}
${spectralWorklet}
${timeWorklet}
${loopWorklet}
${toneWorklet}
${tapeWorklet}
${mixWorklet}
${roomWorklet}
${spaceWorklet}
${filterWorklet}
${formulaWorklet}

class FilterBank {
  constructor(count) {
    this.bands = []
    for (let j = 0; j < count; j++) {
      const freq = 100 * Math.pow(Math.min(8200, sr * 0.4) / 100, j / (count - 1))
      const angle = (tau * freq) / sr,
        a = Math.sin(angle) / (count * 0.34)
      this.bands.push({
        g: a / (1 + a),
        a: (2 * Math.cos(angle)) / (1 + a),
        b: (a - 1) / (a + 1),
        m1: 0,
        m2: 0,
        c1: 0,
        c2: 0,
        env: 0,
      })
    }
    this.m1 = 0
    this.m2 = 0
    this.c1 = 0
    this.c2 = 0
  }
  sample(m, c, release) {
    let result = 0
    for (let i = 0; i < this.bands.length; i++) {
      const b = this.bands[i]
      const mv = b.g * (m - this.m2) + b.a * b.m1 + b.b * b.m2
      const cv = b.g * (c - this.c2) + b.a * b.c1 + b.b * b.c2
      b.m2 = b.m1
      b.m1 = mv
      b.c2 = b.c1
      b.c1 = cv
      b.env = Math.max(Math.abs(mv), b.env * release)
      result += b.env * cv
    }
    this.m2 = this.m1
    this.m1 = m
    this.c2 = this.c1
    this.c1 = c
    return result * 2.6
  }
}

class Processor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { kind, bpm, initial: p } = options.processorOptions
    this.kind = kind
    this.p = p
    this.keys = Object.keys(p)
    this.index = 0
    this.phase = 0
    this.frames = 0
    this.block = 0
    this.done = false
    this.held = [0, 0]
    this.counter = 0
    this.latch = 0
    this.level = kind === 'gate' ? 0 : 1
    this.sideActive = false
    this.seed = 78291
    this.port.onmessage = (ev) => {
      if (ev.data === 'stop') this.done = true
    }
    if (kind === 'fftVocoder') this.spectrum = new Spectrum()
    if (kind === 'pitchShift' && p.engine === 0) {
      this.shifter = new StereoShift(p.latency)
      this.align = options.processorOptions.alignedGraph
      this.voices = [this.shifter.voice()]
      this.voices[0].amp = 1
    }
    if (kind === 'vocoder') this.bank = new FilterBank([8, 16, 24][p.bands])
    if (kind === 'granulator') {
      this.grains = Array.from({ length: 6 }, (_, i) => ({
        age: 0,
        size: 0,
        delay: i * 79,
        start: 0,
        speed: 1,
        pan: 0,
      }))
    }
    const length = p.beats
      ? Math.round(((sr * 60) / bpm) * p.beats)
      : kind === 'granulator'
        ? Math.ceil(sr * 3.5)
        : kind === 'pitchShift' && !this.shifter
          ? Math.ceil(sr * 0.27)
          : kind === 'freqDelay'
            ? Math.ceil(sr * 0.055)
            : 0
    if (length) {
      this.size = length
      this.buffers = [new Float32Array(length), new Float32Array(length)]
      if (kind === 'bufferShuffler') this.back = [new Float32Array(length), new Float32Array(length)]
    }
  }
  random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    return this.seed / 2147483648 - 1
  }
  process(inputs, outputs, values) {
    if (this.done) return false
    const { p, kind, size } = this
    let buffers = this.buffers
    for (let i = 0; i < this.keys.length; i++) {
      const name = this.keys[i]
      p[name] = values[name][0]
    }
    const input = inputs[0],
      side = inputs[1],
      output = outputs[0]
    const left = input[0],
      right = input[1] || left
    const keyL = side && side[0],
      keyR = side && (side[1] || keyL)
    const wet = p.mix ?? 1,
      bits = 2 ** (Math.round(p.bits || 8) - 1)
    const attack = 1 - Math.exp(-1 / (sr * (p.attack || 0.01)))
    const release = Math.exp(-1 / (sr * (p.release || 0.1)))
    const threshold = 10 ** ((p.threshold || 0) / 20)
    for (let i = 0; i < output[0].length; i++) {
      const l = left ? left[i] : 0,
        r = right ? right[i] : 0
      const a = keyL ? keyL[i] : 0,
        b = keyR ? keyR[i] : 0
      if (a || b) this.sideActive = true
      let x = l,
        y = r
      const k = this.index
      switch (kind) {
        case 'bitcrush':
          if (p.mode) {
            if (++this.counter>=Math.trunc(p.hold)){
              this.held[0]=l
              this.held[1]=r
              this.counter=0
            }
            const scale=2**p.bits
            x=Math.trunc(this.held[0]*scale)/scale
            y=Math.trunc(this.held[1]*scale)/scale
            break
          }
          if (--this.counter <= 0) {
            this.held[0] = Math.round(l * bits) / bits
            this.held[1] = Math.round(r * bits) / bits
            this.counter = Math.round(p.hold)
          }
          x = this.held[0]
          y = this.held[1]
          break
        case 'gate':
        case 'sidechain': {
          const gate = kind === 'gate'
          const level = gate ? Math.max(Math.abs(l), Math.abs(r)) : Math.max(Math.abs(a), Math.abs(b))
          let target = 1
          if (gate) {
            if (level >= threshold) this.latch = sr * p.hold
            else if (this.latch > 0) this.latch--
            else target = 0
          } else if (level > threshold) {
            target = 1 - p.depth * (1 - Math.pow(threshold / level, 1 - 1 / p.ratio))
          }
          const opening = gate ? target > this.level : target < this.level
          this.level += (target - this.level) * (opening ? attack : 1 - release)
          x = l * this.level
          y = r * this.level
          break
        }
        case 'freqDelay': {
          const delay = sr / p.frequency
          x = read(buffers[0], k - delay)
          y = read(buffers[1], k - delay)
          buffers[0][k] = Math.tanh(l + x * p.feedback)
          buffers[1][k] = Math.tanh(r + y * p.feedback)
          break
        }
        case 'pitchShift': {
          if (this.shifter) {
            const dryL=this.align?this.shifter.a[this.shifter.pos]:l
            const dryR=this.align?this.shifter.b[this.shifter.pos]:r
            this.shifter.transpose(l, r, this.voices, p.ratio,dryL,dryR)
            output[0][i]=dryL+(this.shifter.left-dryL)*wet
            output[1][i]=dryR+(this.shifter.right-dryR)*wet
            continue
          }
          buffers[0][k] = l
          buffers[1][k] = r
          const span = Math.max(32, sr * p.window)
          this.phase = wrap(this.phase + (1 - p.ratio) / span, 1)
          if (Math.abs(p.ratio - 1) < 0.000001) break
          const u = this.phase,
            v = (u + 0.5) % 1
          const wt = 0.5 - 0.5 * Math.cos(tau * u)
          x = read(buffers[0], k - 2 - u * span) * wt + read(buffers[0], k - 2 - v * span) * (1 - wt)
          y = read(buffers[1], k - 2 - u * span) * wt + read(buffers[1], k - 2 - v * span) * (1 - wt)
          break
        }
        case 'granulator': {
          buffers[0][k] = l
          buffers[1][k] = r
          x = y = 0
          for (let j = 0; j < this.grains.length; j++) {
            const g = this.grains[j]
            if (g.delay > 0) {
              g.delay--
              continue
            }
            if (g.age >= g.size) {
              g.age = 0
              g.size = Math.max(32, Math.floor(p.length * sr * (1 + 0.23 * this.random())))
              g.speed = p.rate * (1 + 0.09 * p.spread * this.random())
              const back = p.position + Math.abs(this.random()) * 0.34 * p.spread
              g.start = k - 2 - sr * back - Math.max(0, g.speed - 1) * g.size
              g.pan = this.random() * p.width
            }
            const pos = g.start + g.speed * g.age
            const amp = (1 - Math.cos((tau * g.age) / g.size)) / 6
            x += read(buffers[0], pos) * amp * (1 - g.pan)
            y += read(buffers[1], pos) * amp * (1 + g.pan)
            g.age++
          }
          break
        }
        case 'fftVocoder':
        case 'vocoder': {
          this.phase = (this.phase + Math.min(p.frequency, sr * 0.42) / sr) % 1
          const carrier = this.sideActive ? (a + b) * 0.5 : (2 * this.phase - 1) * 0.55
          const voice = (l + r) * 0.5
          x = y =
            p.level *
            (this.spectrum
              ? this.spectrum.sample(voice, carrier, p.detail)
              : this.bank.sample(voice, carrier, release))
          break
        }
        case 'bufferShuffler': {
          this.back[0][k] = l
          this.back[1][k] = r
          if (!this.block) break
          const span = size / p.slices
          const slot = Math.floor(k / span)
          const shift =
            p.style === 0
              ? p.slices - 1 - slot
              : p.style === 1
                ? (slot + 1) % p.slices
                : (slot * 7 + 3 + this.block) % p.slices
          const slice = p.slice < 0 ? shift : Math.round(p.slice) % p.slices
          const portion = k - slot * span,
            pos = portion + span * slice
          const wt = clamp(Math.min(portion, span - portion) / 48, 0, 1)
          x = read(buffers[0], pos) * wt
          y = read(buffers[1], pos) * wt
          break
        }
        case 'stutter': {
          const capture = this.block === 0 || (kind === 'stutter' && this.block % (p.repeats + 1) === 0)
          if (capture) {
            buffers[0][k] = l
            buffers[1][k] = r
            this.phase = 0
            break
          }
          const pos = this.phase
          const wt = clamp(Math.min(pos, size - pos) / 64, 0, 1)
          x = read(buffers[0], pos) * wt
          y = read(buffers[1], pos) * wt
          this.phase = wrap(pos + (p.rate ?? 1), size)
          break
        }
      }
      if (size && ++this.index >= size) {
        this.index = 0
        this.block++
        if (this.back) {
          const prev = this.buffers
          this.buffers = this.back
          this.back = prev
          buffers = this.buffers
        }
      }
      output[0][i] = l + (x - l) * wet
      output[1][i] = r + (y - r) * wet
    }
    return true
  }
}

${routerWorklet}
for (const [name, descriptors] of Object.entries(descriptions)) {
  const Kernel = {
    stereoSpace: SpaceKernel,
    mastering: MasterKernel,
    dynamicEq: MixKernel,
    bandCompressor: MixKernel,
    basicEq: FilterKernel,
    biquad: FilterKernel,
    butterworth: FilterKernel,
    multiTapDelay: TapDelayKernel,
    analogTape:TapeKernel,
    compressor:ToneKernel,
    distortion:ToneKernel,
    delay:ToneKernel,
    autoTalent: PitchKernel,
    pitchChorus: PitchKernel,
    fftToAdditive: AdditiveKernel,
    freqDomainBoilerplate: SpectralKernel,
    multiband: DynamicsKernel,
    looper: LoopKernel, looperRecorder: LoopKernel, looperRewriter: LoopKernel, loopStorer: LoopKernel,freeverb:RoomKernel,
    slowLayers: SlowLayersKernel,
  }[name] || Processor
  registerProcessor(
    'wirelude-' + name,
    class extends Kernel {
      static get parameterDescriptors() {
        return descriptors
      }
    },
  )
}
`

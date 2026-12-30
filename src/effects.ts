import type { EffectGraph } from './effects-loop-control.ts'
import type { PatchNode, Unit } from './patchTypes.ts'
import { effectSpecs } from './effects-specs.ts'
import { customEffect } from './effects-worklet.ts'
import { formulaSelected } from './formula.ts'
import { padded, fixedLatency } from './effects-latency.ts'
import { convolution } from './effects-space.ts'
import { formulaUnit, presetControls } from './formula-worklet.ts'
export { effectSpecs }
export { prepareEffects } from './effects-worklet.ts'

// k-rate controls are sampled once at the start of each 128-frame block.
// Seconds can round just past that sample, deferring a step by an entire
// block. Put an exact boundary step between the last sample and this one.
// Leave a-rate controls, ramps and deliberately fractional times alone.
export function setParameterStep(param: AudioParam, value: number, time: number, sampleRate: number) {
  const frame = time * sampleRate
  const boundary = Math.round(frame / 128) * 128
  const at =
    param.automationRate === 'k-rate' && boundary > 0 && Math.abs(frame - boundary) < 1e-6
      ? (boundary - 0.5) / sampleRate
      : time
  param.setValueAtTime(value, at)
}

function noise() {
  let seed = 4213
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}

export function createEffect(
  ctx: BaseAudioContext,
  node: PatchNode,
  bpm = 120,
  graph: EffectGraph = {},
): Unit | undefined {
  const { kind, params: p } = node
  if (kind === 'convolutionRoom') return convolution(ctx, node, graph)
  if (!Object.hasOwn(effectSpecs, kind)) return
  if (formulaSelected(node)) return formulaUnit(ctx, node)
  const custom = customEffect(ctx, node, bpm, graph)
  if (custom) return custom
  const params: Record<string, AudioParam> = {}
  const scheduled: AudioScheduledSourceNode[] = []
  const tailLinks: AudioNode[] = []
  const input = ctx.createGain(),
    output = ctx.createGain()
  const unit: Unit = {
    input,
    output,
    params,
    dispose() {
      for (const source of scheduled) {
        source.stop()
        source.disconnect()
      }
      for (const link of tailLinks) link.disconnect()
      input.disconnect()
      output.disconnect()
    },
  }

  function bind(key: string, param: AudioParam, val = p[key]) {
    param.value = val
    params[key] = param
  }
  function gain(value: number) {
    const stage = ctx.createGain()
    stage.gain.value = value
    return stage
  }
  function stage(key: string) {
    const stage = gain(1)
    bind(key, stage.gain)
    return stage
  }
  function start<T extends AudioScheduledSourceNode>(source: T) {
    source.start()
    scheduled.push(source)
    return source
  }
  function control(key: string) {
    const source = ctx.createConstantSource()
    bind(key, source.offset)
    return start(source)
  }
  function oscillator(key: string, type: OscillatorType = 'sine') {
    const osc = ctx.createOscillator()
    osc.type = type
    bind(key, osc.frequency)
    return start(osc)
  }
  function filter(type: BiquadFilterType, hz: number, q = -3.01) {
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = hz
    f.Q.value = q
    return f
  }
  function curve(fn: (x: number) => number) {
    const shaper = ctx.createWaveShaper()
    shaper.curve = Float32Array.from({ length: 8193 }, (_, i) => fn((i - 4096) / 4096))
    return shaper
  }
  // A single linear control drives complementary gains, including when patched
  // from an LFO. Clamp the sum of the knob and the cable to [0, 1].
  function mixed(processed: AudioNode, key = 'mix') {
    const amount = control(key).connect(curve((x) => Math.max(0, x)))
    const dry = gain(1),
      wet = gain(0)
    amount.connect(wet.gain)
    amount.connect(gain(-1)).connect(dry.gain)
    padded(ctx, input, fixedLatency(node, ctx.sampleRate)).connect(dry).connect(output)
    processed.connect(wet).connect(output)
  }

  switch (kind) {
    case 'gain':
      bind('gain', output.gain)
      input.connect(output)
      break
    case 'gainStage':
      input
        .connect(stage('drive'))
        .connect(curve((x) => Math.tanh(x)))
        .connect(stage('level'))
        .connect(output)
      break
    case 'muter':
      bind('pass', output.gain)
      output.gain.setValueAtTime(0, ctx.currentTime)
      output.gain.linearRampToValueAtTime(p.pass, ctx.currentTime + p.ramp)
      input.connect(output)
      break
    case 'inverter':
      output.gain.value = -1
      input.connect(output)
      break
    case 'dcOffset':
      control('offset').connect(output)
      input.connect(output)
      break
    case 'dcRemover':
      input.connect(filter('highpass', 10)).connect(output)
      break
    case 'signalClamp':
      input.connect(curve((x) => Math.max(p.low, Math.min(p.high, x)))).connect(output)
      break
    case 'panner':
    case 'stereoWidth': {
      input.channelCountMode = 'explicit'
      input.channelCount = 2
      const split = ctx.createChannelSplitter(2),
        join = ctx.createChannelMerger(2)
      input.connect(split)
      if (kind === 'panner') {
        const delay = ctx.createDelay(0.04),
          pan = ctx.createStereoPanner()
        bind('widen', delay.delayTime)
        bind('pan', pan.pan)
        split.connect(join, 0, 0)
        split.connect(delay, 1).connect(join, 0, 1)
        join.connect(pan).connect(output)
      } else {
        const mid = gain(0.5),
          side = gain(0)
        const width = control('width')
        width.connect(gain(0.5)).connect(side.gain)
        split.connect(mid, 0)
        split.connect(mid, 1)
        split.connect(side, 0)
        split.connect(gain(-1), 1).connect(side)
        mid.connect(join, 0, 0)
        mid.connect(join, 0, 1)
        side.connect(join, 0, 0)
        side.connect(gain(-1)).connect(join, 0, 1)
        join.connect(output)
      }
      break
    }
    case 'basicEq':
    case 'eq': {
      // Keep patched automation ports alive while the alternate bands are
      // inactive, just like the three Classic trims in the Reference kernel.
      if (kind === 'basicEq') {
        for (let i = 1; i <= 8; ++i) bind('band' + i, ctx.createGain().gain, p['band' + i] ?? 0)
      }
      let current: AudioNode = input
      for (const [i, id] of ['Low', 'Mid', 'High'].entries()) {
        const shape: BiquadFilterType[] = ['lowshelf', 'peaking', 'highshelf']
        const band = filter(kind === 'eq' ? 'peaking' : shape[i], [185, 1050, 5400][i], 0.8)
        if (kind === 'eq') {
          bind(id + 'Freq', band.frequency)
          bind(id + 'Gain', band.gain)
          bind(id + 'Q', band.Q)
        } else bind(id.toLowerCase(), band.gain)
        current = current.connect(band)
      }
      current.connect(output)
      break
    }
    case 'biquad': {
      const responses: BiquadFilterType[] = [
        'lowpass',
        'highpass',
        'bandpass',
        'notch',
        'peaking',
        'lowshelf',
        'highshelf',
        'allpass',
      ]
      const f = filter(responses[p.type], 440)
      bind('frequency', f.frequency)
      bind('q', f.Q)
      bind('gain', f.gain)
      input.connect(f).connect(output)
      break
    }
    case 'butterworth': {
      bind('q', ctx.createGain().gain, p.q ?? 0)
      const type = p.type ? 'highpass' : 'lowpass'
      const low = filter(type, 0, 20 * Math.log10(0.5411961))
      const high = filter(type, 0, 20 * Math.log10(1.306563))
      const cutoff = control('cutoff')
      cutoff.connect(low.frequency)
      cutoff.connect(high.frequency)
      input.connect(low).connect(high).connect(output)
      break
    }
    case 'compressor': {
      const comp = ctx.createDynamicsCompressor()
      for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release'] as const) bind(key, comp[key])
      mixed(input.connect(comp).connect(stage('makeup')))
      break
    }
    case 'delay':
    case 'feedback': {
      const echo = ctx.createDelay(4)
      const synced = [0, 0.125, 0.25, 1 / 3, 0.5, 0.75, 1, 2, 4][p.sync]
      bind('time', echo.delayTime, synced ? (synced * 60) / bpm : p.time)
      const regen = stage('feedback')
      const limit = kind === 'feedback' ? p.limit : 1
      const safety = curve((x) => limit * Math.tanh(x / limit))
      input.connect(echo)
      const tone = kind === 'delay' ? filter('lowpass', p.tone) : filter('highpass', 15)
      if (kind === 'delay') bind('tone', tone.frequency)
      echo.connect(tone).connect(regen).connect(safety).connect(echo)
      tailLinks.push(regen)
      mixed(tone)
      break
    }
    case 'multiTapDelay': {
      const sum = gain(1)
      for (const i of [1, 2, 3, 4]) {
        const tap = ctx.createDelay(5),
          pan = ctx.createStereoPanner()
        const level = gain(0),
          regen = gain(0)
        bind('time' + i, tap.delayTime, p['time' + i] ?? 0.72)
        bind('pan' + i, pan.pan, p['pan' + i] ?? 0)
        bind('gain' + i, level.gain, p['gain' + i] ?? 0)
        bind('feedback' + i, regen.gain, p['feedback' + i] ?? 0)
        input.connect(tap).connect(pan).connect(level).connect(sum)
        tap
          .connect(regen)
          .connect(curve((x) => Math.tanh(x)))
          .connect(tap)
        tailLinks.push(regen)
      }
      const blend = control('mix').connect(curve((x) => Math.max(0, x)))
      const dry = gain(1),
        wet = gain(0),
        trim = gain(1)
      bind('dry', trim.gain, p.dry ?? 1)
      blend.connect(wet.gain)
      blend.connect(gain(-1)).connect(dry.gain)
      input.connect(trim).connect(dry).connect(output)
      sum.connect(wet).connect(output)
      break
    }
    case 'flanger':
    case 'chorus': {
      const sweep = oscillator('rate').connect(stage('depth'))
      const tap = ctx.createDelay(0.06)
      tap.delayTime.value = kind === 'flanger' ? 0.005 : 0.017
      input.connect(tap)
      sweep.connect(tap.delayTime)
      if (kind === 'flanger') {
        const regen = stage('feedback')
        tap
          .connect(regen)
          .connect(curve((x) => Math.tanh(x)))
          .connect(tap)
        tailLinks.push(regen)
        mixed(tap)
      } else {
        const other = ctx.createDelay(0.06),
          left = ctx.createStereoPanner(),
          right = ctx.createStereoPanner()
        const sum = gain(0.65)
        other.delayTime.value = 0.021
        input.connect(other)
        sweep.connect(gain(-1)).connect(other.delayTime)
        left.pan.value = -0.74
        right.pan.value = 0.74
        tap.connect(left).connect(sum)
        other.connect(right).connect(sum)
        mixed(sum)
      }
      break
    }
    case 'phaser': {
      const sweep = oscillator('rate').connect(stage('depth'))
      let path: AudioNode = input
      for (let i = 0; i < 6; i++) {
        const notch = filter('allpass', 150 * 1.63 ** i, 0.7)
        sweep.connect(notch.detune)
        path = path.connect(notch)
      }
      mixed(path)
      break
    }
    case 'distortion':
    case 'waveShaper': {
      if (kind === 'waveShaper') presetControls(ctx, params, p)
      const shapes: ((x: number) => number)[] =
        kind === 'distortion'
          ? [
              Math.tanh,
              (x) => Math.max(-1, Math.min(1, x)),
              (x) => Math.sin(x),
              (x) => (x > 0 ? Math.tanh(3 * x) : 0.5 * Math.tanh(x)),
            ]
          : [
              (x) => Math.sin(x * Math.PI),
              (x) => (Math.abs(x) >= 1 ? Math.sign(x) : x * (1.5 - 0.5 * x * x)),
              (x) => Math.min(1, Math.abs(x)),
              (x) => Math.max(0, Math.min(1, x)),
              (x) => (Math.asin(Math.sin(x)) * 2) / Math.PI,
            ]
      const fn = shapes[p.type ?? p.shape]
      const shaper = curve((x) => fn(16 * x))
      shaper.oversample = '2x'
      const drive = stage('drive')
      if (kind === 'distortion') control('bias').connect(drive)
      mixed(
        input
          .connect(drive)
          .connect(gain(1 / 16))
          .connect(shaper)
          .connect(filter('highpass', 16))
          .connect(stage('level')),
      )
      break
    }
    case 'tremolo':
    case 'ringModulator': {
      const amp = gain(0)
      if (kind === 'ringModulator') {
        const carrier = oscillator('frequency')
        carrier.connect(amp.gain)
        unit.trigger = (time, _, pitch) =>
          carrier.frequency.setValueAtTime(440 * 2 ** ((pitch - 69) / 12), time)
        mixed(input.connect(amp))
      } else {
        const waves: OscillatorType[] = ['sine', 'triangle', 'square', 'sawtooth']
        amp.gain.value = 0.5
        oscillator('rate', waves[p.shape]).connect(gain(0.5)).connect(amp.gain)
        mixed(input.connect(amp), 'depth')
      }
      break
    }
    case 'pumper':
    case 'noisify': {
      const pump = kind === 'pumper'
      const length = Math.round(ctx.sampleRate * (pump ? (p.beats * 60) / bpm : 2))
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
      const data = buffer.getChannelData(0),
        random = noise()
      for (let i = 0; i < length; i++) {
        if (pump) {
          const t = i / length
          data[i] = Math.min(1, t / p.recovery) ** p.curve * Math.min(1, (length - i) / 48)
        } else data[i] = i % p.hold === 0 ? random() : data[i - 1]
      }
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.loop = true
      const amp = gain(0)
      start(source).connect(amp.gain)
      mixed(input.connect(amp), pump ? 'depth' : 'mix')
      break
    }
    default:
      throw new Error('Missing effect implementation: ' + kind)
  }
  return unit
}

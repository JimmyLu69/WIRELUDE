import type { ModuleSpec, PatchNode, Unit } from './patchTypes'
import {
  attack,
  bank,
  choice,
  clip,
  control,
  decay,
  gain,
  gate,
  hz,
  mono,
  random,
  release,
  shape,
  tau,
  wave,
} from './voices-tools'
import { motionPath, trajectory } from './voices-path'
import { metrics, intervals, curveValue, providerUnit } from './provider.ts'
import { formulaSelected, formulaParams, formulaKeys } from './formula.ts'
import { formulaUnit, presetControls } from './formula-worklet.ts'

const depth = control('Depth', 1)
const rate = control('Rate', 0.5, 0.01, 40, 0.01, 'Hz')
const value = control('Value', 0.5, -1, 1)
const duration = control('Time', 1, 0.01, 20, 0.01, 's')
const root = control('Root', 60, 0, 127, 1, 'MIDI')
const offset = control('Offset', 0, -1, 1)
const arithmetic = { a: control('A', 0, -1, 1), b: control('B', 0, -1, 1) }
const lane = {
  division: choice('Step', ['1/1', '1/2', '1/4', '1/8', '1/8T', '1/16', '1/16T', '1/32'], 3),
  ...Object.fromEntries(
    [0.1, 0.5, 0.7, 0.2, -0.2, 0.65, -0.7, -0.4].map((v, i) => [
      's' + (i + 1),
      control('Step ' + (i + 1), v, -1, 1),
    ]),
  ),
}
const { division, ...sliders } = lane
function mod(
  name: string,
  description: string,
  params: ModuleSpec['params'] = {},
  inputs: ModuleSpec['inputs'] = [],
  targets: string[] = [],
): ModuleSpec {
  return {
    name,
    description,
    group: 'Modulators',
    inputs,
    params: { ...params, depth },
    modulatable: ['depth', ...targets],
  }
}

export const modSpecs: Record<string, ModuleSpec> = {
  lfo: mod(
    'LFO',
    'Bipolar low-frequency oscillator with phase offset.',
    { rate, wave, phase: control('Phase', 0) },
    [],
    ['rate'],
  ),
  sampleHold: mod(
    'Sample & Hold',
    'A repeatable stream of stepped random voltages.',
    { rate, seed: control('Seed', 17, 1, 999, 1) },
    [],
    ['rate'],
  ),
  gravity: mod(
    'Gravity',
    'Repeating ball drops with decreasing rebound height.',
    { rate, rebound: control('Rebound', 0.65, 0.1, 0.95) },
    [],
    ['rate'],
  ),
  controlSequencer: mod('Control Sequencer', 'Eight tempo-synced voltage steps.', lane),
  curveLooper: mod('Curve Looper', 'Draw a repeating automation curve or use the eight-step controls.', {
    ...lane,
    span: choice('Length', [
      '8 steps',
      'Quarter',
      'Half',
      '1 bar',
      '2 bars',
      '3 bars',
      '4 bars',
      '6 bars',
      '8 bars',
      '16 bars',
      '32 bars',
      '64 bars',
      '128 bars',
    ]),
  }),
  controlRecorder: mod('Control Recorder', 'Draw a control lane and replay it over the specified interval.', {
    duration: { ...duration, initial: 2 },
  }),
  fubble: mod('Fubble', 'Trace an XY gesture. Loop its X, Y or radial coordinate as a control signal.', {
    axis: choice('Axis', ['X', 'Y', 'Radius']),
    duration: { ...duration, initial: 2 },
  }),
  gridSliders: mod(
    'Grid Sliders',
    'Set eight control values. Select one manually or switch by incoming MIDI pitch modulo eight.',
    {
      lane: control('Lane', 1, 1, 8, 1),
      orientation: choice('Direction', ['Vertical', 'Horizontal']),
      ...sliders,
    },
    ['events'],
  ),
  macroSlider: mod(
    'Macro Slider',
    'Use a single bipolar control to move several parameters.',
    { value },
    [],
    ['value'],
  ),
  dataProvider: mod(
    'Data Provider',
    'Expose transport, audio, view, calendar and graph statistics as a signal. Adjust cable amount to scale raw units.',
    {
      metric: choice('Source', metrics),
      period: choice('Interval', intervals, 11),
      sample: choice('Read', ['Continuous', 'On pulse']),
    },
    ['events'],
  ),
  ramper: mod(
    'Ramper',
    'Sweep on playback. Each note or pulse restarts the sweep from Start.',
    {
      start: control('Start', -1, -1, 1),
      end: control('End', 1, -1, 1),
      duration,
    },
    ['events'],
  ),
  envelope: mod(
    'Envelope',
    'Velocity-sensitive ADSR triggered by notes and pulses.',
    {
      attack,
      decay,
      sustain: control('Sustain', 0.55),
      release,
    },
    ['events'],
  ),
  valueSetter: mod(
    'Value Setter',
    'Set a control voltage on each note. Optionally return to zero at gate end.',
    {
      value,
      mode: choice('Mode', ['Hold', 'Gate']),
    },
    ['events'],
  ),
  pitchToCV: mod(
    'Pitch to CV',
    'Bipolar keyboard tracking around a chosen root.',
    {
      root,
      range: control('Range', 24, 1, 72, 1, 'st'),
    },
    ['events'],
  ),
  pitchToValue: mod('Pitch to Value', 'Convert MIDI key number to a fraction of 127.', {}, ['events']),
  pitchToSpeed: mod(
    'Pitch to Speed',
    'Playback ratio relative to root, divided by the selected maximum.',
    {
      root,
      scale: control('Max ratio', 4, 1, 16, 1, '×'),
    },
    ['events'],
  ),
  velocityToCV: mod('Velocity to CV', 'Hold the velocity of the most recent note.', {}, ['events']),
  pressureToCV: mod('Pressure to CV', 'Follow per-note pressure or live MIDI aftertouch.', {}, ['events']),
  modWheelToCV: mod('Mod Wheel to CV', 'Follow a note’s wheel value or live MIDI CC1.', {}, ['events']),
  noteToFreq: mod(
    'Note to Frequency',
    'Frequency divided by the selected maximum. Set cable amount to that maximum for Hz.',
    {
      scale: control('Max frequency', 2000, 100, 16000, 1, 'Hz'),
    },
    ['events'],
  ),
  noteToMs: mod(
    'Note to Period',
    'Note period divided by the selected range. Set cable amount to that range for milliseconds.',
    {
      scale: control('Max period', 50, 1, 200, 1, 'ms'),
    },
    ['events'],
  ),
  audioToCV: mod(
    'Audio to CV',
    'Convert audio to bipolar modulation at audio rate.',
    {
      trim: control('Trim', 1, 0, 8),
      offset,
    },
    ['audio'],
    ['trim', 'offset'],
  ),
  vinylControl: mod(
    'Vinyl Control',
    'Measure a stereo control tone. DVS learns a signed reference and follows platter speed, reversal and stop. Legacy CV preserves the original ±0.5 response.',
    {
      reference: control('Reference', 1000, 1, 8000, 0.01, 'Hz'),
      deck: choice('Deck mode', ['Legacy CV', 'Learn reference', 'Speed ratio', 'DVS learn', 'DVS control']),
      polarity: choice('DVS reference', ['Forward', 'Reverse']),
      time: control('Legacy smooth', 0.03, 0.001, 1, 0.001, 's'),
    },
    ['audio'],
  ),
  levelToCV: mod(
    'Level to CV',
    'Rectify audio and follow its amplitude with a one-pole filter.',
    {
      trim: control('Trim', 2, 0, 8),
      time: control('Smooth', 0.04, 0.001, 2, 0.001, 's'),
    },
    ['audio'],
    ['trim'],
  ),
  add: mod(
    'Add',
    'Sum two control inputs with separate offsets.',
    arithmetic,
    ['control', 'side'],
    ['a', 'b'],
  ),
  addCentered: mod(
    'Add Centered',
    'Add a scaled second control around the first.',
    {
      ...arithmetic,
      range: control('Range', 0.5, -1, 1),
    },
    ['control', 'side'],
    ['a', 'b', 'range'],
  ),
  subtract: mod(
    'Subtract',
    'Subtract the side control from the main control.',
    arithmetic,
    ['control', 'side'],
    ['a', 'b'],
  ),
  mult: mod(
    'Multiply',
    'Multiply the two control inputs after their offsets.',
    arithmetic,
    ['control', 'side'],
    ['a', 'b'],
  ),
  smoother: mod(
    'Smoother',
    'Slew abrupt voltage changes toward the incoming value.',
    {
      time: control('Smooth', 0.12, 0.001, 4, 0.001, 's'),
    },
    ['control'],
  ),
  accum: mod(
    'Accumulator',
    'Integrate incoming control over time with a gradual leak.',
    {
      speed: control('Speed', 1, 0.01, 10),
      leak: control('Leak', 0.2, 0.01, 4),
    },
    ['control'],
    ['speed'],
  ),
  curve: mod(
    'Curve',
    'Shape a bipolar control with an exponent or a hand-drawn transfer curve.',
    {
      power: control('Exponent', 2, 0.1, 6),
    },
    ['control'],
  ),
  expression: mod(
    'Expression',
    'Shape a control with a preset or a formula using the input, time and five variable sliders.',
    {
      fn: choice('Function', ['abs(x)', 'x²', 'x³', 'sin(πx)', '−x', 'sign(x)', '√abs(x)', 'Formula']),
      ...formulaParams,
    },
    ['control'],
    [...formulaKeys],
  ),
}

function lowpass(ctx: BaseAudioContext, seconds: number) {
  const pole = Math.exp(-1 / (ctx.sampleRate * seconds))
  return ctx.createIIRFilter([1 - pole], [1, -pole])
}

export function modUnit(
  ctx: BaseAudioContext,
  node: PatchNode,
  bpm: number,
  start: number,
  elapsed: number,
  meter = 4,
): Unit {
  const { kind, params: p } = node
  if (kind === 'dataProvider') {
    // Standalone hosts have a single node and no external audio inputs. Use the
    // graph provider so pulse sampling, timing and raw units are identical.
    const patch = { nodes: [node], cables: [], beats: meter }
    return providerUnit(
      ctx,
      node,
      { bpm, patch },
      start,
      (elapsed * bpm) / 15,
      'startRendering' in ctx,
      [modSpecs[kind].group],
      1,
      0,
    )
  }
  if (formulaSelected(node)) return formulaUnit(ctx, node)
  const { output, params, play, dc, unit } = bank(ctx, p.depth, 'depth')
  // Gate sums, overdriven sources and control arithmetic all share this bipolar limiter.
  const limiter = shape(ctx, (x) => x, 3)
  output.connect(limiter)
  const finish = (ports: Pick<Unit, 'input' | 'side' | 'trigger'> = {}): Unit => {
    const base = unit(ports.trigger)
    return {
      ...base,
      input: ports.input,
      side: ports.side,
      output: limiter,
      dispose() {
        base.dispose?.()
        limiter.disconnect()
      },
    }
  }
  function cycle(fn: (phase: number) => number, frequency: number, period = 1) {
    const src = ctx.createBufferSource()
    src.buffer = mono(ctx, period, (t) => fn(t / period))
    src.loop = true
    src.playbackRate.value = frequency
    if ('rate' in p) params.rate = src.playbackRate
    src.connect(output)
    play(src, start, undefined, (elapsed * frequency) % src.buffer.duration)
  }
  if (kind === 'lfo') {
    cycle((x) => {
      const phase = (x + p.phase) % 1
      if (p.wave === 1) return 1 - 4 * Math.abs(0.5 - phase)
      if (p.wave === 2) return 2 * phase - 1
      if (p.wave === 3) return phase < 0.5 ? 1 : -1
      return Math.sin(tau * phase)
    }, p.rate)
  } else if (kind === 'sampleHold') {
    const rand = random(p.seed)
    const values = Array.from({ length: 16 }, rand)
    cycle((phase) => values[Math.floor(phase * values.length)], p.rate, values.length)
  } else if (kind === 'gravity') {
    cycle((x) => {
      let t = x * (1 + (2 * p.rebound) / (1 - p.rebound))
      if (t < 1) return 1 - t * t
      t--
      for (let v = p.rebound; v > 0.0001; v *= p.rebound) {
        if (t <= 2 * v) return t * (2 * v - t)
        t -= 2 * v
      }
      return 0
    }, p.rate)
  } else if (kind === 'controlSequencer' || kind === 'curveLooper') {
    const values = Array.from({ length: 8 }, (_, i) => p['s' + (i + 1)])
    const beats = [4, 2, 1, 0.5, 1 / 3, 0.25, 1 / 6, 0.125][p.division]
    const period = p.span
      ? [8 * beats, 1, 2, ...[1, 2, 3, 4, 6, 8, 16, 32, 64, 128].map((v) => v * meter)][p.span]
      : 8 * beats
    const points = node.curve?.toSorted((a, b) => a.x - b.x)
    cycle(
      (x) => {
        if (points?.length) return curveValue(points, x)
        const i = Math.floor(8 * x)
        const smooth = kind === 'curveLooper' ? 0.5 - 0.5 * Math.cos(Math.PI * (x * 8 - i)) : 0
        return values[i] + smooth * (values[(i + 1) % 8] - values[i])
      },
      bpm / (60 * period),
    )
  } else if (kind === 'fubble' || kind === 'controlRecorder') {
    const path = motionPath(node.text)
    cycle(trajectory(path, kind === 'fubble' ? p.axis : 1), 1 / p.duration)
  } else if (kind === 'ramper') {
    const v = dc(0)
    v.offset.setValueAtTime(p.start + (p.end - p.start) * Math.min(1, elapsed / p.duration), start)
    if (elapsed < p.duration) v.offset.linearRampToValueAtTime(p.end, start + p.duration - elapsed)
    v.connect(output)
    // The transport schedules slightly ahead. Reinsert any future triggers when
    // an immediate performance gesture interrupts the sweep before those notes.
    const queue: number[] = []
    function sweep(time: number) {
      v.offset.cancelAndHoldAtTime(time)
      v.offset.setValueAtTime(p.start, time)
      v.offset.linearRampToValueAtTime(p.end, time + p.duration)
    }
    return finish({
      trigger(time) {
        const at = Math.max(start, ctx.currentTime, time)
        while (queue.length && queue[0] < ctx.currentTime) queue.shift()
        if (!queue.length || queue[queue.length - 1] < at) {
          queue.push(at)
          sweep(at)
          return
        }
        const index = queue.findIndex((t) => t >= at)
        if (queue[index] === at) return
        queue.splice(index, 0, at)
        for (let i = index; i < queue.length; i++) sweep(queue[i])
      },
    })
  } else if (kind === 'macroSlider') {
    dc(p.value, 'value').connect(output)
  } else if (kind === 'envelope') {
    return finish({
      trigger(t, d, _pitch, velocity) {
        const src = ctx.createConstantSource()
        src.connect(gate(ctx, t, d, velocity, p.attack, p.release, p.decay, p.sustain)).connect(output)
        play(src, t, t + d + p.release)
      },
    })
  } else if (kind === 'pressureToCV' || kind === 'modWheelToCV') {
    const signal = dc(0)
    signal.connect(output)
    const update = (time: number, pressure?: number, wheel?: number) => {
      const value = kind === 'pressureToCV' ? pressure : wheel
      if (value !== undefined) signal.offset.setValueAtTime(clip(value, 0, 1), time)
    }
    return {
      ...finish({ trigger: (t, _d, _p, _v, note) => update(t, note?.pressure, note?.wheel) }),
      expression: (pressure, wheel) => update(ctx.currentTime, pressure, wheel),
    }
  } else if (kind === 'gridSliders') {
    const signal = dc(p['s' + p.lane])
    signal.connect(output)
    const taps = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [String(i + 1), dc(p['s' + (i + 1)] * p.depth)]),
    )
    return {
      ...finish({
        trigger: (t, _d, pitch) => {
          signal.offset.setValueAtTime(p['s' + ((Math.round(pitch) % 8) + 1)], t)
        },
      }),
      taps,
    }
  } else if (modSpecs[kind].inputs?.includes('events')) {
    const v = dc(0)
    v.connect(output)
    return finish({
      trigger(t, d, pitch, velocity) {
        const x =
          kind === 'pitchToCV'
            ? (pitch - p.root) / p.range
            : kind === 'pitchToValue'
              ? pitch / 127
              : kind === 'pitchToSpeed'
                ? 2 ** ((pitch - p.root) / 12) / p.scale
                : kind === 'noteToFreq'
                  ? hz(pitch) / p.scale
                  : kind === 'noteToMs'
                    ? 1000 / hz(pitch) / p.scale
                    : kind === 'velocityToCV'
                      ? velocity
                      : p.value
        v.offset.setValueAtTime(clip(x), t)
        if (kind === 'valueSetter' && p.mode) v.offset.setValueAtTime(0, t + d)
      },
    })
  } else if (kind === 'vinylControl') {
    // For quadrature L/R, L·ΔR − R·ΔL is the signed sine of the per-sample angle.
    const input = ctx.createChannelSplitter(2)
    const sum = gain(ctx, 0.5 / Math.sin((tau * p.reference) / ctx.sampleRate))
    for (const side of [0, 1]) {
      const product = gain(ctx, 0)
      input.connect(product, side)
      input.connect(ctx.createIIRFilter([1, -1], [1]), 1 - side).connect(product.gain)
      product.connect(gain(ctx, side ? -1 : 1)).connect(sum)
    }
    sum.connect(lowpass(ctx, p.time)).connect(output)
    return finish({ input })
  } else {
    const input = gain(ctx, p.trim ?? p.speed ?? 1)
    if (p.trim !== undefined) params.trim = input.gain
    if (p.speed !== undefined) params.speed = input.gain
    if (kind === 'audioToCV') {
      input.connect(output)
      dc(p.offset, 'offset').connect(output)
    } else if (kind === 'levelToCV') {
      input
        .connect(shape(ctx, Math.abs, 3))
        .connect(lowpass(ctx, p.time))
        .connect(output)
    } else if (kind === 'smoother') {
      input.connect(lowpass(ctx, p.time)).connect(output)
    } else if (kind === 'accum') {
      input
        .connect(ctx.createIIRFilter([1 / ctx.sampleRate], [1, -Math.exp(-p.leak / ctx.sampleRate)]))
        .connect(output)
    } else if (kind === 'curve') {
      const fn = node.text ? trajectory(motionPath(node.text), 1) : undefined
      input
        .connect(shape(ctx, (x) => (fn ? fn((x + 1) / 2) : Math.sign(x) * Math.abs(x) ** p.power)))
        .connect(output)
    } else if (kind === 'expression') {
      presetControls(ctx, params, p)
      const functions: ((v: number) => number)[] = [
        Math.abs,
        (x) => x ** 2,
        (x) => x ** 3,
        (x) => Math.sin(Math.PI * x),
        (x) => -x,
        Math.sign,
        (x) => Math.sqrt(Math.abs(x)),
      ]
      input.connect(shape(ctx, functions[p.fn])).connect(output)
    } else {
      const side = gain(ctx)
      dc(p.a, 'a').connect(input)
      dc(p.b, 'b').connect(side)
      if (kind === 'mult') {
        const product = gain(ctx, 0)
        input.connect(product).connect(output)
        side.connect(product.gain)
      } else {
        input.connect(output)
        const scale = gain(ctx, kind === 'subtract' ? -1 : (p.range ?? 1))
        if (kind === 'addCentered') params.range = scale.gain
        side.connect(scale).connect(output)
      }
      return finish({ input, side })
    }
    return finish({ input })
  }
  return finish()
}

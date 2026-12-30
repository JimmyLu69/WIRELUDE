import type { PatchNode, ModuleSpec, Unit } from './patchTypes.ts'
import { unionGates } from './commands.ts'
import type { Note } from './types.ts'
import { value, option, amount, define, note, mod, series } from './events-kit.ts'

const tool = define('Performance')
export const stereoTaps = ['Left', 'Right', 'Mid', 'Side']
const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
const length = value('Section steps', 1, 256, 16)
const sections = (text: string) =>
  text
    .trim()
    .split(/[,\s]+/)
    .slice(0, 512)
    .map((x) => x.toUpperCase())
const row = (text: string) => sections(text).map((k) => names.indexOf(k))
export const sectionEvents = {
  script: tool(
    'Python script',
    'Compile Python and grid edits, or explicitly enable live callbacks. Saved notes play without Python.',
    {
      interval: value('Pulse steps', 1, 64, 4),
      a: amount('A', 0),
      b: amount('B', 0),
      c: amount('C', 0),
      d: amount('D', 0),
      midi: option('MIDI callbacks', ['Off', 'Connected inputs']),
    },
    ({ node }) => node.pattern ?? [],
    ['events', 'side'],
  ),
  songBuilder: tool(
    'Song builder',
    'Reorder blocks from the incoming phrase. A is the first block, B the next. A dash inserts a rest.',
    {
      length,
      repeat: option('End', ['Stop', 'Repeat'], 1),
      arrange: option('Parameter scenes', ['Off', 'Sequence']),
    },
    ({ input, p, text, steps }) => {
      const order = row(text),
        out: Note[] = []
      for (let i = 0; i * p.length < steps && out.length < 2048; i++) {
        const block = order[p.repeat ? i % order.length : i]
        if (block === undefined) break
        if (block < 0) continue
        for (const n of input)
          if (n.step >= p.length * block && n.step < p.length * (block + 1)) {
            out.push({ ...n, step: n.step + (i - block) * p.length })
          }
      }
      return out
    },
    ['events'],
    'A A B C A A D -',
  ),
  noteToggle: tool(
    'Note toggle',
    'Each pulse flips the switch. Pairs of on/off taps become a sustained note.',
    {
      pitch: value('Pitch', 0, 127, 60),
      velocity: amount('Velocity', 0.8),
      held: option('Mode', ['Latch pairs', 'While held'], 1),
    },
    ({ p, input, steps, node }) =>
      p.held || node.targets?.length
        ? unionGates(input).map(({ step, end }) => note(step, p.pitch, end - step, 1))
        : input.flatMap((n, i) =>
            i % 2 ? [] : [note(n.step, p.pitch, (input[i + 1]?.step ?? steps) - n.step, p.velocity)],
          ),
  ),
  eventCanvas: tool(
    'Event canvas',
    'Place events on the grid. Use a side pulse to restart the pattern at each trigger.',
    {
      transpose: value('Transpose', -48, 48, 0),
    },
    ({ p, node, side, sideConnected, steps }) => {
      const taps = sideConnected ? side : [note(0)]
      const result: Note[] = []
      for (const [i, t] of taps.entries()) {
        for (const n of node.pattern ?? []) {
          if (n.step + t.step < (taps[i + 1]?.step ?? steps))
            result.push({ ...n, pitch: n.pitch + p.transpose, step: n.step + t.step })
          if (result.length >= 2048) return result
        }
      }
      return result
    },
    ['side'],
  ),
  radioSequencer: tool(
    'Radio sequencer',
    'Write one letter A to H per step. Pin each outgoing cable to a lane.',
    {
      lane: option('Lane', names),
      interval: value('Spacing', 0.25, 32, 2, 0.25),
    },
    ({ p, text, steps }) => {
      const order = row(text)
      return series(steps / p.interval, (i) =>
        note(i * p.interval, 60 + p.lane, 0.25, order[i % order.length] === p.lane ? 1 : 0),
      )
    },
    [],
    'A B A C A B A D',
  ),
  clipLauncher: tool(
    'Clip launcher',
    'Loop one selected section from the incoming events. Change scene to launch another.',
    {
      length,
      scene: option('Scene', names),
    },
    ({ input, p, steps }) => {
      const clip = input.filter((e) => Math.floor(e.step / p.length) === p.scene)
      const out: Note[] = []
      for (let at = 0; at < steps && out.length < 2048; at += p.length)
        for (const n of clip) out.push({ ...n, step: at + mod(n.step, p.length) })
      return out
    },
  ),
  scriptStatus: tool(
    'Script monitor',
    'Check the event count, pitch range and latest event emitted by a script.',
    {},
    ({ input }) => input,
  ),
}
export const misc: Record<string, ModuleSpec> = {
  timerDisplay: {
    name: 'Timer display',
    description: 'Time in the current loop, or wall time since opening this page.',
    group: 'Monitors',
    inputs: [],
    params: { mode: option('Clock', ['Loop', 'Session']) },
  },
  valueStream: {
    name: 'Value stream',
    description: 'Read a moving trace from a control output. The signal also passes through unchanged.',
    group: 'Monitors',
    inputs: ['control'],
    params: {},
  },
  groupControl: {
    name: 'Group control',
    description: 'Switch a group of modules and controls together, or fan out one scaled signal.',
    group: 'Performance',
    inputs: ['control'],
    modulatable: ['gain', 'bias'],
    params: {
      enabled: option('Group', ['Off', 'On'], 1),
      gain: value('Scale', -2, 2, 1, 0.01),
      bias: value('Offset', -1, 1, 0, 0.01),
    },
  },
  selector: {
    name: 'Selector',
    description: 'Enable one target. Incoming notes select targets by pitch modulo group size.',
    group: 'Performance',
    inputs: ['control', 'side', 'events'],
    params: { choose: option('Source', ['Main', 'Side']), active: value('Selected index', 0, 127, 0) },
  },
  send: {
    name: 'Send',
    description:
      'Parallel mix send with gain and stereo pan. Split a signal by connecting its output to two destinations.',
    group: 'Routing',
    inputs: ['audio'],
    params: { level: amount('Level', 0.35), pan: value('Pan', -1, 1, 0, 0.01) },
    modulatable: ['level', 'pan'],
  },
  audioRouter: {
    name: 'Audio router · outputs',
    description:
      'Send a stereo input to one of 99 paths. Unlabelled cables use route 1. Disable to mute all routes.',
    group: 'Routing',
    inputs: ['audio'],
    params: { route: value('Route', 1, 99, 1), fade: value('Crossfade', 0, 1000, 100, 1, 'ms') },
    modulatable: ['route', 'fade'],
  },
  splitter: {
    name: 'Stereo split',
    description: 'Pin each outgoing cable to Left, Right, Mid or Side in the cable inspector.',
    group: 'Routing',
    inputs: ['audio'],
    params: { channel: option('Channel', stereoTaps) },
  },
  vocoderCarrier: {
    name: 'Vocoder carrier',
    description:
      'Patch a source into Audio to send its first channel to a vocoder Side. Unplug for a built-in oscillator pair.',
    group: 'Sources',
    inputs: ['audio'],
    params: {
      frequency: value('Frequency', 30, 1200, 110, 1, 'Hz'),
      detune: value('Spread', -50, 50, 7, 1, 'ct'),
      level: amount('Level', 0.18),
    },
    modulatable: ['frequency', 'detune', 'level'],
  },
  comment: {
    name: 'Comment',
    description: 'Leave a descriptive note in the patch. Edit the text in the inspector.',
    group: 'Utilities',
    inputs: [],
    params: {},
  },
}
export function miscUnit(ctx: BaseAudioContext, n: PatchNode): Unit | undefined {
  const p = n.params
  function amp(v = 1) {
    const g = ctx.createGain()
    g.gain.value = v
    return g
  }
  if (n.kind === 'vocoderCarrier') {
    const a = ctx.createOscillator(),
      b = ctx.createOscillator(),
      signal = ctx.createConstantSource(),
      output = amp(p.level)
    a.type = 'sawtooth'
    b.type = 'square'
    signal.offset.value = p.frequency
    for (const o of [a, b]) {
      o.frequency.value = 0
      signal.connect(o.frequency)
      o.connect(output)
      o.start()
    }
    b.detune.value = p.detune
    signal.start()
    return {
      output,
      params: { level: output.gain, frequency: signal.offset, detune: b.detune },
      dispose() {
        a.stop()
        b.stop()
        signal.stop()
      },
    }
  }
  if (n.kind === 'send') {
    const input = amp(p.level),
      output = ctx.createStereoPanner()
    output.pan.value = p.pan
    input.connect(output)
    return { input, output, params: { level: input.gain, pan: output.pan } }
  }
  if (n.kind === 'splitter') {
    const input = amp(),
      s = ctx.createChannelSplitter(2)
    input.channelCountMode = 'explicit'
    input.channelCount = 2
    input.connect(s)
    const taps = Object.fromEntries(
      stereoTaps.map((name, channel) => {
        const output = amp()
        if (channel < 2) s.connect(output, channel)
        else {
          s.connect(amp(0.5), 0).connect(output)
          s.connect(amp(channel === 3 ? -0.5 : 0.5), 1).connect(output)
        }
        return [name, output]
      }),
    )
    return {
      input,
      output: taps[stereoTaps[p.channel]],
      taps,
      dispose: () => {
        s.disconnect()
        for (const tap of Object.values(taps)) tap.disconnect()
      },
    }
  }
  if (n.kind === 'groupControl') {
    const input = amp(p.gain),
      dc = ctx.createConstantSource(),
      output = amp()
    input.connect(output)
    dc.offset.value = p.bias
    dc.connect(output)
    dc.start()
    return {
      input,
      output,
      params: { gain: input.gain, bias: dc.offset },
      dispose() {
        dc.stop()
      },
    }
  }
  if (n.kind === 'selector') {
    const input = amp(1 - p.choose),
      side = amp(p.choose),
      output = amp()
    input.connect(output)
    side.connect(output)
    return { input, side, output }
  }
  if (['timerDisplay', 'comment'].includes(n.kind)) return {}
}

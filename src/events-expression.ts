import { addMotion } from './performanceRuntime.ts'
import {
  amount,
  clamp,
  define,
  groups,
  interval,
  option,
  pitch,
  randomParams,
  value,
  type Run,
} from './events-kit'

const expression = define('Note')
const pan = (name: string, initial: number) => value(name, -1, 1, initial, 0.01)
const depth = value('Depth', 0, 2, 0.18, 0.01, 'st')
const rate = value('Rate', 0.1, 16, 5.5, 0.1, 'Hz')
const glide = value('Glide', 1, 2000, 140, 1, 'ms')
const mode = option('Source', ['Constant', 'Velocity'])
const scale = value('Scale', -3, 3, 1, 0.01)
const offset = value('Offset', -1, 1, 0, 0.01)
const movement = {
  center: amount('Center', 0.5),
  range: amount('Range', 0.38),
  interval: interval(4),
  warble: amount('Warble', 0.35),
  noise: amount('Noise', 0.12),
  ...randomParams,
}

function drift({ input, p, rand, node, bpm }: Run) {
  const seed = rand() * 2 ** 32
  return input.map((n) => addMotion(n, node, p, bpm, seed))
}

export const expressionModules = {
  notePanner: expression(
    'Note pan',
    'Place each event at a fixed stereo position before synthesis.',
    { pan: pan('Pan', 0.25) },
    ({ input, p }) => input.map((n) => ({ ...n, pan: p.pan })),
  ),
  notePanAlternator: expression(
    'Alternating pan',
    'Alternate stereo positions per attack or per chord.',
    { left: pan('First', -0.65), right: pan('Second', 0.65), mode: option('Advance', ['Voice', 'Chord']) },
    ({ input, p }) =>
      (p.mode ? groups(input) : input.map((n) => [n])).flatMap((chord, i) =>
        chord.map((n) => ({ ...n, pan: i % 2 ? p.right : p.left })),
      ),
  ),
  notePanRandom: expression(
    'Random pan',
    'Scatter voices within a stereo field around a movable center.',
    { center: pan('Center', 0), spread: amount('Spread', 0.7), ...randomParams },
    ({ input, rand, p }) =>
      input.map((n) => ({ ...n, pan: clamp(p.center + (rand() * 2 - 1) * p.spread, -1, 1) })),
  ),
  pitchPanner: expression(
    'Pitch pan',
    'Map a range of MIDI pitches onto the stereo field. Swap the endpoints to mirror it.',
    { left: pitch(36, 'Left key'), right: pitch(84, 'Right key'), width: amount('Width', 1) },
    ({ input, p }) =>
      input.map((n) => ({
        ...n,
        pan:
          p.left === p.right ? 0 : p.width * clamp(((n.pitch - p.left) * 2) / (p.right - p.left) - 1, -1, 1),
      })),
  ),
  portamento: expression(
    'Portamento',
    'Monophonic glide from the previous pitch. Select high or low priority for chords.',
    {
      time: glide,
      mode: option('Glide', ['Always', 'Legato']),
      priority: option('Priority', ['High', 'Low', 'Last']),
    },
    ({ input, p }) => {
      const line = groups(input).map((row) =>
        p.priority === 2
          ? row.at(-1)!
          : row.reduce((a, b) => ((p.priority ? a.pitch <= b.pitch : a.pitch >= b.pitch) ? a : b)),
      )
      return line.map((n, i) => {
        const prev = line[i - 1],
          next = line[i + 1]
        const length = Math.min(n.length, next ? next.step - n.step : Infinity)
        if (!prev || (p.mode && prev.step + prev.length < n.step)) return { ...n, length }
        const bendStart = prev.pitch + (prev.bend ?? 0) - n.pitch - (n.bend ?? 0)
        return { ...n, length, bendStart, bendTime: p.time }
      })
    },
  ),
  pitchDive: expression(
    'Pitch dive',
    'Glide from a fixed pitch offset into each note during its attack.',
    { start: value('Start offset', -48, 48, 12, 0.1, 'st'), time: glide },
    ({ input, p }) => input.map((n) => ({ ...n, bendStart: p.start, bendTime: p.time })),
  ),
  vibrato: expression(
    'Vibrato',
    'Add a per-note pitch oscillation to compatible instruments.',
    { depth, rate },
    ({ input, p }) => input.map((n) => ({ ...n, vibrato: p.depth, vibratoRate: p.rate })),
  ),
  pressure: expression(
    'Pressure',
    'Set note pressure directly or derive it from velocity.',
    { amount: amount('Pressure', 0.65), mode },
    ({ input, p }) => input.map((n) => ({ ...n, pressure: p.amount * (p.mode ? n.velocity : 1) })),
  ),
  modWheel: expression(
    'Mod wheel',
    'Write a modulation value to each voice, optionally scaled by velocity.',
    { amount: amount('Wheel', 0.45), mode },
    ({ input, p }) => input.map((n) => ({ ...n, wheel: p.amount * (p.mode ? n.velocity : 1) })),
  ),
  pressureToModWheel: expression(
    'Pressure to wheel',
    'Map note pressure to a modulation wheel value.',
    { scale, offset },
    ({ input, p }) =>
      input.map((n) => ({ ...n, wheel: clamp((n.pressure ?? 0) * p.scale + p.offset, 0, 1) })),
  ),
  modWheelToPressure: expression(
    'Wheel to pressure',
    'Map the modulation wheel to note pressure.',
    { scale, offset },
    ({ input, p }) =>
      input.map((n) => ({ ...n, pressure: clamp((n.wheel ?? 0) * p.scale + p.offset, 0, 1) })),
  ),
  pressureToVibrato: expression(
    'Pressure to vibrato',
    'Use note pressure to determine the depth of vibrato.',
    { depth, rate },
    ({ input, p }) => input.map((n) => ({ ...n, vibrato: (n.pressure ?? 0) * p.depth, vibratoRate: p.rate })),
  ),
  modWheelToVibrato: expression(
    'Wheel to vibrato',
    'Use modulation wheel values to set vibrato depth.',
    { depth, rate },
    ({ input, p }) => input.map((n) => ({ ...n, vibrato: (n.wheel ?? 0) * p.depth, vibratoRate: p.rate })),
  ),
  unstableModWheel: expression(
    'Wheel drift',
    'Add smooth, independently seeded wheel movement throughout held notes.',
    movement,
    drift,
  ),
  unstablePressure: expression(
    'Pressure drift',
    'Vary the pressure of each held voice with slow drift and fine noise.',
    movement,
    drift,
  ),
  mpeSmoother: expression(
    'Expression smoothing',
    'Smooth bend, pressure and wheel independently within each voice. A zero factor bypasses that axis.',
    {
      time: value('Response', 1, 2000, 250, 1, 'ms'),
      bend: amount('Bend factor', 0.25),
      pressure: amount('Pressure factor', 0.5),
      wheel: amount('Wheel factor', 0.5),
    },
    ({ input, p, node, bpm }) => input.map((n) => addMotion(n, node, p, bpm)),
  ),
  mpeTweaker: expression(
    'Expression shaper',
    'Scale and offset pressure, wheel and bend. Negative scales invert the response.',
    {
      pressureScale: { ...scale, label: 'Pressure gain' },
      pressureOffset: { ...offset, label: 'Pressure bias' },
      wheelScale: { ...scale, label: 'Wheel gain' },
      wheelOffset: { ...offset, label: 'Wheel bias' },
      bendScale: { ...scale, label: 'Bend gain' },
      bendOffset: value('Bend bias', -24, 24, 0, 0.01, 'st'),
    },
    ({ input, p, node, bpm }) => input.map((n) => addMotion(n, node, p, bpm)),
  ),
  voiceSetter: expression(
    'Voice index',
    'Assign a fixed voice number or cycle through consecutive channels.',
    { channel: value('First channel', 1, 16, 1), span: value('Channels', 1, 16, 1) },
    ({ input, p }) => input.map((n, i) => ({ ...n, voice: (p.channel - 1 + (i % p.span)) % 16 })),
  ),
}

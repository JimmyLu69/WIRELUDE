import type { Note } from './types'
import { flushPath, pedalPath } from './types.ts'
import {
  activeAt,
  amount,
  both,
  clamp,
  define,
  groups,
  interval,
  mod,
  transform,
  option,
  pitch,
  randomParams,
  readPitch,
  series,
  value,
  velocity,
  words,
} from './events-kit'

const fx = define('Note')
const yesNo = (name: string) => option(name, ['No', 'Yes'])
const chance = amount('Chance', 0.65)
const range = { low: pitch(36, 'Low'), high: pitch(84, 'High') }
const stretch = value('Length', 0.125, 128, 2, 0.125, 'steps')
const multiplier = value('Multiplier', 0, 3, 1.2, 0.01)
const drift = amount('Randomness', 0)
const spread = value('Delay', -64, 64, 0.5, 0.125, 'steps')

import { noteRule } from './noteRules.ts'
import { addMotion } from './performanceRuntime.ts'

export const noteModules = {
  capo: fx(
    'Capo',
    'Shift every pitch by a fixed number of semitones.',
    { semitones: value('Transpose', -48, 48, 7, 1, 'st') },
    ({ input, p }) => input.map((n) => ({ ...n, pitch: n.pitch + p.semitones })),
  ),
  noteOctaver: fx(
    'Octaver',
    'Double a voice at another octave or replace the original.',
    { octave: value('Octaves', -5, 5, -1), dry: amount('Original', 1), wet: amount('Octave', 0.7) },
    ({ input, p }) =>
      input.flatMap((n) => [
        { ...n, velocity: n.velocity * p.dry },
        { ...n, pitch: n.pitch + p.octave * 12, velocity: n.velocity * p.wet },
      ]),
  ),
  noteChance: fx(
    'Note chance',
    'Decide independently for each voice, including individual notes in a chord.',
    { chance, ...randomParams },
    ({ input, p, rand }) => input.filter(() => rand() < p.chance),
  ),
  noteDelayer: fx(
    'Note delay',
    'Shift notes by musical steps and milliseconds. Notes moved outside the loop are trimmed.',
    { steps: spread, ms: value('Fine', -1000, 1000, 0, 1, 'ms') },
    ({ input, p, bpm }) => input.map((n) => ({ ...n, step: n.step + p.steps + (p.ms * bpm) / 15000 })),
  ),
  noteDuration: fx(
    'Note duration',
    'Set a fixed gate, cap long notes or stretch each original gate.',
    { length: stretch, mode: option('Mode', ['Fixed', 'Maximum', 'Multiply']) },
    ({ input, p }) =>
      input.map((n) => ({
        ...n,
        length: p.mode === 1 ? Math.min(n.length, p.length) : p.mode === 2 ? n.length * p.length : p.length,
      })),
  ),
  noteEcho: fx(
    'Note echo',
    'Make delayed note copies with successive pitch shifts and a fading velocity.',
    {
      interval: interval(3, 'Delay'),
      repeats: value('Repeats', 1, 16, 3),
      decay: amount('Retain', 0.62),
      shift: value('Pitch per echo', -24, 24, 0, 1, 'st'),
      dry: amount('Original', 1),
    },
    ({ input, p }) =>
      input.flatMap((n) =>
        series(p.repeats + 1, (i) =>
          transform(
            n,
            n.step + i * p.interval,
            n.pitch + i * p.shift,
            n.length,
            n.velocity * (i ? p.decay ** i : p.dry),
          ),
        ),
      ),
  ),
  noteExpression: fx(
    'Note expression',
    'One rule per line for outputs A–E. The first rule also feeds Match and Reject. p pitch, v velocity, vel MIDI velocity, i index, t step, l length.',
    { reject: option('Pass', ['Match', 'Reject']), raw: option('Velocity v', ['Normalized', 'MIDI 1–127']) },
    ({ input, text, p }) => {
      try {
        const test = noteRule(text.split('\n')[0], !!p.raw)
        return input.filter((n, i) => test(n, i) !== !!p.reject)
      } catch {
        return []
      }
    },
    ['events'],
    'v >= 0.5 & t % 2 = 0',
  ),
  noteFilter: fx(
    'Pitch filter',
    'Keep the listed pitches or pitch classes. Separate names or MIDI values with spaces.',
    { classes: yesNo('Any octave'), invert: yesNo('Invert') },
    ({ input, p, text }) => {
      const key = (k: number) => (p.classes ? mod(k, 12) : k)
      const set = new Set(words(text).map(readPitch).map(key))
      return input.filter((n) => set.has(key(n.pitch)) !== !!p.invert)
    },
    ['events'],
    '36 38 42 46',
  ),
  noteFlusher: fx(
    'Flush notes',
    'Cut active voices with Flush now, a side trigger or a recurring window.',
    { period: value('Window', 1, 128, 16), manual: option('Flush', ['Periodic', 'Manual only']) },
    ({ input, p, node, side, sideConnected, steps }) => {
      let i = 0
      return input.map((n) => {
        while (side[i]?.step <= n.step) i++
        const end =
          side.length || sideConnected
            ? (side[i]?.step ?? steps)
            : p.manual
              ? steps
              : p.period * (1 + Math.floor(n.step / p.period))
        return {
          ...n,
          length: Math.min(n.length, end - n.step),
          [flushPath]: [...(n[flushPath] ?? []), node.id],
        }
      })
    },
    both,
  ),
  noteGate: fx(
    'Note gate',
    'Open or close incoming notes. A connected side track opens the gate during held notes.',
    { open: option('Gate', ['Closed', 'Open'], 1), threshold: amount('Threshold', 0) },
    ({ input, p, side, sideConnected }) =>
      p.open
        ? input.filter(
            (n) => n.velocity >= p.threshold && (!(side.length || sideConnected) || activeAt(side, n.step)),
          )
        : [],
    both,
  ),
  noteHocket: fx(
    'Note hocket',
    'Split voices by weighted random assignment. Choose A or B on each outgoing cable.',
    { lane: option('Output', ['A', 'B']), weight: amount('A weight', 0.5), ...randomParams },
    ({ input, p, rand }) => input.filter(() => rand() < p.weight !== !!p.lane),
  ),
  noteHumanizer: fx(
    'Humanizer',
    'Loosen timing, gate and velocity. Timing is measured in milliseconds.',
    {
      ms: value('Timing', 0, 120, 12, 1, 'ms'),
      velocity: amount('Velocity range', 0.08),
      duration: amount('Length range', 0.04),
      ...randomParams,
    },
    ({ input, p, bpm, steps, rand }) => {
      const variance = (amount: number) => (rand() * 2 - 1) * amount
      return input.map((n) =>
        transform(
          n,
          clamp(n.step + (variance(p.ms) * bpm) / 15000, 0, steps - 0.001),
          n.pitch,
          n.length * (1 + variance(p.duration)),
          clamp(n.velocity + variance(p.velocity), 0.01, 1),
        ),
      )
    },
  ),
  noteLatch: fx(
    'Note latch',
    'One hit starts a sustained pitch and the next hit of the same pitch stops it.',
    {},
    ({ input, steps }) => {
      const active = new Map<number, Note>()
      const out: Note[] = []
      for (const n of input) {
        const last = active.get(n.pitch)
        if (last) {
          last.length = n.step - last.step
          active.delete(n.pitch)
        } else {
          const held = { ...n, length: steps - n.step }
          active.set(n.pitch, held)
          out.push(held)
        }
      }
      return out
    },
  ),
  noteRangeFilter: fx(
    'Range filter',
    'Pass only pitches inside a register or select its complement.',
    { ...range, invert: yesNo('Invert') },
    ({ input, p }) => input.filter((n) => (n.pitch >= p.low && n.pitch <= p.high) !== !!p.invert),
  ),
  noteRatchet: fx(
    'Ratchet',
    'Divide each gate into sub-hits, optionally accelerating and fading toward the end.',
    {
      count: value('Repeats', 1, 24, 4),
      gate: amount('Gate', 0.75),
      decay: amount('Retain', 0.9),
      curve: value('Time curve', 0.25, 4, 1, 0.01),
      skip: yesNo('Skip first'),
    },
    ({ input, p }) =>
      input.flatMap((n) =>
        series(p.count, (i) => {
          const start = (i / p.count) ** p.curve
          const end = ((i + 1) / p.count) ** p.curve
          return transform(
            n,
            n.step + n.length * start,
            n.pitch,
            n.length * (end - start) * p.gate,
            n.velocity * (p.skip && !i ? 0 : p.decay ** i),
          )
        }),
      ),
  ),
  noteRouter: fx(
    'Note router',
    'Select, merge or split two event sources at a pitch boundary.',
    { route: option('Route', ['Main', 'Side', 'Merge', 'Split']), split: pitch(60, 'Split key') },
    ({ input, p, side }) =>
      p.route === 0
        ? input
        : p.route === 1
          ? side
          : p.route === 2
            ? [...input, ...side]
            : [...input.filter((n) => n.pitch < p.split), ...side.filter((n) => n.pitch >= p.split)],
    both,
  ),
  noteSorter: fx(
    'Voice selector',
    'Sort chords by pitch or velocity. Pick a ranked voice or a MIDI key on each cable.',
    {
      order: option('Sort by', ['Lowest', 'Highest', 'Loudest', 'Quietest']),
      index: value('Voice', 1, 16, 1),
    },
    ({ input, p }) =>
      groups(input).flatMap((chord) => {
        const val = (n: Note) => [n.pitch, -n.pitch, -n.velocity, n.velocity][p.order]
        return chord.sort((a, b) => val(a) - val(b)).slice(p.index - 1, p.index)
      }),
  ),
  noteStepper: fx(
    'Round robin',
    'Cycle through numbered outputs. Assign each outgoing cable to its own output.',
    { count: value('Outputs', 1, 16, 2), lane: value('Output', 1, 16, 1), chords: yesNo('Keep chords') },
    ({ input, p }) =>
      (p.chords ? groups(input) : input.map((n) => [n]))
        .filter((_, i) => i % p.count === (p.lane - 1) % p.count)
        .flat(),
  ),
  noteStrummer: fx(
    'Strummer',
    'Spread chords up, down or alternately. Slide over held pitches while playing. Manual mode silences the automatic strokes.',
    {
      space: value('Separation', 0, 4, 0.125, 0.01, 'steps'),
      direction: option('Direction', ['Up', 'Down', 'Alternate']),
      decay: amount('Retain', 0.95),
      end: option('Ends', ['Shift', 'Align']),
      mode: option('Strum', ['Auto + manual', 'Manual only']),
    },
    ({ input, p }) =>
      p.mode
        ? []
        : groups(input).flatMap((chord, i) => {
            const sign = p.direction === 1 || (p.direction === 2 && i % 2) ? -1 : 1
            return chord
              .sort((a, b) => sign * (a.pitch - b.pitch))
              .map((n, j) =>
                transform(
                  n,
                  n.step + j * p.space,
                  n.pitch,
                  n.length - (p.end ? j * p.space : 0),
                  n.velocity * p.decay ** j,
                ),
              )
          }),
  ),
  noteWrap: fx(
    'Pitch wrap',
    'Fold pitches into a chosen register by cycling at the selected interval.',
    { base: pitch(48, 'Base'), span: value('Span', 1, 128, 24, 1, 'st') },
    ({ input, p }) => input.map((n) => ({ ...n, pitch: p.base + mod(n.pitch - p.base, p.span) })),
  ),
  pitchBender: fx(
    'Pitch bend',
    'Add a static offset and a spring-loaded gesture to the incoming per-note bend.',
    { cents: value('Bend', -4800, 4800, 0, 1, 'ct'), range: value('Wheel range', 0, 48, 2, 1, 'st') },
    ({ input, p, node, bpm }) => input.map((n) => addMotion(n, node, p, bpm)),
  ),
  pitchSetter: fx(
    'Fixed pitch',
    'Use each note’s timing, length and velocity to trigger a single selected key.',
    { pitch: pitch() },
    ({ input, p }) => input.map((n) => ({ ...n, pitch: p.pitch })),
  ),
  pitchRemap: fx(
    'Pitch remap',
    'Replace specific notes. Write source:target pairs separated by spaces. Other pitches can pass through.',
    { unmatched: option('Others', ['Keep', 'Mute']) },
    ({ input, p, text }) => {
      const map = new Map<number, number>()
      for (const pair of words(text)) {
        const [from, to] = pair.split(':').map(readPitch)
        if (Number.isFinite(from) && Number.isFinite(to)) map.set(from, to)
      }
      return input.map((n) => ({ ...n, pitch: map.get(n.pitch) ?? (p.unmatched ? -1 : n.pitch) }))
    },
    ['events'],
    '42:46 46:42',
  ),
  previousNote: fx(
    'Previous note',
    'Apply an earlier pitch to the current rhythm. Wrap to the last pitch or leave initial rests.',
    { lag: value('Look back', 1, 32, 1), wrap: yesNo('Wrap') },
    ({ input, p }) =>
      input.map((n, i) => ({
        ...n,
        pitch: input[p.wrap ? mod(i - p.lag, input.length) : i - p.lag]?.pitch ?? -1,
      })),
  ),
  sustainPedal: fx(
    'Sustain pedal',
    'Hold notes to the end of the current side gate or a fixed pedal window. Repeated keys release the prior voice.',
    { period: value('Pedal window', 1, 128, 8), open: option('Sustain', ['Off', 'On'], 1) },
    ({ input, p, steps, side, sideConnected, node }) => {
      if (!p.open) return input
      const next = new Map<string, number>()
      return input
        .slice()
        .reverse()
        .map((n) => {
          let end = n.step + n.length
          if (side.length || sideConnected) {
            for (const pedal of side) {
              if (pedal.step > end) break
              end = Math.max(end, pedal.step + pedal.length)
            }
          } else end = Math.max(end, p.period * (Math.floor(n.step / p.period) + 1))
          const key = (n.voice ?? -1) + ':' + n.pitch
          const length = Math.min(next.get(key) ?? steps, end) - n.step
          next.set(key, n.step)
          return { ...n, length, [pedalPath]: [...(n[pedalPath] ?? []), node.id] }
        })
        .reverse()
    },
    both,
  ),
  quantizer: fx(
    'Time quantizer',
    'Pull note onsets toward the nearest, preceding or following grid line.',
    {
      interval: interval(1),
      mode: option('Snap', ['Nearest', 'Previous', 'Next']),
      amount: amount('Strength', 1),
    },
    ({ input, p }) =>
      input.map((n) => {
        const snap = [Math.round, Math.floor, Math.ceil][p.mode](n.step / p.interval) * p.interval
        return { ...n, step: n.step + (snap - n.step) * p.amount }
      }),
  ),
  noteSwing: fx(
    'Swing',
    'Move offbeats later or earlier while keeping downbeats fixed.',
    { division: interval(1, 'Subdivision'), amount: value('Swing', -0.9, 0.9, 0.33, 0.01) },
    ({ input, p }) =>
      input.map((n) => {
        const shift = p.division - Math.abs((n.step % (2 * p.division)) - p.division)
        return { ...n, step: n.step + shift * p.amount }
      }),
  ),
  retrograde: fx('Retrograde', 'Mirror start and end times about the loop center.', {}, ({ input, steps }) =>
    input.map((n) => ({ ...n, step: Math.max(0, steps - (n.step + n.length)) })),
  ),
  pitchMirror: fx(
    'Pitch mirror',
    'Invert the contour around a fixed reference pitch.',
    { pivot: pitch(60, 'Pivot') },
    ({ input, p }) => input.map((n) => ({ ...n, pitch: 2 * p.pivot - n.pitch })),
  ),
  unstablePitch: fx(
    'Pitch drift',
    'Independent smooth detuning and fine noise on each sustained voice.',
    {
      cents: value('Width', 0, 100, 14, 1, 'ct'),
      interval: interval(4, 'Drift time'),
      warble: amount('Warble', 0.35),
      noise: amount('Noise', 0.12),
      ...randomParams,
    },
    ({ input, p, node, bpm, rand }) => {
      const seed = rand() * 2 ** 32
      return input.map((n) => addMotion(n, node, p, bpm, seed))
    },
  ),
  velocityScaler: fx(
    'Velocity scaler',
    'Scale dynamics and add an offset. Nonpositive velocities mute notes.',
    { multiplier, add: value('Offset', -1, 1, 0, 0.01) },
    ({ input, p }) => input.map((n) => ({ ...n, velocity: n.velocity * p.multiplier + p.add })),
  ),
  velocitySetter: fx(
    'Velocity setter',
    'Replace input velocities with a constant level plus optional random variation.',
    { velocity, drift, ...randomParams },
    ({ input, p, rand }) => input.map((n) => ({ ...n, velocity: p.velocity + (rand() * 2 - 1) * p.drift })),
  ),
  velocityCurve: fx(
    'Velocity curve',
    'Compress or expand attack dynamics with a power curve and output range.',
    {
      exponent: value('Exponent', 0.1, 5, 1.6, 0.01),
      floor: amount('Floor', 0),
      ceiling: amount('Ceiling', 1),
    },
    ({ input, p }) =>
      input.map((n) => ({ ...n, velocity: p.floor + (p.ceiling - p.floor) * n.velocity ** p.exponent })),
  ),
  velocityStepSequencer: fx(
    'Velocity sequence',
    'Write repeating gain values separated by spaces. Index by grid position or note number.',
    { interval: interval(1), mode: option('Index', ['Grid', 'Note']) },
    ({ input, text, p }) => {
      const gains = words(text).map(Number).filter(Number.isFinite)
      if (!gains.length) return []
      return input.map((n, i) => ({
        ...n,
        velocity: n.velocity * gains[(p.mode ? i : Math.floor(n.step / p.interval)) % gains.length],
      }))
    },
    ['events'],
    '1 .6 .8 .6',
  ),
  velocityToChance: fx(
    'Velocity to chance',
    'Use input velocity as probability. Retained hits can play at full strength.',
    { full: yesNo('Full velocity'), ...randomParams },
    ({ input, p, rand }) =>
      input.filter((n) => rand() < n.velocity).map((n) => (p.full ? { ...n, velocity: 1 } : n)),
  ),
}

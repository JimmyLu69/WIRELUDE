import {
  activeAt,
  amount,
  both,
  clock,
  define,
  groups,
  interval,
  mask,
  mod,
  note,
  offset,
  positions,
  type Tick,
  option,
  pitch,
  randomParams,
  series,
  value,
  velocity,
} from './events-kit'

const pulse = define('Pulse')
const gate = option('Gate', ['Closed', 'Open'], 1)
const width = value('Width', 0.01, 16, 0.25, 0.01, 'steps')
const count = value('Count', 1, 32, 4)
const scale = value('Strength', 0, 2, 1, 0.01)
const period = value('Window', 1, 256, 16, 0.25, 'steps')

export const pulseModules = {
  audioToPulse: pulse(
    'Audio to pulse',
    'Zero threshold uses attack detection. Above zero, fire on each crossing after the release interval. Reanalyze files after changing the gate.',
    {
      threshold: amount('Threshold', 0),
      release: value('Release', 0.01, 1000, 50, 0.01, 'ms'),
      pitch: pitch(36),
      width,
    },
    ({ node, p }) =>
      (node.pattern ?? [])
        .filter((n) => n.velocity >= p.threshold)
        .map((n) => note(n.step, p.pitch, p.width, n.velocity)),
    [],
  ),
  pulser: pulse(
    'Pulser',
    'A clock with swing, regular accents and adjustable pulse duration.',
    {
      interval: interval(4),
      offset,
      width,
      velocity,
      swing: amount('Swing', 0),
      accent: value('Accent every', 1, 32, 4),
      boost: amount('Accent', 0.2),
    },
    ({ p, steps }) =>
      series((steps - p.offset) / p.interval, (i) =>
        note(
          p.offset + (i + (i % 2) * p.swing * 0.5) * p.interval,
          60,
          p.width,
          p.velocity + (i % p.accent ? 0 : p.boost),
        ),
      ),
    [],
  ),
  pulseButton: pulse(
    'Cue pulse',
    'Fire a single clock pulse at a fixed step in each loop.',
    { offset, width, velocity },
    ({ p }) => [note(p.offset, 60, p.width, p.velocity)],
    [],
  ),
  noteToPulse: pulse(
    'Note to pulse',
    'Turn simultaneous notes into one trigger or preserve a pulse per voice.',
    { pitch: pitch(60), width, mode: option('Mode', ['Chord', 'Voice']) },
    ({ input, p }) =>
      (p.mode
        ? input
        : groups(input).map((chord) =>
            chord.reduce((strong, n) => (n.velocity > strong.velocity ? n : strong)),
          )
      ).map((n) => note(n.step, p.pitch, p.width, n.velocity)),
  ),
  boundsToPulse: pulse(
    'Bounds to pulse',
    'Trigger as event velocity enters the upper or lower boundary zone.',
    { low: amount('Low', 0.25), high: amount('High', 0.8), width },
    ({ input, p }) => {
      let last = 0
      return input
        .filter((n) => {
          const next = n.velocity >= p.high ? 1 : n.velocity <= p.low ? -1 : 0
          const crossed = next !== 0 && next !== last
          last = next
          return crossed
        })
        .map((n) => note(n.step, n.velocity >= p.high ? 61 : 60, p.width))
    },
  ),
  pulseSequence: pulse(
    'Pulse sequence',
    'Loop an accent mask. X is strong, x is normal, o is quiet, dots rest. Connect events for an external clock.',
    { interval: interval(1), width, rotation: value('Rotation', -64, 64, 0) },
    (ctx) => {
      const { text, p } = ctx
      const cells = mask(text)
      if (!cells.length) return []
      const ticks = clock(ctx, p.interval)
      const index = positions(ticks, cells.length)
      return ticks.map((n, i) =>
        note(n.step, 60, p.width, n.velocity * cells[mod(index[i] - p.rotation, cells.length)]),
      )
    },
    ['events'],
    'X..x ..x. X..x ..xo',
  ),
  pulseChance: pulse(
    'Pulse chance',
    'Choose whether each clock tick passes, keeping simultaneous voices together.',
    { chance: amount('Pass', 0.5), ...randomParams },
    ({ input, p, rand }) =>
      groups(input)
        .filter(() => rand() < p.chance)
        .flat(),
  ),
  pulseFlag: pulse(
    'Pulse flag',
    'Mark every Nth pulse to reset, hold, reverse or skip a cell in downstream note, drum and pulse sequences.',
    {
      flag: option('Command', ['Reset', 'Repeat', 'Backward', 'Skip', 'Random', 'Sync', 'Align', 'None']),
      every: value('Every', 1, 64, 1),
      phase: value('Phase', 0, 63, 0),
      replace: option('Flags', ['Combine', 'Replace']),
    },
    ({ input, p }) =>
      input.map((n: Tick, i) =>
        mod(i - p.phase, p.every)
          ? n
          : { ...n, flags: (p.replace ? 0 : (n.flags ?? 0)) | (p.flag === 7 ? 0 : 1 << p.flag) },
      ),
  ),
  pulseGate: pulse(
    'Pulse gate',
    'Mute the clock or pass ticks during active side events. Invert for gaps.',
    { gate, invert: option('Side', ['Inside', 'Outside']) },
    ({ input, side, sideConnected, p }) =>
      p.gate
        ? input.filter((n) => !(sideConnected || side.length) || activeAt(side, n.step) !== !!p.invert)
        : [],
    both,
  ),
  pulseDelayer: pulse(
    'Pulse delay',
    'Offset the clock by steps. Wrap delayed beats to the next downbeat or trim them.',
    { delay: value('Delay', -32, 32, 1, 0.125, 'steps'), wrap: option('Edges', ['Trim', 'Wrap'], 1) },
    ({ input, steps, p }) =>
      input.map((n) => ({ ...n, step: p.wrap ? mod(n.step + p.delay, steps) : n.step + p.delay })),
  ),
  pulseHocket: pulse(
    'Pulse hocket',
    'Choose A or B on each outgoing cable for complementary rhythms.',
    { lane: option('Lane', ['A', 'B']), balance: amount('A weight', 0.5), ...randomParams },
    ({ input, p, rand }) =>
      groups(input)
        .filter(() => rand() < p.balance !== !!p.lane)
        .flat(),
  ),
  pulseLimit: pulse(
    'Pulse limit',
    'Allow the first N pulses in each window. A side event resets the count.',
    { count, period },
    ({ input, p, side }) => {
      let seen = 0,
        cursor = 0,
        window = -1
      return groups(input)
        .filter(([n]) => {
          const current = Math.floor(n.step / p.period)
          if (window !== current) {
            seen = 0
            window = current
          }
          while (side[cursor]?.step <= n.step) {
            seen = 0
            cursor++
          }
          return seen++ < p.count
        })
        .flat()
    },
    both,
  ),
  pulseRouter: pulse(
    'Pulse router',
    'Switch clock sources, combine them or alternate between them by window.',
    { route: option('Route', ['A', 'B', 'Merge', 'Alternate']), period },
    ({ input, p, side }) =>
      p.route < 2
        ? p.route
          ? side
          : input
        : groups([...input, ...side].sort((a, b) => a.step - b.step)).flatMap((chord) => {
            if (p.route === 2) return [chord[0]]
            const b = Math.floor(chord[0].step / p.period) % 2
            const selected = chord.find((n) => (b ? side : input).includes(n))
            return selected ? [selected] : []
          }),
    both,
  ),
  pulseLogic: pulse(
    'Pulse logic',
    'Combine clocks by coincident onsets. Tolerance accommodates loose timing.',
    {
      operation: option('Logic', ['AND', 'OR', 'XOR', 'A minus B']),
      tolerance: value('Tolerance', 0, 1, 0, 0.01, 'steps'),
    },
    ({ input, p, side }) => {
      const a = groups(input).map((row) => row[0]),
        b = groups(side).map((row) => row[0])
      const aOnly = a.filter((n) => !b.some((s) => Math.abs(s.step - n.step) <= p.tolerance))
      if (p.operation === 0) return a.filter((n) => !aOnly.includes(n))
      if (p.operation === 3) return aOnly
      const bOnly = b.filter((n) => !a.some((s) => Math.abs(s.step - n.step) <= p.tolerance))
      return [...(p.operation === 1 ? a : aOnly), ...bOnly]
    },
    both,
  ),
  pulseDivider: pulse(
    'Clock divider',
    'Pass one tick in each group, with a movable phase.',
    { divisor: value('Divide by', 1, 64, 2), phase: value('Phase', 0, 63, 0) },
    ({ input, p }) =>
      groups(input)
        .filter((_, i) => mod(i - p.phase, p.divisor) === 0)
        .flat(),
  ),
  pulseMultiply: pulse(
    'Clock multiplier',
    'Subdivide each gap independently so a changing clock retains its swing.',
    { count, width, scale },
    ({ input, p, steps }) => {
      const ticks = groups(input)
      return ticks.flatMap(([n], i) => {
        const span = (ticks[i + 1]?.[0].step ?? steps) - n.step
        return series(p.count, (k) =>
          note(
            n.step + (k * span) / p.count,
            n.pitch,
            Math.min(p.width, span / p.count),
            n.velocity * (k ? p.scale : 1),
          ),
        )
      })
    },
  ),
  pulseTrain: pulse(
    'Pulse train',
    'Launch a short burst from each pulse. Vary speed and strength with each repeat.',
    {
      count,
      interval: interval(0.5),
      width,
      decay: amount('Retain', 0.82),
      ratio: value('Gap ratio', 0.5, 2, 1, 0.01),
    },
    ({ input, p }) =>
      groups(input).flatMap(([n]) => {
        let t = n.step
        return series(p.count, (i) => {
          const hit = note(t, n.pitch, p.width, n.velocity * p.decay ** i)
          t += p.interval * p.ratio ** i
          return hit
        })
      }),
  ),
}

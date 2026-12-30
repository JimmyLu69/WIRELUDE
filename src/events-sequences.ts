import type { Note } from './types'
import { gridEvents, keyboardParams } from './gridLayouts.ts'
import { ringNotes, stages, performPattern } from './studioSequences.ts'
import { vocalPitch } from './detection.ts'
import { vocalModes } from './harmony.ts'
import {
  amount,
  both,
  clamp,
  clock,
  define,
  direction,
  gate,
  interval,
  LIMIT,
  mask,
  mod,
  note,
  offset,
  option,
  orderIndex,
  pitch,
  pitches,
  positions,
  randomParams,
  readPitch,
  series,
  transform,
  value,
  velocity,
  words,
  type Run,
} from './events-kit'

const seq = define('Sequencer')
const length = value('Length', 1, 64, 8)
const period = value('Cycle', 1, 256, 16, 1, 'steps')
const duration = value('Duration', 0.125, 128, 1, 0.125, 'steps')
const pitchStep = value('Increment', -12, 12, 1, 1, 'st')
const separators = /[;\n]+/
const source = (initial: number) => ({ pitch: pitch(initial), velocity, gate })
const performance = define('Performance')
const bank = {
  pages: value('Pages', 1, 8, 1),
  interval: interval(1, 'Cell size'),
}

function padPattern(ctx: Run) {
  const { node, p } = ctx
  const width = p.pages * 8
  const rows = new Map<number, Note[]>()
  for (const n of node.pattern ?? []) {
    if (n.step < 0 || n.step >= width) continue
    const col = Math.floor(n.step)
    if (!rows.has(col)) rows.set(col, [])
    rows.get(col)!.push(n)
  }
  if (!rows.size) return []
  const ticks = clock(ctx, p.interval)
  const index = positions(ticks, width)
  const out: Note[] = []
  for (const [i, tick] of ticks.entries()) {
    const col = p.reverse ? width - 1 - index[i] : index[i]
    for (const n of rows.get(col) ?? []) {
      const step = tick.step + (n.step - col) * p.interval
      const velocity = n.velocity * tick.velocity
      out.push({ ...n, step, length: n.length * p.interval, velocity })
      if (out.length === LIMIT) return out
    }
  }
  return out
}

// Each token occupies a step unless explicitly repeated. Decimal values are accepted for microtones.
function parseToken(token: string) {
  const [main, duration] = token.split('/')
  const [body, strength] = main.split('@')
  const [chord, count] = body.split('*')
  return {
    chord: pitches(chord),
    count: count && Number.isFinite(+count) ? clamp(Math.round(+count), 1, 32) : 1,
    strength: strength && Number.isFinite(+strength) ? clamp(+strength, 0, 1) : 1,
    duration: duration && Number.isFinite(+duration) ? clamp(+duration, 0.001, 64) : undefined,
  }
}
export const sequenceModules = {
  push2Control: performance(
    'Push 2 pads',
    'Play 64 pads or enter steps. Optional Push 2 User Port input and LED feedback work while this panel is open.',
    bank,
    padPattern,
    [],
  ),
  grid: seq(
    'Grid',
    'Advance one column per incoming pulse or follow the internal clock. Each cell keeps its strength and gate.',
    bank,
    padPattern,
  ),
  dotSequencer: seq(
    'Dot sequencer',
    'Place notes on a repeating grid. Select an attack level and gate length before drawing. Reverse turns the grid around.',
    { ...bank, reverse: option('Direction', ['Forward', 'Reverse']) },
    padPattern,
    [],
  ),
  trackNotes: seq(
    'Track notes',
    'Read the note events of an arrangement track before its mixer.',
    { track: option('Track', ['Drums', 'Bass', 'Lead', 'Pad']) },
    ({ p, tracks }) => tracks[p.track]?.notes ?? [],
    [],
  ),
  noteGrid: seq(
    'Note grid',
    'Edit notes on this module’s timeline. Each note retains its own velocity and length.',
    {},
    ({ node }) => node.pattern ?? [],
    [],
  ),
  noteSinger: seq(
    'Pitch to notes',
    'Follow a single voice or analyze a recording. Snap to a local scale before applying octave and chromatic shifts.',
    {
      transpose: value('Transpose', -48, 48, 0, 1, 'st'),
      octave: value('Octave', -2, 2, 0),
      root: value('Root C–B', 0, 11, 0),
      scale: option('Scale', vocalModes),
      analysis: option('Detector', ['Pitch tracker', 'Scale filter bank']),
      threshold: value('Live gate', 0, 1, 0.008, 0.001),
    },
    ({ node, p }) => (node.pattern ?? []).map((n) => ({ ...n, pitch: vocalPitch(n.pitch, p) })),
    [],
  ),
  gridKeyboard: seq(
    'Grid keyboard',
    'Play the on-screen grid or wire a MIDI controller to this input. Custom, scale, chord and drum layouts share the same mapping.',
    {
      start: pitch(36, 'First key'),
      root: pitch(48, 'Root'),
      width: value('Columns', 1, 16, 8),
      row: value('Row interval', -12, 12, 5),
      col: value('Key interval', -12, 12, 1),
      ...keyboardParams,
    },
    ({ input, node, p }) => gridEvents(input, node, p),
  ),
  playSequencer: seq(
    'Play sequencer',
    'Quantize and overlay a performance on the stored pattern. Overwrite matching steps or replace an entire pitch lane.',
    {
      grid: interval(1, 'Grid'),
      mode: option('Punch', ['Overdub', 'Replace steps', 'Replace lane']),
      roll: option('Note repeat', ['Off', 'On']),
      cycle: value('Steps · 0 project', 0, 256, 0),
    },
    ({ input, node, steps, p }) => performPattern({ ...node, params: p }, input, steps),
  ),
  sliderSequencer: seq(
    'Slider sequencer',
    'Place triggers at fractional cycle positions. Use position:pitch:velocity tokens, then slide or warp the timeline.',
    { period, phase: amount('Slide', 0), warp: value('Curve', 0.25, 4, 1, 0.01), duration },
    ({ text, p, steps }) => {
      const rows = words(text)
        .map((token) => {
          const [time, key, strength = '1'] = token.split(':')
          if (!(+time >= 0 && +time < 1)) return null
          return note(
            mod((+time) ** p.warp + p.phase, 1) * p.period,
            readPitch(key ?? ''),
            p.duration,
            +strength,
          )
        })
        .filter((n): n is Note => n !== null && Number.isFinite(n.pitch) && Number.isFinite(n.velocity))
      const out: Note[] = []
      for (let t = 0; t < steps && rows.length && out.length < LIMIT; t += p.period) {
        for (const n of rows) out.push({ ...n, step: n.step + t })
      }
      return out
    },
    [],
    '0:36:1 0.375:42:0.6 0.5:38:0.8 0.875:42:0.6',
  ),
  fourOnTheFloor: seq(
    'Four on the floor',
    'Place a drum on each quarter note or every other beat.',
    { ...source(36), rate: option('Rate', ['Every beat', 'Half time']), offset },
    ({ p, steps }) =>
      series((steps - p.offset) / (4 << p.rate), (i) =>
        note(p.offset + i * (4 << p.rate), p.pitch, p.gate, p.velocity),
      ),
    [],
  ),
  noteCreator: seq(
    'Note creator',
    'Emit a single note at an offset or one note per incoming pulse.',
    { pitch: pitch(), offset, duration, velocity },
    ({ input, connected, p }) =>
      (input.length || connected ? input : [note(0)]).map((n) =>
        note(n.step + p.offset, p.pitch, p.duration, p.velocity * n.velocity),
      ),
  ),
  noteChain: seq(
    'Note chain',
    'Append a new note after each incoming event. Chain modules to build phrases.',
    {
      pitch: pitch(),
      delay: interval(2, 'Delay'),
      duration,
      velocity,
      through: option('Pass input', ['Off', 'On'], 1),
    },
    ({ input, p }) => [
      ...(p.through ? input : []),
      ...input.map((n) => note(n.step + p.delay, p.pitch, p.duration, p.velocity * n.velocity)),
    ],
  ),
  noteCounter: seq(
    'Note counter',
    'Advance pitches in fixed increments on each clock tick. Connect pulses to set the rhythm.',
    { ...source(48), interval: interval(), length, increment: pitchStep, direction, ...randomParams },
    (ctx) => {
      const { p, rand } = ctx
      const ticks = clock(ctx, p.interval)
      const index = positions(ticks, p.direction === 2 && p.length > 1 ? 2 * p.length - 2 : p.length)
      return ticks.map((trig, i) =>
        note(
          trig.step,
          p.pitch + p.increment * orderIndex(index[i], p.length, p.direction, rand),
          p.interval * p.gate,
          trig.velocity * p.velocity,
        ),
      )
    },
  ),
  randomNote: seq(
    'Random note',
    'Draw pitches in a bounded range on the internal clock or incoming pulses.',
    {
      ...source(60),
      span: value('Range', 0, 48, 7, 1, 'st'),
      interval: interval(),
      chance: amount('Chance', 0.65),
      ...randomParams,
    },
    (ctx) => {
      const { p, rand } = ctx
      return clock(ctx, p.interval)
        .filter(() => rand() < p.chance)
        .map((n) =>
          note(
            n.step,
            p.pitch + Math.floor(rand() * (p.span + 1)),
            p.interval * p.gate,
            p.velocity * n.velocity,
          ),
        )
    },
  ),
  randomWalk: seq(
    'Pitch walk',
    'Move a bounded random distance from the previous pitch. Reflect at both ends.',
    {
      ...source(60),
      radius: value('Radius', 1, 36, 12),
      leap: value('Max leap', 1, 12, 3),
      interval: interval(),
      ...randomParams,
    },
    (ctx) => {
      const { p, rand } = ctx
      let position = 0
      return clock(ctx, p.interval).map((n) => {
        const next = note(n.step, p.pitch + position, p.interval * p.gate, p.velocity * n.velocity)
        const jump = (1 + Math.floor(rand() * p.leap)) * (rand() < 0.5 ? -1 : 1)
        position = p.radius - Math.abs(mod(position + jump + p.radius, 4 * p.radius) - 2 * p.radius)
        return next
      })
    },
  ),
  noteSequencer: seq(
    'Note sequencer',
    'Clocked tokens. Use C4 or 60 for pitch, + for chords, . for rest, * for repeats and @ for velocity.',
    { interval: interval(), gate, velocity, direction, ...randomParams },
    (ctx) => {
      const { p, text, rand } = ctx
      const cells = words(text).flatMap((s) => {
        const token = parseToken(s)
        return Array(token.count).fill(token) as (typeof token)[]
      })
      if (!cells.length) return []
      const out: Note[] = []
      const ticks = clock(ctx, p.interval)
      const index = positions(
        ticks,
        p.direction === 2 && cells.length > 1 ? 2 * cells.length - 2 : cells.length,
      )
      for (const [i, trigger] of ticks.entries()) {
        if (out.length >= LIMIT) break
        const cell = cells[orderIndex(index[i], cells.length, p.direction, rand)]
        for (const pitch of cell.chord)
          out.push(
            note(
              trigger.step,
              pitch,
              p.interval * (cell.duration ?? p.gate),
              cell.strength * trigger.velocity * p.velocity,
            ),
          )
      }
      return out
    },
    ['events'],
    'C4 . C4+G4 . C4*2@0.6 . .',
  ),
  drumSequencer: seq(
    'Drum sequencer',
    'One row per pitch. X accents, x hits, o ghost notes, dots rest. Digits 1–9 set strength.',
    { interval: interval(1), velocity, gate },
    (ctx) => {
      const { p, text } = ctx
      const rows = text
        .split(separators)
        .slice(0, 32)
        .map((row) => {
          const [key, body] = row.split(':')
          return { pitch: readPitch(key.trim()), cells: mask(body ?? '') }
        })
        .filter((row) => Number.isFinite(row.pitch) && row.cells.length)
      const out: Note[] = []
      const ticks = clock(ctx, p.interval)
      const indices = rows.map((row) => positions(ticks, row.cells.length))
      for (const [i, pulse] of ticks.entries()) {
        if (out.length >= LIMIT) break
        for (const [j, row] of rows.entries()) {
          const hit = row.cells[indices[j][i]]
          if (hit)
            out.push(note(pulse.step, row.pitch, p.interval * p.gate, pulse.velocity * p.velocity * hit))
        }
      }
      return out
    },
    ['events'],
    '36: X...x...X...x...\n38: ....X.......X...\n42: ..x...x...x...x.',
  ),
  euclideanSequencer: seq(
    'Euclidean sequencer',
    'Distribute hits evenly over a loop. Positive rotation delays the pattern.',
    {
      ...source(42),
      interval: interval(1),
      steps: value('Steps', 1, 64, 16),
      hits: value('Hits', 0, 64, 5),
      rotation: value('Rotation', -63, 63, 0),
    },
    (ctx) => {
      const { p } = ctx
      const hits = Math.min(p.hits, p.steps)
      return clock(ctx, p.interval)
        .filter((_, i) => mod((i - p.rotation) * hits, p.steps) < hits)
        .map((n) => note(n.step, p.pitch, p.interval * p.gate, n.velocity * p.velocity))
    },
  ),
  circleSequencer: seq(
    'Circle sequencer',
    'Divide a cycle into equal arcs. Phase rotates the ring without snapping to the grid.',
    { ...source(60), period, count: value('Divisions', 1, 64, 5), phase: amount('Phase', 0) },
    ({ p, steps, node }) => {
      if (node.rings?.length) return ringNotes(node.rings, steps, p.period, p.gate)
      const gap = p.period / p.count
      return series(steps / gap, (i) => note((i + mod(p.phase, 1)) * gap, p.pitch, p.gate * gap, p.velocity))
    },
    [],
  ),
  polyrhythms: seq(
    'Polyrhythms',
    'Run two independent pulse divisions over a common cycle.',
    {
      period,
      a: value('Division A', 1, 32, 3),
      b: value('Division B', 1, 32, 4),
      pitchA: pitch(38, 'Pitch A'),
      pitchB: pitch(42, 'Pitch B'),
      velocity,
      gate,
    },
    ({ p, steps }) =>
      [
        [p.a, p.pitchA],
        [p.b, p.pitchB],
      ].flatMap(([div, key]) => {
        const gap = p.period / div
        return series(steps / gap, (i) => note(i * gap, key, gap * p.gate, p.velocity))
      }),
    [],
  ),
  m185Sequencer: seq(
    'Stage sequencer',
    'Variable-length stages. A token like C3*3 holds for three clocks. Add ! to retrigger each tick.',
    { interval: interval(1), gate, velocity, shift: value('Start stage', 0, 31, 0) },
    (ctx) => {
      const { text, p } = ctx
      if (ctx.node.stages?.length) return stages(ctx, ctx.node.stages)
      const tokens = words(text).map((s) => ({ ...parseToken(s.replace(/!$/, '')), repeat: s.endsWith('!') }))
      if (!tokens.length) return []
      const ticks = clock(ctx, p.interval)
      const out: Note[] = []
      let cursor = 0,
        index = p.shift
      while (cursor < ticks.length && out.length < LIMIT) {
        const stage = tokens[index++ % tokens.length]
        for (let i = cursor; i < Math.min(cursor + stage.count, ticks.length); i++) {
          if (i > cursor && !stage.repeat) break
          const next = stage.repeat ? i + 1 : cursor + stage.count
          const end = ticks[next]?.step ?? Math.min(ctx.steps, ticks[i].step + p.interval * (next - i))
          for (const k of stage.chord)
            out.push(
              note(
                ticks[i].step,
                k,
                (end - ticks[i].step) * p.gate,
                ticks[i].velocity * p.velocity * stage.strength,
              ),
            )
        }
        cursor += stage.count
      }
      return out
    },
    ['events'],
    'C3*3 C3*2! .*2 C4',
  ),
  noteLooper: seq(
    'Note looper',
    'Copy an input window across the loop or overdub it over the original notes.',
    {
      start: offset,
      period,
      mode: option('Mode', ['Repeat', 'Overdub']),
      shift: value('Pitch per pass', -12, 12, 0),
    },
    ({ input, p, steps, node }) => {
      input = [...input, ...(node.pattern ?? []).map((n) => ({ ...n, step: p.start + n.step }))].filter(
        (n) => !node.muted?.includes(Math.round(n.pitch)),
      )
      const selected = input.filter((n) => n.step >= p.start && n.step < p.start + p.period)
      const out = p.mode ? input.slice() : []
      for (
        let pass = p.mode;
        p.start + pass * p.period < steps && out.length < LIMIT && selected.length;
        pass++
      ) {
        for (const n of selected)
          out.push({ ...n, step: n.step + pass * p.period, pitch: n.pitch + pass * p.shift })
      }
      return out
    },
  ),
  noteScript: seq(
    'Event script',
    'One event per line or semicolon. Fields are step, pitch or chord, length and velocity. Use # after a space for a comment.',
    {
      repeat: option('Repeat', ['Once', 'Loop'], 1),
      period,
      transpose: value('Transpose', -48, 48, 0, 1, 'st'),
    },
    ({ p, steps, text }) => {
      const source: Note[] = []
      for (const row of text.split(separators).slice(0, LIMIT)) {
        const [at, chord, len = '1', vel = '0.8'] = words(row.replace(/(^|\s)#.*$/, ''))
        if (!chord || !(+at >= 0 && +at < (p.repeat ? p.period : steps))) continue
        for (const key of pitches(chord)) source.push(note(+at, key + p.transpose, +len, +vel))
      }
      const out: Note[] = []
      for (let t = 0; t < steps && source.length && out.length < LIMIT; t += p.repeat ? p.period : steps) {
        for (const n of source) out.push({ ...n, step: t + n.step })
      }
      return out
    },
    [],
    '0 C4+G4 4 0.8\n8 C4 2 0.6',
  ),
  rhythmSequencer: seq(
    'Rhythm sequencer',
    'Chop held notes into a repeating accent pattern. The side input can replace the clock.',
    { interval: interval(1), gate },
    ({ input, p, text, side, sideConnected, steps }) => {
      const cells = mask(text)
      const ticks =
        side.length || sideConnected ? side : series(steps / p.interval, (i) => note(i * p.interval))
      const out: Note[] = []
      for (const [i, tick] of ticks.entries()) {
        const gain = cells[i % cells.length]
        if (!gain) continue
        for (const n of input) {
          if (n.step > tick.step) break
          const remaining = n.step + n.length - tick.step
          if (remaining > 0)
            out.push(
              transform(
                n,
                tick.step,
                n.pitch,
                Math.min(remaining, p.interval * p.gate),
                gain * n.velocity * tick.velocity,
              ),
            )
          if (out.length >= LIMIT) return out
        }
      }
      return out
    },
    both,
    'X..x ..x. X.o. ..x.',
  ),
}

import {
  amount,
  both,
  clamp,
  define,
  direction,
  groups,
  interval,
  mod,
  option,
  orderIndex,
  pitch,
  readPitch,
  value,
  words,
  gate,
  transform,
  randomParams,
  LIMIT,
} from './events-kit'
import type { Note } from './types'

const theory = define('Theory')
export const scales = {
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Phrygian: [0, 1, 3, 5, 7, 8, 10],
  Lydian: [0, 2, 4, 6, 7, 9, 11],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  Locrian: [0, 1, 3, 5, 6, 8, 10],
  'Harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'Melodic minor': [0, 2, 3, 5, 7, 9, 11],
  'Major pentatonic': [0, 2, 4, 7, 9],
  'Minor pentatonic': [0, 3, 5, 7, 10],
  Blues: [0, 3, 5, 6, 7, 10],
  'Whole tone': [0, 2, 4, 6, 8, 10],
  Diminished: [0, 2, 3, 5, 6, 8, 9, 11],
  Chromatic: Array.from({ length: 12 }, (_, i) => i),
}
export const qualities = {
  Major: [0, 4, 7],
  Minor: [0, 3, 7],
  Power: [0, 7],
  Sus2: [0, 2, 7],
  Sus4: [0, 5, 7],
  Diminished: [0, 3, 6],
  Augmented: [0, 4, 8],
  Maj7: [0, 4, 7, 11],
  Min7: [0, 3, 7, 10],
  Dom7: [0, 4, 7, 10],
  Min7b5: [0, 3, 6, 10],
  Maj9: [0, 4, 7, 11, 14],
  Min9: [0, 3, 7, 10, 14],
  Add9: [0, 4, 7, 14],
  Fourths: [0, 5, 10, 15],
}
export const names = 'C C# D Eb E F F# G Ab A Bb B'.split(' ')
const key = { root: option('Root', names), scale: option('Mode', Object.keys(scales)) }
const scaleValues = Object.values(scales)
const voicing = {
  inversion: value('Inversion', -4, 4, 0),
  spread: value('Spread', 0, 2, 0, 1, 'oct'),
  balance: amount('Upper voices', 0.85),
}

function degree(root: number, scale: number[], i: number): number {
  return root + Math.floor(i / scale.length) * 12 + scale[mod(i, scale.length)]
}
function nearest(pitch: number, root: number, scale: number[], bias = 0) {
  const octave = Math.floor((pitch - root) / 12)
  let i = octave * scale.length
  while (degree(root, scale, i) < pitch) i++
  const hi = degree(root, scale, i),
    lo = degree(root, scale, i - 1)
  if (hi === pitch || lo < 0) return i
  if (hi > 127 || bias === 1 || (!bias && pitch - lo <= hi - pitch)) return i - 1
  return i
}
function voices(n: Note, pitches: number[], p: Record<string, number>): Note[] {
  const sorted = pitches.slice()
  for (let turn = 0; turn < Math.abs(p.inversion); turn++) {
    if (p.inversion > 0) sorted.push(sorted.shift()! + 12)
    else sorted.unshift(sorted.pop()! - 12)
    sorted.sort((a, b) => a - b)
  }
  return sorted.map((v, i) => ({
    ...n,
    pitch: v + Math.floor(i / 2) * p.spread * 12,
    velocity: n.velocity * (i ? p.balance : 1),
  }))
}

export const theoryModules = {
  scale: theory(
    'Scale',
    'Snap pitches to the selected scale. Equal distances favor the lower note.',
    { ...key, bias: option('Snap', ['Nearest', 'Down', 'Up']) },
    ({ input, p }) => {
      const mode = scaleValues[p.scale]
      return input.map((n) => ({ ...n, pitch: degree(p.root, mode, nearest(n.pitch, p.root, mode, p.bias)) }))
    },
  ),
  scaleDegree: theory(
    'Scale degree',
    'Move by diatonic steps, preserving interval relationships within the key.',
    { ...key, degrees: value('Degrees', -14, 14, 2) },
    ({ input, p }) => {
      const mode = scaleValues[p.scale]
      return input.map((n) => ({
        ...n,
        pitch: degree(p.root, mode, nearest(n.pitch, p.root, mode) + p.degrees),
      }))
    },
  ),
  whiteKeys: theory(
    'White keys',
    'Use white-key positions as consecutive degrees of a new scale. Ignore black keys.',
    key,
    ({ input, p }) =>
      input.flatMap((n) => {
        const i = scales.Major.indexOf(mod(n.pitch, 12))
        if (i < 0) return []
        const idx = (Math.floor(n.pitch / 12) - 5) * 7 + i
        return [{ ...n, pitch: degree(60 + p.root, scaleValues[p.scale], idx) }]
      }),
  ),
  transposeFrom: theory(
    'Root shift',
    'Change key by the shortest interval or force upward or downward movement.',
    {
      from: option('From', names),
      to: option('To', names, 7),
      path: option('Path', ['Shortest', 'Up', 'Down']),
    },
    ({ input, p }) => {
      let delta = mod(p.to - p.from, 12)
      if ((p.path === 0 && delta > 6) || (p.path === 2 && delta)) delta -= 12
      return input.map((n) => ({ ...n, pitch: n.pitch + delta }))
    },
  ),
  chorder: theory(
    'Chorder',
    'Expand each note into a chord, invert it and space out upper voices.',
    { quality: option('Chord', Object.keys(qualities), 1), ...voicing },
    ({ input, p }) =>
      input.flatMap((n) =>
        voices(
          n,
          Object.values(qualities)[p.quality].map((k) => n.pitch + k),
          p,
        ),
      ),
  ),
  diatonicChord: theory(
    'Diatonic stack',
    'Build a scale-aware chord on each note by stacking a chosen interval.',
    { ...key, voices: value('Voices', 2, 6, 3), stride: value('Degree stride', 1, 6, 2), ...voicing },
    ({ input, p }) => {
      const mode = scaleValues[p.scale]
      return input.flatMap((n) => {
        const base = nearest(n.pitch, p.root, mode)
        return voices(
          n,
          Array.from({ length: p.voices }, (_, i) => degree(p.root, mode, base + i * p.stride)),
          p,
        )
      })
    },
  ),
  chordHolder: theory(
    'Chord holder',
    'Hold simultaneous notes until the next chord begins.',
    { gate },
    ({ input, steps, p }) => {
      const chords = groups(input)
      return chords.flatMap((chord, i) =>
        chord.map((n) => ({
          ...n,
          length: ((chords[i + 1]?.[0].step ?? steps) - n.step) * p.gate,
        })),
      )
    },
  ),
  chordFollow: theory(
    'Chord follow',
    'Snap to pitch classes held on the side input, preserving the melody’s register.',
    { bias: option('Snap', ['Nearest', 'Down', 'Up']) },
    ({ input, side, p }) =>
      input.map((n) => {
        const classes = side
          .filter((s) => s.step <= n.step && s.step + s.length > n.step)
          .map((s) => mod(s.pitch, 12))
        if (!classes.length) return n
        const mode = [...new Set(classes)].sort((a, b) => a - b)
        return { ...n, pitch: degree(0, mode, nearest(n.pitch, 0, mode, p.bias)) }
      }),
    both,
  ),
  noteTable: theory(
    'Pitch table',
    'Map consecutive input keys to a space-separated pitch table. Each table cycle rises an octave.',
    { origin: pitch(60, 'First key') },
    ({ input, text, p }) => {
      const table = words(text).map(readPitch)
      if (!table.length) return []
      return input.map((n) => ({ ...n, pitch: degree(0, table, Math.round(n.pitch - p.origin)) }))
    },
    ['events'],
    'C4 D4 E4 F4 G4 A4 B4',
  ),
  arpeggiator: theory(
    'Arpeggiator',
    'Walk held chord tones at a fixed rate or on pulses at the side input.',
    { interval: interval(), octaves: value('Octaves', 1, 4, 1), direction, gate, ...randomParams },
    ({ input, steps, side, sideConnected, p, rand }) => {
      const out: Note[] = []
      if (!input.length || (sideConnected && !side.length)) return out
      const count = Math.min(LIMIT, side.length || Math.ceil(steps / p.interval))
      let index = 0
      for (let i = 0; i < count; i++) {
        const t = side[i]?.step ?? i * p.interval
        const held = input
          .filter((n) => n.step <= t && n.step + n.length > t)
          .sort((a, b) => a.pitch - b.pitch)
        if (!held.length) {
          index = 0
          continue
        }
        const k = orderIndex(index++, held.length * p.octaves, p.direction, rand)
        const n = held[k % held.length]
        const distance = side[i + 1] ? side[i + 1].step - t : p.interval
        const duration = Math.min(n.step + n.length - t, clamp(distance, 0.01, steps) * p.gate)
        out.push(
          transform(
            n,
            t,
            n.pitch + 12 * Math.floor(k / held.length),
            duration,
            n.velocity * (side[i]?.velocity ?? 1),
          ),
        )
      }
      return out
    },
    both,
  ),
}

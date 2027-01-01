import type { Note, Project, Track } from './types.ts'

export const defaultProjectBpm = 120

// Each row is a bar. Pitched parts use [sixteenth, MIDI pitch, gate, velocity].
type Phrase = [number, number, number, number][]

function sequence(bars: Phrase[]): Note[] {
  return bars.flatMap((bar, index) =>
    bar.map(([step, pitch, length, velocity]) => ({
      step: 16 * index + step,
      pitch,
      length,
      velocity,
    })),
  )
}

function drums(): Note[] {
  const kicks = [
    [0, 4, 8, 12],
    [0, 4, 8, 11, 12],
    [0, 4, 8, 12],
    [0, 4, 7, 10],
    [0, 4, 8, 12],
    [0, 4, 8, 11, 12],
    [0, 4, 8, 12],
    [0, 4, 8, 10],
  ]
  return sequence(
    kicks.map((positions, bar) => {
      const hits: Phrase = positions.map((t) => [t, 36, 1, t === 0 ? 1 : t % 4 ? 0.62 : 0.9])
      hits.push([4, 38, 1, 0.8], [12, 38, 1, 0.88])
      if (bar % 2) hits.push([9, 38, 1, 0.21])
      if (bar === 3 || bar === 7) hits.push([14, 38, 1, 0.42], [15, 38, 1, 0.28])
      for (const t of [2, 6, 10, 14]) {
        if (bar === 7 && t === 14) continue
        const open = t === 6 || (t === 14 && bar % 2 === 0)
        hits.push([t, open ? 46 : 42, open ? 2 : 1, open ? 0.61 : 0.73])
      }
      for (const t of bar % 2 ? [1, 5, 7, 13] : [3, 7, 11]) {
        hits.push([t, 42, 1, t === 7 ? 0.38 : 0.29])
      }
      return hits.sort((a, b) => a[0] - b[0])
    }),
  )
}

function bass(): Note[] {
  const roots = [30, 38, 33, 40, 30, 38, 33, 40]
  return sequence(
    roots.map((root, bar) => {
      const fifth = root + 7
      const octave = root + 12
      const line: Phrase = [
        [0, root, 2, 0.82],
        [3, root, 1, 0.64],
        [6, octave, 2, 0.76],
        [9, root, 2, 0.98],
        [11, fifth, 1, 0.52],
      ]
      if (bar === 7) line.push([12, 37, 2, 0.82], [15, 28, 1, 0.65])
      else if (bar % 2) line.push([13, root, 1, 0.88], [15, fifth, 1, 0.58])
      else line.push([14, bar < 4 ? root : octave, 2, 0.91])
      return line
    }),
  )
}

function lead(): Note[] {
  return sequence([
    [
      [0, 73, 3, 0.88],
      [5, 76, 1, 0.58],
      [7, 78, 3, 0.94],
      [11, 73, 1, 0.55],
      [14, 69, 2, 0.73],
    ],
    [
      [2, 68, 1, 0.62],
      [4, 69, 3, 0.83],
      [10, 64, 2, 0.53],
      [13, 66, 2, 0.71],
    ],
    [
      [0, 73, 3, 0.85],
      [5, 76, 1, 0.58],
      [7, 78, 3, 0.92],
      [11, 80, 1, 0.64],
      [14, 76, 2, 0.86],
    ],
    [
      [2, 71, 3, 0.72],
      [7, 68, 2, 0.62],
      [10, 66, 1, 0.5],
      [12, 64, 2, 0.74],
    ],
    [
      [0, 73, 3, 0.91],
      [5, 76, 1, 0.68],
      [7, 78, 3, 0.99],
      [11, 73, 1, 0.62],
      [14, 81, 2, 0.83],
    ],
    [
      [2, 80, 1, 0.51],
      [4, 78, 3, 0.86],
      [9, 73, 1, 0.54],
      [10, 76, 2, 0.62],
      [13, 73, 2, 0.72],
    ],
    [
      [0, 69, 3, 0.8],
      [5, 73, 1, 0.58],
      [7, 76, 3, 0.85],
      [11, 73, 1, 0.55],
      [14, 71, 2, 0.73],
    ],
    [
      [2, 68, 2, 0.72],
      [6, 66, 1, 0.62],
      [7, 64, 3, 0.76],
      [12, 68, 1, 0.54],
      [14, 71, 1, 0.61],
    ],
  ])
}

function pad(): Note[] {
  // Close upper voices around a common E while the bass moves underneath.
  const chords = [
    [57, 61, 64, 68],
    [54, 57, 61, 64],
    [56, 59, 61, 64],
    [56, 59, 64, 66],
    [57, 61, 64, 69],
    [54, 57, 61, 64],
    [57, 59, 61, 64],
    [56, 59, 64, 66],
  ]
  return sequence(
    chords.map((chord, bar) =>
      chord.map((pitch, voice) => [0, pitch, bar === 7 ? 13 : 15, 0.76 - voice * 0.035]),
    ),
  )
}

export function demoProject(): Project {
  const initial = { muted: false, solo: false, locked: false }
  const tracks: Track[] = [
    {
      ...initial,
      id: 'drums',
      drumKit: 1,
      name: 'Drums',
      notes: drums(),
      volume: 0.91,
      pan: 0,
      wave: 'sine',
      cutoff: 14500,
      resonance: 0.5,
      attack: 0.002,
      release: 0.18,
      lfoRate: 2,
      lfoDepth: 0,
      lfoTarget: 'off',
      delay: 0.015,
    },
    {
      ...initial,
      id: 'bass',
      name: 'Bass',
      notes: bass(),
      volume: 0.83,
      pan: 0,
      wave: 'sawtooth',
      cutoff: 530,
      resonance: 2.6,
      attack: 0.008,
      release: 0.12,
      lfoRate: 2,
      lfoDepth: 0.32,
      lfoTarget: 'cutoff',
      delay: 0.025,
    },
    {
      ...initial,
      id: 'lead',
      name: 'Lead',
      notes: lead(),
      volume: 0.71,
      pan: 0.09,
      wave: 'triangle',
      cutoff: 5250,
      resonance: 1.2,
      attack: 0.006,
      release: 0.36,
      lfoRate: 0.5,
      lfoDepth: 0.14,
      lfoTarget: 'cutoff',
      delay: 0.32,
    },
    {
      ...initial,
      id: 'pad',
      name: 'Pad',
      notes: pad(),
      volume: 0.65,
      pan: -0.09,
      wave: 'sawtooth',
      cutoff: 1750,
      resonance: 0.9,
      attack: 0.24,
      release: 0.76,
      lfoRate: 0.25,
      lfoDepth: 0.42,
      lfoTarget: 'cutoff',
      delay: 0.22,
    },
  ]
  return { version: 1, name: 'Night Signal', key: 'F# min', bpm: defaultProjectBpm, tracks }
}

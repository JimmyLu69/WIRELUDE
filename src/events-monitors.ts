import type { Note } from './types'
import { define, mod, option, value } from './events-kit'
import { names, qualities, scales } from './events-theory'

const monitor = (group: string, name: string, description: string, params = {}) =>
  define(group)(name, description, params, ({ input }) => input)
export const monitorModules = {
  scaleDetect: monitor(
    'Theory',
    'Scale detector',
    'Collect pitch classes until reset. The newest attack is the root for exact scale matches.',
  ),
  chordDisplayer: monitor(
    'Theory',
    'Chord display',
    'Identify simultaneous intervals and chord inversions at the playhead.',
    {
      advanced: option('Detection', ['Basic', 'Advanced']),
      degrees: option('Show degrees', ['No', 'Yes']),
      root: option('Key', names),
      intervals: option('Show intervals', ['No', 'Yes']),
    },
  ),
  noteDisplayer: monitor('Note', 'Note monitor', 'Read the latest pitch, gate and attack velocity.'),
  gridNoteDisplayer: monitor(
    'Note',
    'Pitch grid',
    'Mirror held pitches and velocity on a linked grid keyboard layout.',
  ),
  noteStream: monitor('Note', 'Note stream', 'Scroll through note lengths, strengths and bar lines.', {
    window: value('History', 0.5, 30, 2, 0.1, 's'),
  }),
  modulationVisualizer: monitor(
    'Note',
    'Expression monitor',
    'Inspect pressure, wheel, bend and pan for each active voice.',
  ),
  pulseDisplayer: monitor(
    'Pulse',
    'Pulse display',
    'Read the clock index, step, strength and sequencer direction flags.',
  ),
}
const pc = (n: Note) => mod(Math.round(n.pitch), 12)
const label = (n: Note) => names[pc(n)] + (Math.floor(Math.round(n.pitch) / 12) - 1)
const fmt = (v: number) => +v.toFixed(3)
const pct = (v: number) => Math.round(v * 100) + '%'

function detectScale(notes: Note[]) {
  const pcs = [...new Set(notes.map(pc))]
  if (pcs.length < 3) return 'Play at least three pitch classes'
  const tonic = pc(notes.at(-1)!)
  const options: { label: string; count: number; tonic: boolean }[] = []
  for (const [name, mode] of Object.entries(scales)) {
    if (mode.length !== 7) continue
    for (const [i, root] of names.entries()) {
      const count = pcs.filter((p) => mode.includes(mod(p - i, 12))).length
      options.push({ label: root + ' ' + name, count, tonic: i === tonic })
    }
  }
  options.sort((a, b) => b.count - a.count || +b.tonic - +a.tonic)
  const count = options[0].count
  const best = options.filter((x) => x.count === count).slice(0, 3)
  return count + '/' + pcs.length + ' · ' + best.map((x) => x.label).join(' / ')
}
export function scaleMatches(notes: Note[]) {
  notes = notes.filter((n) => n.velocity > 0 && n.pitch >= 0 && n.pitch < 128)
  const root = notes.length ? pc(notes.at(-1)!) : 0
  const intervals = [...new Set(notes.map((n) => mod(pc(n) - root, 12)))].sort((a, b) => a - b)
  const matches = notes.length
    ? Object.entries(scales)
        .filter(([, mode]) => mode.length < 12 && intervals.every((i) => mode.includes(i)))
        .map(([name]) => name)
    : []
  return { root, intervals, matches }
}

export function detectChord(held: Note[]) {
  if (!held.length) return 'No chord'
  const ordered = held.slice().sort((a, b) => a.pitch - b.pitch)
  const pitches = [...new Set(ordered.map(pc))]
  for (const root of pitches) {
    for (const [name, shape] of Object.entries(qualities)) {
      if (shape.length !== pitches.length || !shape.every((v) => pitches.includes((root + v) % 12))) continue
      return names[root] + ' ' + name + (root === pitches[0] ? '' : ' / ' + names[pitches[0]])
    }
  }
  return pitches.map((key) => names[key]).join(' · ')
}

const extended = {
  ...qualities,
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  mMaj7: [0, 3, 7, 11],
  dim7: [0, 3, 6, 9],
  '7sus4': [0, 5, 7, 10],
  '9': [0, 4, 7, 10, 14],
  '7♯9': [0, 4, 7, 10, 15],
  '11': [0, 4, 7, 10, 14, 17],
  '13': [0, 4, 7, 10, 14, 21],
}
const roman = ['I', '♭II', 'II', '♭III', 'III', 'IV', '♯IV', 'V', '♭VI', 'VI', '♭VII', 'VII']
export function chordNames(held: Note[], params: Record<string, number>) {
  if (!held.length) return []
  const keys = [...new Set(held.toSorted((a, b) => a.pitch - b.pitch).map(pc))]
  const bass = keys[0]
  const label = (pc: number) => (params.degrees ? roman[mod(pc - params.root, 12)] : names[pc])
  const results: string[] = []
  for (const root of keys) {
    const tones = keys.map((k) => mod(k - root, 12)).sort((a, b) => a - b)
    for (const [name, shape] of Object.entries(extended)) {
      if (shape.length !== tones.length || !shape.every((x) => tones.includes(x % 12))) continue
      results.push(
        label(root) +
          ' ' +
          name +
          (root === bass ? '' : ' / ' + label(bass)) +
          (params.intervals ? ' · ' + tones.join(' ') : ''),
      )
      if (!params.advanced) return results
    }
  }
  if (results.length > 5) return ['Ambiguous']
  return results.length ? results : [keys.map(label).join(' · ')]
}

export function eventMonitor(kind: string, notes: Note[], step = 0): string {
  if (!Object.hasOwn(monitorModules, kind)) return ''
  if (!notes.length) return 'No events'
  if (kind === 'scaleDetect') return detectScale(notes)
  const past = notes.filter((n) => n.step <= step)
  const held = past.filter((n) => n.step + n.length > step)
  if (kind === 'chordDisplayer') return detectChord(held)
  if (kind === 'gridNoteDisplayer') {
    const active = new Set(held.map(pc))
    return names.map((name, i) => (active.has(i) ? name : '·')).join(' ')
  }
  const n = past.at(-1)
  if (!n) return 'First event at ' + fmt(notes[0].step)
  switch (kind) {
    case 'noteStream':
      return past.slice(-8).map(label).join(' → ')
    case 'noteDisplayer':
      return label(n) + ' · ' + fmt(n.pitch) + ' · ' + fmt(n.length) + ' steps · ' + pct(n.velocity)
    case 'modulationVisualizer':
      return (
        'Pressure ' +
        pct(n.pressure ?? 0) +
        ' · wheel ' +
        pct(n.wheel ?? 0) +
        ' · bend ' +
        fmt(n.bend ?? 0) +
        ' st · pan ' +
        fmt(n.pan ?? 0)
      )
    case 'pulseDisplayer': {
      const flags = (n as Note & { flags?: number }).flags ?? 0
      const tags = ['Reset', 'Hold', 'Reverse', 'Skip'].filter((_, i) => flags & (1 << i))
      return [String(past.length) + '/' + notes.length, 'Step ' + fmt(n.step), pct(n.velocity), ...tags].join(
        ' · ',
      )
    }
    default:
      return ''
  }
}

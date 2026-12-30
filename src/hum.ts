import { detectEvents } from './detection.ts'
import { applyEdits } from './core.ts'
import { makeLane, makeClip } from './production.ts'
import { conductor } from './conductor.ts'
import type { Edit, Note, Project, TrackId } from './types.ts'
const names = 'C C♯ D E♭ E F F♯ G A♭ A B♭ B'.split(' ')
const scale = [0, 2, 4, 5, 7, 9, 11]
export function transcribeVoice(pcm: Float32Array, rate: number, bpm: number) {
  const events = detectEvents('noteSinger', pcm, rate, bpm)
  const out: Note[] = []
  for (const n of events) {
    const step = Math.round(n.step)
    if (step < 0 || step >= 128 || n.pitch < 24 || n.pitch > 96) continue
    const prev = out.at(-1)
    if (prev && prev.step === step) continue
    if (prev) prev.length = Math.min(prev.length, step - prev.step)
    out.push({
      pitch: Math.round(n.pitch),
      step,
      length: Math.max(1, Math.min(128 - step, Math.round(n.length))),
      velocity: Math.max(0.06, Math.min(0.94, n.velocity)),
    })
  }
  if (!out.length) throw Error('No stable voice detected')
  return out
}
export function harmonize(line: Note[]) {
  if (!line.length) throw Error('Record or import a phrase')
  const options = Array.from({ length: 12 }, (_, root) => {
    let score = 0
    for (const n of line) {
      const pc = (n.pitch - root + 120) % 12
      score += n.length * ((scale.includes(pc) ? 1 : -0.5) + ([0, 4, 7].includes(pc) ? 0.12 : 0))
    }
    return { root, score }
  }).sort((a, b) => b.score - a.score)
  const root = options[0].root
  const bars = Math.ceil(Math.max(...line.map((n) => n.step + n.length)) / 16)
  const chords = Array.from({ length: bars }, (_, bar) => {
    const events = line.filter((n) => n.step < bar * 16 + 16 && n.step + n.length > bar * 16)
    const all = scale.slice(0, 6).map((_, i) => {
      const tones = [0, 2, 4].map((j) => root + scale[(i + j) % 7] + (i + j >= 7 ? 12 : 0))
      const score = events.reduce(
        (v, n) =>
          v +
          (tones.some((t) => t % 12 === n.pitch % 12)
            ? Math.min(n.step + n.length, bar * 16 + 16) - Math.max(n.step, bar * 16)
            : 0),
        i === 0 ? 0.1 : 0,
      )
      return { tones, score, name: names[tones[0] % 12] + (tones[1] - tones[0] === 3 ? 'm' : '') }
    })
    return all.sort((a, b) => b.score - a.score)[0]
  })
  return { key: names[root] + ' major / ' + names[(root + 9) % 12] + ' minor', chords }
}
export const humStyles = ['Acoustic', 'Pulse', 'Chamber'] as const
export function withMelody(p: Project, line: Note[], mode: number) {
  const { chords } = harmonize(line)
  const parts: Record<TrackId, Note[]> = { lead: line, drums: [], pad: [], bass: [] }
  chords.forEach(({ tones }, bar) => {
    const at = bar * 16
    for (const [j, tone] of tones.entries())
      parts.pad.push({
        pitch: 48 + tone,
        step: at + (mode === 1 ? j * 2 : 0),
        length: mode === 1 ? 5 : mode === 0 ? 13 : 16,
        velocity: mode === 2 ? 0.54 : 0.36,
      })
    for (const dx of mode === 0 ? [0, 8] : mode === 1 ? [0, 3, 6, 10, 12] : [0])
      parts.bass.push({
        step: at + dx,
        length: mode === 2 ? 14 : mode === 0 ? 6 : 2,
        velocity: dx ? 0.54 : 0.73,
        pitch: 36 + ((tones[0] + (dx === 10 ? 7 : 0)) % 12),
      })
    for (let i = 0; i < 16; i++) {
      const hit = (pitch: number, velocity: number) =>
        parts.drums.push({ step: at + i, length: 1, pitch, velocity })
      if (i === 0 || (mode !== 2 && i === 8) || (mode === 1 && i === 11)) hit(36, 0.81)
      if (mode !== 2 && i % 8 === 4) hit(38, 0.64)
      if (mode !== 2 && i % (mode === 1 ? 2 : 4) === 0) hit(42, i % 4 === 0 ? 0.39 : 0.25)
    }
  })
  const prod = structuredClone(p.production ?? { master: [] })
  const song = prod.timeline
  const edits: Edit[] = []
  if (song) {
    const span = conductor(song, p.bpm).span
    if (line.some((n) => n.step + n.length > span)) throw Error('Extend the timeline first')
    for (const t of p.tracks) {
      if (t.locked) continue
      const lane = makeLane(
        (
          [
            ['rustykit', 'pickedbass', 'archtop', 'feltkeys'],
            ['membrane', 'electricBass', 'modalKeys', 'choir'],
            ['drumRoom', 'doubleBass', 'violin', 'strings'],
          ] as const
        )[mode][['drums', 'bass', 'lead', 'pad'].indexOf(t.id)],
        humStyles[mode] + ' · ' + t.name,
      )
      lane.from = t.id
      lane.volume = 0.54
      lane.touch = 0.6
      lane.clips = [
        {
          ...makeClip(0, Math.min(span, 16 * chords.length)),
          localNotes: true,
          notes: parts[t.id].filter((n) => n.step < span),
        },
      ]
      song.lanes.push(lane)
    }
    edits.push({ op: 'production', value: prod })
  } else {
    for (const t of p.tracks)
      if (!t.locked) edits.push({ op: 'replace', track: t.id, from: 0, to: 128, notes: parts[t.id] })
  }
  if (p.tracks.find((t) => t.id === 'lead')!.locked) throw Error('Unlock lead to place the melody')
  return { project: applyEdits(p, edits), edits }
}

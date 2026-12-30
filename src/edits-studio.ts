import type { Clip, PerformanceNote, Lane } from './production.ts'
import { splitClip } from './production.ts'
import { parseMidi } from 'midi-file'
import { harmony } from './score-map.ts'
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
export function noteStats(notes: PerformanceNote[]) {
  const bins = Array(12).fill(0)
  for (const n of notes) bins[n.pitch % 12] += n.velocity * n.length
  return harmony(bins, true)?.name
}
export function adjustNotes(
  notes: PerformanceNote[],
  selection: number[],
  velocity: number,
  quantize: number,
  transpose = 0,
) {
  const selected = new Set(selection)
  return notes.map((n, i) =>
    selected.size && !selected.has(i)
      ? n
      : {
          ...n,
          pitch: clamp(n.pitch + transpose, 21, 108),
          velocity: clamp(n.velocity * velocity, 0.001, 1),
          step: clamp(n.step + (Math.round(n.step) - n.step) * quantize, 0, 16384),
        },
  )
}
// MIDI polyphonic expression captured per channel at note on and while held.
export function performanceMidi(bytes: Uint8Array, span: number, offset = 0) {
  span = Math.min(span, 16384 - offset)
  const song = parseMidi(bytes)
  if (!song.header.ticksPerBeat) throw Error('Use a metrical MIDI file')
  const dt = 4 / song.header.ticksPerBeat,
    notes: PerformanceNote[] = []
  for (const track of song.tracks) {
    const held = new Map<number, PerformanceNote>(),
      channels = Array.from({ length: 16 }, () => ({ pressure: 0, bend: 0, tone: 0.5 }))
    let tick = 0
    for (const e of track) {
      tick += e.deltaTime
      const step = tick * dt
      if (step > span) break
      if (!('channel' in e)) continue
      const channel = e.channel,
        s = channels[channel]
      if (e.type === 'noteOff' || e.type === 'noteOn') {
        const key = 128 * channel + e.noteNumber,
          prev = held.get(key)
        if (prev) {
          prev.length = Math.max(0.01, step - prev.step)
          held.delete(key)
        }
        if (e.type === 'noteOn' && e.velocity && step < span && e.noteNumber >= 21 && e.noteNumber <= 108) {
          const n: PerformanceNote = {
            step,
            pitch: e.noteNumber,
            length: Math.max(0.01, Math.min(1, span - step)),
            velocity: e.velocity / 127,
            expression: [{ ...s, at: 0 }],
          }
          notes.push(n)
          held.set(key, n)
          if (notes.length > 8192) throw Error('MIDI performance exceeds 8192 notes')
        }
      } else {
        if (e.type === 'pitchBend') s.bend = (e.value / 8192) * (channel ? 48 : 2)
        else if (e.type === 'controller' && e.controllerType === 74) s.tone = e.value / 127
        else if (e.type === 'channelAftertouch') s.pressure = e.amount / 127
        else continue
        for (const [key, n] of held)
          if (key >> 7 === channel && n.expression!.length < 128)
            n.expression!.push({ ...s, at: step - n.step })
      }
    }
    // Note-offs past the imported range belong at the clip boundary.
    for (const n of held.values()) n.length = Math.max(0.01, span - n.step)
  }
  for (const n of notes) n.step += offset
  if (!notes.length) throw Error('No playable notes in the clip range')
  return notes.sort((a, b) => a.step - b.step)
}
export function transients(b: AudioBuffer) {
  const chunk = Math.round(0.01 * b.sampleRate),
    hits: number[] = []
  const x = b.getChannelData(0),
    r = b.getChannelData(b.numberOfChannels - 1)
  let avg = 0,
    previous = -1
  for (let i = 0; i < x.length; i += chunk) {
    let power = 0
    for (let j = i; j < Math.min(i + chunk, b.length); j++) power += x[j] ** 2 + r[j] ** 2
    const rms = Math.sqrt(power / (2 * chunk)),
      time = i / b.sampleRate
    if (rms > 0.012 && rms > avg * 2.6 && time - previous > 0.08) {
      hits.push(time)
      previous = time
    }
    avg += 0.24 * (rms - avg)
  }
  return hits
}
export function sliceRecording(c: Clip, seconds: number[], dt: number) {
  const cuts = seconds
    .map((t) =>
      c.reverse ? c.at + c.length - (t / dt - c.offset) * c.stretch : c.at + (t / dt - c.offset) * c.stretch,
    )
    .sort((a, b) => a - b)
  const clips: Clip[] = []
  let last = c
  for (const cut of cuts)
    if (cut - last.at > 0.04 && last.at + last.length - cut > 0.04 && clips.length < 255) {
      const [a, b] = splitClip(last, cut)
      clips.push(a)
      last = b
    }
  return [...clips, last]
}
export function crossfade(l: Lane, id: string) {
  const a = l.clips.find((c) => c.id === id)!
  const b = l.clips.filter((x) => x.at > a.at && x.at < a.at + a.length).sort((a, b) => a.at - b.at)[0]
  if (!b || b.at + b.length < a.at + a.length) throw Error('Overlap the start of the next clip first')
  const overlap = a.at + a.length - b.at
  return l.clips.map((c) =>
    c === a
      ? { ...c, fadeOut: overlap + (c.trimTail ?? 0) }
      : c === b
        ? { ...c, fadeIn: overlap + (c.trimHead ?? 0) }
        : c,
  )
}
export function writeMoves(
  points: Lane['automation'],
  moves: Lane['automation'],
  mode: string,
  span: number,
  base: number,
) {
  if (!moves.length) return points
  const first = moves[0].step,
    last = moves.at(-1)!.step
  const keep = points.filter((v) => v.step < first || v.step > last)
  if (mode === 'touch' && last + 0.125 < span && !keep.some((x) => x.step > last && x.step <= last + 0.125))
    keep.push({ step: last + 0.125, value: points.findLast((x) => x.step <= last)?.value ?? base })
  if (first > 0.125 && !keep.some((x) => x.step < first && x.step >= first - 0.125))
    keep.push({ step: first - 0.125, value: points.findLast((x) => x.step <= first)?.value ?? base })
  const merged = new Map([...keep, ...moves].map((x) => [x.step, x]))
  return Array.from(merged.values()).sort((a, b) => a.step - b.step)
}

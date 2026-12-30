import { parseMidi, writeMidi, type MidiEvent } from 'midi-file'
import type { Note } from './types.ts'

export function readMidi(bytes: Uint8Array, span: number): Note[] {
  const song = parseMidi(bytes)
  if (!song.header.ticksPerBeat) throw Error('Use a MIDI file with a metrical time division.')
  const dt = 4 / song.header.ticksPerBeat
  const notes: Note[] = []
  for (const track of song.tracks) {
    let tick = 0
    const active = new Map<number, Note>()
    for (const e of track) {
      tick += e.deltaTime
      if (e.type !== 'noteOn' && e.type !== 'noteOff') continue
      const id = e.channel * 128 + e.noteNumber
      const step = dt * tick
      const prev = active.get(id)
      if (prev) {
        prev.length = Math.max(0.01, Math.min(step, span) - prev.step)
        active.delete(id)
      }
      if (e.type === 'noteOn' && e.velocity > 0 && step < span) {
        const note = {
          pitch: e.noteNumber,
          step,
          velocity: e.velocity / 127,
          length: Math.min(1, span - step),
        }
        notes.push(note)
        active.set(id, note)
        if (notes.length > 4096) throw Error('MIDI clip exceeds 4096 notes')
      }
    }
  }
  if (!notes.length) throw Error('No MIDI onsets within this patch length')
  return notes.sort((a, b) => a.step - b.step)
}
export function makeMidi(notes: Note[], bpm: number, beats = 4, denominator = 4) {
  const events: MidiEvent[] = [
    { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: Math.round(60e6 / bpm) },
    { type: 'timeSignature', deltaTime: 0, numerator: beats, denominator, metronome: 24, thirtyseconds: 8 },
  ]
  for (const n of notes) {
    const noteNumber = Math.round(n.pitch),
      deltaTime = Math.round(n.step * 120)
    events.push({
      type: 'noteOn',
      deltaTime,
      channel: 0,
      noteNumber,
      velocity: Math.round(n.velocity * 127) || 1,
    })
    events.push({
      type: 'noteOff',
      deltaTime: deltaTime + Math.max(1, Math.round(n.length * 120)),
      channel: 0,
      noteNumber,
      velocity: 0,
    })
  }
  events.sort((a, b) => a.deltaTime - b.deltaTime)
  let prev = 0
  for (const e of events) {
    const t = e.deltaTime
    e.deltaTime -= prev
    prev = t
  }
  events.push({ type: 'endOfTrack', deltaTime: 0 })
  return Uint8Array.from(
    writeMidi({ header: { numTracks: 1, ticksPerBeat: 480, format: 0 }, tracks: [events] }),
  )
}

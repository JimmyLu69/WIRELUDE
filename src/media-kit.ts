import type { PatchNode } from './patchTypes.ts'
import { clamp, mod } from './events-kit.ts'
import { detectEvents } from './detection.ts'
import { parseMidi } from 'midi-file'

export type Cue = { start: number; length: number; speed: number; gate: boolean }
export function hoveredCue(points: Cue[], at: number) {
  let found = -1
  points.forEach((cue, index) => {
    if (cue.start <= at && at <= cue.start + cue.length && (found < 0 || cue.start > points[found].start))
      found = index
  })
  return found
}
type PlayerControl = (address: string, value: number) => void
export const livePlayers = new Map<string, PlayerControl>()
export function sampleCommand({ id, address, value }: { id: string; address: string; value: number }) {
  if (Number.isFinite(value)) livePlayers.get(id)?.(address, value)
}
export function playerWheel(initial: number) {
  let held = false,
    last: number | undefined,
    speed = initial,
    rate = 0
  return (address: string, value: number) => {
    if (!Number.isFinite(value)) return
    if (address === '/wheel/z') {
      held = value > 0
      last = undefined
      rate = 0
    } else if (address === '/wheel/x') {
      if (!held) return
      rate = clamp((value - (last ?? value)) * 70, -5, 5)
      last = value
    } else if (address === '/Fader/x') speed = clamp(value, 0, 1) * 4 - 2
    else return
    return { held, speed: held ? rate : speed }
  }
}
export function cues(node: PatchNode): Cue[] {
  const p = node.params,
    count = clamp(Math.round(p.cues ?? 1), 1, 128)
  let overrides: Partial<Cue>[] = []
  try {
    const rows = JSON.parse(node.text ?? '[]')
    if (Array.isArray(rows)) overrides = rows
  } catch {
    /* fall back to equal cuts */
  }
  const from = p.start ?? 0,
    width = Math.min(p.length ?? 1, 1 - from) / count
  return Array.from({ length: count }, (_, i) => {
    const row = overrides[i]
    const start = Number.isFinite(row?.start) ? clamp(row.start!, 0, 0.999999) : from + width * i
    const length = Number.isFinite(row?.length)
      ? clamp(row.length!, 0.000001, 1 - start)
      : Math.min(width, 1 - start)
    return {
      start,
      length,
      speed: Number.isFinite(row?.speed) ? clamp(row.speed!, 0.05, 4) : 1,
      gate: row?.gate === true,
    }
  })
}
export function cueRoot(node: PatchNode) {
  return node.params.keyMode ? 0 : Math.min(node.params.first ?? 60, 128 - (node.params.cues ?? 1))
}
export function cueIndex(node: PatchNode, pitch: number) {
  const offset = Math.round(pitch) - cueRoot(node)
  return node.params.keyMode ? offset : mod(offset, node.params.cues ?? 1)
}
export function detectRoot(buffer: AudioBuffer) {
  const pitches = detectEvents(
    'noteSinger',
    buffer.getChannelData(0).subarray(0, buffer.sampleRate * 8),
    buffer.sampleRate,
    120,
  )
  const score = new Map<number, number>()
  for (const n of pitches) score.set(n.pitch, (score.get(n.pitch) ?? 0) + n.length * n.velocity)
  const best = [...score].sort((a, b) => b[1] - a[1])[0]
  if (!best) throw Error('No stable pitch found. Use a single clear tone.')
  return best[0]
}
export function cutAudio(
  ctx: BaseAudioContext,
  buf: AudioBuffer,
  start: number,
  length: number,
  reverse = false,
) {
  const first = clamp(Math.floor(buf.length * start), 0, buf.length - 1)
  const end = clamp(Math.round(buf.length * (start + length)), first + 1, buf.length)
  const result = ctx.createBuffer(2, end - first, buf.sampleRate)
  for (let i = 0; i < 2; i++) {
    const dest = result.getChannelData(i)
    dest.set(buf.getChannelData(Math.min(buf.numberOfChannels - 1, i)).subarray(first, end))
    if (reverse) dest.reverse()
  }
  return result
}
export function takeAudio(
  ctx: BaseAudioContext,
  source: AudioBuffer,
  threshold: number,
  append?: AudioBuffer,
) {
  let first = 0
  const input = source.getChannelData(0),
    other = source.getChannelData(source.numberOfChannels - 1)
  while (first < input.length && Math.max(Math.abs(input[first]), Math.abs(other[first])) < threshold) first++
  if (first >= input.length) throw Error('The take did not reach the record threshold.')
  const before = append?.length ?? 0,
    frames = before + input.length - first
  if (frames * 4 + 44 > 64 * 1024 * 1024)
    throw Error('Take too long. Shorten the recording or turn off Append.')
  if (append && append.sampleRate !== source.sampleRate) throw Error('Files must have the same sample rate.')
  const out = ctx.createBuffer(2, frames, source.sampleRate)
  for (let i = 0; i < 2; i++) {
    const data = out.getChannelData(i)
    if (append) data.set(append.getChannelData(Math.min(i, append.numberOfChannels - 1)))
    data.set((i ? other : input).subarray(first), before)
  }
  return { audio: out, split: before / frames }
}
export function conductor(bytes: Uint8Array) {
  if (bytes.length > 2e6) throw Error('Use a MIDI file under 2 MB.')
  const tracks = parseMidi(bytes).tracks
  const map = tracks
    .flatMap((events) => {
      let tick = 0
      return events.flatMap((e) => {
        tick += e.deltaTime
        return e.type === 'setTempo' ? [{ tick, bpm: 60e6 / e.microsecondsPerBeat }] : []
      })
    })
    .sort((a, b) => a.tick - b.tick)
  const bpm = map[0]?.bpm
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300) throw Error('No supported tempo found (30–300 BPM).')
  return { sourceBpm: Math.round(bpm * 10) / 10, changes: map.length }
}
export function offsetPhase(seconds: number, span: number) {
  return mod(seconds, span)
}

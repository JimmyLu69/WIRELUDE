import { detectEvents } from './detection.ts'
import type { Note } from './types.ts'
import type { PatchNode } from './patchTypes.ts'

export type Cut = { start: number; end: number }
export const layers = ['Sections', 'Bars', 'Beats', 'Tatums', 'Segments'] as const
export type Layer = (typeof layers)[number]
export const firstSaved = 33
export function savedCuts(node: PatchNode): Cut[] {
  return (node.slots?.[0] ?? [])
    .slice(0, 128)
    .map((n) => ({ start: Math.min(0.99999999, n.step), end: Math.min(1, n.step + n.length) }))
}
export function saveCut(node: PatchNode, cut: Cut) {
  const list = savedCuts(node)
  const i = list.findIndex((v) => Math.abs(cut.start - v.start) < 1e-8 && Math.abs(cut.end - v.end) < 1e-8)
  if (i >= 0) return { id: firstSaved + i, slots: node.slots }
  if (list.length >= 128) throw Error('The section bank holds 128 regions.')
  if (!(
    Number.isFinite(cut.start) &&
    Number.isFinite(cut.end) &&
    cut.start >= 0 &&
    cut.end <= 1 &&
    cut.end > cut.start
  ))
    throw Error('Select a valid region.')
  const item: Note = { step: cut.start, length: cut.end - cut.start, pitch: list.length, velocity: 1 }
  return {
    id: firstSaved + list.length,
    slots: [[...(node.slots?.[0] ?? []), item], ...(node.slots?.slice(1) ?? [])],
  }
}
export function waveform(buf: AudioBuffer, cut: Cut, bins = 300) {
  const a = buf.getChannelData(0),
    b = buf.getChannelData(buf.numberOfChannels - 1)
  const first = Math.floor(cut.start * a.length)
  const frames = Math.max(1, Math.round(cut.end * a.length) - first)
  return Array.from({ length: bins }, (_, i) => {
    const left = first + Math.floor((i * frames) / bins)
    const right = Math.min(a.length, Math.max(left + 1, first + Math.floor(((i + 1) * frames) / bins)))
    let peak = 0
    for (let k = left; k < right; k += Math.max(1, Math.floor(frames / (bins * 320))))
      peak = Math.max(peak, Math.abs(a[k]), Math.abs(b[k]))
    return Math.min(1, peak)
  })
}

// The region and bar count are user-specified anchors. Snap subdivisions locally
// without accumulating timing drift over long recordings.
export function beatAnalysis(source: AudioBuffer, start: number, length: number, bars: number, beats = 4) {
  const from = Math.floor(source.length * start)
  const to = Math.min(source.length, from + Math.max(1, Math.floor(source.length * length)))
  const frames = to - from
  const a = source.getChannelData(0),
    b = source.getChannelData(source.numberOfChannels - 1)
  const stride = Math.max(1, Math.min(Math.floor(source.sampleRate / 3000), Math.ceil(frames / 1500000)))
  const envelope = new Float32Array(Math.ceil(frames / stride))
  for (let i = 0; i < envelope.length; i++) {
    const f = from + i * stride
    let peak = 0
    for (let k = f; k < Math.min(f + stride, to); k++) peak = Math.max(peak, Math.abs(a[k]), Math.abs(b[k]))
    envelope[i] = peak
  }
  const attacks = detectEvents('audioToPulse', envelope, source.sampleRate / stride, 120)
    .map((n) => ((n.step / 8) * source.sampleRate) / frames)
    .filter((x) => x > 0 && x < 1)
  const split = (edges: number[]): Cut[] => {
    const positions = [0, ...edges, 1].map((x) => Math.max(from, Math.min(to, from + Math.round(frames * x))))
    return positions
      .slice(1)
      .flatMap((v, i) => (v > positions[i] ? [{ start: positions[i] / a.length, end: v / a.length }] : []))
  }
  const size = Math.max(1, Math.round(bars * beats))
  const ticks = Array.from({ length: 2 * size - 1 }, (_, i) => {
    const t = (i + 1) / (2 * size)
    let distance = 0.21 / size,
      best = t
    for (const x of attacks) {
      if (x > t + distance) break
      if (Math.abs(x - t) < distance) {
        distance = Math.abs(x - t)
        best = x
      }
    }
    return best
  })
  const pulse = ticks.filter((_, i) => i % 2 === 1)
  const bar = pulse.filter((_, i) => (i + 1) % beats === 0)
  const powers = split(pulse).map((c) => {
    const first = Math.floor((c.start * a.length - from) / stride)
    const last = Math.min(envelope.length, Math.round((c.end * a.length - from) / stride))
    let sum = 0
    for (let i = Math.max(0, first); i < last; i++) sum += envelope[i] ** 2
    return Math.sqrt(sum / Math.max(1, last - first))
  })
  const sections = bar.filter((_, i) => {
    const at = (i + 1) * beats
    const energy = (v: number[]) => v.reduce((sum, n) => sum + n, 0) / beats
    const before = energy(powers.slice(at - beats, at)),
      after = energy(powers.slice(at, at + beats))
    return (i + 1) % 4 === 0 || Math.abs(after - before) > 0.4 * Math.max(before, after, 0.002)
  })
  return {
    Sections: split(sections),
    Bars: split(bar),
    Beats: split(pulse),
    Tatums: split(ticks),
    Segments: split(attacks),
  }
}

export type Piece = { start: number; end: number; at: number; size: number; index: number }
export function arrangement(node: PatchNode, source: AudioBuffer, order: number[], edges: number[]) {
  const p = node.params
  const start = Math.floor(p.start * source.length)
  const frames = Math.max(1, Math.min(source.length - start, Math.floor(p.length * source.length)))
  const saved = savedCuts(node)
  const native = order.some((x) => Math.abs(x) >= firstSaved)
  let head = 0
  const pieces: Piece[] = order.map((index, j) => {
    const id = Math.abs(index)
    const selected = saved[id - firstSaved]
    const k = (((id - 1 + (p.offset ?? 0)) % p.count) + p.count) % p.count
    const a = selected ? Math.round(selected.start * source.length) : start + Math.round(edges[k] * frames)
    const b = selected ? Math.round(selected.end * source.length) : start + Math.round(edges[k + 1] * frames)
    const begin = Math.min(source.length - 1, a)
    const end = Math.min(source.length, Math.max(begin + 1, b))
    const size = native
      ? index
        ? end - begin
        : Math.max(1, Math.round(frames / p.count))
      : Math.floor(((j + 1) * frames) / order.length) - head
    const piece = { start: begin, end, at: head, size, index }
    head += size
    return piece
  })
  // Bound allocations even when an imported pattern repeats a long source.
  const limit = Math.max(frames, Math.floor(source.sampleRate * 120))
  if (head > limit) {
    const scale = limit / head
    for (const cut of pieces) {
      const begin = Math.round(cut.at * scale)
      cut.size = Math.round((cut.at + cut.size) * scale) - begin
      cut.at = begin
    }
  }
  return { native, pieces, frames: Math.min(limit, head), scaled: head > limit }
}

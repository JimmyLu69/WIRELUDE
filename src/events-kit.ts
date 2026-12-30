import type { ModuleSpec, ParamSpec, PatchNode } from './patchTypes'
import type { Note, Track } from './types'

export type Context = {
  steps: number
  bpm: number
  cycle: number
  tracks: Track[]
  side: Note[]
  connected?: boolean
  sideConnected?: boolean
}
export type Run = Context & {
  input: Note[]
  node: PatchNode
  p: Record<string, number>
  text: string
  rand: () => number
}
export type Processor = {
  spec: ModuleSpec
  run: (ctx: Run) => Note[]
  example?: string
}

export const define =
  (group: string) =>
  (
    name: string,
    description: string,
    params: ModuleSpec['params'],
    run: Processor['run'],
    inputs: ModuleSpec['inputs'] = ['events'],
    example?: string,
  ): Processor => ({ spec: { group, name, description, params, inputs }, run, example })

export const value = (
  label: string,
  min: number,
  max: number,
  initial: number,
  step = 1,
  unit?: string,
): ParamSpec => ({ label, min, max, initial, step, ...(unit ? { unit } : {}) })
export const option = (label: string, options: string[], initial = 0): ParamSpec => ({
  ...value(label, 0, options.length - 1, initial),
  options,
})
export const amount = (label: string, initial: number) => value(label, 0, 1, initial, 0.01)
export const pitch = (initial = 60, label = 'Pitch') => value(label, 0, 127, initial)
export const interval = (initial = 2, label = 'Interval') => value(label, 0.125, 32, initial, 0.125, 'steps')
export const offset = value('Offset', 0, 127, 0, 0.125, 'steps')
export const velocity = amount('Velocity', 0.8)
export const gate = value('Gate', 0.01, 1, 0.78, 0.01)
export const randomParams = {
  seed: value('Seed', 0, 65535, 17),
  evolve: option('Variation', ['Repeat', 'Each cycle']),
}
export const both: ModuleSpec['inputs'] = ['events', 'side']
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const mod = (n: number, size: number) => ((n % size) + size) % size
export const note = (step: number, pitch = 60, length = 0.25, velocity = 1): Note => ({
  step,
  pitch,
  length,
  velocity,
})
export const transform = (n: Note, step: number, pitch: number, length: number, velocity: number): Note => ({
  ...n,
  step,
  pitch,
  length,
  velocity,
})

// Bound dense clocks, large user patterns and repeated fan-out before they reach the audio scheduler.
export const LIMIT = 4096
export function series(count: number, make: (i: number) => Note): Note[] {
  return Array.from({ length: clamp(Math.ceil(count), 0, LIMIT) }, (_, i) => make(i))
}
export function clock(ctx: Run, interval: number, offset = 0): Note[] {
  return ctx.input.length || ctx.connected
    ? ctx.input
    : series((ctx.steps - offset) / interval, (i) => note(offset + i * interval))
}
export function groups(notes: Note[]): Note[][] {
  const chords: Note[][] = []
  for (const n of notes) {
    const last = chords.at(-1)
    if (!last || last[0].step !== n.step) chords.push([n])
    else last.push(n)
  }
  return chords
}
export function activeAt(side: Note[], step: number): boolean {
  return side.some((n) => n.step <= step && n.step + n.length > step)
}
export function orderIndex(index: number, size: number, mode: number, rand: () => number) {
  if (mode === 1) return size - 1 - (index % size)
  if (mode === 2 && size > 1) return size - 1 - Math.abs((index % (2 * size - 2)) - (size - 1))
  if (mode === 3) return Math.floor(rand() * size)
  return index % size
}
export const direction = option('Direction', ['Forward', 'Reverse', 'Ping pong', 'Random'])

// Pulse flags are transient clock instructions. The source may also be a regular note stream.
export type Tick = Note & { flags?: number }
export function positions(ticks: Tick[], length: number, initial = 0, interval = 1) {
  let cursor = initial
  return ticks.map(({ flags = 0, step }, i) => {
    if (flags & 1) cursor = 0
    if (flags & 16) cursor = Math.floor((Math.sin((i + 1) * 17.213 + step) * 0.5 + 0.5) * length)
    if (flags & 32) cursor = Math.floor(step / interval)
    if (flags & 64) cursor = Math.floor((step % 16) / interval)
    const position = mod(cursor, length)
    if (!(flags & 2)) cursor += (flags & 4 ? -1 : 1) * (flags & 8 ? 2 : 1)
    return position
  })
}

// Token parsers handle a closed music vocabulary. Patch text never runs as JavaScript.
export const words = (s: string) =>
  s
    .trim()
    .split(/[,\s|]+/)
    .filter(Boolean)
    .slice(0, 512)
export function readPitch(s: string): number {
  if (/^\d{1,3}(?:\.\d+)?$/.test(s)) return +s
  const match = /^([a-g])([#b]?)(-?\d)$/i.exec(s)
  if (!match) return NaN
  const base = [0, 2, 4, 5, 7, 9, 11]['CDEFGAB'.indexOf(match[1].toUpperCase())]
  return (+match[3] + 1) * 12 + base + (match[2] === '#' ? 1 : match[2] ? -1 : 0)
}
export function pitches(s: string) {
  return s
    .split('+')
    .slice(0, 16)
    .map(readPitch)
    .filter((p) => p >= 0 && p <= 127)
}
export function mask(s: string) {
  return [...s.replace(/[^\dXxo.-]/g, '')]
    .slice(0, 512)
    .map((c) => (c === 'X' ? 1 : c === 'x' ? 0.78 : c === 'o' ? 0.42 : Number(c) / 9 || 0))
}

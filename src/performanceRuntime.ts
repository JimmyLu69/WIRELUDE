import { liveSource, motionPath, pedalPath, flushPath } from './types.ts'
import type { Note } from './types.ts'
import type { PatchNode } from './patchTypes.ts'

export type Axes = { bend: number; pressure: number; wheel: number }
export type Origin = {
  address: string
  channel: number
  key?: number
  changes: Partial<Axes>
  onLift?: Set<() => void>
}
type Operation = {
  name: string
  id: string
  p: PatchNode['params']
  phase: number
  period: number
  seed: number
}
export type Motion = { base: Axes; ops: Operation[] }
const unit = (x: number) => Math.max(0, Math.min(1, x))
const limit = (x: number) => Math.min(127, Math.max(-127, x))
export function axes(n: Note): Axes {
  return { bend: n.bend ?? 0, pressure: n.pressure ?? 0, wheel: n.wheel ?? 0 }
}

// Scoping is synchronous around an input message. Physical ports can reuse
// channel numbers, and poly pressure addresses just one key on that channel.
let current: Origin | undefined
export function withOrigin<T>(origin: Origin, run: () => T): T {
  const prev = current
  current = origin
  try {
    return run()
  } finally {
    current = prev
  }
}
export function midiOrigin() {
  return current
}
export function matchesOrigin(note?: Note) {
  return (
    !current ||
    (!!note?.[liveSource] &&
      current.address === note[liveSource].address &&
      (current.key === undefined || current.key === note[liveSource].key))
  )
}

const levers = new Map<string, number>()
export function moveBender(id: string, amount: number) {
  if (amount) levers.set(id, amount)
  else levers.delete(id)
}
function randomAt(seed: number, i: number) {
  let x = Math.imul(seed ^ i, 0x7feb352d)
  x = Math.imul(x ^ (x >>> 16), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 2147483648 - 1
}
function drift(op: Operation, seconds: number) {
  const p = op.p
  const time = (op.phase + seconds) / op.period
  const smooth = (t: number) => {
    const a = Math.floor(t),
      x = t - a
    return randomAt(op.seed, a) * (1 - x * x * (3 - 2 * x)) + randomAt(op.seed, a + 1) * x * x * (3 - 2 * x)
  }
  const speed = 0.35 + 2.6 * p.warble
  const phase = time * speed + 0.15 * p.warble * Math.sin(time * 3.4)
  return smooth(phase) * (1 - p.noise) + p.noise * smooth(phase * 8.7 + 31)
}
export function addMotion(note: Note, node: PatchNode, p: PatchNode['params'], bpm: number, seed = 0) {
  const origin = note[motionPath] ?? { base: axes(note), ops: [] }
  const voice = note.voice ?? (note[liveSource]?.channel ?? 0) * 128 + Math.round(note.pitch)
  const op: Operation = {
    id: node.id,
    name: node.kind,
    p,
    phase: (note.step * 15) / bpm,
    period: ((p.interval ?? 1) * 15) / bpm,
    seed: (seed ^ Math.imul(voice + 1, 0x45d9f3b)) >>> 0,
  }
  const next = { ...note, [motionPath]: { base: origin.base, ops: [...origin.ops, op] } }
  const values = expressionAt(next, 0)
  if (node.kind === 'unstablePitch' || node.kind === 'pitchBender') next.bend = values.bend
  else if (node.kind === 'unstablePressure') next.pressure = values.pressure
  else if (node.kind === 'unstableModWheel') next.wheel = values.wheel
  else Object.assign(next, values)
  return next
}
export type MotionMemory = Map<Operation, Axes>
const fields = ['bend', 'pressure', 'wheel'] as const
// Smoothing is stateful per voice and per stage, not shared between notes.
export function expressionAt(
  n: Note,
  seconds: number,
  changes: Partial<Axes> = {},
  memory?: MotionMemory,
  dt = 0,
  live = false,
): Axes {
  const state = { ...(n[motionPath]?.base ?? axes(n)), ...changes }
  if (n.bendTime && n.bendStart) state.bend += n.bendStart * unit(1 - (seconds * 1000) / n.bendTime)
  for (const op of n[motionPath]?.ops ?? []) {
    const { name, p } = op
    if (name === 'pitchBender')
      state.bend = limit(state.bend + p.cents / 100 + (live ? (levers.get(op.id) ?? 0) : 0))
    else if (name === 'unstablePitch') state.bend = limit(state.bend + (drift(op, seconds) * p.cents) / 100)
    else if (name === 'unstablePressure' || name === 'unstableModWheel') {
      const key = name === 'unstablePressure' ? 'pressure' : 'wheel'
      state[key] = unit(state[key] + p.center + drift(op, seconds) * p.range)
    } else if (name === 'mpeTweaker') {
      for (const key of fields) {
        const v = state[key] * p[key + 'Scale'] + p[key + 'Offset']
        state[key] = key === 'bend' ? limit(v) : unit(v)
      }
    } else if (name === 'mpeSmoother' && memory) {
      const prev = memory.get(op)
      if (prev)
        for (const key of fields) {
          const time = p.time * p[key]
          if (time > 0)
            state[key] = prev[key] + (state[key] - prev[key]) * (1 - Math.exp((-dt * 1000) / time))
        }
      memory.set(op, { ...state })
    }
  }
  return state
}

type Held = { note: Note; started: number; ended: number }
type Release = { node: string; pitch: number; channel?: string; release: () => void }
const pedals = new Map<string, boolean>()
const pending = new Set<Release>()
const flush = new Map<string, Set<() => void>>()
export function pedalHeld(id: string, defaultOn = true) {
  return pedals.get(id) ?? defaultOn
}
export function setPedal(id: string, on: boolean) {
  pedals.set(id, on)
  if (!on)
    for (const item of pending)
      if (item.node === id) {
        pending.delete(item)
        item.release()
      }
}
export function onFlush(note: Note | undefined, fn: () => void) {
  const ids = note?.[flushPath] ?? []
  for (const id of ids) {
    if (!flush.has(id)) flush.set(id, new Set())
    flush.get(id)!.add(fn)
  }
  return () => {
    for (const id of ids) {
      const group = flush.get(id)
      group?.delete(fn)
      if (!group?.size) flush.delete(id)
    }
  }
}
export function flushNow(id: string) {
  for (const stop of [...(flush.get(id) ?? [])]) stop()
}
let history = new Map<string, Held[]>()
export function liveHistory(id: string) {
  return history.get(id) ?? []
}
export function performanceSession() {
  const store = new Map<string, Held[]>()
  history = store
  const active = new Set<() => void>()
  function gate(n: Note, release: () => void) {
    const channel = n[liveSource]?.address
    for (const item of pending)
      if (n[pedalPath]?.includes(item.node) && item.pitch === n.pitch && item.channel === channel) {
        pending.delete(item)
        item.release()
      }
    let delayed: Release | undefined
    function close() {
      if (!active.delete(close)) return
      off()
      if (delayed) pending.delete(delayed)
      release()
    }
    const off = onFlush(n, close)
    active.add(close)
    return () => {
      if (!active.has(close) || delayed) return
      const node = n[pedalPath]?.find((id) => pedalHeld(id))
      if (!node) close()
      else {
        delayed = { node, pitch: n.pitch, channel, release: close }
        pending.add(delayed)
      }
    }
  }
  function observe(id: string, notes: Note[], dt: number, manual: boolean) {
    const rows = store.get(id) ?? []
    const now = performance.now()
    const release: (() => void)[] = []
    for (const note of notes.slice(-128)) {
      const started = now + note.step * dt * 1000
      const held = { note, started, ended: started + note.length * dt * 1000 }
      if (manual && note.step === 0) {
        held.ended = Infinity
        release.push(
          gate(note, () => {
            held.ended = performance.now()
          }),
        )
      }
      rows.push(held)
    }
    store.set(id, rows.slice(-256))
    return () => release.forEach((fn) => fn())
  }
  function dispose() {
    for (const close of active) close()
    if (history === store) {
      history.clear()
      pedals.clear()
      levers.clear()
    }
  }
  return { gate, observe, dispose }
}

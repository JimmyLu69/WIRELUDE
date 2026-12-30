import { z } from 'zod'
import { commandSchema, nodeId, noteSchema, patchSchema, specs } from './patch.ts'
import { songClock } from './songClock.ts'
import type { Patch, PatchNode } from './patchTypes.ts'
import type { Note } from './types.ts'
import type { Engine } from './audio.ts'

// Every message crossing the interpreter boundary is untrusted, including live
// responses. A worker never hands the page code, callbacks or arbitrary edits.
const notes = z.array(noteSchema).max(4096)
const outputIndex = z.number().int().min(0).max(4)
const midi = z.number().min(0).max(127)
const output = z.object({
  events: notes,
  slots: z.array(notes).max(4),
  cues: z.array(commandSchema).max(512),
  grids: z.record(nodeId, notes),
  sequences: z.record(nodeId, z.string().max(8192)),
  messages: z.array(z.tuple([outputIndex, midi, midi, z.number().min(-1).max(1)])).max(256),
  wakes: z.array(z.tuple([z.number().positive().max(6144), z.number().int().nonnegative()])).max(256),
  stopped: z.boolean(),
  log: z.array(z.string().max(256)).max(64),
  scope: z.record(z.string().max(240)),
})
type Result = z.infer<typeof output>
type Rewrites = Pick<Result, 'grids' | 'sequences'>
type Callback = { name: string; args: (string | number)[]; step: number; at: number }
type Runtime = {
  py: Worker
  code: string
  patch: Patch
  baseline: Patch
  engine: Engine
  bpm: number
  busy: boolean
  timer: number
  timers: Set<number>
  releases: Map<string, () => void>
  pending: Callback[]
  updates: Record<string, PatchNode['params']>
  writes: Rewrites
  step: number
  at: number
}

export const scopes = new Map<string, Result['scope']>()
export const scriptAlerts = new Map<string, string>()
export const scriptLogs = new Map<string, string>()
export const scriptDelivery = new WeakMap<Note, { output: number; held: boolean }>()
const runtimes = new Map<string, Runtime>()
export function scriptSession(id: string) {
  return runtimes.get(id)?.py
}
export function scriptRunning(id: string) {
  return runtimes.has(id)
}

export function checkedOutput(data: unknown, patch: Patch): Result {
  const d = output.parse(data)
  if (d.events.length + d.slots.reduce((a, b) => a + b.length, 0) > 4096)
    throw Error('Maximum 4096 events across all script outputs')
  if (Object.keys(d.scope).length > 128) throw Error('Too many Python variables')
  const nodes = new Map(patch.nodes.map((n) => [n.id, n]))
  for (const { target, key, value } of d.cues) {
    const node = nodes.get(target)
    const spec = node && specs[node.kind].params[key]
    if (
      !spec ||
      value < spec.min ||
      value > spec.max ||
      ((spec.step === 1 || spec.options) && !Number.isInteger(value))
    )
      throw Error('Invalid script control ' + target + '~' + key)
  }
  for (const id of Object.keys(d.grids))
    if (!['grid', 'eventCanvas', 'noteGrid'].includes(nodes.get(id)?.kind ?? ''))
      throw Error('Unknown grid ' + id)
  for (const id of Object.keys(d.sequences))
    if (!['noteSequencer', 'drumSequencer'].includes(nodes.get(id)?.kind ?? ''))
      throw Error('Unknown sequence ' + id)
  return d
}

function rewrite(patch: Patch, d: Rewrites, source?: PatchNode): Patch {
  return patchSchema.parse({
    ...patch,
    nodes: patch.nodes.map((m) =>
      source?.id === m.id
        ? source
        : Object.hasOwn(d.grids, m.id)
          ? { ...m, pattern: d.grids[m.id] }
          : Object.hasOwn(d.sequences, m.id)
            ? { ...m, text: d.sequences[m.id] }
            : m,
    ),
  })
}
export function compilePython(patch: Patch, node: PatchNode, text: string, data: unknown) {
  const d = checkedOutput(data, patch)
  const result = rewrite(patch, d, {
    ...node,
    text,
    pattern: d.events,
    slots: d.slots.length ? d.slots : undefined,
    cues: d.cues,
  })
  return { patch: result, data: d }
}
export function hasStagedPython(id: string) {
  const r = runtimes.get(id)
  return !!r && (Object.keys(r.writes.grids).length > 0 || Object.keys(r.writes.sequences).length > 0)
}
export function keepStagedPython(id: string, patch: Patch) {
  const r = runtimes.get(id)
  if (!r || !hasStagedPython(id)) return
  const grids = { ...r.writes.grids }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const conflict = (target: string) =>
    Error(target + ' changed since the script ran. Run again to use the latest edits.')
  for (const target of [...Object.keys(grids), ...Object.keys(r.writes.sequences)]) {
    const current = patch.nodes.find((n) => n.id === target)
    const initial = r.baseline.nodes.find((n) => n.id === target)
    if (!current || !initial || current.kind !== initial.kind) throw conflict(target)
    if (current.kind === 'grid') {
      // The grid click itself may have changed an unrelated cell in the UI.
      // Merge only cells the script actually wrote, preserving manual edits.
      const cells = (notes?: Note[]) => new Map((notes ?? []).map((n) => [n.step + ':' + n.pitch, n]))
      const before = cells(initial.pattern),
        after = cells(grids[target]),
        edited = cells(current.pattern)
      for (const k of new Set([...before.keys(), ...after.keys()])) {
        const base = before.get(k),
          desired = after.get(k),
          now = edited.get(k)
        if (same(base, desired) || same(now, desired)) continue
        if (!same(now, base)) throw conflict(target)
        if (desired) edited.set(k, desired)
        else edited.delete(k)
      }
      grids[target] = [...edited.values()]
    } else if (initial.text !== current.text || !same(initial.pattern, current.pattern))
      throw conflict(target)
  }
  const next = rewrite(patch, { ...r.writes, grids })
  // Keep the interpreter's own baseline, not unrelated manual changes it
  // has never seen. Future keeps should preserve those changes as well.
  r.baseline = rewrite(r.baseline, r.writes)
  r.writes = { grids: {}, sequences: {} }
  scriptAlerts.delete(id)
  return next
}

export function resetPython(id: string) {
  const r = runtimes.get(id)
  if (r) {
    runtimes.delete(id)
    clearTimeout(r.timer)
    for (const timer of r.timers) clearTimeout(timer)
    r.py.terminate()
    for (const release of r.releases.values()) release()
  }
  scopes.delete(id)
  scriptLogs.delete(id)
  scriptAlerts.delete(id)
}

export function syncScripts(p?: Patch) {
  for (const [id, r] of runtimes) {
    const node = p?.nodes.find((n) => n.id === id)
    if (!p || !node || node.kind !== 'script' || node.bypass || node.text !== r.code) {
      resetPython(id)
      continue
    }
    const prev = r.patch
    if (prev === p) continue
    const previous = new Map(prev.nodes.map((n) => [n.id, n]))
    const sliders: [string, number][] = []
    for (const n of p.nodes) {
      const before = previous.get(n.id)
      if (!before || before.kind !== n.kind) continue
      for (const [key, value] of Object.entries(n.params))
        if (value !== before.params[key]) {
          ;(r.updates[n.id] ??= {})[key] = value
          if (n.id === id && /^[abcd]$/.test(key)) sliders.push([key, value])
        }
    }
    r.patch = p
    for (const args of sliders) callScript(id, 'on_slider', args, r.engine.getStep())
  }
}

function fail(id: string, r: Runtime, reason: string) {
  if (runtimes.get(id) !== r) return
  resetPython(id)
  scriptAlerts.set(id, reason.slice(-1600))
}
function send(id: string, r: Runtime) {
  if (r.busy || !r.pending.length) return
  r.busy = true
  r.timer = window.setTimeout(() => fail(id, r, 'Callback timed out'), 3000)
  const next = r.pending.shift()!
  r.step = next.step
  r.at = next.at
  r.py.postMessage({ callback: { ...next, updates: r.updates, bpm: r.engine.getBpm() ?? r.bpm } })
  r.updates = {}
}
export function callScript(
  id: string,
  name: string,
  args: Callback['args'],
  step: number,
  at = performance.now(),
) {
  const r = runtimes.get(id)
  if (!r) return
  if (r.pending.length >= 256) return fail(id, r, 'Python input queue full. Reduce the input rate.')
  r.pending.push({ name, args, step, at })
  send(id, r)
}

function emit(id: string, r: Runtime, d: Result) {
  const { engine } = r
  const clock = songClock(r.patch)
  const origin = r.at
  const step = r.step
  const ms = 15000 / (engine.getBpm() ?? r.bpm)
  const due = (steps: number) =>
    origin + (clock ? (clock.at(step + steps) - clock.at(step)) * 1000 : steps * ms)
  function after(steps: number, fn: () => void) {
    if (!steps) return fn()
    if (r.timers.size >= 512) throw Error('Too many pending Python events')
    const timer = window.setTimeout(
      () => {
        r.timers.delete(timer)
        if (runtimes.get(id) !== r) return
        try {
          fn()
        } catch (err) {
          fail(id, r, String(err))
        }
      },
      Math.max(1, due(steps) - performance.now()),
    )
    r.timers.add(timer)
  }
  Object.assign(r.writes.grids, d.grids)
  Object.assign(r.writes.sequences, d.sequences)
  for (const [delay, key] of d.wakes) {
    after(delay, () => callScript(id, '_wake', [key], step + delay, due(delay)))
  }
  if (!engine.getBpm()) return
  for (const [output, lane] of [d.events, ...d.slots].entries())
    for (const note of lane) {
      // Submit notes close to their due times so resetting a session can
      // still cancel pending work. Web Audio schedules the final short offset.
      const delay = Math.max(0, note.step - 0.25)
      after(delay, () => {
        const event = { ...note, step: Math.max(0, (due(note.step) - performance.now()) / ms) }
        scriptDelivery.set(event, { output, held: false })
        engine.trigger(id, event)
      })
    }
  for (const [output, pitch, velocity, pan] of d.messages) {
    const key = output + ':' + pitch
    r.releases.get(key)?.()
    r.releases.delete(key)
    if (!velocity) continue
    const note = { step: 0, pitch, pan, length: 1, velocity: velocity / 127 }
    scriptDelivery.set(note, { output, held: true })
    const off = engine.trigger(id, note)
    if (off) r.releases.set(key, off)
  }
  for (const c of d.cues) after(c.step, () => engine.setParam(c.target, c.key, c.value))
}

export function installPython(
  id: string,
  py: Worker,
  code: string,
  patch: Patch,
  engine: Engine,
  bpm: number,
) {
  const r: Runtime = {
    py,
    code,
    patch,
    baseline: patch,
    engine,
    bpm,
    busy: false,
    timer: 0,
    timers: new Set(),
    releases: new Map(),
    pending: [],
    updates: {},
    writes: { grids: {}, sequences: {} },
    step: 0,
    at: 0,
  }
  runtimes.set(id, r)
  py.onmessage = ({ data }) => {
    if (runtimes.get(id) !== r || !r.busy) return
    clearTimeout(r.timer)
    try {
      if (data.error) throw Error(String(data.error))
      const d = checkedOutput(data, r.patch)
      if (d.stopped) resetPython(id)
      else emit(id, r, d)
      scopes.set(id, d.scope)
      if (d.log.length) scriptLogs.set(id, d.log.join('\n'))
      if (!d.stopped) {
        r.busy = false
        send(id, r)
      }
    } catch (err) {
      fail(id, r, String(err))
    }
  }
  py.onerror = (e) => fail(id, r, e.message)
}
export function notifyGrid(id: string, x: number, y: number, v: number) {
  for (const [key, r] of runtimes)
    callScript(key, 'on_grid_button', [x, y, Math.round(v * 127), id], r.engine.getStep())
}
export function notifyScriptMidi(type: number, control: number, value: number, channel: number) {
  for (const [id, r] of runtimes)
    if (r.patch.nodes.find((n) => n.id === id)?.params.midi)
      callScript(id, 'on_midi', [type, control, value, channel], r.engine.getStep())
}

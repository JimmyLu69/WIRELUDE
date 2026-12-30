import type { Note } from './types'
import type { ModuleSpec, PatchNode } from './patchTypes'
import { type Context, type Processor, LIMIT, clamp } from './events-kit'
import { sectionEvents } from './sections.ts'
import { theoryModules } from './events-theory'
import { sequenceModules } from './events-sequences'
import { pulseModules } from './events-pulses'
import { noteModules } from './events-notes'
import { expressionModules } from './events-expression'
import { monitorModules } from './events-monitors'
import { extraEvents } from './extra-events.ts'
export { eventMonitor } from './events-monitors'

const modules: Record<string, Processor> = {
  ...extraEvents,
  ...sectionEvents,
  ...sequenceModules,
  ...theoryModules,
  ...pulseModules,
  ...noteModules,
  ...expressionModules,
  ...monitorModules,
}
export const eventSpecs: Record<string, ModuleSpec> = Object.fromEntries(
  Object.entries(modules).map(([kind, processor]) => [kind, processor.spec]),
)
export const eventTextExamples: Record<string, string> = Object.fromEntries(
  Object.entries(modules)
    .filter(([, v]) => v.example !== undefined)
    .map(([k, v]) => [k, v.example!]),
)

// Sort simultaneous voices stably. Fractional times are preserved for tuplets and clock offsets.
function normalize(source: Note[], steps: number): Note[] {
  const notes: Note[] = []
  for (const n of source) {
    if (!(
      n.step >= 0 &&
      n.step < steps &&
      n.pitch >= 0 &&
      n.pitch <= 127 &&
      n.length > 0 &&
      n.velocity > 0 &&
      Number.isFinite(n.length) &&
      Number.isFinite(n.velocity)
    ))
      continue
    notes.push({ ...n, length: Math.min(n.length, steps - n.step), velocity: Math.min(n.velocity, 1) })
  }
  return notes.sort((a, b) => a.step - b.step).slice(0, LIMIT)
}

export function processEvents(node: PatchNode, input: Note[], context: Context): Note[] {
  if (!Object.hasOwn(modules, node.kind)) throw new Error('Unknown event module ' + node.kind)
  const { spec, run, example } = modules[node.kind]
  const p: Record<string, number> = {}
  for (const [key, param] of Object.entries(spec.params)) {
    const raw = node.params[key]
    const v = Number.isFinite(raw) ? clamp(raw, param.min, param.max) : param.initial
    p[key] = param.options || param.step === 1 ? Math.round(v) : v
  }
  // Same seeds intentionally yield the same draws across nodes for complementary hocket lanes.
  let state = ((p.seed ?? 17) ^ Math.imul(p.evolve ? context.cycle : 0, 0x85ebca6b)) >>> 0
  function rand() {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  const { steps, side } = context
  if (!Number.isFinite(steps) || steps <= 0) return []
  return normalize(
    run({
      ...context,
      node,
      p,
      rand,
      input: normalize(input, steps),
      side: normalize(side, steps),
      text: (node.text ?? example ?? '').slice(0, 8192),
    }),
    steps,
  )
}

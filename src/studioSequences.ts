import type { Stage, Ring, PatchNode } from './patchTypes.ts'
import type { Note } from './types.ts'
import { clock, positions, note, LIMIT, mod, type Run } from './events-kit.ts'

export function ringNotes(rings: Ring[], steps: number, period: number, gate: number) {
  const out: Note[] = []
  for (let t = 0; t < steps && out.length < LIMIT; t += period) {
    for (const r of rings)
      r.values.forEach((v, i) => {
        if (v > 0)
          out.push(
            note(
              t + mod(i / r.values.length - r.phase, 1) * period,
              r.pitch,
              (period * gate) / r.values.length,
              v,
            ),
          )
      })
  }
  return out.sort((a, b) => a.step - b.step).slice(0, LIMIT)
}
export function stages(ctx: Run, program: Stage[]) {
  const { p, steps } = ctx
  const slots = program.flatMap((s, index) => Array.from({ length: s.count }, (_, j) => ({ s, index, j })))
  if (!slots.length) return []
  const ticks = clock(ctx, p.interval)
  const first = slots.findIndex((o) => o.index >= p.shift)
  const pos = positions(ticks, slots.length, Math.max(0, first), p.interval)
  const out: Note[] = []
  let prior: Note | undefined
  for (const [i, t] of ticks.entries()) {
    const { s, j, index } = slots[pos[i]]
    const span = (ticks[i + 1]?.step ?? Math.min(t.step + p.interval, steps)) - t.step
    if (s.gate === 'rest') {
      prior = undefined
      continue
    }
    if (s.gate === 'hold' && j > 0 && prior && slots[pos[i - 1]]?.index === index) {
      prior.length = t.step + span * p.gate - prior.step
      continue
    }
    if (j > 0 && s.gate === 'once') continue
    prior = note(t.step, s.pitch, span * p.gate, t.velocity * p.velocity)
    out.push(prior)
  }
  return out
}
export function performPattern(node: PatchNode, input: Note[], steps: number) {
  const p = node.params
  const sound = (n: Note) => !node.muted?.includes(Math.round(n.pitch))
  const span = p.cycle ? Math.min(p.cycle, steps) : steps
  const take: Note[] = []
  for (const n of input.filter(sound)) {
    const at = Math.round(n.step / p.grid) * p.grid
    const count = p.roll ? Math.max(1, Math.ceil(n.length / p.grid)) : 1
    for (let i = 0; i < count && take.length < LIMIT; i++)
      take.push({ ...n, step: mod(at + i * p.grid, span), length: p.roll ? p.grid * 0.8 : n.length })
  }
  const key = (n: Note) =>
    p.mode === 2 ? String(n.pitch) : p.mode === 1 ? String(n.step) : n.pitch + '@' + n.step
  const touched = new Set(take.map(key))
  const row = [
    ...(node.pattern ?? []).filter((n) => sound(n) && !touched.has(key(n)) && n.step < span),
    ...take,
  ]
  const out: Note[] = []
  for (let base = 0; base < steps && row.length && out.length < LIMIT; base += span) {
    for (const n of row)
      if (n.step + base < steps && out.length < LIMIT) out.push({ ...n, step: n.step + base })
  }
  return out
}
export function combineTake(node: PatchNode, notes: Note[], span: number, erase = false) {
  const step = node.kind === 'playSequencer'
  const length = step ? node.params.cycle || span : node.params.period
  const prev = node.pattern ?? []
  const incoming = notes.map((n) => ({ ...n, step: mod(n.step, length) }))
  if (erase)
    return prev.filter(
      (n) =>
        !incoming.some(
          (hit) => n.pitch === hit.pitch && hit.step < n.step + n.length && hit.step + hit.length > n.step,
        ),
    )
  if (step) return performPattern({ ...node, muted: [] }, incoming, Math.min(length, span))
  return [...prev, ...incoming].slice(-4096).sort((a, b) => a.step - b.step)
}

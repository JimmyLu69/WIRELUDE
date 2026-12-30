import { patchSchema, specs } from './patch.ts'
import type { Patch } from './patchTypes.ts'

// Only parameters shared by the two snapshots and the receiving patch can move.
// The receiving patch owns its routing, automation, positions and sample references.
export function morph(current: Patch, a: Patch, b: Patch, mix: number) {
  if (!Number.isFinite(mix) || mix < 0 || mix > 1) throw Error('Blend must be between zero and one.')
  const index = (patch: Patch) => new Map(patch.nodes.map((n) => [n.id, n]))
  const left = index(a),
    right = index(b)
  let count = 0,
    changes = 0
  const nodes = current.nodes.map((n) => {
    const x = left.get(n.id),
      y = right.get(n.id)
    if (x?.kind !== n.kind || y?.kind !== n.kind) return n
    const params = { ...n.params }
    for (const [key, spec] of Object.entries(specs[n.kind].params)) {
      if (!Object.hasOwn(params, key) || !Object.hasOwn(x.params, key) || !Object.hasOwn(y.params, key))
        continue
      if (n.automation?.[key]?.length || current.cables.some((c) => c.to === n.id && c.port === '@' + key))
        continue
      if (n.kind === 'controllingSong' && key === 'scene') continue
      const from = x.params[key],
        to = y.params[key]
      if (from === to) continue
      const raw = mix === 0 ? from : mix === 1 ? to : from + (to - from) * mix
      const result = spec.options
        ? mix < 0.5
          ? from
          : to
        : spec.step === 1
          ? Math.round(raw)
          : Number(raw.toPrecision(12))
      if (params[key] !== result) changes++
      count++
      params[key] = result
    }
    return { ...n, params }
  })
  return { count, changes, patch: patchSchema.parse({ ...current, nodes }) }
}

import { effectSpecs } from './effects-specs.ts'
import { isLoop } from './effects-loop-control.ts'
import { inputs, makeNode, patchSchema, specs } from './patch.ts'
import type { Cable, Patch, PatchNode } from './patchTypes.ts'

// A chain is a view of regular audio cables, never a second graph. Recorders
// and feedback junctions have independent storage or return paths.
export const insertKinds = Object.keys(effectSpecs)
  .filter((kind) => kind !== 'feedback' && !isLoop(kind) && inputs(kind).includes('audio'))
  .sort((a, b) => specs[a].name.localeCompare(specs[b].name))

export type EffectChain = {
  source: PatchNode
  effects: PatchNode[]
  target: PatchNode
  edges: Cable[]
}

export function chainsFor(patch: Patch, id: string): EffectChain[] {
  const nodes = new Map(patch.nodes.map((n) => [n.id, n]))
  const links = patch.cables.filter((c) => c.port === 'audio' && c.tap !== 'Return')
  const next = new Map<Cable, Cable>()
  const interior = new Set<Cable>()
  const auxiliary = (c: Cable) => {
    const kind = nodes.get(c.to)!.kind
    return kind === 'send' || (specs[kind].group === 'Monitors' && !links.some((l) => l.from === c.to))
  }
  for (const n of patch.nodes) {
    if (!insertKinds.includes(n.kind)) continue
    const incoming = links.filter((c) => c.to === n.id)
    if (incoming.length !== 1) continue
    const outgoing = links.filter((c) => c.from === n.id)
    const primary = outgoing.length === 1 ? outgoing : outgoing.filter((c) => !auxiliary(c))
    if (primary.length !== 1) continue
    next.set(incoming[0], primary[0])
    interior.add(primary[0])
  }
  const paths: EffectChain[] = []
  for (const start of links) {
    if (interior.has(start)) continue
    const edges = [start]
    const effects: PatchNode[] = []
    let end = start
    while (next.has(end)) {
      effects.push(nodes.get(end.to)!)
      end = next.get(end)!
      edges.push(end)
    }
    if (id !== start.from && id !== end.to && !effects.some((n) => n.id === id)) continue
    paths.push({ source: nodes.get(start.from)!, target: nodes.get(end.to)!, effects, edges })
  }
  // Prefer the chain containing a selected insert, then the main output of
  // a bus or the selected route. Parallel branches remain selectable.
  function priority(p: EffectChain) {
    if (p.effects.some((n) => n.id === id)) return 0
    if (p.source.id !== id) return 4
    if (p.source.kind === 'audioRouter' && +(p.edges[0].tap ?? 1) !== p.source.params.route) return 3
    return auxiliary(p.edges.at(-1)!) ? 2 : 1
  }
  return paths.sort((a, b) => priority(a) - priority(b))
}

export function linkedInsert(patch: Patch, chain: EffectChain, id: string) {
  const extra = patch.cables.some((c) => (c.from === id || c.to === id) && !chain.edges.includes(c))
  return (
    extra ||
    patch.nodes.some(
      (n) =>
        n.watch?.target === id ||
        n.targets?.some((t) => t.split('/')[0] === id) ||
        n.cues?.some((c) => c.target === id) ||
        n.scenes?.some((s) => s.values.some((v) => v.target === id)),
    )
  )
}

function freePosition(patch: Patch, a: PatchNode, b: PatchNode, kind: string) {
  const x = Math.round((a.x + b.x) / 2),
    y = Math.round((a.y + b.y) / 2)
  const height = (k: string) => 150 + inputs(k).length * 22
  for (let i = 0; i <= patch.nodes.length * 2 + 2; i++) {
    const col = x + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 224
    if (Math.abs(col) > 100000) continue
    if (
      patch.nodes.every(
        (n) => Math.abs(n.x - col) >= 208 || n.y + height(n.kind) <= y || y + height(kind) <= n.y,
      )
    )
      return { x: col, y }
  }
  throw Error('No room near this connection')
}

export type ChainEdit =
  | { action: 'add'; kind: string }
  | { action: 'move'; index: number; direction: 1 | -1 }
  | { action: 'remove' | 'bypass'; index: number }

export function editChain(patch: Patch, path: EffectChain, change: ChainEdit): Patch {
  const { edges, source, effects, target } = path
  if (edges.some((c) => !patch.cables.includes(c))) throw Error('Select the current path again')
  let nodes = patch.nodes
  let cables = patch.cables.slice()
  if (change.action === 'add') {
    const kind = change.kind
    if (!insertKinds.includes(kind)) throw Error('Choose an insert effect')
    let index = 1
    while (nodes.some((n) => n.id === kind + index)) index++
    const { x, y } = freePosition(patch, effects.at(-1) ?? source, target, kind)
    const added = makeNode(kind, kind + index, x, y)
    nodes = [...nodes, added]
    const exit = edges.at(-1)!
    cables[cables.indexOf(exit)] = { ...exit, to: added.id }
    cables.push({ from: added.id, to: target.id, port: 'audio' })
  } else {
    const { index } = change
    const current = effects[index]
    if (!current) throw Error('No effect at this position')
    const { id } = current
    if (change.action === 'move') {
      const other = index + change.direction
      if (!effects[other]) throw Error('Already at the edge of this chain')
      const order = effects.slice()
      order[index] = effects[other]
      order[other] = current
      const sequence = [source, ...order, target]
      for (const [i, c] of edges.entries()) {
        cables[patch.cables.indexOf(c)] = { ...c, from: sequence[i].id, to: sequence[i + 1].id }
      }
    } else if (change.action === 'bypass') {
      nodes = nodes.map((n) => (n === current ? { ...n, bypass: !n.bypass } : n))
    } else {
      const before = edges[index],
        after = edges[index + 1]
      const bridge: Cable = { ...before, to: after.to }
      if (after.amount !== undefined) bridge.amount = (before.amount ?? 1) * after.amount
      // Keep the old input feeding any parallel sends, scopes or sidechains.
      // Preserve a referenced insert as a separate node instead of deleting
      // other cables, scheduled controls or modulation along with the insert.
      if (!linkedInsert(patch, path, id)) nodes = nodes.filter((n) => n.id !== id)
      const keepFeed = cables.some((c) => c.from === id && c !== after)
      cables[cables.indexOf(keepFeed ? after : before)] = bridge
      if (!keepFeed) cables = cables.filter((c) => c !== after)
    }
  }
  const result = patchSchema.safeParse({ ...patch, nodes, cables })
  if (!result.success) throw Error(result.error.issues[0].message)
  return result.data
}

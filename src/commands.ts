import type { Command, PatchNode, Patch, Scene } from './patchTypes.ts'
import type { Note } from './types.ts'

export function recall(p: Patch, commands: Command[]) {
  const n = new Map(p.nodes.map((n) => [n.id, n]))
  for (const c of commands) {
    const old = n.get(c.target)
    if (!old) continue
    if (c.key === '$enabled') n.set(c.target, { ...old, bypass: !c.value })
    else if (Object.hasOwn(old.params, c.key))
      n.set(c.target, { ...old, params: { ...old.params, [c.key]: c.value } })
  }
  return { ...p, nodes: p.nodes.map((node) => n.get(node.id)!) }
}
export function switches(node: PatchNode, setting: number, step = 0): Command[] {
  return (node.targets ?? []).map((target, i) => {
    const [id, key = '$enabled'] = target.split('/')
    return {
      target: id,
      key,
      step,
      value: node.kind === 'selector' ? Number(i === setting) : Number(Boolean(setting)),
    }
  })
}
export function captureScene(p: Patch, node: PatchNode, name: string): Scene {
  const values: Command[] = []
  for (const n of p.nodes) {
    if (n.id === node.id || (node.targets?.length && !node.targets.includes(n.id))) continue
    values.push({ target: n.id, key: '$enabled', step: 0, value: Number(!n.bypass) })
    for (const [key, value] of Object.entries(n.params)) values.push({ target: n.id, key, value, step: 0 })
  }
  if (values.length > 4096) throw Error('Narrow the scene to fewer targets.')
  return { name, values }
}
export function unionGates(input: Note[]) {
  const result: { step: number; end: number }[] = []
  for (const n of input.toSorted((a, b) => a.step - b.step)) {
    const last = result.at(-1)
    if (last && n.step <= last.end) last.end = Math.max(last.end, n.step + n.length)
    else result.push({ step: n.step, end: n.step + n.length })
  }
  return result
}
export function sceneEvents(n: PatchNode, count: number) {
  const seq = (n.text ?? 'A')
    .toUpperCase()
    .split(/[\s,]+/)
    .filter(Boolean)
  const steps: { step: number; scene: Scene }[] = []
  for (let i = 0, pos = 0; pos < count && i < 2048; i++) {
    const key = seq[n.params.repeat ? i % seq.length : i]
    if (!key || key === 'STOP') break
    const scene = n.scenes?.[key.charCodeAt(0) - 65]
    if (scene) steps.push({ step: pos, scene })
    pos += scene?.duration || n.params.length
  }
  return steps
}
export function commandTimeline(patch: Patch, steps: number, streams?: Map<string, Note[]>) {
  const cmds: Command[] = []
  for (const n of patch.nodes) {
    if (n.bypass) continue
    if (n.cues) cmds.push(...n.cues)
    if (n.kind === 'songBuilder' && n.params.arrange && n.scenes?.length) {
      for (const { scene, step } of sceneEvents(n, steps)) {
        for (const c of scene.values) cmds.push({ ...c, step })
        if (cmds.length > 65536) throw Error('Too many scene events. Increase the section length.')
      }
    }
    if (!n.targets?.length) continue
    const notes = streams?.get(n.id) ?? []
    if (n.kind === 'selector') {
      cmds.push(...switches(n, n.params.active))
      for (const e of notes) cmds.push(...switches(n, Math.round(e.pitch) % n.targets.length, e.step))
    }
    if (n.kind === 'groupControl') cmds.push(...switches(n, n.params.enabled))
    if (n.kind === 'noteToggle') {
      cmds.push(...switches(n, 0))
      for (const { step, end } of unionGates(notes))
        cmds.push(...switches(n, 1, step), ...switches(n, 0, end))
    }
    if (cmds.length > 65536) throw Error('Too many scheduled control changes')
  }
  const lanes = new Map<string, Command[]>()
  for (const c of cmds.sort((a, b) => a.step - b.step)) {
    if (!lanes.has(c.target)) lanes.set(c.target, [])
    lanes.get(c.target)!.push(c)
  }
  return lanes
}
export function watchedEdges(n: PatchNode, patch: Patch, range?: { min: number; max: number }) {
  const w = n.watch
  const other = w && patch.nodes.find((m) => m.id === w.target)
  if (!other || !w) return []
  const bounds = n.params
  const normalize = (v: number) =>
    range && range.max > range.min ? (v - range.min) / (range.max - range.min) : v
  let previous = normalize(other.params[w.key])
  const edges: Note[] = []
  for (const point of (other.automation?.[w.key] ?? []).toSorted((a, b) => a.step - b.step)) {
    const value = normalize(point.value)
    const rising = value >= bounds.high && previous < bounds.high
    if (rising || (value <= bounds.low && previous > bounds.low))
      edges.push({ step: point.step, length: bounds.width, pitch: rising ? 61 : 60, velocity: 1 })
    previous = value
  }
  return edges
}
export function startLiveTake(id: string, fn: (n: Note) => void) {
  liveTakes.set(id, fn)
  return () => {
    if (liveTakes.get(id) === fn) liveTakes.delete(id)
  }
}
const liveTakes = new Map<string, (n: Note) => void>()
export function recordStrokes(
  streams: Map<string, Note[]>,
  step: number,
  clock: () => number,
  dt: number,
  hold: boolean,
) {
  const start = clock(),
    release: (() => void)[] = []
  for (const [id, listener] of liveTakes) {
    for (const e of streams.get(id) ?? []) {
      const capture = () => {
        const n: Note = {
          step: step + e.step,
          length: hold ? Math.max(0.0625, (clock() - start) / dt) : e.length,
          pitch: e.pitch,
          velocity: e.velocity,
        }
        for (const k of ['pan', 'pressure', 'wheel', 'bend', 'voice'] as const) if (e[k] != null) n[k] = e[k]
        listener(n)
      }
      if (hold) release.push(capture)
      else capture()
    }
  }
  return () => release.forEach((fn) => fn())
}

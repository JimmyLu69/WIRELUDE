import type { Command, PatchNode, Patch, Unit } from './patchTypes.ts'
import type { SongClock } from './songClock.ts'

// A saved scene is inert until its arrangement is armed. A scalar cue
// alone must never un-bypass a disabled instrument or request its samples.
export function scheduledGates(patch: Patch) {
  const ids = new Set<string>()
  for (const n of patch.nodes) {
    if (n.bypass) continue
    if (['noteToggle', 'groupControl', 'selector'].includes(n.kind))
      for (const target of n.targets ?? []) if (!target.includes('/')) ids.add(target)
    for (const cue of n.cues ?? []) if (cue.key === '$enabled') ids.add(cue.target)
    if (n.kind === 'songBuilder' && n.params.arrange)
      for (const scene of n.scenes ?? [])
        for (const c of scene.values) if (c.key === '$enabled' && c.value) ids.add(c.target)
  }
  for (const n of patch.nodes) if (['plugin', 'input', 'midiOutput'].includes(n.kind)) ids.delete(n.id)
  return ids
}

// Discrete settings like oscillator waveform or filter topology have no
// AudioParam. Build one branch per distinct state and automate the branch
// gates on the audio clock. Continuous parameters are shared by all branches.
export function sceneUnit(
  ctx: BaseAudioContext,
  n: PatchNode,
  base: Unit,
  commands: Command[],
  dt: number,
  create: (node: PatchNode) => Unit,
  mirrors: Map<string, Unit[]>,
  clock?: SongClock,
) {
  if (!base.output || base.taps || !commands.length) return base
  const discrete = commands.filter(
    (c) => c.key !== '$enabled' && !base.params?.[c.key] && Object.hasOwn(n.params, c.key),
  )
  if (!discrete.some((c) => n.params[c.key] !== c.value)) return base
  const params = { ...n.params }
  const states = [n.params]
  const index = new Map([[JSON.stringify(params), 0]])
  const changes: { step: number; state: number }[] = []
  for (const [i, c] of discrete.entries()) {
    params[c.key] = c.value
    if (discrete[i + 1]?.step === c.step) continue
    const key = JSON.stringify(params)
    if (!index.has(key)) {
      if (index.size >= 33) throw Error('Use fewer discrete scene variants on ' + n.id)
      index.set(key, states.length)
      states.push({ ...params })
    }
    changes.push({ step: c.step, state: index.get(key)! })
  }
  if (states.length === 1) return base
  const branches = [base]
  try {
    for (const params of states.slice(1)) branches.push(create({ ...n, params }))
  } catch (e) {
    for (const u of branches) u.dispose?.()
    throw e
  }
  mirrors.set(n.id, branches.slice(1))
  const input = base.input && ctx.createGain(),
    side = base.side && ctx.createGain(),
    output = ctx.createGain()
  const gates = branches.map((u, i) => {
    if (u.input) input?.connect(u.input)
    if (u.side) side?.connect(u.side)
    const g = ctx.createGain()
    g.gain.value = +(i === 0)
    u.output?.connect(g)
    g.connect(output)
    return g
  })
  return {
    ...base,
    input,
    side,
    output,
    trigger:
      base.trigger &&
      ((...args) => {
        for (const u of branches) u.trigger?.(...args)
      }),
    perform:
      base.perform &&
      ((note) => {
        const ends = branches.map((u) => u.perform?.(note))
        return () => ends.forEach((end) => end?.())
      }),
    expression: (...args) => {
      for (const u of branches) u.expression?.(...args)
    },
    scheduleCycle(start, offset) {
      for (const u of branches) u.scheduleCycle?.(start, offset)
      let state = changes.findLast((c) => c.step <= offset)?.state ?? 0
      gates.forEach((g, i) => g.gain.setValueAtTime(+(state === i), start))
      for (const c of changes)
        if (c.step > offset && c.state !== state) {
          const time = start + (clock ? clock.at(c.step) - clock.at(offset) : (c.step - offset) * dt)
          gates[state].gain.setValueAtTime(0, time)
          gates[c.state].gain.setValueAtTime(1, time)
          state = c.state
        }
    },
    dispose() {
      input?.disconnect()
      side?.disconnect()
      for (const g of gates) g.disconnect()
      for (const u of branches) {
        u.dispose?.()
        u.output?.disconnect()
      }
    },
  } satisfies Unit
}

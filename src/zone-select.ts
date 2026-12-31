import type { Region } from './voices-regions.ts'

// Replay just the selector for notes preceding a streaming window. The live and
// offline paths then share the same sequence and transition state.
export function performanceSelector(zones: Region[], curve = 1) {
  const select = zoneSelector(zones)
  let prior: { key: number; time: number; end: number } | undefined
  return (time: number, length: number, pitch: number, velocity: number) => {
    const key = Math.round(pitch)
    const strength = velocity ** curve
    const v = Math.max(1, Math.min(127, Math.round(127 * strength)))
    const previous = prior && time > prior.time + 0.001 && time <= prior.end + 0.00001 ? prior.key : undefined
    const selected = select(key, v, previous)
    const current = { key, time, end: time + length }
    if (selected.sustain.length || selected.released.length) prior = current
    return { ...selected, current, strength, v, previous }
  }
}
// A sequence belongs to a pitch, velocity layer and articulation. Attacks,
// interval transitions and releases advance independently, even in stacked mic sets.
export function zoneSelector(zones: Region[], width = 4) {
  const turns = new Map<string, number>()
  return (key: number, v: number, previous?: number) => {
    const eligible = zones.filter(
      (z) => z.lo <= key && z.hi >= key && (z.previous === undefined || z.previous === previous),
    )
    const match = (z: Region) => z.velLo <= v && z.velHi >= v
    const transitions = previous === undefined ? [] : eligible.filter((z) => z.legato && match(z))
    const specific = transitions.some((z) => z.previous === previous)
    const pool = eligible.filter(
      (z) => !z.off && (transitions.length ? z.legato && (!specific || z.previous === previous) : !z.legato),
    )
    const take = (rows: Region[]) => {
      const tick = new Map<string, number>()
      return rows.filter((z) => {
        if (z.cycle === 1) return true
        const id = [key, z.velLo, z.velHi, z.cycle, z.off, z.legato, z.previous].join('/')
        if (!tick.has(id)) {
          const t = turns.get(id) ?? 0
          turns.set(id, (t + 1) % z.cycle)
          tick.set(id, t + 1)
        }
        return z.order === tick.get(id)
      })
    }
    const levels = new Map<Region, number>()
    const starts = new Set(pool.map((z) => z.velLo))
    const stops = new Set(pool.map((z) => z.velHi))
    for (const z of pool) {
      let gain = match(z) ? 1 : 0
      // Crossfade only contiguous layers. Never bridge intentional velocity gaps.
      for (const boundary of [z.velLo, z.velHi + 1]) {
        if (!starts.has(boundary) || !stops.has(boundary - 1) || Math.abs(v + 0.5 - boundary) >= width)
          continue
        const thin = pool.filter((q) => q.velHi === boundary - 1 || q.velLo === boundary)
        const w = Math.min(width, ...thin.map((q) => (q.velHi - q.velLo + 1) / 2))
        if (Math.abs(v + 0.5 - boundary) >= w) continue
        const f = 0.5 + (v + 0.5 - boundary) / (2 * w)
        gain = z.velLo === boundary ? Math.sin((f * Math.PI) / 2) : Math.cos((f * Math.PI) / 2)
      }
      if (gain > 0) levels.set(z, gain)
    }
    const sustain = take([...levels.keys()]).slice(0, 16)
    // Equal-power crossfades need a correction for a duplicated, phase-coherent take.
    for (const a of sustain) {
      const gain = levels.get(a)!
      if (gain >= 1) continue
      const b = sustain.find(
        (b) =>
          b !== a &&
          b.sample === a.sample &&
          b.root === a.root &&
          b.offset === a.offset &&
          b.cents === a.cents &&
          b.velLo === a.velHi + 1,
      )
      if (b) {
        const total = gain + levels.get(b)!
        levels.set(a, gain / total)
        levels.set(b, levels.get(b)! / total)
      }
    }
    const released = take(eligible.filter((z) => z.off && match(z))).slice(0, 8)
    return {
      sustain,
      released,
      levels: new Map(sustain.map((z) => [z, levels.get(z)!])),
      recorded: sustain.some((z) => z.legato),
    }
  }
}

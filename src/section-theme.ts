import type { Lane } from './production.ts'

type Event = {
  id: string
  bar: number
  at: number
  pitch: number
  length: number
  role: string
  continuation: boolean
}
// A response can switch instruments, register and tempo. Do not infer a new
// lead from pitch alone. Require a moving four-note theme and a resting lead.
export function themeHandoffs(events: Event[], lanes: Lane[], markers: { start: number }[]) {
  const byId = new Map(lanes.map((l) => [l.id, l]))
  const atBar = Array.from({ length: markers.length }, () => new Map<string, Event[]>())
  const held = new Map<string, number>()
  const resumed = markers.map(() => [] as Event[])
  for (const e of events)
    if (e.continuation && e.role === 'melody') resumed[e.bar].push(e)
    else if (!e.continuation && ['melody', 'accompaniment'].includes(e.role)) {
      const lines = atBar[e.bar]
      if (!lines.has(e.id)) lines.set(e.id, [])
      lines.get(e.id)!.push(e)
    }
  const cells = new Map<string, { id: string; bar: number; root: number; duration: number }>()
  const last = new Map<string, Event[]>()
  const transfers: {
    bar: number
    from: string
    to: string
    sourceBar: number
    transpose: number
    stretch: number
  }[] = []
  const owners: string[][] = []
  for (const [bar, lines] of atBar.entries()) {
    const leads = Array.from(lines)
      .filter(([, ns]) => ns[0].role === 'melody')
      .map(([id]) => id)
    for (const [id, end] of held) {
      if (end <= markers[bar].start + 1e-6) held.delete(id)
      else if (!leads.includes(id)) leads.push(id)
    }
    for (const e of resumed[bar]) {
      if (!leads.includes(e.id)) leads.push(e.id)
      held.set(e.id, Math.max(held.get(e.id) ?? 0, e.at + e.length))
    }
    const matches: {
      bar: number
      from: string
      to: string
      sourceBar: number
      transpose: number
      stretch: number
    }[] = []
    for (const [id, ns] of lines) {
      ns.sort((a, b) => a.at - b.at)
      const prior = last.get(id) ?? []
      const seq = prior.length && prior.at(-1)!.bar === bar - 1 ? [...prior, ...ns] : ns
      last.set(id, seq.slice(-3))
      for (let i = 3; i < seq.length; i++) {
        const q = seq.slice(i - 3, i + 1),
          first = q[0],
          duration = q[3].at - first.at
        if (
          duration <= 0 ||
          duration > 32 ||
          new Set(q.map((n) => n.pitch)).size < 3 ||
          q.slice(1).some((n, j) => n.at <= q[j].at)
        )
          continue
        const identity = q
          .slice(1)
          .map((n) => n.pitch - first.pitch + '@' + Math.round((24 * (n.at - first.at)) / duration))
          .join('/')
        const cell = cells.get(identity)
        if (leads.includes(id)) {
          if (!cell) cells.set(identity, { id, bar: first.bar, root: first.pitch, duration })
        } else if (
          !leads.length &&
          cell &&
          cell.id !== id &&
          cell.bar < first.bar &&
          byId.get(id)?.musicalRole !== 'accompaniment' &&
          !matches.some((x) => x.to === id)
        ) {
          matches.push({
            bar: bar + 1,
            from: cell.id,
            to: id,
            sourceBar: cell.bar + 1,
            transpose: first.pitch - cell.root,
            stretch: Math.round((100 * duration) / cell.duration) / 100,
          })
        }
      }
    }
    if (matches.length === 1) {
      const match = matches[0]
      transfers.push(match)
      leads.push(match.to)
      for (const event of lines.get(match.to)!) event.role = 'melody'
    }
    for (const id of leads)
      for (const e of lines.get(id) ?? [])
        if (e.role === 'melody') held.set(id, Math.max(held.get(id) ?? 0, e.at + e.length))
    owners.push(leads)
  }
  return { owners, transfers }
}

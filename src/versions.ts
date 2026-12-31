import { applyEdits } from './core.ts'
import { sourceNotes } from './production.ts'
import { changes } from './cherry.ts'
import type { Edit, Project } from './types.ts'

export type Version = {
  id: string
  parent?: string
  author: string
  label: string
  time: number
  revision: number
  project: Project
  auto?: boolean
}
export type VersionInfo = Omit<Version, 'project'>
export function addVersion(
  tree: Version[],
  project: Project,
  input: { parent?: string; label: string; author: string; revision: number; auto?: boolean },
) {
  if (input.parent && !tree.some((v) => v.id === input.parent)) throw Error('Unknown parent')
  const entry = { ...input, id: crypto.randomUUID(), time: Date.now(), project }
  const list = [...tree.map((v) => ({ ...v })), entry]
  if (list.filter((v) => v.auto).length > 48) {
    const victim = list.find((v) => v.auto && !list.some((x) => !x.auto && x.parent === v.id))
    if (victim) {
      for (const row of list) if (row.parent === victim.id) row.parent = victim.parent
      list.splice(list.indexOf(victim), 1)
    }
  }
  return list
}
// Equal pitch and onset form an event identity. Keep repeated unisons together.
function mergeNotes<T extends { step: number; pitch: number }>(
  base: T[],
  left: T[],
  right: T[],
  path: string,
  conflicts: string[],
  picks: Resolutions,
) {
  const keyed = (notes: T[]) => {
    const map = new Map<string, T[]>()
    for (const n of notes) {
      const k = n.step + '/' + n.pitch
      const group = map.get(k) ?? []
      group.push(n)
      map.set(k, group)
    }
    return map
  }
  const [a, b, c] = [base, left, right].map(keyed)
  const same = (x?: T[], y?: T[]) => JSON.stringify(x) === JSON.stringify(y)
  for (const id of new Set([...a.keys(), ...c.keys()])) {
    const n = c.get(id)
    if (same(n, a.get(id)) || same(n, b.get(id))) continue
    if (!same(a.get(id), b.get(id)) && picks[path + ':' + id] !== 'remote') {
      if (picks[path + ':' + id] !== 'local') conflicts.push(path + ':' + id)
    } else if (n) b.set(id, n)
    else b.delete(id)
  }
  return [...b.values()].flat().sort((x, y) => x.step - y.step || x.pitch - y.pitch)
}
type Resolutions = Record<string, 'local' | 'remote'>
function mergeSong(
  base: Project,
  remote: Project,
  local: Project,
  conflicts: string[],
  picks: Resolutions,
): Edit | undefined {
  const b = base.production,
    r = remote.production,
    l = local.production
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  if (equal(r, l)) return
  if (!l || !r || !b || !!l.timeline !== !!b.timeline || !!r.timeline !== !!b.timeline) {
    if (picks['project:production'] === 'local') return
    if (picks['project:production'] === 'remote') return { op: 'production', value: r ?? null }
    conflicts.push('project:production')
    return
  }
  const choose = <T>(id: string, source: T, current: T, next: T): T => {
    if (equal(source, next) || equal(next, current)) return current
    if (equal(source, current)) return next
    if (picks[id] === 'remote') return next
    if (picks[id] !== 'local') conflicts.push(id)
    return current
  }
  const value = structuredClone(l)
  value.master = choose('master', b.master, l.master, r.master)
  if (b.timeline && r.timeline && l.timeline && value.timeline) {
    value.timeline.changes = choose('tempo', b.timeline.changes, l.timeline.changes, r.timeline.changes)
    value.timeline.bars = choose('bars', b.timeline.bars, l.timeline.bars, r.timeline.bars)
    const [before, ours, theirs] = [b.timeline, l.timeline, r.timeline].map(
      (t) => new Map(t.lanes.map((v) => [v.id, v])),
    )
    value.timeline.lanes = []
    for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
      const a = before.get(id),
        c = ours.get(id),
        d = theirs.get(id)
      if (c?.locked && !equal(a, d) && !equal(c, d)) {
        conflicts.push(id + ':locked')
        continue
      }
      if (!a || !c || !d) {
        const lane = choose(id, a, c, d)
        if (lane) value.timeline.lanes.push(lane)
        continue
      }
      const lane = { ...c }
      for (const key of new Set([...Object.keys(a), ...Object.keys(c), ...Object.keys(d)]) as Set<
        keyof typeof a
      >) {
        if (key === 'clips') {
          const [orig, left, right] = [a, c, d].map((v) => new Map(v.clips.map((clip) => [clip.id, clip])))
          lane.clips = []
          for (const part of new Set([...left.keys(), ...right.keys()])) {
            const o = orig.get(part),
              u = left.get(part),
              v = right.get(part)
            // Local source overrides for distinct instruments in a shared mix can merge independently.
            if (
              o &&
              u &&
              v &&
              (u.patternNotes || v.patternNotes) &&
              equal({ ...o, patternNotes: undefined }, { ...u, patternNotes: undefined }) &&
              equal({ ...o, patternNotes: undefined }, { ...v, patternNotes: undefined })
            ) {
              const merged = { ...u, patternNotes: { ...u.patternNotes } }
              for (const t of base.tracks) {
                const old = o.patternNotes?.[t.id],
                  localNotes = u.patternNotes?.[t.id],
                  remoteNotes = v.patternNotes?.[t.id]
                const path = id + ':clip:' + part + ':' + t.id
                const notes =
                  localNotes && remoteNotes && !equal(old, localNotes) && !equal(old, remoteNotes)
                    ? mergeNotes(old ?? t.notes, localNotes, remoteNotes, path, conflicts, picks)
                    : choose(path, old, localNotes, remoteNotes)
                if (notes) merged.patternNotes[t.id] = notes
                else delete merged.patternNotes[t.id]
              }
              if (!Object.keys(merged.patternNotes).length) {
                const clean = { ...u }
                delete clean.patternNotes
                lane.clips.push(clean)
              } else lane.clips.push(merged)
              continue
            }
            if (o && u && v && (u.localNotes || u.notes.length) && (v.localNotes || v.notes.length)) {
              const strip = (clip: typeof o) => ({ ...clip, localNotes: undefined, notes: undefined })
              if (equal(strip(o), strip(u)) && equal(strip(o), strip(v)) && !equal(o, u) && !equal(o, v)) {
                lane.clips.push({
                  ...u,
                  localNotes: true,
                  notes: mergeNotes(
                    sourceNotes(base, a, o),
                    u.notes,
                    v.notes,
                    id + ':clip:' + part,
                    conflicts,
                    picks,
                  ),
                })
                continue
              }
            }
            const chosen = choose(id + ':clip:' + part, o, u, v)
            if (chosen) lane.clips.push(chosen)
          }
          continue
        }
        if (
          key === 'automation' ||
          key === 'panAutomation' ||
          key === 'sendAutomation' ||
          key === 'pedalCurve'
        ) {
          const [basePoints, localPoints, remotePoints] = [a, c, d].map(
            (l) => new Map((l[key] ?? []).map((p) => [p.step, p])),
          )
          const steps = new Set([...basePoints.keys(), ...localPoints.keys(), ...remotePoints.keys()])
          const next = [...steps]
            .sort((x, y) => x - y)
            .flatMap(
              (step) =>
                choose(
                  id + ':' + key + '@' + step,
                  basePoints.get(step),
                  localPoints.get(step),
                  remotePoints.get(step),
                ) ?? [],
            )
          if (next.length || c[key] || d[key]) lane[key] = next
          continue
        }
        Object.assign(lane, { [key]: choose(id + ':' + key, a[key], c[key], d[key]) })
      }
      value.timeline.lanes.push(lane)
    }
  }
  if (!equal(value, l)) return { op: 'production', value }
}
export function mergeVersion(base: Project, target: Project, current: Project, picks: Resolutions = {}) {
  const local = changes(base, current, true),
    remote = changes(base, target, true)
  const equal = (a: Edit, b: Edit) => JSON.stringify(a) === JSON.stringify(b)
  const patch = (id: string) => id.startsWith('mod:') || id === 'project:patch' || id === 'project:harmony'
  const edits: Edit[] = [],
    conflicts: string[] = []
  for (const r of remote) {
    if (r.track !== 'project' && current.tracks.some((t) => t.id === r.track && t.locked)) {
      conflicts.push(r.id)
      continue
    }
    const own = local.find(
      (l) =>
        l.id === r.id ||
        ((l.id === 'project:patch' || r.id === 'project:patch') && patch(r.id) && patch(l.id)),
    )
    if (own && r.edit.op === 'production') {
      const edit = mergeSong(base, target, current, conflicts, picks)
      if (edit) edits.push(edit)
    } else if (own?.edit.op === 'replace' && r.edit.op === 'replace') {
      const e = r.edit
      const original = base.tracks
        .find((t) => t.id === e.track)!
        .notes.filter((n) => n.step >= e.from && n.step < e.to)
      const notes = mergeNotes(original, own.edit.notes, e.notes, r.id, conflicts, picks)
      if (JSON.stringify(notes) !== JSON.stringify(own.edit.notes)) edits.push({ ...e, notes })
    } else if (!own) edits.push(r.edit)
    else if (!equal(own.edit, r.edit)) {
      if (picks[r.id] === 'remote') edits.push(r.edit)
      else if (picks[r.id] !== 'local') conflicts.push(r.id)
    }
  }
  if (!conflicts.length && edits.length) {
    try {
      applyEdits(current, edits)
    } catch (error) {
      conflicts.push(error instanceof Error ? error.message : 'Incompatible changes')
    }
  }
  if (conflicts.length) edits.length = 0
  return { edits, conflicts }
}

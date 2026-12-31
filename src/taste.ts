import type { Project, Edit } from './types.ts'
import { initialSong, makeClip, makeLane, sourceNotes } from './production.ts'
import { applyEdits } from './core.ts'
import { changes, noteView } from './cherry.ts'
const prefKey = 'wirelude.choices.1'
type Taste = { enabled: boolean; votes: Record<string, number> }
export function taste(): Taste {
  try {
    const saved = JSON.parse(localStorage.getItem(prefKey) ?? 'null')
    if (saved?.enabled === true && saved.votes && typeof saved.votes === 'object') return saved
  } catch {}
  return { enabled: false, votes: {} }
}
export function storeTaste(x: Taste) {
  localStorage.setItem(prefKey, JSON.stringify(x))
}
export function features(a: Project, b: Project) {
  const active = new Set<string>()
  for (const t of b.tracks) {
    const base = a.tracks.find((v) => v.id === t.id)!
    if (base.wave !== t.wave) active.add(t.id + ' · ' + t.wave)
    if (t.volume !== base.volume) active.add(t.id + (base.volume > t.volume ? ' −dB' : ' +dB'))
  }
  const touched = new Map<string, { count: number; trim: number; velocity: number; length: number }>()
  for (const x of noteView(a, changes(a, b))) {
    if (x.mixMove)
      active.add(x.mixMove.part + ' · ' + x.mixMove.kind + ' ' + (x.mixMove.amount < 0 ? '−' : '+'))
    if (!x.movement) continue
    const lane = b.production?.timeline?.lanes.find((l) => l.id === x.lane)
    const name = x.track === 'project' ? (lane?.from ?? lane?.source ?? 'voice') : x.track
    const v = touched.get(name) ?? { count: 0, trim: 0, velocity: 0, length: 0 }
    for (const k of ['count', 'trim', 'velocity', 'length'] as const) v[k] += x.movement[k]
    touched.set(name, v)
  }
  for (const [key, v] of touched) {
    let named = false
    for (const [field, up, down] of [
      ['count', 'denser', 'sparser'],
      ['trim', '+dB', '−dB'],
      ['velocity', 'accent', 'soften'],
      ['length', 'sustain', 'shorter'],
    ] as const) {
      if (Math.abs(v[field]) < 1e-6) continue
      active.add(key + ' · ' + (v[field] > 0 ? up : down))
      named = true
    }
    if (!named) active.add(key + ' · phrasing')
  }
  for (const lane of b.production?.timeline?.lanes ?? []) {
    const before = a.production?.timeline?.lanes.find((v) => v.id === lane.id)
    if (!before || before.source !== lane.source || before.style !== lane.style)
      active.add((lane.pack ?? lane.source) + ' · ' + lane.style)
    if (!before || lane.volume !== before.volume)
      active.add(lane.source + ((before?.volume ?? 1) > lane.volume ? ' −dB' : ' +dB'))
    if (before && before.pan !== lane.pan)
      active.add(lane.source + (Math.abs(lane.pan) > Math.abs(before.pan) ? ' · wider' : ' · centre'))
    if (before && before.room !== lane.room)
      active.add(lane.source + (lane.room > before.room ? ' · room +' : ' · room −'))
    if (before && before.bank?.name !== lane.bank?.name && lane.bank)
      active.add(lane.source + ' · ' + lane.bank.name)
    for (const [i, m] of (lane.moves ?? []).entries()) {
      if (JSON.stringify(before?.moves?.[i]) === JSON.stringify(m)) continue
      const colour = m.frequency
        ? m.frequency >= 5000
          ? ' · bright'
          : ' · dark'
        : m.kind === 'width'
          ? m.amount > 0
            ? ' · wide'
            : ' · narrow'
          : m.kind === 'pan'
            ? m.amount > 0
              ? ' · right'
              : ' · left'
            : ''
      active.add(lane.source + ' · ' + m.kind + colour)
    }
    if (before)
      for (const key of [
        'touch',
        'human',
        'pedal',
        'bowSpeed',
        'breathPressure',
        'palm',
        'ensemble',
      ] as const) {
        const was = before[key],
          now = lane[key]
        if (now != null && now !== was)
          active.add(lane.source + ' · ' + key + ((was ?? 0) < now ? ' +' : ' −'))
      }
    for (const [i, f] of lane.chain.entries()) {
      const prev = before?.chain[i]
      if (!f.bypass && f.kind === prev?.kind && prev.amount !== f.amount)
        active.add(f.kind + (f.amount > prev.amount ? ' · wet' : ' · dry'))
    }
    for (const f of lane.chain)
      if (!f.bypass && !before?.chain.some((v) => v.kind === f.kind && !v.bypass))
        active.add('FX · ' + f.kind)
  }
  for (const f of b.production?.master ?? [])
    if (!f.bypass && !a.production?.master.some((v) => v.kind === f.kind && !v.bypass))
      active.add('FX · ' + f.kind)
  return [...active]
}
export function rememberChoice(base: Project, proposed: Project, accepted?: Project) {
  try {
    const value = taste()
    if (!value.enabled) return
    const kept = new Set(accepted ? features(base, accepted) : [])
    for (const k of features(base, proposed)) {
      value.votes[k] = Math.max(-24, Math.min(24, (value.votes[k] ?? 0) + (kept.has(k) ? 1 : -1)))
      if (!value.votes[k]) delete value.votes[k]
    }
    storeTaste(value)
  } catch {
    /* Optional browser storage never blocks a commit. */
  }
}
export function affinity(a: Project, b: Project) {
  const x = taste()
  if (!x.enabled) return 0
  return features(a, b).reduce((n, k) => n + Number(x.votes[k] ?? 0), 0)
}
export type Character = { name: string; notes: ReturnType<typeof sourceNotes> }
export const characterKey = 'wirelude.character.1'
export function theme(p: Project, name: string): Character {
  const lane = p.production?.timeline?.lanes.find((l) => l.from === 'lead' || l.source === 'lead')
  const line = lane?.clips[0] ? sourceNotes(p, lane, lane.clips[0]) : undefined
  const notes = line?.length
    ? line
    : (p.production?.timeline?.lanes
        .flatMap((l) => l.clips.flatMap((c) => c.patternNotes?.lead ?? []))
        .slice(0, 64) ?? [])
  const events = notes.length ? notes : p.tracks.find((x) => x.id === 'lead')!.notes
  if (!events.length) throw Error('No lead notes')
  const start = Math.min(...events.map((n) => n.step))
  return {
    name: name.slice(0, 54),
    notes: events
      .filter((n) => n.step < start + 32)
      .slice(0, 64)
      .map(({ step, pitch, velocity, length }) => ({ pitch, step: step - start, velocity, length })),
  }
}
export function variation(p: Project, character: Character, mood: 0 | 1 | 2): Edit[] {
  const value = structuredClone(p.production ?? { master: [] })
  const t = (value.timeline ??= initialSong(p, 8))
  const l = makeLane((['feltkeys', 'violin', 'trumpet'] as const)[mood], character.name)
  l.volume = 0.55
  l.style = (['soft', 'legato', 'staccato'] as const)[mood]
  l.ensemble = mood === 1 ? 3 : 1
  const end = Math.min(t.bars * 16, 64),
    speed = [1.5, 1, 0.75][mood]
  const c = makeClip(0, end)
  c.localNotes = true
  c.notes = character.notes
    .filter((n) => n.step * speed < end - 0.01)
    .map((n) => ({
      ...n,
      step: n.step * speed,
      length: Math.min(end - n.step * speed, Math.max(0.01, n.length * speed)),
      pitch: Math.min(108, Math.max(21, n.pitch + [-12, 0, 0][mood])),
      velocity: Math.max(0.01, Math.min(1, n.velocity * [0.8, 0.94, 1.15][mood])),
    }))
  l.clips.push(c)
  t.lanes.push(l)
  const edits: Edit[] = [{ op: 'production', value }]
  applyEdits(p, edits)
  return edits
}

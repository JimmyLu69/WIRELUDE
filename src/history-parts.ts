import { changes, noteView, selectedEdits, type Change } from './cherry.ts'
import { applyEdits } from './core.ts'
import type { Project, Edit } from './types.ts'
import type { Production, Lane } from './production.ts'
import type { VersionInfo } from './versions.ts'
export function treeRows(list: VersionInfo[]) {
  const ids = new Set(list.map((v) => v.id))
  const children = new Map<string, VersionInfo[]>()
  for (const item of list) {
    const k = item.parent && ids.has(item.parent) ? item.parent : ''
    children.set(k, [...(children.get(k) ?? []), item])
  }
  const result: { v: VersionInfo; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (v: VersionInfo, depth: number) => {
    if (seen.has(v.id)) return
    seen.add(v.id)
    result.push({ v, depth })
    for (const child of children.get(v.id) ?? []) walk(child, depth + 1)
  }
  for (const root of children.get('') ?? []) walk(root, 0)
  for (const v of list) walk(v, 0)
  return result
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
type Row = { id: string; label: string; kind: string; pick?: (prod: Production) => void; note?: Change }
const short = (v: unknown) => JSON.stringify(v)?.slice(0, 70) ?? '–'
const curves = ['automation', 'panAutomation', 'sendAutomation', 'pedalCurve'] as const
export function partDiff(p: Project, remote: Project) {
  const ref = p.production,
    t = remote.production
  const rows: Row[] = []
  const basics = noteView(
    p,
    changes(p, {
      ...p,
      production: ref,
      tracks: remote.tracks,
      patch: remote.patch,
      bpm: remote.bpm,
      key: remote.key,
    }),
  )
  const include = (c: Change) =>
    rows.push({
      id: c.id,
      kind: c.pitch != null ? 'Notes' : c.track === 'project' ? 'Project' : 'Tone',
      label: c.label + ' · ' + c.detail,
      note: c,
    })
  basics.forEach(include)
  if (same(ref, t)) return rows
  if (
    !ref ||
    !t ||
    !same(
      ref.timeline?.lanes.map((l) => l.id),
      t.timeline?.lanes.map((l) => l.id),
    ) ||
    !same(ref.timeline?.changes, t.timeline?.changes) ||
    ref.timeline?.bars !== t.timeline?.bars
  ) {
    const all = changes(p, { ...p, production: t }, true)[0]
    if (all) include(all)
    return rows
  }
  const pickRack = (
    id: string,
    title: string,
    left: Production['master'],
    right: Production['master'],
    target: (x: Production) => Production['master'],
  ) => {
    if (same(left, right)) return
    if (
      !same(
        left.map((f) => f.kind),
        right.map((f) => f.kind),
      )
    ) {
      rows.push({
        kind: 'FX',
        id: id + '-rack',
        label:
          title + ' · ' + left.map((f) => f.kind).join(' / ') + ' → ' + right.map((f) => f.kind).join(' / '),
        pick: (x) => target(x).splice(0, Infinity, ...right),
      })
    } else
      right.forEach((f, i) => {
        if (!same(left[i], f))
          rows.push({
            kind: 'FX',
            id: id + '-fx' + i,
            label: title + ' · ' + f.kind + ' · ' + short(left[i]) + ' → ' + short(f),
            pick: (x) => {
              target(x)[i] = f
            },
          })
      })
  }
  pickRack('master', 'Master', ref.master, t.master, (x) => x.master)
  const clips = structuredClone(p)
  for (const [i, l] of (ref.timeline?.lanes ?? []).entries()) {
    const other = t.timeline!.lanes[i]
    if (l.locked) continue
    const dest = (x: Production) => x.timeline!.lanes[i]
    pickRack(l.id, l.name, l.chain, other.chain, (x) => dest(x).chain)
    for (const k of curves) {
      const a = l[k] ?? [],
        b = other[k] ?? []
      for (const step of new Set([...a, ...b].map((q) => q.step))) {
        const before = a.find((q) => q.step === step),
          after = b.find((q) => q.step === step)
        if (same(before, after)) continue
        rows.push({
          kind: 'Automation',
          id: l.id + '-' + k + step,
          label: l.name + ' · ' + k + ' @ ' + step + ' · ' + short(before) + ' → ' + short(after),
          pick: (x) => {
            const lane = dest(x)
            const points = (lane[k] ?? []).filter((pt) => pt.step !== step)
            if (after) points.push(after)
            lane[k] = points.sort((a, b) => a.step - b.step)
          },
        })
      }
    }
    const groups: [string, (keyof Lane)[]][] = [
      [
        'Tone',
        [
          'source',
          'from',
          'voiceOffsets',
          'pack',
          'bank',
          'releaseSample',
          'style',
          'touch',
          'human',
          'room',
          'position',
          'noise',
          'pedal',
          'overhead',
          'bleed',
          'micAlign',
          'bowPressure',
          'breathSeconds',
          'voiceMode',
          'polyphony',
          'openness',
          'ensemble',
          'closeMic',
          'strumMs',
          'stroke',
          'bendCents',
          'resonance',
          'softPedal',
          'hammer',
          'fretHand',
          'glideMs',
          'palm',
          'pickPoint',
          'bowSpeed',
          'breathPressure',
          'doubleTongue',
          'shell',
          'phaseFlip',
        ],
      ],
      ['Mix', ['volume', 'pan', 'mute', 'solo', 'name', 'frozen']],
      ['Routing', ['parent', 'send', 'vca', 'sendGain']],
    ]
    for (const [kind, keys] of groups)
      for (const key of kind === 'Tone' || kind === 'Routing' ? [keys] : keys.map((k) => [k])) {
        const different = key.filter((k) => !same(l[k], other[k]))
        if (!different.length) continue
        rows.push({
          id: l.id + kind + key[0],
          kind,
          label:
            l.name +
            ' · ' +
            different.map((k) => k + ' ' + short(l[k]) + ' → ' + short(other[k])).join(' · '),
          pick: (x) => {
            const lane = dest(x)
            for (const k of different) Object.assign(lane, { [k]: other[k] })
          },
        })
      }
    if (!same(l.clips, other.clips)) dest(clips.production!).clips = other.clips
  }
  const notes = changes(p, clips)
  if (notes.some((c) => c.id === 'project:production')) {
    for (const [i, l] of (ref.timeline?.lanes ?? []).entries()) {
      const dest = t.timeline!.lanes[i]
      if (!l.locked && !same(l.clips, dest.clips))
        rows.push({
          kind: 'Clips',
          label: l.name + ' · Clips',
          id: l.id + '-clips',
          pick: (x) => {
            x.timeline!.lanes[i].clips = dest.clips
          },
        })
    }
  } else notes.forEach(include)
  return rows
}
export function pickParts(p: Project, rows: Row[]): Edit[] {
  if (!rows.length) throw Error('Select changes')
  const edits = selectedEdits(
    p,
    rows.flatMap((r) => (r.note ? [r.note] : [])),
  )
  const picks = rows.filter((r) => r.pick)
  if (picks.length) {
    const old = edits.find((e) => e.op === 'production')
    const value = structuredClone(old?.value ?? p.production!)
    for (const row of picks) row.pick!(value)
    if (old) old.value = value
    else edits.unshift({ op: 'production', value })
  }
  applyEdits(p, edits)
  return edits
}

import { z } from 'zod'
import type { Goal } from './committee.ts'
export const voteSchema = z
  .object({
    id: z.string().min(1).max(80),
    at: z.number().nonnegative().max(8640000000000000),
    role: z.enum([
      'Producer',
      'Composer',
      'Arranger',
      'Sound designer',
      'Performer',
      'Mix engineer',
      'Mastering',
      'Critic',
    ]),
    goal: z.enum(['balanced', 'natural', 'punch', 'warm', 'clear']),
    choice: z.enum(['draft', 'original', 'tie']),
    matchLufs: z.number().finite(),
    profileDelta: z.array(z.number().min(-3).max(3)).length(5).optional(),
    context: z.enum(['ensemble', 'solo', 'rhythmic', 'layered']).optional(),
    original: z.array(z.number().int().min(1).max(5)).length(5),
    draft: z.array(z.number().int().min(1).max(5)).length(5),
    note: z.string().max(250),
    listener: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,48}$/)
      .optional(),
    piece: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,48}$/)
      .optional(),
  })
  .strict()
export type Vote = z.infer<typeof voteSchema>
export const ballot = z
  .object({ schema: z.literal('wirelude-listening/1'), votes: z.array(voteSchema).max(500) })
  .strict()
export const memoryKey = 'wirelude.listening.local.1'
export function restore(): Vote[] {
  try {
    return ballot.parse(JSON.parse(localStorage.getItem(memoryKey) ?? 'null')).votes
  } catch {
    return []
  }
}
export function summarizeVotes(votes: Vote['choice'][]) {
  const draft = votes.filter((v) => v === 'draft').length,
    original = votes.filter((v) => v === 'original').length
  const n = draft + original,
    ties = votes.length - n
  const preference = n ? draft / n : null
  // Wilson interval for non-tied votes. Repeated judgments by the same
  // person are correlated, so this is descriptive only.
  const z = 1.96,
    center = (draft + 0.5 * z * z) / (n + z * z)
  const width = (z * Math.sqrt(n * (preference ?? 0) * (1 - (preference ?? 0)) + (z * z) / 4)) / (n + z * z)
  return {
    draft,
    original,
    ties,
    preference,
    interval: n ? [Math.max(0, center - width), Math.min(1, center + width)] : null,
  }
}
export function tasteModel(votes: Vote[], goal: Goal, context?: Vote['context']) {
  const recent = [...new Map(votes.map((v) => [v.id, v])).values()]
    .filter((v) => v.goal === goal)
    .sort((a, b) => a.at - b.at)
    .slice(-200)
  const scores = new Map<string, { sum: number; weight: number }>()
  const axes = [0, 0, 0, 0, 0],
    direction = [0, 0, 0, 0, 0]
  let total = 0
  for (const [i, v] of recent.entries()) {
    const w = (context && v.context && context !== v.context ? 0.25 : 1) * 2 ** ((i + 1 - recent.length) / 32)
    const r = scores.get(v.role) ?? { sum: 0, weight: 0 }
    const vote = v.choice === 'tie' ? 0 : v.choice === 'draft' ? 1 : -1
    let quality = 0
    for (let k = 0; k < 5; k++) {
      const diff = (v.draft[k] - v.original[k]) / 4
      quality += diff / 5
      axes[k] += diff * w * vote
      direction[k] += w * vote * (v.profileDelta?.[k] ?? 0)
    }
    total += w
    r.sum += w * vote * (1 + 0.25 * quality * vote)
    r.weight += w
    scores.set(v.role, r)
  }
  const priorities = Object.fromEntries(
    [...scores].map(([name, r]) => [name, +((r.sum / (r.weight + 3)) * 4).toFixed(3)]),
  )
  return {
    count: recent.length,
    priorities,
    direction: direction.map((x) => +(x / (total + 3)).toFixed(4)),
    axes: axes.map((x) => +(x / (total + 3)).toFixed(3)),
  }
}
export function preferenceFor(votes: Vote[], goal: Goal) {
  return Object.entries(tasteModel(votes, goal).priorities)
    .sort((a, b) => b[1] - a[1])
    .find((x) => x[1] > 0)?.[0]
}
export function matchLevels(levels: [number, number]) {
  const target = Math.min(...levels)
  if (!Number.isFinite(target)) throw Error('Cannot compare silence')
  return { target, gains: levels.map((v) => 10 ** ((target - v) / 20)) }
}
export function saveVotes(votes: Vote[], remember: boolean) {
  if (remember)
    localStorage.setItem(memoryKey, JSON.stringify(ballot.parse({ schema: 'wirelude-listening/1', votes })))
  else localStorage.removeItem(memoryKey)
}

export const shareKey = 'wirelude.listening.share.1'
export const tasteChanged = 'wirelude-taste-changed'
export function sharedRoles() {
  const votes = restore()
  if (!votes.length || localStorage.getItem(shareKey) !== 'yes') return {}
  const pairs = [...new Set(votes.map((v) => v.goal))].map((goal) => [goal, preferenceFor(votes, goal)])
  return Object.fromEntries(pairs.filter(([, role]) => !!role))
}

// Deterministic two-way cluster bootstrap on explicitly labelled, decisive votes.
export function panel(votes: Vote[]) {
  const labelled = votes.filter((v) => v.listener && v.piece)
  const rows = labelled.filter((v) => v.choice !== 'tie')
  const listeners = [...new Set(rows.map((v) => v.listener!))],
    pieces = [...new Set(rows.map((v) => v.piece!))]
  const info = {
    labelled: labelled.length,
    decisive: rows.length,
    listeners: listeners.length,
    pieces: pieces.length,
  }
  if (listeners.length < 3 || pieces.length < 3) return { ...info, interval: null }
  let seed = 2163
  function weights(keys: string[]) {
    const w = new Map<string, number>()
    for (let i = 0; i < keys.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const k = keys[Math.floor((seed / 4294967296) * keys.length)]
      w.set(k, (w.get(k) ?? 0) + 1)
    }
    return w
  }
  const estimates: number[] = []
  for (let n = 0; n < 1000; n++) {
    const a = weights(listeners),
      b = weights(pieces)
    let won = 0,
      total = 0
    for (const v of rows) {
      const weight = (a.get(v.listener!) ?? 0) * (b.get(v.piece!) ?? 0)
      if (v.choice === 'draft') won += weight
      total += weight
    }
    if (total) estimates.push(won / total)
  }
  estimates.sort((a, b) => a - b)
  return {
    ...info,
    interval:
      estimates.length < 800
        ? null
        : [estimates[Math.floor(estimates.length * 0.025)], estimates[Math.floor(estimates.length * 0.975)]],
  }
}
export function summarizeBallots(rows: Vote[]) {
  const votes = Array.from(new Map(rows.map((v) => [v.id, v])).values())
  const axes = ['melody', 'groove', 'timbre', 'space', 'expression']
  const summarize = (subset: Vote[]) => ({
    count: subset.length,
    ...summarizeVotes(subset.map((v) => v.choice)),
    meanDraftMinusOriginal: Object.fromEntries(
      axes.map((axis, i) => [
        axis,
        subset.length
          ? +(subset.reduce((n, v) => n + v.draft[i] - v.original[i], 0) / subset.length).toFixed(3)
          : null,
      ]),
    ),
  })
  const group = (key: 'goal' | 'role') =>
    Object.fromEntries(
      Array.from(new Set(votes.map((v) => v[key])))
        .sort()
        .map((k) => [k, summarize(votes.filter((v) => v[key] === k))]),
    )
  return {
    duplicates: rows.length - votes.length,
    overall: summarize(votes),
    panel: panel(votes),
    byGoal: group('goal'),
    byRole: group('role'),
  }
}

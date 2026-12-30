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
    original: z.array(z.number().int().min(1).max(5)).length(5),
    draft: z.array(z.number().int().min(1).max(5)).length(5),
    note: z.string().max(250),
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
export function preferenceFor(votes: Vote[], goal: Goal) {
  const roles = new Map<string, number>()
  for (const v of votes.filter((x) => x.goal === goal).slice(-50)) {
    const score = v.choice === 'tie' ? 0 : v.choice === 'draft' ? 1 : -1
    roles.set(v.role, (roles.get(v.role) ?? 0) + score)
  }
  return [...roles].sort((a, b) => b[1] - a[1]).find((x) => x[1] > 0)?.[0]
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
    byGoal: group('goal'),
    byRole: group('role'),
  }
}

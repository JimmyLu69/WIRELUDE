import { branchSet } from '../src/arrange.ts'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { applyEdits, parseEdits, validateProject } from '../src/core.ts'
import { addVersion, mergeVersion, type Version } from '../src/versions.ts'
import type { Session } from '../src/types.ts'

export function versions(dir: string) {
  const file = join(dir, 'versions.json')
  const label = z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\x00-\x1f]+$/)
  let tree: Version[] = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')).map((v: Version) => ({
        ...v,
        project: validateProject(v.project),
      }))
    : []
  const info = ({ project: _, ...v }: Version) => v
  const persist = (next: Version[]) => {
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true })
    renameSync(file + '.tmp', file)
    tree = next
  }
  const find = (id: string) => {
    const v = tree.find((v) => v.id === id)
    if (!v) throw Error('Unknown version')
    return v
  }
  const same = (v: Version, s: Session) => JSON.stringify(v.project) === JSON.stringify(s.project)
  return {
    list: () => tree.map(info).reverse(),
    record(before: Session, after: Session) {
      if (
        after.project === before.project ||
        JSON.stringify(before.project) === JSON.stringify(after.project)
      )
        return
      const action = after.activity[0]
      let next = tree.slice()
      if (!next.some((v) => same(v, before)))
        next = addVersion(next, before.project, {
          revision: before.revision,
          author: 'Studio',
          label: before.project.name,
          auto: true,
        })
      const parent = next.findLast((v) => same(v, before))!
      if (action.label === 'Undo' || action.label === 'Redo') return persist(next)
      persist(
        addVersion(next, after.project, {
          revision: after.revision,
          parent: parent.id,
          author: action.author,
          label: action.label,
          auto: true,
        }),
      )
    },
    handle(data: unknown, s: Session) {
      const cmd = z
        .discriminatedUnion('action', [
          z
            .object({
              action: z.literal('save'),
              author: label,
              label,
              parent: z.string().optional(),
              draft: z.boolean().optional(),
              edits: z.unknown().optional(),
              revision: z.number().int(),
            })
            .strict(),
          z
            .object({
              action: z.literal('arrange'),
              author: label,
              label,
              revision: z.number().int(),
              brief: z.string().trim().min(1).max(400),
            })
            .strict(),
          z.object({ action: z.enum(['get', 'merge']), id: z.string() }).strict(),
        ])
        .parse(data)
      if (cmd.action === 'arrange') {
        if (cmd.revision !== s.revision) throw Error('Stale revision')
        const result = branchSet(tree, s.project, s.revision, cmd.author, cmd.label, cmd.brief)
        persist(result.tree)
        return {
          branches: result.branches,
          intent: result.intent,
          plan: result.plan,
          feedback: result.feedback,
          revision: s.revision,
        }
      }
      if (cmd.action === 'save') {
        if (cmd.revision !== s.revision) throw Error('Stale revision')
        if (cmd.draft && !s.draft) throw Error('Missing draft')
        if (cmd.edits && cmd.draft) throw Error('Choose either edits or the existing proposal')
        let next = tree.slice()
        let parent = cmd.parent ? find(cmd.parent) : next.findLast((v) => same(v, s))
        if (!parent && (cmd.edits || cmd.draft)) {
          next = addVersion(next, s.project, {
            author: 'Studio',
            label: s.project.name,
            revision: s.revision,
          })
          parent = next.at(-1)
        }
        const target = cmd.edits
          ? applyEdits(parent?.project ?? s.project, parseEdits(cmd.edits))
          : cmd.draft
            ? s.draft!.project
            : s.project
        if (cmd.parent && !cmd.edits) throw Error('A branch from a specific parent requires edits')
        persist(
          addVersion(next, target, {
            parent: parent?.id,
            author: cmd.author,
            label: cmd.label,
            revision: s.revision,
          }),
        )
        return info(tree.at(-1)!)
      }
      const selected = find(cmd.id)
      if (cmd.action === 'get') return selected
      if (!selected.parent) throw Error('Use a child version to merge changes')
      return {
        ...mergeVersion(find(selected.parent).project, selected.project, s.project),
        revision: s.revision,
      }
    },
  }
}

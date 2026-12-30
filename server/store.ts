import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { applyEdits, parseEdits, summarizeEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Action, Project, Session } from '../src/types.ts'

const text = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\x00-\x1f\x7f]+$/)
const revision = z.number().int().min(0).safe()
const common = { revision, label: text.optional(), author: text.optional() }
const action = z.discriminatedUnion('type', [
  z
    .object({ ...common, type: z.enum(['apply', 'propose']), edits: z.unknown().transform(parseEdits) })
    .strict(),
  z.object({ ...common, type: z.enum(['accept', 'reject', 'undo', 'redo']) }).strict(),
  z.object({ ...common, type: z.literal('load'), project: z.unknown().transform(validateProject) }).strict(),
])
const project = z.unknown().transform(validateProject)
const saved = z.object({
  revision,
  project,
  draft: z.object({ project, base: revision, author: text, label: text }).nullable(),
  activity: z.array(z.object({ label: text, author: text, time: z.number() })),
  undo: z.array(project),
  redo: z.array(project),
})
type State = z.infer<typeof saved>

export class Conflict extends Error {}

function canRestore(previous: Project, target: Project) {
  const locked = (p: Project) => p.production?.timeline?.lanes.filter((l) => l.locked) ?? []
  return (
    isDeepStrictEqual(locked(previous), locked(target)) &&
    previous.tracks.every(
      (track, i) => (!track.locked && !target.tracks[i].locked) || isDeepStrictEqual(track, target.tracks[i]),
    )
  )
}

function transition(state: State, request: Action, studio: boolean): State {
  const { project, draft, revision, undo, redo } = state
  if (request.revision !== revision) {
    throw new Conflict(`Stale revision ${request.revision}. Read revision ${revision} before editing.`)
  }
  let label: string
  const author = request.author ?? (studio ? 'Studio' : 'Agent')
  const next: State = { ...state, revision: revision + 1, draft: null }
  const commit = (target: Project) => {
    next.project = target
    next.undo = [...undo, project].slice(-40)
    next.redo = []
  }

  switch (request.type) {
    case 'load':
      if (!studio) throw new Error('Only the studio can load a project.')
      commit(request.project)
      label = request.label ?? `Loaded ${request.project.name}`
      break
    case 'apply':
    case 'propose': {
      const result = applyEdits(project, request.edits, { allowLocks: studio && request.type === 'apply' })
      label = request.label ?? summarizeEdits(request.edits).slice(0, 160)
      if (request.type === 'apply') {
        commit(result)
      } else {
        next.draft = { project: result, label, author, base: revision }
        label = `Proposed · ${label}`
      }
      break
    }
    case 'accept':
    case 'reject':
      if (!draft || draft.base !== revision - 1)
        throw new Conflict('No current draft. Read the session again.')
      if (request.type === 'accept') commit(draft.project)
      label = `${request.type === 'accept' ? 'Accepted' : 'Discarded'} · ${draft.label}`
      break
    case 'undo':
    case 'redo': {
      const back = request.type === 'undo'
      const history = back ? undo : redo
      const target = history.at(-1)
      if (!target) throw new Conflict(`Nothing to ${request.type}.`)
      if (!studio && !canRestore(project, target))
        throw new Error('This history step affects a lock. Restore it in the studio.')
      next.project = target
      next.undo = back ? undo.slice(0, -1) : [...undo, project]
      next.redo = back ? [...redo, project] : redo.slice(0, -1)
      label = back ? 'Undo' : 'Redo'
      break
    }
  }
  next.activity = [{ label: label.slice(0, 160), author, time: Date.now() }, ...state.activity].slice(0, 30)
  return next
}

/** One writer. Persist the entire bounded history before acknowledging an edit or notifying the browser. */
export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'session.json')
  const previous = join(directory, 'session.previous.json')
  const temp = path + '.tmp'
  function persist(state: State, checkpoint = true) {
    writeFileSync(temp, JSON.stringify(state), { flush: true, mode: 0o600 })
    if (checkpoint && existsSync(path)) {
      copyFileSync(path, previous + '.tmp')
      renameSync(previous + '.tmp', previous)
    }
    renameSync(temp, path)
    return state
  }
  const load = (file: string) => saved.parse(JSON.parse(readFileSync(file, 'utf8')))
  function resume() {
    const exists = existsSync(path)
    if (exists)
      try {
        return load(path)
      } catch (error) {
        // Never replace an unreadable working file until an independently validated recovery exists.
        if (!existsSync(previous) && !existsSync(temp)) throw error
      }
    if (exists || existsSync(previous) || existsSync(temp)) {
      const candidates = [temp, previous]
        .flatMap((file) => {
          if (!existsSync(file)) return []
          try {
            return [load(file)]
          } catch {
            return []
          }
        })
        .sort((a, b) => b.revision - a.revision)
      if (!candidates.length) throw Error('No valid session checkpoint found. Original files preserved.')
      if (exists) copyFileSync(path, join(directory, 'session.unreadable-' + Date.now() + '.json'))
      const state = candidates[0]
      state.revision += 2
      if (state.draft) state.draft.base = state.revision - 1
      state.activity = [
        { label: 'Recovered local checkpoint', author: 'Studio', time: Date.now() },
        ...state.activity,
      ].slice(0, 30)
      return persist(state, false)
    }
    return persist({
      revision: 1,
      project: validateProject(demoProject()),
      draft: null,
      activity: [],
      undo: [],
      redo: [],
    })
  }
  let state: State = resume()

  const read = (): Session => {
    const { undo, redo, ...session } = state
    return { ...session, canUndo: undo.length > 0, canRedo: redo.length > 0 }
  }
  function dispatch(input: unknown, studio = false) {
    state = persist(transition(state, action.parse(input), studio))
    return read()
  }
  return { read, dispatch }
}

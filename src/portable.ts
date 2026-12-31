import { bundleSamples, unpackSamples } from './samples.ts'
import { z } from 'zod'
import { applyEdits, summarizeEdits, validateProject } from './core.ts'
import { demoProject } from './demo.ts'
import type { Action, Project, Session } from './types.ts'

// The embedded data is inert base64, including project and agent-supplied text.
// No credentials, prompt history, previous projects or local paths are included.
const capsule = 'wirelude-snapshot'
const readMeta = () => document.querySelector<HTMLMetaElement>('meta[name="' + capsule + '"]')
// Request independent ranges so a dropped transfer does not restart a large export.
// Verify the complete template pinned by the current build before embedding any project.
let template: Promise<string> | undefined
async function webTemplate(meta: HTMLMetaElement, progress?: (n: number) => void) {
  const size = Number(meta.dataset.size),
    hash = meta.dataset.template
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 150 * 1024 * 1024 ||
    !hash ||
    !/^[0-9a-f]{64}$/.test(hash)
  )
    throw Error('Invalid template manifest')
  const bytes = new Uint8Array(size)
  let done = 0,
    next = 0
  const chunk = 2 * 1024 * 1024
  const read = async (start: number) => {
    const end = Math.min(size - 1, start + chunk - 1)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch('/review-template.bin', {
          headers: { Range: 'bytes=' + start + '-' + end },
          signal: AbortSignal.timeout(60000),
        })
        if (r.status === 200 && start === 0) {
          const body = new Uint8Array(await r.arrayBuffer())
          if (body.length !== size) throw Error('Incomplete template')
          bytes.set(body)
          done = next = size
        } else {
          if (
            r.status !== 206 ||
            r.headers.get('Content-Range') !== 'bytes ' + start + '-' + end + '/' + size
          )
            throw Error('Unexpected template range')
          const body = new Uint8Array(await r.arrayBuffer())
          if (body.length !== end - start + 1) throw Error('Incomplete template range')
          bytes.set(body, start)
          done += body.length
        }
        progress?.(Math.floor((done / size) * 100))
        return
      } catch (error) {
        if (attempt === 2) throw error
      }
    }
  }
  next = chunk
  await read(0)
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (next < size) {
        const start = next
        next += chunk
        await read(start)
      }
    }),
  )
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== hash) throw Error('The studio changed. Reload before exporting.')
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
export async function portableCopy(
  s: Session,
  omitted: string[],
  embedded: boolean,
  progress?: (n: number) => void,
) {
  let source: string
  const hosted = document.querySelector<HTMLMetaElement>('meta[name="wirelude-build"]')
  if (hosted) {
    template ??= webTemplate(hosted, progress).finally(() => {
      template = undefined
    })
    source = await template
  } else if (embedded) {
    const copy = document.documentElement.cloneNode(true) as HTMLElement
    copy.querySelector('#root')!.replaceChildren()
    copy.querySelector('meta[name="' + capsule + '"]')?.remove()
    source = '<!doctype html>\n' + copy.outerHTML
  } else {
    const response = await fetch('/review-template.html')
    if (!response.ok || !response.body) throw Error('Run npm run build to create the portable player.')
    source = await response.text()
  }
  if (!source.includes('window.__WIRELUDE_PORTABLE__=true')) throw Error('Missing portable player')
  const doc = {
    samples: await bundleSamples(s.project, s.draft?.project),
    id: crypto.randomUUID(),
    project: s.project,
    draft: s.draft,
    omitted,
  }
  const bytes = new TextEncoder().encode(JSON.stringify(doc))
  let data = ''
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
  const tag = '<meta name="' + capsule + '" content="' + btoa(data) + '">'
  return new Blob([source.replace('<head>', '<head>' + tag)], { type: 'text/html;charset=utf-8' })
}

export function readSnapshot() {
  const el = readMeta()
  if (!el) return
  const bytes = Uint8Array.from(atob(el.content), (v) => v.charCodeAt(0))
  const snapshot = JSON.parse(new TextDecoder().decode(bytes))
  unpackSamples(snapshot.samples)
  return z
    .object({ id: z.string().uuid(), project, draft: saved.shape.draft, omitted: z.array(z.string()) })
    .parse(snapshot)
}

const project = z.unknown().transform(validateProject)
const text = z.string().max(160)
const revision = z.number().int().nonnegative().safe()
const saved = z.object({
  revision,
  project,
  draft: z.object({ base: revision, project, author: text, label: text }).nullable(),
  activity: z.array(z.object({ label: text, author: text, time: z.number() })).max(30),
  undo: z.array(project).max(10),
  redo: z.array(project).max(10),
})
type State = z.infer<typeof saved>

function change(state: State, action: Action): State {
  const { revision, project, draft, undo, redo } = state
  if (revision !== action.revision) throw new Error('The project changed in another tab. Try again.')
  const next: State = { ...state, draft: null, revision: revision + 1 }
  const author = action.author?.slice(0, 160) || 'Studio'
  const commit = (target: Project) => {
    next.project = target
    next.undo = [...undo, project].slice(-10)
    next.redo = []
  }
  let label: string
  switch (action.type) {
    case 'load':
      commit(validateProject(action.project))
      label = action.label ?? `Loaded ${next.project.name}`
      break
    case 'apply':
    case 'propose': {
      const result = applyEdits(project, action.edits, { allowLocks: action.type === 'apply' })
      label = (action.label ?? summarizeEdits(action.edits)).slice(0, 160)
      if (action.type === 'apply') commit(result)
      else {
        next.draft = { base: revision, project: result, author, label }
        label = `Proposed · ${label}`
      }
      break
    }
    case 'accept':
    case 'reject':
      if (!draft || draft.base !== revision - 1) throw new Error('No current draft.')
      if (action.type === 'accept') commit(draft.project)
      label = `${action.type === 'accept' ? 'Accepted' : 'Discarded'} · ${draft.label}`
      break
    case 'undo':
    case 'redo': {
      const back = action.type === 'undo'
      const target = (back ? undo : redo).at(-1)
      if (!target) throw new Error(`Nothing to ${action.type}.`)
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

export function openPortable(onUpdate: (session: Session) => void) {
  const snapshot = readSnapshot()
  const key = 'wirelude.portable.v1:' + (snapshot?.id ?? window.location.pathname)
  let state: State = {
    revision: 1,
    project: snapshot?.project ?? demoProject(),
    draft: snapshot?.draft ? { ...snapshot.draft, base: 0 } : null,
    activity: [],
    undo: [],
    redo: [],
  }
  let last: string | null = null
  let memoryOnly = false

  function publish(): Session {
    const { undo, redo, ...rest } = state
    const session = { ...rest, canUndo: !!undo.length, canRedo: !!redo.length }
    if (memoryOnly) {
      const warning = {
        label: 'Session in memory · export JSON before closing',
        author: 'Studio',
        time: Date.now(),
      }
      session.activity = [warning, ...session.activity]
    }
    onUpdate(session)
    return session
  }

  // Recheck before dispatch as another window may have written before its storage event arrived.
  function refresh() {
    if (memoryOnly) return false
    try {
      const raw = localStorage.getItem(key)
      if (raw === last) return false
      if (!raw) throw new Error('Storage cleared')
      state = saved.parse(JSON.parse(raw))
      last = raw
    } catch {
      // Sandboxed file viewers, private mode and corrupt data should not prevent playback.
      memoryOnly = true
    }
    return true
  }
  function sync(event: StorageEvent) {
    if ((event.key === key || event.key === null) && refresh()) publish()
  }
  refresh()
  window.addEventListener('storage', sync)
  publish()
  return {
    canReload() {
      if (memoryOnly) return false
      try {
        return localStorage.getItem(key) === last
      } catch {
        return false
      }
    },
    dispatch(action: Action) {
      if (refresh()) publish()
      state = change(state, action)
      if (!memoryOnly) {
        try {
          last = JSON.stringify(state)
          localStorage.setItem(key, last)
        } catch {
          memoryOnly = true
        }
      }
      return publish()
    },
    close() {
      window.removeEventListener('storage', sync)
    },
  }
}

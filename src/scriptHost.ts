import type { Patch, PatchNode } from './patchTypes.ts'
import type { Note } from './types.ts'
type Scope = Record<string, string>
export const scopes = new Map<string, Scope>()
export const scriptAlerts = new Map<string, string>()
type Callback = { name: string; args: (string | number)[]; step: number }
const runtimes = new Map<
  string,
  { py: Worker; code: string; busy: boolean; timer: number; pending: Callback[] }
>()
export function scriptRunning(id: string) {
  return runtimes.has(id)
}
export function resetPython(id: string) {
  const r = runtimes.get(id)
  if (r) {
    clearTimeout(r.timer)
    r.py.terminate()
    runtimes.delete(id)
  }
  scopes.delete(id)
  scriptAlerts.delete(id)
}
export function syncScripts(p?: Patch) {
  for (const [id, obj] of runtimes) {
    const node = p?.nodes.find((n) => n.id === id)
    if (!node || node.kind !== 'script' || node.bypass || node.text !== obj.code) resetPython(id)
  }
}
function send(id: string) {
  const r = runtimes.get(id)
  if (!r || r.busy || !r.pending.length) return
  r.busy = true
  r.timer = window.setTimeout(() => {
    resetPython(id)
    scriptAlerts.set(id, 'Callback timed out')
  }, 3000)
  r.py.postMessage({ callback: r.pending.shift() })
}
export function callScript(id: string, name: string, args: Callback['args'], step: number) {
  const r = runtimes.get(id)
  if (r && r.pending.length < 64) {
    r.pending.push({ name, args, step })
    send(id)
  }
}
export function installPython(
  id: string,
  py: Worker,
  code: string,
  emit: (d: { events: Note[]; cues: PatchNode['cues']; grids: Record<string, Note[]> }) => void,
) {
  const r = { py, code, busy: false, timer: 0, pending: [] }
  runtimes.set(id, r)
  const fail = (reason: string) => {
    resetPython(id)
    scriptAlerts.set(id, reason)
  }
  py.onmessage = ({ data }) => {
    clearTimeout(r.timer)
    if (data.error) {
      fail(data.error)
      return
    }
    try {
      scopes.set(id, data.scope)
      emit(data)
    } catch (e) {
      fail(String(e))
      return
    }
    r.busy = false
    send(id)
  }
  py.onerror = (e) => fail(e.message)
}
export function notifyGrid(id: string, x: number, y: number, v: number) {
  for (const key of runtimes.keys()) callScript(key, 'on_grid_button', [x, y, Math.round(v * 127), id], 0)
}

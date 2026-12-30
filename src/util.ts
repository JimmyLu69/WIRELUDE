import type { TrackId, Project, Action, Session } from './types.ts'
export const colors = { drums: 'var(--drums)', bass: 'var(--bass)', lead: 'var(--lead)', pad: 'var(--pad)' }
export const mono = (v: number) => String(v).padStart(2, '0')
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const steps = (n: number) => Array.from({ length: n }, (_, i) => i)
export const db = (v: number) => (v === 0 ? '−∞' : (20 * Math.log10(v)).toFixed(1))
export const noteName = (p: number) =>
  ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][p % 12] + (Math.floor(p / 12) - 1)
export type UIAction = Action extends infer A ? (A extends Action ? Omit<A, 'revision'> : never) : never
export type Send = (action: UIAction, revision?: number) => Promise<Session | null>
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export async function request<T>(path: string, data?: unknown): Promise<T> {
  const r = await fetch('/api/' + path, {
    cache: 'no-store',
    ...(data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Wirelude': 'studio' },
          body: JSON.stringify(data),
        }),
  })
  const body = await r.json()
  if (!r.ok) throw new Error(body.error || 'Studio request failed')
  return body as T
}
export const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const findTrack = (p: Project, id: TrackId) => p.tracks.find((t) => t.id === id)!

// Only the explicit Share action creates a portable, self-contained copy.
// A URL fragment stays on the receiving browser when it requests the page.
export async function makeLink(project: Project) {
  const stream = new Blob([JSON.stringify(project)]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  if (bytes.length > 24000) throw Error('Project too large for a link. Export a JSON file instead.')
  return (
    location.href.split('#')[0] +
    '#patch=' +
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
  )
}
export async function readLink(hash: string): Promise<unknown> {
  if (hash.length > 34000) throw Error('Link too long')
  const bytes = Uint8Array.from(atob(hash.slice(7).replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  )
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  let text = ''
  const decoder = new TextDecoder()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
    if (text.length > 280000) {
      await reader.cancel()
      throw Error('Project too large')
    }
  }
  return JSON.parse(text + decoder.decode())
}

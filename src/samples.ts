// Project documents hold opaque IDs. PCM and user recordings never enter the agent prompt.
import type { Project } from './types.ts'
import type { PatchNode } from './patchTypes.ts'
export type Sample = { id: string; name: string; blob: Blob }
const memory = new Map<string, Sample>()
const buffers = new Map<string, AudioBuffer>()
function bank<T>(op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const db = indexedDB.open('wirelude-audio', 1)
    db.onupgradeneeded = () => db.result.createObjectStore('audio', { keyPath: 'id' })
    db.onerror = () => reject(db.error)
    db.onsuccess = () => {
      const tx = db.result.transaction('audio', 'readwrite')
      const req = op(tx.objectStore('audio'))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error)
      db.result.close()
    }
  })
}
export async function storeSample(name: string, blob: Blob) {
  if (!blob.size || blob.size > 64 * 1024 * 1024) throw Error('Choose a nonempty recording under 64 MiB')
  const id = crypto.randomUUID()
  const item = { id, name, blob }
  const probe = new OfflineAudioContext(2, 1, 48000)
  buffers.set(id, await probe.decodeAudioData(await blob.arrayBuffer()))
  await bank((s) => s.put(item))
  memory.set(id, item)
  return id
}
async function lookup(id: string): Promise<Sample> {
  const local = memory.get(id) ?? (await bank<Sample | undefined>((s) => s.get(id)))
  if (!local) throw Error('Missing local sample · ' + id.slice(0, 8) + '. Import or reassign this sound.')
  return local
}
export async function decodeSample(ctx: BaseAudioContext, id: string) {
  let buf = buffers.get(id)
  if (!buf) {
    buf = await ctx.decodeAudioData(await (await lookup(id)).blob.arrayBuffer())
    if (buffers.size > 32) buffers.delete(buffers.keys().next().value!)
    buffers.set(id, buf)
  }
  return buf
}
export async function listSamples(): Promise<Sample[]> {
  const entries = await bank<Sample[]>((s) => s.getAll()).catch(() => [])
  const unique = new Map(memory)
  entries.forEach((s) => unique.set(s.id, s))
  return [...unique.values()]
}
export function sampleIds(node: PatchNode) {
  return [
    ...(node.sample ? [node.sample] : []),
    ...Object.values(node.pads ?? {}),
    ...(node.clips ?? []).map((c) => c.sample),
  ]
}
export async function bundleSamples(...projects: (Project | undefined)[]) {
  const ids = new Set(projects.flatMap((p) => p?.patch?.nodes.flatMap(sampleIds) ?? []))
  const embedded: { id: string; name: string; data: string }[] = []
  for (const id of ids)
    if (id) {
      const { blob, name } = await lookup(id)
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let data = ''
      for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
      embedded.push({ id, name, data: btoa(data) })
    }
  return embedded
}
export function unpackSamples(raw: unknown) {
  if (!Array.isArray(raw)) return
  for (const s of raw) {
    if (typeof s?.id !== 'string' || typeof s.name !== 'string' || typeof s.data !== 'string')
      throw Error('Invalid sample')
    if (!memory.has(s.id))
      memory.set(s.id, {
        id: s.id,
        name: s.name,
        blob: new Blob([Uint8Array.from(atob(s.data), (c) => c.charCodeAt(0))]),
      })
  }
}

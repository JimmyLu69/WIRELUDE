// Project documents hold opaque IDs. PCM and user recordings never enter the agent prompt.
import type { Project } from './types.ts'
import type { PatchNode } from './patchTypes.ts'
export type Sample = { id: string; name: string; blob: Blob }
const memory = new Map<string, Sample>()
const buffers = new Map<string, AudioBuffer>()
let pcmBytes = 0
function remember(id: string, buffer: AudioBuffer) {
  const size = (b: AudioBuffer) => b.length * b.numberOfChannels * 4
  const bytes = size(buffer),
    max = 144 * 1024 * 1024
  if (bytes > max) return
  const old = buffers.get(id)
  if (old) {
    pcmBytes -= size(old)
    buffers.delete(id)
  }
  while (buffers.size >= 256 || pcmBytes + bytes > max) {
    const oldest = buffers.keys().next().value!
    pcmBytes -= size(buffers.get(oldest)!)
    buffers.delete(oldest)
  }
  buffers.set(id, buffer)
  pcmBytes += bytes
}
export function samplesReady(node: PatchNode) {
  return sampleIds(node).every((id) => buffers.has(id))
}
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
export async function storeSample(name: string, blob: Blob, frozen = false) {
  const max = frozen ? 112 : 64
  if (!blob.size || blob.size > max * 1024 * 1024)
    throw Error('Choose a nonempty recording under ' + max + ' MiB')
  const id = crypto.randomUUID()
  const item = { id, name, blob }
  const probe = new OfflineAudioContext(2, 1, 48000)
  const buffer = await probe.decodeAudioData(await blob.arrayBuffer())
  await bank((s) => s.put(item))
  remember(id, buffer)
  memory.set(id, item)
  return id
}
async function lookup(id: string): Promise<Sample> {
  const local = memory.get(id) ?? (await bank<Sample | undefined>((s) => s.get(id)))
  if (!local) throw Error('Missing local sample · ' + id.slice(0, 8) + '. Import or reassign this sound.')
  return local
}
const inflight = new Map<string, Promise<AudioBuffer>>()
export function sampleCacheStats() {
  return { pcmBytes, buffers: buffers.size, decoding: inflight.size }
}
export async function decodeSample(ctx: BaseAudioContext, id: string) {
  const cached = buffers.get(id)
  if (cached && cached.sampleRate === ctx.sampleRate) {
    remember(id, cached)
    return cached
  }
  const tag = id + '@' + ctx.sampleRate
  let job = inflight.get(tag)
  if (!job) {
    job = lookup(id)
      .then(async (s) => ctx.decodeAudioData(await s.blob.arrayBuffer()))
      .then((b) => {
        remember(id, b)
        return b
      })
      .finally(() => inflight.delete(tag))
    inflight.set(tag, job)
  }
  return job
}
export async function listSamples(): Promise<Sample[]> {
  const entries = await bank<Sample[]>((s) => s.getAll()).catch(() => [])
  const unique = new Map(memory)
  entries.forEach((s) => unique.set(s.id, s))
  return [...unique.values()]
}
export function sampleIds(node: PatchNode) {
  return [
    ...(node.bank?.zones ?? []).map((z) => z.sample),
    ...(node.sample ? [node.sample] : []),
    ...Object.values(node.pads ?? {}),
    ...(node.clips ?? []).map((c) => c.sample),
  ]
}
// Validate/decode an entire instrument before committing a single transaction.
// No half-written bank is left behind on decode, quota or persistence errors.
export async function storeInstrument(entries: { name: string; blob: Blob; buffer: AudioBuffer }[]) {
  if (entries.length > 256 || entries.reduce((sum, e) => sum + e.blob.size, 0) > 64 * 1024 * 1024)
    throw Error('Bank too large')
  const items = entries.map(({ name, blob }) => ({ id: crypto.randomUUID(), name, blob }))
  if (!items.length) return []
  await bank((s) => {
    const requests = items.map((item) => s.add(item))
    return requests[requests.length - 1]
  })
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    memory.set(item.id, item)
    remember(item.id, entries[i].buffer)
  }
  return items.map((s) => s.id)
}
import { productionSamples } from './production.ts'
export async function bundleSamples(...projects: (Project | undefined)[]) {
  const ids = new Set(
    projects.flatMap((p) => [...(p?.patch?.nodes.flatMap(sampleIds) ?? []), ...productionSamples(p)]),
  )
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

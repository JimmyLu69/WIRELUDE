// Scope loading to a single reference render. A shared fetch stays alive until
// its last subscriber leaves, including when two candidates use the same piano.
export type SampleProgress = {
  done: number
  total: number
  bytes: number
  active: string
  loadEnd: number
  decodeMs: number
  cacheHits: number
  started: number
}
export type SampleSession = {
  signal?: AbortSignal
  notify?: (progress: SampleProgress) => void
  progress: SampleProgress
}
export function sampleSession(signal?: AbortSignal, notify?: SampleSession['notify']): SampleSession {
  return {
    signal,
    notify,
    progress: {
      done: 0,
      total: 0,
      bytes: 0,
      active: '',
      loadEnd: 0,
      decodeMs: 0,
      cacheHits: 0,
      started: performance.now(),
    },
  }
}
type Job = { controller: AbortController; users: number; task: Promise<ArrayBuffer> }
const downloading = new Map<string, Job>()
let active = 0
const waiting = new Set<() => void>()
function acquire(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      waiting.delete(start)
      reject(signal.reason)
    }
    const start = () => {
      waiting.delete(start)
      signal.removeEventListener('abort', stop)
      active++
      resolve()
    }
    if (signal.aborted) return stop()
    if (active < 6) return start()
    signal.addEventListener('abort', stop, { once: true })
    waiting.add(start)
  })
}
type Manifest = Record<string, { hash: string; zones: [number, number, number][] }>
let manifest: Manifest | undefined
export function hasTakes(id?: string) {
  manifest ??= JSON.parse(document.getElementById('wl-takes')?.textContent || '{}') as Manifest
  return id ? Object.hasOwn(manifest, id) : !!Object.keys(manifest).length
}
const pcm = new Map<string, AudioBuffer>()
let size = 0
const shelf = 'wirelude-takes-v1'
let cleaning = Promise.resolve()
function persist(url: string, bytes: ArrayBuffer) {
  cleaning = cleaning
    .then(async () => {
      const cache = await caches.open(shelf)
      await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'audio/ogg' } }))
      const keys = await cache.keys()
      if (keys.length > 360)
        await Promise.all(keys.slice(0, keys.length - 320).map((key) => cache.delete(key)))
    })
    .catch(() => {})
}
// Independent passages in a single analysis share the same cancellation
// signal. Coalesce decoding within it, never between unrelated auditions.
export function sharedDecode<K, T>(load: (key: K, session: SampleSession) => Promise<T>) {
  const pending = new WeakMap<SampleSession, Map<K, Promise<T>>>()
  return (key: K, session: SampleSession) => {
    session.signal?.throwIfAborted()
    let jobs = pending.get(session)
    if (!jobs) pending.set(session, (jobs = new Map()))
    const active = jobs.get(key)
    if (active) return active
    const task = load(key, session).finally(() => jobs.delete(key))
    jobs.set(key, task)
    return task
  }
}
const take = sharedDecode((key: string, session) => {
  const [id, slot] = key.split('/')
  return decodeTake(id, Number(slot), session)
})
export function loadTake(id: string, slot: number, session: SampleSession) {
  return take(id + '/' + slot, session)
}
async function decodeTake(id: string, slot: number, session: SampleSession) {
  session.signal?.throwIfAborted()
  const { hash, zones } = manifest![id]
  const url = '/takes/' + hash + '/' + id + '-' + slot + '.ogg'
  const hit = pcm.get(url)
  if (hit) {
    session.progress.cacheHits++
    pcm.delete(url)
    pcm.set(url, hit)
    return hit
  }
  const [start, length] = zones[slot]
  const bytes = await requestSample(url, session)
  const startDecode = performance.now()
  let decoded: AudioBuffer
  try {
    decoded = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes.slice(0))
    session.progress.decodeMs += performance.now() - startDecode
    if (decoded.numberOfChannels !== 2 || start + length > decoded.length) throw Error('Incomplete take')
  } catch (e) {
    if (typeof caches !== 'undefined')
      void caches
        .open(shelf)
        .then((c) => c.delete(url))
        .catch(() => {})
    throw e
  }
  session.signal?.throwIfAborted()
  const buffer = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: 44100 })
  for (let c = 0; c < 2; c++)
    buffer.getChannelData(c).set(decoded.getChannelData(c).subarray(start, start + length))
  if (!pcm.has(url)) {
    pcm.set(url, buffer)
    size += length * 8
    while (size > 96 * 1024 ** 2 && pcm.size) {
      const key = pcm.keys().next().value!
      size -= pcm.get(key)!.length * 8
      pcm.delete(key)
    }
    if (typeof caches !== 'undefined') persist(url, bytes)
  }
  return buffer
}
async function get(url: string, signal: AbortSignal) {
  await acquire(signal)
  try {
    if (url.startsWith('/takes/') && typeof caches !== 'undefined') {
      const cached = await caches
        .open(shelf)
        .then((cache) => cache.match(url))
        .catch(() => undefined)
      if (cached) return await cached.arrayBuffer()
    }
    signal.throwIfAborted()
    const response = await fetch(url, { signal })
    if (!response.ok) throw Error('Instrument download failed (' + response.status + ')')
    return await response.arrayBuffer()
  } finally {
    active--
    waiting.values().next().value?.()
  }
}
export async function requestSample(url: string, session: SampleSession) {
  const { signal, progress, notify } = session
  signal?.throwIfAborted()
  let job = downloading.get(url)
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController()
    const task = get(url, controller.signal).finally(() => {
      if (downloading.get(url)?.controller === controller) downloading.delete(url)
    })
    job = { controller, task, users: 0 }
    downloading.set(url, job)
  }
  const current = job
  current.users++
  progress.total++
  progress.active = url.split('/').at(-1)!.split(/[.-]/)[0]
  notify?.({ ...progress })
  let abort: () => void = () => {}
  try {
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      current.task.then(resolve, reject)
    })
    signal?.throwIfAborted()
    progress.loadEnd = performance.now() - progress.started
    progress.bytes += bytes.byteLength
    progress.done++
    notify?.({ ...progress })
    // decodeAudioData takes ownership, so each subscriber needs a private buffer.
    return bytes.slice(0)
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!--current.users) current.controller.abort()
  }
}

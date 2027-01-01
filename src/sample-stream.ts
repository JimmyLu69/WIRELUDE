// Scope loading to a single reference render. A shared fetch stays alive until
// its last subscriber leaves, including when two candidates use the same piano.
export type SampleProgress = {
  retries?: number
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
  onsets?: Map<string, number>
  attacks?: boolean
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
const waiting = new Map<() => void, number>()
function acquire(signal: AbortSignal, onset: number) {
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
    waiting.set(start, onset)
  })
}
type Manifest = Record<
  string,
  {
    hash: string
    zones: [number, number, number][]
    head?: number
    attacks?: number[]
    mid?: number
    bodies?: number[]
  }
>
let manifest: Manifest | undefined
export function hasTakes(id?: string) {
  manifest ??= JSON.parse(document.getElementById('wl-takes')?.textContent || '{}') as Manifest
  return id ? Object.hasOwn(manifest, id) : !!Object.keys(manifest).length
}
const pcm = new Map<string, AudioBuffer>()
const packed = new WeakMap<AudioBuffer, ArrayBuffer>()
export function completeTake(attack: ArrayBuffer, rest: ArrayBuffer) {
  const header = new DataView(rest)
  const same = header.getUint32(0, true),
    from = header.getUint32(4, true),
    count = header.getUint32(8, true),
    at = header.getUint32(12, true)
  if (
    same > attack.byteLength ||
    from + count > attack.byteLength ||
    at < same ||
    at - same + 16 > rest.byteLength
  )
    throw Error('Invalid continuation')
  const bytes = new Uint8Array(same + count + rest.byteLength - 16)
  bytes.set(new Uint8Array(attack, 0, same))
  bytes.set(new Uint8Array(rest, 16, at - same), same)
  bytes.set(new Uint8Array(attack, from, count), at)
  bytes.set(new Uint8Array(rest, 16 + at - same), at + count)
  return bytes.buffer
}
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
  const [id, slot, short] = key.split('/')
  return decodeTake(id, Number(slot), session, short)
})
export function loadTake(id: string, slot: number, session: SampleSession, onset = 0, seconds = Infinity) {
  const times = (session.onsets ??= new Map())
  const key = id + '/' + slot
  times.set(key, Math.min(times.get(key) ?? Infinity, onset))
  const bank = manifest![id]
  const early = session.attacks && seconds * 44100 <= (bank.head ?? 0) && (bank.attacks?.[slot] ?? -1) >= 0
  const body = session.attacks && seconds * 44100 <= (bank.mid ?? 0) && (bank.bodies?.[slot] ?? -1) >= 0
  return take(early ? key + '/a' : body ? key + '/m' : key, session)
}
async function decodeTake(
  id: string,
  slot: number,
  session: SampleSession,
  stage = '',
): Promise<AudioBuffer> {
  session.signal?.throwIfAborted()
  const { hash, zones, head, attacks, mid, bodies } = manifest![id]
  const path = '/takes/' + hash + '/' + id + '-' + slot
  const full = path + '.ogg'
  const middle = path + '-m3.ogg',
    startUrl = path + '-a2.ogg'
  // Midpoints are assembled locally. On a seek without an attack,
  // use the complete original, which can also satisfy shorter requests.
  if (pcm.has(full)) stage = ''
  else if (stage && pcm.has(middle)) stage = 'm'
  else if (stage === 'm' && !pcm.has(startUrl)) stage = ''
  const url = stage === 'a' ? startUrl : stage === 'm' ? middle : full
  const hit = pcm.get(url)
  if (hit) {
    session.progress.cacheHits++
    pcm.delete(url)
    pcm.set(url, hit)
    return hit
  }
  const [start, length] =
    stage === 'a' ? [attacks![slot], head!] : stage === 'm' ? [bodies![slot], mid!] : zones[slot]
  const held = !stage && pcm.has(middle)
  const prefix = stage === 'a' ? undefined : pcm.get(held ? middle : startUrl)
  const attack = prefix && packed.get(prefix)
  const onset = session.onsets?.get(id + '/' + slot)
  const readFull = () => requestSample(full, session, onset)
  const request = attack
    ? requestSample(path + (held ? '-mf3.bin' : stage === 'm' ? '-am3.bin' : '-r2.bin'), session, onset)
        .then((data) => completeTake(attack, data))
        .catch((e) => {
          if (e instanceof MissingTake) return stage ? null : readFull()
          throw e
        })
    : requestSample(url, session, onset)
  const bytes = await request.catch((e) => {
    if (stage && e instanceof MissingTake) return null
    throw e
  })
  if (!bytes) return decodeTake(id, slot, session)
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
    if (stage) packed.set(buffer, bytes)
    size += length * 8
    while (size > 96 * 1024 ** 2 && pcm.size) {
      const key = pcm.keys().next().value!
      size -= pcm.get(key)!.length * 8
      pcm.delete(key)
    }
    if (typeof caches !== 'undefined' && stage !== 'm') persist(url, bytes)
  }
  return buffer
}
export class MissingTake extends Error {}
// Only an absent zone may fall back to a complete bank. A transport
// failure must never amplify a small request into a multi-MB download.
type ZoneGroup = { session: SampleSession; controller: AbortController; users: number; cancel: () => void }
const zonesByRender = new WeakMap<SampleSession, Map<string, ZoneGroup>>()
export async function loadZones<T>(
  session: SampleSession,
  id: string,
  read: (s: SampleSession) => Promise<T>,
) {
  session.signal?.throwIfAborted()
  let groups = zonesByRender.get(session)
  if (!groups) zonesByRender.set(session, (groups = new Map()))
  let group = groups.get(id)
  if (!group) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    group = { session: { ...session, signal: controller.signal }, users: 0, cancel, controller }
    session.signal?.addEventListener('abort', cancel, { once: true })
    groups.set(id, group)
  }
  group.users++
  try {
    return await read(group.session)
  } catch (error) {
    group.controller.abort(error)
    throw error
  } finally {
    if (!--group.users) {
      session.signal?.removeEventListener('abort', group.cancel)
      groups.delete(id)
    }
  }
}
async function get(url: string, signal: AbortSignal, onset: number, progressInfo: SampleProgress) {
  await acquire(signal, onset)
  try {
    if (url.startsWith('/takes/') && typeof caches !== 'undefined') {
      const cached = await caches
        .open(shelf)
        .then((cache) => cache.match(url))
        .catch(() => undefined)
      if (cached) return await cached.arrayBuffer()
    }
    signal.throwIfAborted()
    const sliced = url.startsWith('/takes/')
    for (let attempt = 0; ; attempt++) {
      let retry = sliced && !attempt
      const timeout = new AbortController()
      const cancel = () => timeout.abort(signal.reason)
      signal.throwIfAborted()
      signal.addEventListener('abort', cancel, { once: true })
      // Six downloads can share a slow link. A slice that is still arriving
      // must not lose all its bytes at the first 12-second boundary.
      const expire = () => timeout.abort(Error('Sample timed out'))
      const deadline = sliced ? setTimeout(expire, 90000) : undefined
      let idle: ReturnType<typeof setTimeout> | undefined
      const progress = () => {
        clearTimeout(idle)
        idle = setTimeout(expire, attempt ? 24000 : 12000)
      }
      if (sliced) progress()
      try {
        const response = await fetch(url, { signal: timeout.signal })
        if (response.ok) {
          if (!sliced || !response.body) return await response.arrayBuffer()
          progress()
          const body = response.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, target) {
                if (chunk.byteLength) progress()
                target.enqueue(chunk)
              },
            }),
          )
          const bytes = await new Response(body).arrayBuffer()
          timeout.signal.throwIfAborted()
          return bytes
        }
        if (sliced && [404, 410].includes(response.status)) throw new MissingTake()
        retry &&= [408, 429].includes(response.status) || response.status >= 500
        throw Error('Instrument download failed (' + response.status + ')')
      } catch (e) {
        signal.throwIfAborted()
        if (!retry || e instanceof MissingTake) throw e
      } finally {
        clearTimeout(idle)
        clearTimeout(deadline)
        signal.removeEventListener('abort', cancel)
      }
      progressInfo.retries = (progressInfo.retries ?? 0) + 1
      await new Promise((r) => setTimeout(r, 120))
    }
  } finally {
    active--
    let first: (() => void) | undefined,
      earliest = Infinity
    for (const [start, time] of waiting)
      if (!first || time < earliest) {
        first = start
        earliest = time
      }
    first?.()
  }
}
export async function requestSample(url: string, session: SampleSession, onset = 0) {
  const { signal, progress, notify } = session
  signal?.throwIfAborted()
  let job = downloading.get(url)
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController()
    const task = get(url, controller.signal, onset, progress).finally(() => {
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

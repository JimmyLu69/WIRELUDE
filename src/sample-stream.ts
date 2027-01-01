// Scope loading to a single reference render. A shared fetch stays alive until
// its last subscriber leaves, including when two candidates use the same piano.
export type SampleProgress = {
  retries?: number
  done: number
  total: number
  bytes: number
  active: string
  networkBytes?: number
  networkMs?: number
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
  queue?: Map<string, { seconds: number; ready?: number; job?: Promise<AudioBuffer>; uses: Onset[] }>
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
    sizes?: number[][]
    setup?: number
    mid?: number
    cuts?: number[]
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
const headers = new Map<string, ArrayBuffer>()
const setup = sharedDecode(async (url: string, session) => {
  let header = headers.get(url)
  if (!header) {
    header = await requestSample(url, session, -1)
    headers.set(url, header)
    if (typeof caches !== 'undefined') persist(url, header)
  }
  return header
})
async function packets(
  path: string,
  id: string,
  cuts: number[],
  end: number,
  session: SampleSession,
  onset = 0,
) {
  const stages = [...cuts, 0]
  const index = stages.indexOf(end)
  for (let i = index - 1; i >= 0; i--) {
    const hit = pcm.get(path + '-p4-' + stages[i] + '.ogg')
    const first = hit && packed.get(hit)
    if (!first) continue
    const tails = await Promise.all(
      stages.slice(i + 1, index + 1).map((n) => requestSample(path + '-d4-' + n + '.bin', session, onset)),
    )
    return tails.reduce(completeTake, first)
  }
  if (!end) return requestSample(path + '.ogg', session, onset)
  const headerUrl = '/takes/' + manifest![id].hash + '/' + id + '-v4.bin'
  const [header, body] = await Promise.all([
    setup(headerUrl, session),
    requestSample(path + '-p4-' + end + '.bin', session, onset),
  ])
  const data = new Uint8Array(header.byteLength + body.byteLength)
  data.set(new Uint8Array(header))
  data.set(new Uint8Array(body), header.byteLength)
  if (typeof caches !== 'undefined') persist(path + '-p4-' + end + '.bin', body)
  return data.buffer
}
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
  const planned = session.queue?.get(key)
  // A reused chord may first be heard at zero but need its release much
  // later. Rank the extent being requested, not the slot's first note.
  const use = planned?.uses.find((e) => seconds <= e.seconds + 1e-5)
  times.set(key, use ? packetPriority(use) : planned ? onset : Math.min(times.get(key) ?? Infinity, onset))
  // Already decoded attacks remain playable during a longer extension.
  const ready = planned?.ready != null && seconds <= planned.ready
  if (!ready && planned && seconds <= planned.seconds) {
    if (planned.job) return planned.job
    seconds = planned.seconds
  }
  const bank = manifest![id]
  if (session.attacks && bank.cuts) {
    const end = bank.cuts.find((n) => n >= Math.ceil(seconds * 44100) && n + 3072 < bank.zones[slot][1]) ?? 0
    // Longer requests can arrive while a shorter packet is decoding.
    // Chain extensions so the previous bytes are available for the delta.
    const read = () => take(key + '/p' + end, session)
    if (ready) return read()
    const task = planned?.job ? planned.job.then(read, read) : read()
    if (planned) {
      planned.seconds = seconds
      planned.job = task
      const clear = () => {
        if (planned.job === task) planned.job = undefined
      }
      void task.then(() => {
        planned.ready = seconds
        clear()
      }, clear)
    }
    return task
  }
  const early = session.attacks && seconds * 44100 <= (bank.head ?? 0) && (bank.attacks?.[slot] ?? -1) >= 0
  const body = session.attacks && seconds * 44100 <= (bank.mid ?? 0) && (bank.bodies?.[slot] ?? -1) >= 0
  return take(early ? key + '/a' : body ? key + '/m' : key, session)
}
// Download independently of the OfflineAudioContext render queue. A render
// may join the same job. Failed speculation never replaces a foreground error.
export type Onset = {
  id: string
  slot: number
  at: number
  seconds: number
  bytes?: number
  deadline?: number
}
function packetPriority(e: Onset) {
  // Large packets on the same deadline need the most time to drain.
  return (e.deadline ?? e.at) - Math.min(0.001, (e.bytes ?? 0) / 1e8)
}
export function scheduleTakes(
  session: SampleSession,
  events: Onset[],
  windows: { start: number; end: number }[] = [],
) {
  if (!hasTakes()) return
  const queue: NonNullable<SampleSession['queue']> = new Map()
  session.queue = queue
  const due: Onset[] = []
  const last = new Map<string, { size: number; cut: number; item: Onset }>()
  const seen = new Set<string>()
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const bank = manifest![e.id]
    if (!bank?.cuts) continue
    const key = e.id + '/' + e.slot
    const stage = bank.cuts.findIndex(
      (n) => n >= Math.ceil(e.seconds * 44100) && n + 3072 < bank.zones[e.slot][1],
    )
    const cut = stage < 0 ? Infinity : bank.cuts[stage]
    const previous = last.get(key)
    if (previous && previous.cut >= cut) continue
    const lengths = bank.sizes?.[e.slot]
    const size =
      (stage < 0 ? lengths?.at(-1) : lengths?.[stage]) ??
      Math.ceil(Math.max(0.78, Math.min(4.5, e.seconds) + 0.1) * 15800)
    const deadline = windows.find((w) => w.end > e.at)?.start ?? e.at
    const bytes =
      Math.max(0, size - (previous?.size ?? 0)) + (seen.has(e.id) || stage < 0 ? 0 : (bank.setup ?? 0))
    if (stage >= 0) seen.add(e.id)
    const item: Onset = { ...e, bytes, deadline }
    if (previous && previous.item.deadline === deadline) {
      previous.item.seconds = e.seconds
      previous.item.bytes = (previous.item.bytes ?? 0) + bytes
      previous.cut = cut
      previous.size = size
    } else {
      last.set(key, { item, size, cut })
      due.push(item)
    }
  }
  // Register first-use extents before a foreground render can ask for
  // a shorter slice of the same onset. All consumers join the same job.
  for (const e of due) {
    const key = e.id + '/' + e.slot
    if (!queue.has(key)) queue.set(key, { seconds: e.seconds, uses: [] })
    queue.get(key)!.uses.push(e)
  }
  let index = 0
  const run = async () => {
    while (index < due.length && !session.signal?.aborted) {
      const e = due[index++]
      // The opening trace covers 30 seconds. Dropping the last ten
      // seconds here forced a cold chord fetch after the short windows.
      if ((e.deadline ?? e.at) >= 30) return
      try {
        // Do not request a longer tail while the attack it extends is
        // still in flight. Keep cut-aligned packets for delta assembly.
        await loadTake(e.id, e.slot, session, e.deadline, e.seconds)
      } catch {
        if (session.signal?.aborted) return
      }
    }
  }
  return {
    due,
    prime: async (through: number, budget: number) => {
      const targets: Promise<unknown>[] = []
      const reserved = new Set<string>()
      for (const e of due) {
        if ((e.deadline ?? e.at) < through) continue
        if ((e.deadline ?? e.at) > through + 0.01) break
        if ((e.bytes ?? Infinity) > budget || reserved.has(e.id + '/' + e.slot)) continue
        reserved.add(e.id + '/' + e.slot)
        budget -= e.bytes!
        targets.push(loadTake(e.id, e.slot, session, e.deadline, e.seconds))
      }
      await Promise.allSettled(targets)
      session.signal?.throwIfAborted()
    },
    start: (through: number) => {
      due.sort((a, b) => packetPriority(a) - packetPriority(b))
      while (index < due.length && (due[index].deadline ?? 0) < through) index++
      // Leave two request slots for the current render and keep the
      // link busy even while one packet waits for an earlier extension.
      for (let i = 0; i < 4; i++) void run()
    },
  }
}
async function decodeTake(
  id: string,
  slot: number,
  session: SampleSession,
  stage = '',
): Promise<AudioBuffer> {
  session.signal?.throwIfAborted()
  const { hash, zones, head, attacks, mid, bodies, cuts } = manifest![id]
  const path = '/takes/' + hash + '/' + id + '-' + slot
  const full = path + '.ogg'
  const middle = path + '-m3.ogg',
    startUrl = path + '-a2.ogg'
  // Midpoints are assembled locally. On a seek without an attack,
  // use the complete original, which can also satisfy shorter requests.
  const sliced = stage.startsWith('p') && cuts?.filter((n) => n + 3072 < zones[slot][1])
  const end = sliced ? Number(stage.slice(1)) : 0
  if (sliced && end && !pcm.has(full)) {
    for (const n of sliced) {
      if (n < end) continue
      const hit = pcm.get(path + '-p4-' + n + '.ogg')
      if (hit) {
        session.progress.cacheHits++
        return hit
      }
    }
  }
  if (pcm.has(full)) stage = ''
  else if (sliced) stage = end ? 'p' + end : ''
  else if (stage && pcm.has(middle)) stage = 'm'
  else if (stage === 'm' && !pcm.has(startUrl)) stage = ''
  const url =
    sliced && end && stage
      ? path + '-p4-' + end + '.ogg'
      : stage === 'a'
        ? startUrl
        : stage === 'm'
          ? middle
          : full
  const hit = pcm.get(url)
  if (hit) {
    session.progress.cacheHits++
    pcm.delete(url)
    pcm.set(url, hit)
    return hit
  }
  const [start, length] =
    sliced && end
      ? [zones[slot][0], end]
      : stage === 'a'
        ? [attacks![slot], head!]
        : stage === 'm'
          ? [bodies![slot], mid!]
          : zones[slot]
  const held = !stage && pcm.has(middle)
  const prefix = stage === 'a' ? undefined : pcm.get(held ? middle : startUrl)
  const attack = prefix && packed.get(prefix)
  const onset = session.onsets?.get(id + '/' + slot)
  const readFull = () => requestSample(full, session, onset)
  const request = sliced
    ? packets(path, id, sliced, end, session, onset)
    : attack
      ? requestSample(path + (held ? '-mf3.bin' : stage === 'm' ? '-am3.bin' : '-r2.bin'), session, onset)
          .then((data) => completeTake(attack, data))
          .catch((e) => {
            if (e instanceof MissingTake) return stage ? null : readFull()
            throw e
          })
      : requestSample(url, session, onset)
  const bytes = await request.catch((e) => {
    if ((stage || sliced) && e instanceof MissingTake) return null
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
    if (typeof caches !== 'undefined' && stage !== 'm' && !(sliced && end)) persist(url, bytes)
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
const clocks = new WeakMap<SampleProgress, { active: number; start: number }>()
// Cache Storage can queue behind writes for several seconds. A cold
// lookup must not monopolize every network slot while the audio clock runs.
const shelves = new WeakMap<SampleProgress, Promise<Cache>>()
async function cachedPacket(url: string, progress: SampleProgress) {
  let cache = shelves.get(progress)
  if (!cache) {
    cache = caches.open(shelf)
    shelves.set(progress, cache)
  }
  const pending = cache
    .then((c) => c.match(url))
    .then((r) => r?.arrayBuffer())
    .catch(() => undefined)
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return pending
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      pending,
      new Promise<undefined>((done) => {
        timeout = setTimeout(() => done(undefined), 80)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}
async function get(url: string, signal: AbortSignal, onset: number, progressInfo: SampleProgress) {
  await acquire(signal, onset)
  let timer: { active: number; start: number } | undefined
  try {
    if (url.startsWith('/takes/') && typeof caches !== 'undefined') {
      const cached = await cachedPacket(url, progressInfo)
      if (cached) return cached
    }
    signal.throwIfAborted()
    timer = clocks.get(progressInfo) ?? { active: 0, start: 0 }
    clocks.set(progressInfo, timer)
    if (!timer.active++) timer.start = performance.now()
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
          if (!sliced || !response.body) {
            const bytes = await response.arrayBuffer()
            progressInfo.networkBytes = (progressInfo.networkBytes ?? 0) + bytes.byteLength
            return bytes
          }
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
          progressInfo.networkBytes = (progressInfo.networkBytes ?? 0) + bytes.byteLength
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
    if (timer && !--timer.active)
      progressInfo.networkMs = (progressInfo.networkMs ?? 0) + performance.now() - timer.start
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

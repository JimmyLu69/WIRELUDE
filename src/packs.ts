import index from './pack-index.json'
import type { Lane } from './production.ts'
import type { phrased } from './players.ts'
export const packs = [
  'grand',
  'virtuosity',
  'upright',
  'danTranh',
  'folkHarp',
  'ocarina',
  'psaltery',
  'tenorRecorder',
  'tenorSax',
  'erhuCC0',
] as const
export type Pack = (typeof packs)[number]
export const packNames: Record<Pack, string> = {
  grand: 'Salamander Grand · 88 / 16',
  virtuosity: 'Virtuosity Drums',
  upright: 'Dark Black Bass',
  danTranh: 'Đàn tranh',
  folkHarp: 'Folk harp',
  ocarina: 'Ocarina',
  psaltery: 'Bowed psaltery',
  tenorRecorder: 'Tenor recorder',
  tenorSax: 'Tenor sax',
  erhuCC0: 'Erhu · 长弓 / 短弓 / 轻弓',
}
export const packSource: Record<Pack, Lane['source']> = {
  grand: 'piano',
  virtuosity: 'rustykit',
  upright: 'doubleBass',
  danTranh: 'harp',
  folkHarp: 'harp',
  ocarina: 'winds',
  psaltery: 'strings',
  tenorRecorder: 'winds',
  tenorSax: 'winds',
  erhuCC0: 'erhu',
}
export const packInfo = (name: Pack) => {
  const data = index[name]
  return {
    source: 'https://github.com/' + data.repo + '/tree/' + data.ref,
    license:
      name === 'erhuCC0'
        ? 'CC0 · Karoryfer Samples'
        : name === 'grand'
          ? 'CC BY 3.0 · Alexander Holm'
          : name === 'virtuosity'
            ? 'CC0 · Virtuosity Drums'
            : name === 'upright'
              ? 'CC0 · Karoryfer'
              : 'CC0 · Versilian Studios',
    count: data.files.length,
    bytes: data.files.reduce((s, a) => s + Number(a[2]), 0),
  }
}
type Performance = ReturnType<typeof phrased>[number]
type Hit = Omit<Performance, 'connected' | 'inhale' | 'bowDown' | 'pressure'> &
  Partial<Pick<Performance, 'connected' | 'inhale' | 'bowDown' | 'pressure'>>
type FileEntry = [string, string, number]
type Zone = { file: FileEntry; root: number; layer: number; role: string; mic: string }
const maps = new Map<Pack, Zone[]>()
const kits: Record<string, number> = {
  snare_center: 38,
  kick_snon: 36,
  hh_closed: 42,
  hh_half: 44,
  hh_open: 46,
  htom_center: 50,
  ltom_center: 45,
  crash_crash: 49,
  ride_ride: 51,
}
export function zones(pack: Pack) {
  if (!maps.has(pack)) {
    const map = (index[pack].files as FileEntry[]).map((file) => {
      const path = file[0],
        name = path.split('/').at(-1)!
      let root = 0,
        layer = 1,
        role = 'main',
        mic = ''
      if (pack === 'erhuCC0') {
        // Original samples use a different octave convention. D5 and A5 sound near D4 and A4.
        const hit = /erhu_([a-g]b?)(\d)_(stac|st|sus)_rr/.exec(name)!
        root =
          +hit[2] * 12 + ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'].indexOf(hit[1])
        role = hit[3] === 'sus' ? 'main' : hit[3] === 'stac' ? 'staccato' : 'soft'
      } else if (pack === 'virtuosity') {
        const m = /^([a-z]+)_(.*)_vl(\d+)/.exec(name)!
        mic = m[1]
        root = kits[m[2]]
        layer = root === 38 ? Math.ceil(+m[3] / 9) : +m[3]
      } else if (pack === 'grand' && name.startsWith('rel')) {
        role = 'release'
        root = 20 + Number(name.match(/\d+/)![0])
      } else if (name.startsWith('pedal')) {
        role = name[5] === 'D' ? 'down' : 'up'
        root = 60
      } else {
        // VCSL labels middle C as C3. The upright is transposing, sounding one octave below its labels.
        const m = /([A-G]#?)(\d)/.exec(pack === 'upright' ? name.toUpperCase() : name)!
        root =
          (Number(m[2]) + (pack === 'grand' ? 1 : pack === 'upright' ? 0 : 2)) * 12 +
          ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(m[1])
        if (pack === 'grand') {
          if (name.startsWith('harm'))
            role = name.startsWith('harmL')
              ? 'resonance'
              : name.startsWith('harmS')
                ? 'shortHarmonic'
                : 'harmonic'
          else layer = Number(name.match(/v(\d+)/)![1])
        } else {
          if (/_rel/.test(name)) role = 'release'
          else if (/Stac|_stac/.test(name)) role = 'staccato'
          else if (/_ghost/.test(name)) role = 'ghost'
          else if (/_Trem/.test(name)) role = 'tremolo'
          else if (/Vib|_vib/.test(name)) role = 'vibrato'
          else if (/Spic/.test(name)) role = 'spiccato'
          else if (/Pluck/.test(name)) role = 'pizzicato'
          const velocity = /_v[l]?(\d+)/.exec(name)
          const dynamic = /_(p|mp|mf|f|ff)_/.exec(name)
          if (velocity) layer = Number(velocity[1])
          else if (dynamic) layer = ['', 'p', 'mp', 'mf', 'f', 'ff'].indexOf(dynamic[1])
        }
      }
      if (!Number.isFinite(root) || !Number.isFinite(layer) || !root) throw Error('Invalid recording ' + name)
      return { file, root, layer, role, mic }
    })
    maps.set(pack, map)
  }
  return maps.get(pack)!
}
const cacheName = (p: Pack) => 'wirelude-tones-' + p + '-' + index[p].ref.slice(0, 10)
export function address(p: Pack, path: string) {
  return (
    'https://raw.githubusercontent.com/' +
    index[p].repo +
    '/' +
    index[p].ref +
    '/' +
    path.split('/').map(encodeURIComponent).join('/')
  )
}
const enabled = (p: Pack) => localStorage.getItem(cacheName(p)) === 'yes'
export function consent(p: Pack, on?: boolean) {
  if (on !== undefined) localStorage.setItem(cacheName(p), on ? 'yes' : 'no')
  return enabled(p)
}
export async function missingPack(p: Pack) {
  const cached = new Set((await (await caches.open(cacheName(p))).keys()).map((k) => k.url))
  return zones(p)
    .filter((z) => !cached.has(address(p, z.file[0])))
    .map((z) => z.file[0])
}
export async function installed(p: Pack) {
  return (await (await caches.open(cacheName(p))).keys()).length
}
const decoded = new Map<string, AudioBuffer>()
const calibration = new WeakMap<AudioBuffer, { start: number; trim: number }>()
// Preserve the recording's dynamics for velocity sets and the relative timing
// of multi-mic drums. Only the quiet single-layer winds and psaltery receive
// bounded make-up, measured from their actual attack.
function attackOffset(b: AudioBuffer) {
  const x = b.getChannelData(0),
    n = Math.min(x.length, Math.floor(0.04 * b.sampleRate))
  let peak = 0
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]))
  for (let i = 0; i < n; i++) if (Math.abs(x[i]) > peak * 0.12) return Math.max(0, i / b.sampleRate - 0.0006)
  return 0
}
function setup(p: Pack, b: AudioBuffer) {
  const found = calibration.get(b)
  if (found) return found
  let peak = 0
  const x = b.getChannelData(0),
    y = b.getChannelData(b.numberOfChannels - 1)
  const count = Math.min(x.length, b.sampleRate)
  for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(x[i]), Math.abs(y[i]))
  let pos = 0
  const slow = p === 'tenorRecorder' || p === 'psaltery'
  if (p !== 'virtuosity' && p !== 'grand') {
    while (pos < count && Math.max(Math.abs(x[pos]), Math.abs(y[pos])) < peak * (slow ? 0.084 : 0.027)) pos++
  }
  const start = Math.max(0, Math.min(slow ? 0.13 : 0.06, pos / b.sampleRate - (slow ? 0.012 : 0.003)))
  const trim = slow
    ? Math.min(15, Math.max(0.6, 0.31 / Math.max(0.01, peak)))
    : p === 'ocarina'
      ? Math.min(3, Math.max(0.64, 0.23 / Math.max(0.01, peak)))
      : p === 'tenorSax'
        ? 1.55
        : 1
  const setup = { start, trim }
  calibration.set(b, setup)
  return setup
}
export async function forgetPack(p: Pack) {
  consent(p, false)
  for (const [, sha] of index[p].files) decoded.delete(String(sha))
  await caches.delete(cacheName(p))
}
const waiting = new Map<string, Promise<ArrayBuffer>>()
export async function acquire(p: Pack, [path, hash, size]: FileEntry, signal?: AbortSignal) {
  const url = address(p, path)
  if (!waiting.has(hash))
    waiting.set(
      hash,
      (async () => {
        const cache = await caches.open(cacheName(p))
        const saved = await cache.match(url)
        if (saved) return saved.arrayBuffer()
        if (!enabled(p))
          throw Error(packNames[p] + ' · Enable on-demand recordings in the instrument library')
        const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal })
        if (!r.ok) throw Error('Could not load ' + path + ' · ' + r.status)
        const data = await r.arrayBuffer()
        if (data.byteLength !== size) throw Error('Incomplete sample ' + path)
        const header = new TextEncoder().encode('blob ' + size + '\0')
        const blob = new Uint8Array(size + header.length)
        blob.set(header)
        blob.set(new Uint8Array(data), header.length)
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', blob)), (x) =>
          x.toString(16).padStart(2, '0'),
        ).join('')
        if (digest !== hash || !enabled(p)) throw Error('Sample verification failed or download cancelled')
        await cache.put(url, new Response(data))
        return data
      })().finally(() => waiting.delete(hash)),
    )
  return waiting.get(hash)!
}
export async function install(p: Pack, progress: (n: number) => void, signal: AbortSignal) {
  consent(p, true)
  const jobs = zones(p).slice()
  let count = 0
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (jobs.length) {
        signal.throwIfAborted()
        const z = jobs.pop()!
        await acquire(p, z.file, signal)
        progress(++count)
      }
    }),
  )
}
function voiceRole(s: Hit['style']) {
  return s === 'mute'
    ? 'staccato'
    : s === 'natural' || s === 'sustain' || s === 'legato'
      ? 'main'
      : s === 'breath'
        ? 'vibrato'
        : s
}
const kitMap: Record<number, number> = {
  35: 36,
  36: 36,
  38: 38,
  40: 38,
  41: 45,
  42: 42,
  43: 45,
  44: 44,
  45: 45,
  46: 46,
  47: 45,
  48: 50,
  49: 49,
  50: 50,
  51: 51,
  57: 49,
  59: 51,
}
export function describePack(
  pack: Pack,
  lane: Lane,
  pitch = 60,
  style: Lane['style'] = 'natural',
  velocity = 0.7,
) {
  const rows = zones(pack),
    mains = rows.filter((r) => r.role === 'main')
  const roots = [...new Set(mains.map((r) => r.root))].sort((a, b) => a - b)
  const hit = {
    pitch,
    style: style === 'palmMute' ? ('mute' as const) : style,
    t: 0,
    v: velocity,
    length: 0.5,
    expression: undefined,
  }
  const hits = plan(pack, lane, hit, 0)
  const selected = hits[0]?.z
  const roles = [...new Set(rows.map((r) => r.role))]
  const fallback = selected?.role !== voiceRole(hit.style)
  const matching = rows.filter((r) => r.root === selected?.root && r.role === selected?.role)
  const alias = pack === 'virtuosity' && selected && kitMap[pitch] !== pitch
  const semis = selected && pack !== 'virtuosity' ? pitch - selected.root : 0
  const risk = !selected
    ? 'unmapped'
    : alias
      ? 'substitute'
      : Math.abs(semis) > 5
        ? 'extreme'
        : semis
          ? 'transposed'
          : 'native'
  const modeled = ['legato', 'breath', 'slide', 'hammer', 'pull', 'ghost', 'mute', 'palmMute'].includes(style)
  return {
    risk,
    range: [roots[0], roots.at(-1)],
    alternative:
      risk === 'extreme'
        ? Math.max(roots[0], Math.min(roots.at(-1)!, pitch + 12 * Math.round((selected.root - pitch) / 12)))
        : alias
          ? selected.root
          : !selected
            ? roots
            : null,
    transition: !selected || fallback ? 'unavailable' : modeled ? 'modeled' : 'none',
    library: {
      pack,
      source: packSource[pack],
      roots,
      roles,
      mics: [...new Set(mains.map((r) => r.mic).filter(Boolean))],
      recordings: rows.length,
    },
    pitch,
    requested: style,
    sample: selected?.role ?? null,
    root: selected?.root,
    transpose: pack === 'virtuosity' ? 0 : selected ? pitch - selected.root : null,
    method: !selected
      ? 'unavailable'
      : fallback || alias || risk === 'extreme'
        ? 'fallback'
        : modeled
          ? 'sample + model'
          : 'sample',
    reason: !selected
      ? 'Unmapped instrument. Choose one of the listed keys.'
      : alias
        ? 'Mapped within the same drum family'
        : risk === 'extreme'
          ? 'Extreme transposition changes formants and duration. Try octave displacement.'
          : fallback
            ? 'Requested zone absent, using nearest main'
            : modeled
              ? 'Articulation uses playback control, not a recorded transition'
              : undefined,
    layers: [...new Set(matching.map((z) => z.layer))].map((layer) => ({
      layer,
      roundRobins: matching.filter((z) => z.layer === layer && z.mic === selected?.mic).length,
    })),
    active: hits
      .filter((t) => t.z.role === selected?.role)
      .map((t) => ({ layer: t.z.layer, mic: t.z.mic, gain: t.level })),
  }
}
export function plan(p: Pack, lane: Lane, h: Hit, round: number) {
  const rows = zones(p)
  const kit = p === 'virtuosity',
    piano = p === 'grand'
  const hits: { z: Zone; level: number; delay: number; gate: number; rate: number }[] = []
  function use(role: string, level: number, delay = 0, gate = h.length, root = h.pitch) {
    const possible = rows.filter((z) => z.role === role)
    if (!possible.length || level <= 0.0001) return false
    const key = possible.reduce(
      (a, z) => (Math.abs(z.root - root) < Math.abs(a - root) ? z.root : a),
      possible[0].root,
    )
    const pitched = possible.filter((z) => z.root === key)
    const layers = [...new Set(pitched.map((z) => z.layer))].sort((a, b) => a - b)
    const index = Math.max(0, Math.min(layers.length - 1, h.v * layers.length - 0.5)),
      base = Math.floor(index)
    const choices = layers.slice(base, base + 2)
    for (const [i, value] of choices.entries()) {
      const group = pitched.filter((z) => z.layer === value)
      const gain =
        level *
        (choices.length === 1
          ? 1
          : i
            ? Math.sin(((index - base) * Math.PI) / 2)
            : Math.cos(((index - base) * Math.PI) / 2))
      if (gain < 1e-4) continue
      for (const mic of new Set(group.map((z) => z.mic))) {
        const pool = group.filter((z) => z.mic === mic)
        const z = pool[round % pool.length]
        const mix =
          mic === 'room'
            ? lane.room
            : mic === 'oh'
              ? (lane.overhead ?? 0.5)
              : mic
                ? (lane.closeMic ?? 1) * (1 - (lane.bleed ?? 0.1) * 0.35)
                : 1
        if (mix > 0)
          hits.push({ z, level: gain * mix, delay, gate, rate: kit ? 1 : 2 ** ((root - key) / 12) })
      }
    }
    return true
  }
  const art = voiceRole(h.style)
  const pedal = piano ? (h.pedal ?? lane.pedal) : 0
  if (kit && kitMap[h.pitch] === undefined) return hits
  const key = kit ? kitMap[h.pitch] : h.pitch
  const sustain = kit ? 10 : h.length + (h.damper ?? pedal ** 1.6 * 2.4)
  const gain = h.style === 'breath' ? 0.82 : h.style === 'legato' ? 0.94 : 1
  if (kit && key === 46 && lane.openness != null) {
    const x = 2 * lane.openness,
      phase = ((x % 1) * Math.PI) / 2,
      keys = [42, 44, 46]
    use('main', gain * Math.cos(phase), 0, sustain, keys[Math.floor(x)])
    if (x % 1) use('main', gain * Math.sin(phase), 0, sustain, keys[Math.ceil(x)])
  } else if (!use(art, gain, 0, sustain, key)) use('main', gain, 0, sustain, key)
  if (!kit && !lane.releaseSample) use('release', lane.noise * (1 - 0.6 * pedal), h.length, 0.9)
  if (piano && pedal) {
    use(h.length < 0.14 ? 'shortHarmonic' : 'resonance', (lane.resonance ?? 0.14) * pedal, 0, sustain)
    if (round === 0) use('down', lane.noise * pedal * 0.5, 0, 0.8, 60)
  }
  return hits
}
export async function renderPack(lane: Lane, notes: Hit[], frames: number, rate: number) {
  const output = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: rate })
  const pack = lane.pack!
  const counters = new Map<number, number>()
  const sets = notes.map((h) => {
    const key = pack === 'virtuosity' ? (kitMap[h.pitch] ?? h.pitch) : h.pitch
    const n = counters.get(key) ?? 0
    counters.set(key, n + 1)
    return plan(pack, lane, h, n)
  })
  if (pack === 'grand' && (lane.pedal || lane.pedalCurve?.some((point) => point.value > 0)) && notes.length) {
    const last = notes.reduce(
        (last, h, i) => (h.t + h.length > notes[last].t + notes[last].length ? i : last),
        0,
      ),
      up = zones(pack).find((z) => z.role === 'up')
    if (up)
      sets[last].push({
        z: up,
        delay: notes[last].length,
        gate: 1,
        rate: 1,
        level: lane.noise * (notes[last].pedal ?? lane.pedal) * 0.5,
      })
    let down = false
    for (const set of sets)
      for (const item of set)
        if (item.z.role === 'down') {
          if (down) item.level = 0
          down = true
        }
  }
  // Decode short batches. The release tail of each batch overlaps the next.
  // The compressed cache is persistent. Decoded pages have an independent LRU.
  let nextHat = Infinity
  for (let i = notes.length - 1; i >= 0; i--)
    if (pack === 'virtuosity' && [42, 44, 46].includes(notes[i].pitch)) {
      for (const item of sets[i]) item.gate = Math.min(item.gate, Math.max(0, nextHat - notes[i].t))
      nextHat = notes[i].t
    }
  for (let first = 0; first < notes.length;) {
    let end = first + 1
    while (end < notes.length && end < first + 12 && notes[end].t < notes[first].t + 3) end++
    const group = notes.slice(first, end)
    const start = Math.max(0, Math.floor(Math.min(...group.map((h) => h.t)) * rate))
    if (start >= frames || group.every((h) => h.t < 0)) {
      first = end
      continue
    }
    const stop = Math.min(
      frames,
      Math.ceil(
        rate *
          Math.max(
            ...group.map(
              (h, j) => h.t + Math.max(0.01, ...sets[first + j].map((t) => t.gate + t.delay + 0.66)),
            ),
          ),
      ),
    )
    const ctx = new OfflineAudioContext(2, Math.max(1, stop - start), rate)
    const out = ctx.destination
    const unique = [
      ...new Map(
        sets
          .slice(first, end)
          .flat()
          .map((item) => [item.z.file[1], item.z]),
      ).values(),
    ]
    const buffers = new Map<string, AudioBuffer>()
    let bytes = 0
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (unique.length) {
          const { file } = unique.pop()!
          const id = file[1]
          const b = decoded.get(id) ?? (await ctx.decodeAudioData((await acquire(pack, file)).slice(0)))
          bytes += b.length * b.numberOfChannels * 4
          if (bytes > 512 * 1024 * 1024) throw Error('Split long sampled phrases into shorter clips')
          buffers.set(id, b)
          if (b.duration <= 15) {
            decoded.delete(id)
            decoded.set(id, b)
            while (decoded.size > 32) decoded.delete(decoded.keys().next().value!)
          }
        }
      }),
    )
    for (let i = first; i < end; i++) {
      const h = notes[i],
        hat = pack === 'virtuosity' && [42, 44, 46].includes(h.pitch)
      if (h.t < 0) continue
      if ((h.inhale || h.style === 'breath') && packSource[pack] === 'winds') {
        const air = ctx.createBufferSource(),
          noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.16), ctx.sampleRate)
        let seed = i + 11
        const x = noise.getChannelData(0)
        for (let k = 0; k < x.length; k++)
          x[k] =
            ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) / 2147483648) *
            Math.exp((-k / ctx.sampleRate) * 26) *
            lane.noise *
            h.v *
            0.25
        const band = ctx.createBiquadFilter()
        band.type = 'bandpass'
        band.frequency.value = 2450
        air.buffer = noise
        air.connect(band).connect(out)
        air.start(Math.max(0, h.t - start / ctx.sampleRate - (h.inhale ? 0.05 : 0)))
      }
      for (const { z, delay, level, rate, gate } of sets[i]) {
        const src = ctx.createBufferSource(),
          amp = ctx.createGain()
        src.buffer = buffers.get(z.file[1])!
        src.playbackRate.value = rate
        if (pack === 'erhuCC0' && lane.bendCents) {
          const time = Math.max(0, h.t - start / ctx.sampleRate + delay)
          src.detune.setValueAtTime(-lane.bendCents, time)
          src.detune.linearRampToValueAtTime(0, time + Math.min(0.17, gate * 0.6))
        }
        const cal = setup(pack, src.buffer)
        const wind = packSource[pack] === 'winds' && z.role !== 'release'
        const connected = wind && h.connected && notes[i - 1]
        const span = connected ? Math.abs(h.pitch - connected.pitch) : 0
        const transition = Math.min(gate * 0.4, 0.022 + span * 0.003)
        const distance = pack === 'virtuosity' ? (lane.micAlign ?? 0) * attackOffset(src.buffer) : 0
        const time = Math.max(0, h.t - start / ctx.sampleRate + delay),
          g =
            10 ** ((h.trimDb ?? 0) / 20) *
            cal.trim *
            level *
            (pack === 'virtuosity' ? 0.32 : 0.58) *
            h.v ** 0.65
        amp.gain.value = g
        if (connected) {
          amp.gain.setValueAtTime(0, time)
          amp.gain.setTargetAtTime(g, time, transition * 0.28)
        } else if (h.style === 'legato' || cal.start > 0) {
          amp.gain.setValueAtTime(0, time)
          amp.gain.linearRampToValueAtTime(
            g,
            time + Math.min(gate * 0.5, h.style === 'legato' ? 0.028 : 0.002),
          )
        }

        const color = ctx.createBiquadFilter()
        color.frequency.value = 19000
        const prev = notes[i - 1]
        if (
          h.connected !== false &&
          prev &&
          h.t > prev.t &&
          h.t <= prev.t + prev.length + 0.14 &&
          ['legato', 'slide', 'hammer', 'pull'].includes(h.style) &&
          z.role !== 'release'
        ) {
          const glide =
            lane.glideMs != null
              ? lane.glideMs * 0.001
              : h.style === 'slide'
                ? 0.115
                : h.style === 'legato'
                  ? 0.045
                  : 0.015
          const limit = h.style === 'slide' ? 1200 : 170
          src.detune.setValueAtTime(Math.max(-limit, Math.min(limit, (prev.pitch - h.pitch) * 100)), time)
          src.detune.linearRampToValueAtTime(0, time + Math.min(gate * 0.6, glide))
        }
        if (connected) {
          // A short dip during a change of fingering, with a continuous air column.
          color.frequency.setValueAtTime(Math.max(1100, 3800 - span * 120), time)
          color.frequency.exponentialRampToValueAtTime(11500, time + transition)
        } else if (h.style === 'breath' || (wind && h.inhale)) {
          color.frequency.setValueAtTime(1300, time)
          color.frequency.exponentialRampToValueAtTime(9000, time + 0.068)
        }
        for (const point of h.expression ?? []) {
          if (point.at >= gate) continue
          const t = time + point.at
          src.detune.setTargetAtTime(point.bend * 100, t, 0.004)
          amp.gain.setTargetAtTime(g * (0.65 + 0.65 * point.pressure), t, 0.009)
          color.frequency.setTargetAtTime(620 + point.tone * 16600, t, 0.009)
        }
        const next = notes[i + 1]
        const link = wind && next?.connected && z.role !== 'release'
        if (link) {
          const at = Math.max(time + 0.001, time + next.t - h.t)
          amp.gain.setTargetAtTime(0, at, 0.012)
          src.detune.setTargetAtTime(
            Math.max(-110, Math.min(110, (next.pitch - h.pitch) * 22)),
            Math.max(time, at - 0.018),
            0.014,
          )
        } else
          amp.gain.setTargetAtTime(
            0,
            time + gate,
            pack === 'grand' ? 0.1 : hat ? 0.006 : wind && next?.inhale ? 0.014 : 0.04,
          )
        src.connect(color).connect(amp).connect(out)
        src.start(time, Math.min(src.buffer.duration * 0.25, cal.start + distance + (connected ? 0.016 : 0)))
        src.stop(time + gate + 0.65)
      }
    }
    const batch = await ctx.startRendering()
    for (let ch = 0; ch < 2; ch++) {
      const x = batch.getChannelData(ch),
        dst = output.getChannelData(ch)
      for (let i = 0; i < x.length; i++) dst[start + i] += x[i]
    }
    first = end
  }
  return output
}

import {
  sharedDecode,
  loadZones,
  MissingTake,
  loadTake,
  hasTakes,
  requestSample,
  type SampleSession,
} from './sample-stream.ts'
import extra from './articulations.json'
import { sustainOffset, takeOrdinal } from './types.ts'
import { catalog } from './acoustic-catalog.ts'
import {
  bank,
  choice,
  control,
  detune,
  gain,
  gate,
  clip,
  random,
  mono,
  hz,
  oscillator,
} from './voices-tools.ts'
import { phrase, phrasing } from './voices-regions.ts'
import type { ModuleSpec, Unit } from './patchTypes.ts'

export const instruments = [
  'Upright piano',
  'Double bass',
  'Solo violin',
  'Cello section',
  'Flute',
  'Concert harp',
  'Violin section',
  'Pizzicato cellos',
  'Clarinet',
  'Trumpet',
]
export const acousticSpec: ModuleSpec = {
  name: 'Acoustic instruments',
  group: 'Synths',
  inputs: ['events'],
  description: 'Play stereo recordings with velocity layers, alternating takes and looped sustains.',
  params: {
    instrument: choice('Instrument', instruments),
    level: control('Level', 0.74),
    detune,
    attack: control('Attack', 0.002, 0.001, 0.5, 0.001, 's'),
    release: control('Release', 0.34, 0.01, 3, 0.01, 's'),
    curve: control('Velocity curve', 1, 0.3, 2.5, 0.01),
    dynamics: control('Dynamics', 0.83),
    cutoff: control('Cutoff', 16400, 280, 20000, 1, 'Hz'),
    tone: control('Tone', 0, -18, 12, 0.1, 'dB'),
    alternate: choice('Round robin', ['Off', 'On'], 1),
    loop: choice('Sustain loop', ['Off', 'On'], 1),
    ...phrasing,
    releaseSound: control('Release noise', 0),
    bow: choice('Bowing', ['Off', 'Détaché', 'Spiccato', 'Tremolo']),
    friction: control('Bow pressure', 0.45),
    bowRate: control('Bow rate', 7, 2, 16, 0.1, 'Hz'),
  },
  modulatable: ['level', 'detune', 'cutoff', 'tone'],
}

const entries = [...catalog, ...extra]
const sources = entries.map(({ id, zones }, index) => {
  const byKey = new Map<number, { root: number; layer: number; take: number; tune: number; slot: number }[]>()
  for (const [slot, [root, layer, take]] of zones.entries()) {
    const all = byKey.get(root) ?? []
    all.push({ root, layer, take, tune: extra[index - catalog.length]?.tuning[slot] ?? 0, slot })
    byKey.set(root, all)
  }
  return { id, byKey, roots: [...byKey.keys()] }
})
export function acousticRoot(index: number, pitch: number) {
  return sources[index].roots.reduce((a, b) => (Math.abs(b - pitch) < Math.abs(a - pitch) ? b : a))
}
// Reserve the release overlap before a non-looped stroke runs out of PCM.
// Use the shortest take at this root so RR, tuning and a positive bend are safe.
export function strokeDuration(index: number, pitch: number, bend: number) {
  const root = acousticRoot(index, pitch)
  const entry = entries[index]
  const lengths = sources[index].byKey
    .get(root)!
    .map((z) => entry.zones[z.slot][4] / 44100 / 2 ** ((pitch - root + bend + z.tune / 100) / 12))
  return Math.max(0.035, Math.min(2.75, Math.min(...lengths) - 0.18))
}
export function acousticTakes(index: number, pitch: number, velocity: number, turn: number) {
  const { id, byKey } = sources[index]
  const root = acousticRoot(index, pitch)
  const group = byKey.get(root)!
  const layers = [...new Set(group.map((z) => z.layer))].sort((a, b) => a - b)
  const at = clip((velocity - 0.2) / 0.73, 0, 1) * (layers.length - 1)
  return layers.flatMap((layer, i) => {
    const distance = Math.abs(i - at)
    if (distance >= 1) return []
    const picks = group.filter((z) => z.layer === layer)
    const pick = picks[turn % picks.length]
    return [
      {
        ...pick,
        id,
        local: group.indexOf(pick),
        cycle: picks.length,
        order: 1 + (turn % picks.length),
        weight: Math.cos((distance * Math.PI) / 2),
        cents: (pitch - root) * 100 + pick.tune,
      },
    ]
  })
}
type Zone = {
  root: number
  layer: number
  take: number
  buffer: AudioBuffer
  loopStart: number
  loopEnd: number
}
type SetOfNotes = Map<number, Zone[]>
const prepared = new WeakMap<BaseAudioContext, Map<number, SetOfNotes>>()
const cache = new Map<number, SetOfNotes>()
const pending = new Map<number, Promise<SetOfNotes>>()
async function load(index: number, session?: SampleSession) {
  const entry = entries[index]
  if (!entry) throw Error('Invalid instrument')
  const data = document.getElementById('instrument-' + entry.id)?.textContent
  let bytes: ArrayBuffer
  if (data) {
    const raw = atob(data)
    const array = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i)
    bytes = array.buffer
  } else if (session) {
    bytes = await requestSample('/instruments/' + entry.id + '.ogg', session)
  } else {
    const response = await fetch('/instruments/' + entry.id + '.ogg')
    if (!response.ok) throw Error('Recording unavailable')
    bytes = await response.arrayBuffer()
  }
  // Keep the samples at the encoded rate. Resampling happens once on playback.
  const rate = 44100
  const full = await new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes)
  const notes: SetOfNotes = new Map()
  if (full.numberOfChannels !== 2) throw Error('Invalid recording')
  for (const [root, layer, take, start, length, from, to] of entry.zones) {
    if (start + length > full.length) throw Error('Incomplete recording')
    // Isolate each take so pitch bends and fast retriggers never reach a neighbouring note.
    const buffer = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate })
    for (let channel = 0; channel < 2; channel++)
      buffer.getChannelData(channel).set(full.getChannelData(channel).subarray(start, start + length))
    const group = notes.get(root) ?? []
    group.push({ root, layer, take, buffer, loopStart: from / rate, loopEnd: to / rate })
    notes.set(root, group)
  }
  return notes
}

// A partial bank belongs only to this render. Keep original zone indexes so that
// the playback and trace selectors use the same layers and alternates.
export async function prepareSelected(
  ctx: BaseAudioContext,
  index: number,
  slots: Map<number, number>,
  session: SampleSession,
  needed?: Map<number, number>,
) {
  const { id, zones } = entries[index]
  if (cache.has(index) || !hasTakes(id)) return prepareAcoustic(ctx, index, session)
  const notes: SetOfNotes = new Map()
  try {
    await loadZones(session, id, (s) =>
      Promise.all(
        Array.from(slots, async ([slot, t]) => {
          const [root, layer, take, , , from, to] = zones[slot]
          const buffer = await loadTake(id, slot, s, t, needed?.get(slot))
          const local = sources[index].byKey.get(root)!.findIndex((x) => x.slot === slot)
          const group = notes.get(root) ?? []
          group[local] = { root, layer, take, buffer, loopStart: from / 44100, loopEnd: to / 44100 }
          notes.set(root, group)
        }),
      ),
    )
  } catch (e) {
    session.signal?.throwIfAborted()
    if (!(e instanceof MissingTake)) throw e
    return prepareAcoustic(ctx, index, session)
  }
  const map = prepared.get(ctx) ?? new Map()
  map.set(index, notes)
  prepared.set(ctx, map)
}
const loadOnce = sharedDecode(load)
export async function prepareAcoustic(ctx: BaseAudioContext, index: number, session?: SampleSession) {
  let map = prepared.get(ctx)
  if (!map) {
    map = new Map()
    prepared.set(ctx, map)
  }
  if (map.has(index)) return map.get(index)!
  let loaded = cache.get(index)
  if (!loaded && session) loaded = await loadOnce(index, session)
  if (!loaded) {
    let promise = pending.get(index)
    if (!promise) {
      promise = load(index).finally(() => pending.delete(index))
      pending.set(index, promise)
    }
    loaded = await promise
  }
  cache.delete(index)
  cache.set(index, loaded)
  if (cache.size > 3) cache.delete(cache.keys().next().value!)
  map.set(index, loaded)
  return loaded
}

// Running voices retain their own buffers. Keep only the banks required by
// the next patch in a long-lived AudioContext. The shared cache is bounded.
export function releaseAcoustic(ctx: BaseAudioContext, keep: Set<number>) {
  const current = prepared.get(ctx)
  if (current) for (const i of current.keys()) if (!keep.has(i)) current.delete(i)
}
export function acousticReady(index: number) {
  return cache.has(index)
}
export function supportsBow(index: number) {
  return [1, 2, 3, 6].includes(index)
}
export function preloadAcoustic(index: number) {
  return prepareAcoustic(new OfflineAudioContext(2, 1, 44100), index)
}
export function acousticInfo(index: number) {
  const zones = entries[index].zones
  const keys = [...new Set(zones.map((z) => z[0]))]
  const layers = Math.max(
    ...keys.map((key) => new Set(zones.filter((z) => z[0] === key).map((z) => z[1])).size),
  )
  return {
    keys,
    count: zones.length,
    layers,
    alternate: zones.some((z) => z[2] > 1),
    loop: zones.some((z) => z[6] > 0),
  }
}
export function createAcoustic(ctx: BaseAudioContext, p: Record<string, number>): Unit {
  const notes = prepared.get(ctx)?.get(p.instrument)
  if (!notes) throw Error('Load the instrument before playing')
  const { play, unit, gesture, onRelease, dc, output, params } = bank(ctx, p.level)
  const fine = dc(p.detune, 'detune')
  const filter = ctx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.frequency.value = p.cutoff
  filter.Q.value = -3
  const shelf = ctx.createBiquadFilter()
  shelf.type = 'highshelf'
  shelf.frequency.value = 2250
  shelf.gain.value = p.tone
  shelf.connect(filter).connect(output)
  params.cutoff = filter.frequency
  params.tone = shelf.gain
  const counts = new Map<number, number>()
  const transition = phrase(ctx, p)
  const bow = supportsBow(p.instrument) ? p.bow || 0 : 0
  const noise = random(317)
  const friction = bow ? mono(ctx, 0.37, () => noise()) : undefined
  return unit((t, length, pitch, strength, note) => {
    if (bow === 2) length = Math.min(0.14, length)
    else if (bow === 1) length = Math.min(length * 0.8, Math.max(0.12, length - 0.055))
    const link = transition(t, length, pitch)
    const release = bow === 2 ? Math.min(p.release, 0.085) : bow === 1 ? Math.min(0.15, p.release) : p.release
    const root = acousticRoot(p.instrument, pitch)
    const zones = notes.get(root)!
    const velocity = strength ** p.curve
    const take = note?.[takeOrdinal] ?? counts.get(root) ?? 0
    if (p.alternate) counts.set(root, take + 1)
    const voice = gesture(t, length + release, shelf, note)
    const amp = gate(ctx, t, length, velocity ** p.dynamics, link.join ? 0.003 : p.attack, release)
    const amplitude = gain(ctx, 10 ** ((note?.trimDb ?? 0) / 20) * (bow === 3 ? 0.67 : 1))
    amp.connect(amplitude).connect(link.fader).connect(voice.input)
    if (friction) {
      const src = ctx.createBufferSource(),
        resin = ctx.createBiquadFilter()
      src.buffer = friction
      src.loop = true
      resin.type = 'bandpass'
      resin.Q.value = 0.8
      resin.frequency.value = Math.min(7600, 600 + hz(pitch) * 3 + p.friction * 1900)
      const scrape = gain(ctx, 0)
      scrape.gain.setValueAtTime(0.032 * p.friction, t)
      scrape.gain.setTargetAtTime(0.005 * p.friction, t + 0.012, 0.046)
      src.connect(resin).connect(scrape).connect(amp)
      play(src, t, t + length + release)
      if (bow === 3) {
        const motion = oscillator(ctx, p.bowRate)
        motion.connect(gain(ctx, 0.3)).connect(amplitude.gain)
        play(motion, t, t + length + release)
      }
    }
    // A filtered, rapidly decaying excitation models the key and damper contact.
    // It is scheduled on actual key-up (or pedal-up), never at live note-on.
    function keyOff(at: number) {
      if (!p.releaseSound) return
      const rng = random(142 + root),
        f = 95 + Math.min(670, hz(pitch) * 0.8)
      const click = ctx.createBufferSource()
      click.buffer = mono(
        ctx,
        0.108,
        (s) =>
          p.releaseSound *
          10 ** ((note?.trimDb ?? 0) / 20) *
          (0.3 + 0.7 * velocity) *
          Math.min(1, s * 1500) *
          (Math.sin(2 * Math.PI * s * f) * Math.exp(-65 * s) * 0.1 + rng() * Math.exp(-150 * s) * 0.13),
      )
      click.connect(shelf)
      play(click, at, at + 0.108)
    }
    const live = onRelease((at) => {
      link.release(at)
      keyOff(at)
      if (at >= t + length) return 0.005
      amp.gain.cancelAndHoldAtTime(at)
      amp.gain.setTargetAtTime(0, at, release / 6)
      amp.gain.setValueAtTime(0, at + release)
      return release
    })
    if (!live) keyOff(t + length)
    for (const selected of acousticTakes(p.instrument, pitch, velocity, take)) {
      const z = zones[selected.local]
      const src = ctx.createBufferSource()
      src.buffer = z.buffer
      src.playbackRate.value = 2 ** (selected.cents / 1200)
      link.tune(src)
      if (p.loop && z.loopEnd > 0) {
        src.loop = true
        src.loopStart = z.loopStart
        src.loopEnd = z.loopEnd
      }
      fine.connect(src.detune)
      voice.cents.connect(src.detune)
      src.connect(gain(ctx, selected.weight)).connect(amp)
      let offset = link.join ? Math.min(0.07, z.buffer.duration * 0.12) : bow === 2 ? 0.01 : 0
      if (note?.[sustainOffset]) {
        offset += note[sustainOffset]! * src.playbackRate.value
        if (src.loop && offset >= src.loopEnd)
          offset = src.loopStart + ((offset - src.loopStart) % (src.loopEnd - src.loopStart))
        else if (!src.loop && offset >= z.buffer.duration) {
          fine.disconnect(src.detune)
          src.disconnect()
          continue
        }
      }
      play(src, t, t + length + release, offset || undefined, () => fine.disconnect(src.detune))
    }
  })
}

export const acousticPresets: Record<string, Record<string, number>> = {
  'Studio upright': { instrument: 0 },
  'Soft felt': {
    instrument: 0,
    tone: -11,
    cutoff: 5300,
    attack: 0.005,
    curve: 1.65,
    release: 0.56,
    level: 0.93,
  },
  'Concert bright': { instrument: 0, tone: 3.4, curve: 0.63, dynamics: 0.88, level: 0.62, release: 0.56 },
  'Upright bass': { instrument: 1, release: 0.24, level: 0.95 },
  'Bowed solo': { instrument: 2, release: 0.33, level: 0.48 },
  'Cello section': { instrument: 3, attack: 0.035, release: 0.52, level: 0.52 },
  'Silver flute': { instrument: 4, release: 0.18, level: 0.57 },
  'Concert harp': { instrument: 5, release: 1.35, level: 0.93 },
  'Chamber violins': { instrument: 6, attack: 0.088, release: 0.65, level: 0.58 },
  'Cello pizzicato': { instrument: 7, release: 0.55, level: 0.98 },
  'Solo clarinet': { instrument: 8, release: 0.14, level: 0.56 },
  'Brass solo': { instrument: 9, release: 0.2, level: 0.49 },
}

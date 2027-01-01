import {
  sharedDecode,
  loadZones,
  MissingTake,
  loadTake,
  hasTakes,
  requestSample,
  type SampleSession,
} from './sample-stream.ts'
import catalog from './recorded.json'
import type { Lane } from './production.ts'
import type { phrased } from './players.ts'

type Bank = keyof typeof catalog
type Zone = [number, number, number, string, number, number]
const decoded = new Map<Bank, Promise<AudioBuffer>>()
const sr = 44100
async function load(id: Bank, session?: SampleSession) {
  const data = document.getElementById('instrument-' + id)?.textContent
  let bytes: ArrayBuffer
  if (data) {
    const raw = atob(data),
      x = new Uint8Array(raw.length)
    for (let i = 0; i < x.length; i++) x[i] = raw.charCodeAt(i)
    bytes = x.buffer
  } else if (session) {
    bytes = await requestSample('/instruments/' + id + '.ogg', session)
  } else {
    const r = await fetch('/instruments/' + id + '.ogg')
    if (!r.ok) throw Error('Missing recordings for ' + id)
    bytes = await r.arrayBuffer()
  }
  const all = await new OfflineAudioContext(2, 1, sr).decodeAudioData(bytes)
  if (all.numberOfChannels !== 2 || (catalog[id] as Zone[]).some((z) => z[4] + z[5] > all.length))
    throw Error('Incomplete recording')
  return all
}
const loadOnce = sharedDecode(load)
export async function recordedPlayer(
  ctx: OfflineAudioContext,
  lane: Lane,
  destination: AudioNode,
  session?: SampleSession,
  events?: ReturnType<typeof phrased>,
) {
  if (lane.bank || !Object.hasOwn(catalog, lane.source)) return
  const id = lane.source as Bank,
    kit = id === 'rustykit',
    piano = id === 'feltkeys'
  const full = async () => {
    if (!decoded.has(id) && session) {
      const audio = await loadOnce(id, session)
      decoded.set(id, Promise.resolve(audio))
    }
    if (!decoded.has(id))
      decoded.set(
        id,
        load(id).catch((e) => {
          decoded.delete(id)
          throw e
        }),
      )
    return (await decoded.get(id))!
  }
  let buffer: AudioBuffer | undefined, slices: Map<number, AudioBuffer> | undefined
  let collecting = false
  const requested = new Map<number, number>()
  const extent = new Map<number, number>()
  const rows = catalog[id] as Zone[]
  const zones = new Map<string, Zone[]>()
  for (const row of rows) {
    const key = [row[0], row[1], row[3]].join('-')
    if (!zones.has(key)) zones.set(key, [])
    zones.get(key)!.push(row)
  }
  const counters = new Map<string, number>()
  const roots = Array.from(new Set(rows.map((r) => r[0])))
  const hats: GainNode[] = []
  const playNote = (h: ReturnType<typeof phrased>[number], previous: number, elapsed = 0) => {
    const { t, pitch, style, v, length } = h
    const target =
      kit && pitch === 46 && lane.openness != null
        ? lane.openness < 0.22
          ? 42
          : lane.openness < 0.58
            ? 44
            : 46
        : pitch
    const root = roots.reduce((a, b) => (Math.abs(a - target) <= Math.abs(b - target) ? a : b))
    const speed = kit ? 1 : 2 ** ((pitch - root) / 12)
    const layers = kit ? 3 : piano ? 2 : id === 'pickedbass' ? 5 : 4
    const vel =
      style === 'pop' || style === 'slap'
        ? 1
        : style === 'finger'
          ? v * 0.72
          : style === 'ghost'
            ? v * 0.28
            : style === 'mute'
              ? v * 0.56
              : v
    const gate = kit ? 4 : length + (piano ? (h.damper ?? lane.pedal * 1.75) : 0)
    if (kit && t >= 0 && [42, 44, 46].includes(root)) {
      for (const gain of hats) gain.gain.setTargetAtTime(0, t, 0.006)
      hats.length = 0
    }
    const decay =
      style === 'mute' ? 0.013 : piano ? 0.086 + (lane.touch ?? 0) * 0.075 * (h.pedal ?? 0) ** 2 : 0.044
    const mix = (mic: string, l: number, gain: number, off = false) => {
      if (gain < 0.0001) return
      const key = [root, l, mic].join('-')
      const matches = zones.get(key)
      if (!matches?.length) return
      const seq = counters.get(key) ?? 0
      counters.set(key, seq + 1)
      if (t < 0 && !elapsed) return
      const [, , , , start, count] = matches[seq % matches.length]
      // Resuming an archtop skips only the expired attack. Keep the release
      // sample at its original time, even if the main take already ended.
      const skipped = off ? 0 : elapsed * speed
      if (skipped >= count / sr) return
      const slot = rows.indexOf(matches[seq % matches.length])
      const at = t + (off ? gate : 0)
      if (at >= ctx.length / ctx.sampleRate) return
      if (collecting) {
        if (!requested.has(slot)) requested.set(slot, at)
        const bend =
          (style === 'harmonic' || lane.glideMs || ['hammer', 'pull', 'slide'].includes(style) ? 2 : 1.15) *
          2 **
            ((Math.abs(lane.bendCents ?? 0) / 100 +
              (h.expression?.reduce((a, b) => Math.max(a, Math.abs(b.bend)), 0) ?? 0)) /
              12)
        // After 17 time constants the release is below -147 dB.
        const time = Math.min(ctx.length / ctx.sampleRate - at, off || kit ? Infinity : gate + 17 * decay)
        extent.set(slot, Math.max(extent.get(slot) ?? 0, 0.04 + Math.max(0, time) * speed * bend))
        return
      }
      const src = ctx.createBufferSource(),
        amp = ctx.createGain()
      src.buffer = slices ? slices.get(slot)! : buffer!
      const when =
        t + (off ? gate : elapsed) + (kit && mic === 'overhead' ? 0.002 * (1 - (lane.micAlign ?? 1)) : 0)
      src.playbackRate.value =
        speed *
        (kit && !off && root <= 40 ? 1 + 0.23 * ((lane.shell ?? 0.5) - 0.5) : 1) *
        (1 + (kit && !off ? (lane.touch ?? 0) * (h.limb ?? 0) * 0.005 : 0)) *
        (style === 'harmonic' && !off ? 2 : 1)
      if (!off && !piano && !kit && lane.bendCents) {
        src.detune.setValueAtTime(0, when)
        src.detune.linearRampToValueAtTime(lane.bendCents, when + Math.min(0.12, gate * 0.55))
        src.detune.linearRampToValueAtTime(0, when + gate)
      }
      if (!off && !kit && previous && (['hammer', 'pull', 'slide'].includes(style) || !!lane.glideMs)) {
        src.playbackRate.setValueAtTime(
          speed * 2 ** (Math.max(-12, Math.min(12, previous - pitch)) / 12),
          when,
        )
        src.playbackRate.exponentialRampToValueAtTime(
          speed,
          when + Math.min(gate * 0.8, (lane.glideMs ?? (style === 'slide' ? 94 : 18)) * 0.001),
        )
      }
      if (!kit && !off && style === 'vibrato') {
        const osc = ctx.createOscillator(),
          depth = ctx.createGain()
        osc.frequency.value = 5.4
        depth.gain.setValueAtTime(0, when)
        depth.gain.linearRampToValueAtTime(19, when + Math.min(gate / 2, 0.14))
        osc.connect(depth).connect(src.detune)
        osc.start(when)
        osc.stop(when + gate + 0.08)
      }
      const touch = lane.touch ?? 0
      const attackGain = kit && mic === 'overhead' ? 1 + touch * (h.limb ?? 0) * 0.037 : 1
      const releaseGain = off && piano ? 1 - touch * 0.65 * (h.pedal ?? 0) : 1
      const level = 10 ** ((h.trimDb ?? 0) / 20) * gain * 0.54 * v ** 0.84 * attackGain * releaseGain
      amp.gain.value = kit && mic === 'overhead' && lane.phaseFlip ? -level : level
      if (
        !kit &&
        !off &&
        previous &&
        h.connected &&
        (style === 'legato' || (lane.touch && ['hammer', 'pull', 'slide'].includes(style)))
      ) {
        amp.gain.setValueAtTime(0, when)
        const ramp = style === 'hammer' ? 0.009 : style === 'pull' ? 0.016 : style === 'slide' ? 0.035 : 0.024
        amp.gain.linearRampToValueAtTime(level, when + Math.min(gate * 0.35, ramp))
      }
      if (!off) amp.gain.setTargetAtTime(0, when + gate - elapsed, decay)
      if (kit && (root === 44 || root === 46)) hats.push(amp)
      if (!off && ((piano && lane.softPedal) || (!kit && !piano && (lane.palm || lane.pickPoint != null)))) {
        const eq = ctx.createBiquadFilter()
        eq.type = 'lowshelf'
        eq.frequency.value = piano ? 1300 : 920
        eq.gain.value = piano ? 0 : ((lane.pickPoint ?? 0.5) - 0.5) * 9
        const lp = ctx.createBiquadFilter()
        lp.frequency.value = piano
          ? 15000 * 2 ** (-3 * (lane.softPedal ?? 0))
          : 15500 * 2 ** (-4 * (lane.palm ?? 0))
        src.connect(eq).connect(lp).connect(amp)
      } else if (!off && ['pop', 'slap', 'pick', 'finger', 'ghost'].includes(style)) {
        const edge = ctx.createBiquadFilter()
        edge.type = style === 'finger' ? 'lowpass' : 'peaking'
        edge.frequency.value =
          style === 'pop' ? 3100 : style === 'slap' ? 1250 : style === 'pick' ? 4100 : 1750
        edge.Q.value = 1.1
        edge.gain.value = style === 'ghost' ? -6 : style === 'pop' ? 8 : 5
        if (style === 'pop' || style === 'slap') {
          src.detune.setValueAtTime(style === 'pop' ? 132 : 72, when)
          src.detune.setTargetAtTime(0, when + 0.001, 0.007)
        }
        src.connect(edge).connect(amp)
      } else if (style === 'mute' || style === 'soft') {
        const lp = ctx.createBiquadFilter()
        lp.frequency.value = style === 'mute' ? 1050 : 2600
        src.connect(lp).connect(amp)
      } else src.connect(amp)
      if (h.expression?.length && !off && !kit) {
        const color = ctx.createBiquadFilter(),
          pressure = ctx.createGain()
        for (const e of h.expression) {
          color.frequency.setTargetAtTime(950 + e.tone * 17400, t + e.at, 0.004)
          pressure.gain.setTargetAtTime(1 + 0.25 * e.pressure, t + e.at, 0.006)
          if (!e.at) src.detune.setValueAtTime(e.bend * 100, t)
          else src.detune.linearRampToValueAtTime(e.bend * 100, t + e.at)
        }
        amp.connect(color).connect(pressure).connect(destination)
      } else amp.connect(destination)
      // Duration is in source frames, even while a slide changes playback speed.
      src.start(when, (slices ? 0 : start / sr) + skipped, count / sr - skipped)
      if (ctx.length > ctx.sampleRate * 10 && !h.expression?.length) src.onended = () => amp.disconnect()
    }
    const layer = 1 + Math.min(layers - 1, vel * layers - 0.5)
    const lo = Math.max(1, Math.floor(layer)),
      hi = Math.min(layers, lo + 1),
      blend = Math.max(0, layer - lo)
    const play = (role: string, gain: number) => {
      mix(role, lo, gain * Math.cos((blend * Math.PI) / 2))
      if (hi !== lo) mix(role, hi, gain * Math.sin((blend * Math.PI) / 2))
      if (!lane.releaseSample) mix(role, 0, gain * lane.noise * 0.7 * Math.min(1, gate / 0.12), true)
    }
    if (kit) {
      play('close', lane.closeMic ?? 1)
      play(
        'overhead',
        (lane.overhead ?? 0.45) +
          (0.2 + (lane.touch ?? 0) * (root >= 42 ? 0.12 : 0.035)) * (lane.bleed ?? 0.12),
      )
    } else if (piano) {
      const position = h.pedal ?? lane.pedal
      play('dry', Math.sqrt(1 - position))
      play('pedal', Math.sqrt(position))
    } else if (id === 'archtop') {
      play('acoustic', Math.sqrt(1 - lane.position))
      play('electric', Math.sqrt(lane.position))
    } else play('direct', 1)
  }
  if (session && events && !decoded.has(id) && hasTakes(id)) {
    collecting = true
    for (const h of events)
      if (h.t < ctx.length / ctx.sampleRate)
        playNote(h, 0, h.t < 0 && h.t + h.length + (h.damper ?? 0) > 0 ? -h.t : 0)
    counters.clear()
    collecting = false
    try {
      slices = new Map(
        await loadZones(session, id, (s) =>
          Promise.all(
            Array.from(
              requested,
              async ([slot, t]) => [slot, await loadTake(id, slot, s, t, extent.get(slot))] as const,
            ),
          ),
        ),
      )
    } catch (e) {
      session.signal?.throwIfAborted()
      if (!(e instanceof MissingTake)) throw e
      buffer = await full()
    }
  } else buffer = await full()
  return playNote
}

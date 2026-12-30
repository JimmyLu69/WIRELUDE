import { laneOrder, sourceNotes, type Lane, type Clip, type Processor } from './production.ts'
import { inspectSignal, processEffect, stereo, type Diagnostic } from './production-fx.ts'
import { renderPlayer } from './players.ts'
import { IDS, type Project } from './types.ts'
import { decodeSample } from './samples.ts'
import { renderPattern } from './audio.ts'

export const songDuration = (p: Project) =>
  p.production?.timeline ? (p.production.timeline.bars * 240) / p.bpm : undefined

// Overlap adjacent grains at the original playback speed to keep pitch when
// stretching. Exact 1x edits use one sample read and retain the splice point.
export function placeClip(dest: AudioBuffer, source: AudioBuffer, c: Clip, dt: number) {
  const rate = dest.sampleRate,
    start = Math.round(c.at * dt * rate),
    frames = Math.round((c.at + c.length) * dt * rate) - start
  const hop = Math.round(0.02 * rate),
    ratio = source.sampleRate / rate
  const offset = Math.round(c.offset * dt * source.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const out = dest.getChannelData(ch),
      x = source.getChannelData(Math.min(ch, source.numberOfChannels - 1))
    const read = (n: number) => x[offset + Math.round(n * ratio)] ?? 0
    for (let i = 0; i < frames && start + i < dest.length; i++) {
      const n = c.reverse ? frames - 1 - i : i
      let value = 0
      if (c.stretch === 1) value = read(n)
      else {
        const a = n % hop,
          s = (n - a) / c.stretch,
          t = 0.5 - 0.5 * Math.cos((Math.PI * a) / hop)
        value = n < hop ? read(n) : read(s + a) * t + read(s - hop / c.stretch + hop + a) * (1 - t)
      }
      const fade = Math.min(
        1,
        c.fadeIn ? i / (c.fadeIn * dt * rate) : 1,
        c.fadeOut ? (frames - i - 1) / (c.fadeOut * dt * rate) : 1,
      )
      out[i + start] += value * fade * c.gain
    }
  }
}
function curve(points: Lane['automation'] | undefined, rate: number, dt: number) {
  if (!points?.length) return
  let next = 0
  return (frame: number) => {
    const step = frame / (dt * rate)
    while (next < points.length && points[next].step <= step) next++
    const a = points[next - 1],
      b = points[next]
    return a && b ? a.value + ((b.value - a.value) * (step - a.step)) / (b.step - a.step) : (a ?? b).value
  }
}
function add(dest: AudioBuffer, src: AudioBuffer, gain = 1, dt = 1, points?: Lane['automation']) {
  for (let ch = 0; ch < 2; ch++) {
    const x = dest.getChannelData(ch),
      y = src.getChannelData(ch)
    const send = curve(points, src.sampleRate, dt)
    for (let i = 0; i < Math.min(x.length, y.length); i++) x[i] += y[i] * (send ? send(i) : gain)
  }
}
function fader(l: Lane, b: AudioBuffer, dt: number) {
  const pan = curve(l.panAutomation, b.sampleRate, dt),
    level = curve(l.automation, b.sampleRate, dt)
  const left = b.getChannelData(0),
    right = b.getChannelData(1)
  for (let i = 0; i < left.length; i++) {
    const p = pan ? pan(i) : l.pan,
      v = l.volume * (level ? level(i) : 1)
    left[i] *= v * Math.sqrt(1 - p)
    right[i] *= v * Math.sqrt(1 + p)
  }
}
export type RenderOptions = {
  onLane?: (lane: Lane, b: AudioBuffer) => void
  inspect?: Diagnostic[]
  lane?: string
  rawLane?: boolean
  signal?: AbortSignal
}
export async function renderSong(p: Project, opts: RenderOptions = {}) {
  const rate = 48000,
    dt = 15 / p.bpm,
    prod = p.production,
    song = prod?.timeline
  if (p.patch?.nodes.some((n) => !n.bypass && (n.kind === 'plugin' || n.kind === 'input')))
    throw Error('Record or bypass live inputs and native plugins before printing the production mix.')
  const seconds = songDuration(p)
  if (seconds && seconds > 300) throw Error('Render up to five minutes at a time.')
  const frames = Math.round((seconds ?? 0) * rate)
  const keys = new Map<string, AudioBuffer>(),
    buses = new Map<string, AudioBuffer>()
  const base = { ...p, production: undefined }
  const patterns = new Map<string, AudioBuffer>()
  const decode = new OfflineAudioContext(2, 1, rate)
  const deadline = async () => {
    opts.signal?.throwIfAborted()
    await new Promise<void>((r) => setTimeout(r, 0))
  }
  async function pattern(id: string) {
    let b = patterns.get(id)
    if (!b) {
      b = await renderPattern(
        id === 'mix'
          ? base
          : {
              ...base,
              patch: undefined,
              tracks: base.tracks.map((t) => ({ ...t, solo: false, muted: t.id !== id })),
            },
        1,
      )
      patterns.set(id, b)
    }
    return b
  }
  async function apply(b: AudioBuffer, chain: Processor[], id: string) {
    for (const [i, fx] of chain.entries()) {
      if (fx.bypass) continue
      await deadline()
      const t = performance.now()
      processEffect(b, fx, fx.key ? keys.get(fx.key) : undefined)
      opts.inspect?.push(inspectSignal(id + '/' + (i + 1) + ' ' + fx.kind, b, performance.now() - t))
    }
    return b
  }
  const out = song ? stereo(frames) : await pattern('mix')
  const lanes = song?.lanes ?? []
  const keep = new Set([...lanes.flatMap((l) => l.chain), ...(prod?.master ?? [])].map((f) => f.key))
  const byId = new Map(lanes.map((l) => [l.id, l]))
  const anySolo = lanes.some((l) => l.solo)
  const inSolo = (l: Lane) => {
    let ref: Lane | undefined = l
    while (ref) {
      if (ref.solo) return true
      ref = ref.parent ? byId.get(ref.parent) : undefined
    }
    return !anySolo || l.source === 'group'
  }
  for (const lane of laneOrder(lanes)) {
    await deadline()
    const begin = performance.now()
    const b = buses.get(lane.id) ?? stereo(frames)
    buses.delete(lane.id)
    if (lane.frozen) {
      const audio = await decodeSample(decode, lane.frozen)
      placeClip(
        b,
        audio,
        {
          ...lane.clips[0],
          at: 0,
          length: song!.bars * 16,
          offset: 0,
          stretch: 1,
          gain: 1,
          reverse: false,
          fadeIn: 0,
          fadeOut: 0,
        },
        dt,
      )
    } else
      for (const c of lane.clips) {
        const notes = sourceNotes(p, lane, c)
        const length = Math.ceil((c.offset + c.length / c.stretch) * dt * rate)
        if (length > rate * 300) throw Error('Clip source is too long')
        let source: AudioBuffer
        if (c.samples.length) source = await decodeSample(decode, c.samples[c.take])
        else if (lane.source === 'mix' || IDS.some((id) => id === lane.source))
          source = await pattern(lane.source)
        else source = await renderPlayer(lane, notes, dt, length, rate)
        placeClip(b, source, c, dt)
      }
    opts.inspect?.push(inspectSignal(lane.id, b, performance.now() - begin))
    if (!lane.frozen) await apply(b, lane.chain, lane.id)
    if (opts.lane === lane.id && opts.rawLane) return b
    fader(lane, b, dt)
    opts.onLane?.(lane, b)
    if (opts.lane === lane.id) return b
    if (keep.has(lane.id)) keys.set(lane.id, b)
    if (lane.mute || !inSolo(lane)) continue
    function bus(id: string) {
      if (!buses.has(id)) buses.set(id, stereo(frames))
      return buses.get(id)!
    }
    add(lane.parent ? bus(lane.parent) : out, b)
    if (lane.send) add(bus(lane.send), b, lane.sendGain ?? 0.25, dt, lane.sendAutomation)
  }
  if (opts.lane) throw Error('Unknown track')
  opts.inspect?.push(inspectSignal('sum', out))
  return apply(out, prod?.master ?? [], 'master')
}

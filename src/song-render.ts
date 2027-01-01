import { kernelKinds, renderInsert } from './kernel.ts'
import { makeStage, type StageSeed, type SeekStates } from './stage-dsp.ts'
import { blendInsert, mixPassages } from './mix-moves.ts'
import { roomIR } from './spaces.ts'
import { conductor, curveValue, type Conductor } from './conductor.ts'
import {
  performanceClips,
  playedPattern,
  laneOrder,
  sourceNotes,
  type Lane,
  type Clip,
  type Processor,
} from './production.ts'
import { clockStage } from './stage-clock.ts'
import { latencyFrames } from './latency.ts'
import { applyProcessor, ProcessorPool } from './async-dsp.ts'
import { inspectSignal, stereo, type Diagnostic } from './production-fx.ts'
import { convolve } from './studio-dsp.ts'
import { renderPlayer, seekTake, spentPluck } from './players.ts'
import { IDS, type Project } from './types.ts'
import { decodeSample } from './samples.ts'
import { renderPattern } from './audio.ts'

export const songDuration = (p: Project) =>
  p.production?.timeline ? conductor(p.production.timeline, p.bpm).duration : undefined

// Overlap adjacent grains at the original playback speed to keep pitch when
// stretching. Exact 1x edits use one sample read and retain the splice point.
export function placeClip(
  dest: AudioBuffer,
  source: AudioBuffer,
  c: Clip,
  dt: number,
  clock?: Conductor,
  offsetFrame = 0,
  sourceFrame = 0,
) {
  const rate = dest.sampleRate,
    at = (step: number) => Math.round((clock ? clock.at(step) : step * dt) * rate),
    start = at(c.at),
    frames = at(c.at + c.length) - start
  const hop = Math.round(0.02 * rate),
    ratio = source.sampleRate / rate
  const head = start - at(c.at - (c.trimHead ?? 0))
  const tail = at(c.at + c.length + (c.trimTail ?? 0)) - start - frames
  const logicalOrigin = c.reverse ? c.at + c.length + (c.trimTail ?? 0) : c.at - (c.trimHead ?? 0)
  const frameAt = (n: number) =>
    clock
      ? (c.reverse ? -1 : 1) *
        (clock.step((at(logicalOrigin) + (c.reverse ? -n : n)) / rate) - logicalOrigin) *
        dt *
        rate
      : n
  const fadeIn = c.fadeIn ? at(c.at - (c.trimHead ?? 0) + c.fadeIn) - start + head : 0
  const fadeOut = c.fadeOut ? start + frames + tail - at(c.at + c.length + (c.trimTail ?? 0) - c.fadeOut) : 0
  const origin = (c.reverse ? c.trimTail : c.trimHead) ?? 0
  const offset = Math.round((c.offset - origin / c.stretch) * dt * source.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const out = dest.getChannelData(ch),
      x = source.getChannelData(Math.min(ch, source.numberOfChannels - 1))
    const read = (n: number) => x[offset + Math.round(n * ratio) - sourceFrame] ?? 0
    for (let i = Math.max(0, offsetFrame - start); i < frames && start + i < dest.length + offsetFrame; i++) {
      const n = c.reverse ? tail + frames - 1 - i : head + i
      let value = 0
      if (c.stretch === 1 && !clock) value = read(n)
      else {
        const a = n % hop,
          s = frameAt(n - a) / c.stretch,
          t = 0.5 - 0.5 * Math.cos((Math.PI * a) / hop)
        value =
          n < hop ? read(n) : read(s + a) * t + read(frameAt(n - a - hop) / c.stretch + hop + a) * (1 - t)
      }
      const fade = Math.min(
        1,
        fadeIn ? (i + head) / fadeIn : 1,
        fadeOut ? (tail + frames - i - 1) / fadeOut : 1,
      )
      out[i + start - offsetFrame] += value * fade * c.gain
    }
  }
}
function curve(points: Lane['automation'] | undefined, rate: number, dt: number, clock?: Conductor) {
  if (!points?.length) return
  let next = 0
  return (frame: number) => {
    const step = clock ? clock.step(frame / rate) : frame / (dt * rate)
    while (next < points.length && points[next].step <= step) next++
    const a = points[next - 1],
      b = points[next]
    return a && b
      ? a.value + (b.value - a.value) * curveValue((step - a.step) / (b.step - a.step), a.bend)
      : (a ?? b).value
  }
}
function add(
  dest: AudioBuffer,
  src: AudioBuffer,
  gain = 1,
  dt = 1,
  points?: Lane['automation'],
  clock?: Conductor,
  offset = 0,
) {
  for (let ch = 0; ch < 2; ch++) {
    const x = dest.getChannelData(ch),
      y = src.getChannelData(ch)
    const send = curve(points, src.sampleRate, dt, clock)
    for (let i = 0; i < Math.min(x.length, y.length); i++) x[i] += y[i] * (send ? send(i + offset) : gain)
  }
}
function fader(l: Lane, b: AudioBuffer, dt: number, clock?: Conductor, vca?: Lane, origin = 0) {
  const pan = curve(l.panAutomation, b.sampleRate, dt, clock),
    control = curve(vca?.automation, b.sampleRate, dt, clock),
    level = curve(l.automation, b.sampleRate, dt, clock)
  const left = b.getChannelData(0),
    right = b.getChannelData(1)
  for (let i = 0; i < left.length; i++) {
    const p = pan ? pan(i + origin) : l.pan,
      v =
        l.volume *
        (level ? level(i + origin) : 1) *
        (vca?.mute ? 0 : (vca?.volume ?? 1) * (control ? control(i + origin) : 1))
    left[i] *= v * Math.sqrt(1 - p)
    right[i] *= v * Math.sqrt(1 + p)
  }
}
// Live playback owns this cache. Dry patterns are read-only, before fades, inserts and routing.
// Cache in-flight renders too, since adjacent windows are primed concurrently.
export class PatternCache {
  private entries = new Map<string, { work: Promise<AudioBuffer>; bytes: number }>()
  private bytes = 0
  hits = 0
  constructor(private limit = 64 * 1024 * 1024) {}
  get(key: string, render: () => Promise<AudioBuffer>) {
    const old = this.entries.get(key)
    if (old) {
      this.hits++
      this.entries.delete(key)
      this.entries.set(key, old)
      return old.work
    }
    const item = { work: render(), bytes: 0 }
    this.entries.set(key, item)
    item.work.then(
      (buffer) => {
        if (this.entries.get(key) !== item) return
        item.bytes = buffer.numberOfChannels * buffer.length * 4
        if (item.bytes > this.limit) {
          this.entries.delete(key)
          return
        }
        this.bytes += item.bytes
        for (const [k, b] of this.entries) {
          if (this.bytes <= this.limit) break
          if (!b.bytes) continue
          this.entries.delete(k)
          this.bytes -= b.bytes
        }
      },
      () => {
        if (this.entries.get(key) === item) this.entries.delete(key)
      },
    )
    return item.work
  }
  clear() {
    this.entries.clear()
    this.bytes = 0
  }
}
const windowCaches = new WeakMap<Project, PatternCache>()
// One immutable project, clock, tail and routing per export. Only ordinary
// strips whose sidechain sources cannot change across prefixes are eligible.
// Cache *after* inserts and the fader. Summation never mutates these buffers.
export class ExportStrips {
  private values = new Map<string, AudioBuffer | Blob[]>()
  private available = 192 * 1024 * 1024
  readonly pool = new ProcessorPool()
  private inflight = new Map<
    string,
    { ready: Promise<AudioBuffer>; resolve: (b: AudioBuffer) => void; reject: () => void }
  >()
  private closed = false
  dispose() {
    this.closed = true
    this.pool.close()
    for (const job of this.inflight.values()) job.reject()
    this.inflight.clear()
    this.values.clear()
  }
  private eligible = new Set<string>()
  constructor(lanes: Lane[]) {
    for (const lane of laneOrder(lanes)) {
      if (
        lane.source === 'group' ||
        lane.source === 'mix' ||
        lane.vca ||
        lane.chain.some((f) => !f.bypass && f.key && !this.eligible.has(f.key))
      )
        continue
      this.eligible.add(lane.id)
    }
  }
  async read(id: string, frames: number, rate: number) {
    if (this.closed) throw Error('Export closed')
    if (!this.eligible.has(id)) return
    const waiting = this.inflight.get(id)
    if (waiting) return waiting.ready
    const entry = this.values.get(id)
    if (!entry) {
      let resolve!: (b: AudioBuffer) => void, reject!: () => void
      const ready = new Promise<AudioBuffer>((ok, no) => {
        resolve = ok
        reject = () => no(Error('Export aborted'))
      })
      ready.catch(() => {})
      this.inflight.set(id, { ready, resolve, reject })
      return
    }
    if (!Array.isArray(entry)) return entry
    const b = stereo(frames, rate)
    for (const [i, blob] of entry.entries())
      b.getChannelData(i).set(new Float32Array(await blob.arrayBuffer()))
    return b
  }
  store(id: string, b: AudioBuffer) {
    if (!this.eligible.has(id) || this.closed) return
    this.inflight.get(id)?.resolve(b)
    this.inflight.delete(id)
    const size = b.length * 8
    if (size <= this.available) {
      this.available -= size
      this.values.set(id, b)
    } else
      this.values.set(
        id,
        [0, 1].map((i) => new Blob([b.getChannelData(i) as Float32Array<ArrayBuffer>])),
      )
  }
}
export type RenderOptions = {
  exportStrips?: ExportStrips
  samples?: import('./sample-stream.ts').SampleSession
  previewPool?: ProcessorPool
  seekStates?: SeekStates
  tailSeconds?: number
  progress?: (done: number, total: number) => void
  onVoice?: (frames: number) => void
  patternCache?: PatternCache
  rate?: number
  onMove?: import('./mix-moves.ts').MoveMonitor
  onLane?: (lane: Lane, b: AudioBuffer) => void
  inspect?: Diagnostic[]
  onInsert?: (id: string, index: number, b: AudioBuffer, key?: AudioBuffer, done?: boolean) => void
  lane?: string
  rawLane?: boolean
  window?: { start: number; frames: number; mix?: boolean }
  signal?: AbortSignal
}
// Write the performance in conductor seconds before articulating it. Audio clips
// continue to use the sample stretcher; a wind player's breath is wall-clock time.
export function conductorPhrase(
  lane: Lane,
  c: Clip,
  notes: ReturnType<typeof sourceNotes>,
  dt: number,
  clock?: Conductor,
) {
  if ((!clock && c.stretch === 1) || c.reverse || lane.pack || lane.bank) return { lane, c, notes, clock }
  const at = (s: number) => (clock ? clock.at(s) / dt : s)
  const base = c.at - c.offset * c.stretch
  const map = (s: number) => at(base + s * c.stretch) - at(base)
  const start = at(c.at),
    end = at(c.at + c.length)
  // Preserve the original envelope and source origin on both sides of Split.
  const head = c.at - (c.trimHead ?? 0)
  const tail = c.at + c.length + (c.trimTail ?? 0)
  const voice = lane.pedalCurve
    ? { ...lane, pedalCurve: lane.pedalCurve.map((x) => ({ ...x, step: map(x.step) })) }
    : lane
  return {
    lane: voice,
    clock: undefined,
    c: {
      ...c,
      offset: map(c.offset),
      at: start,
      length: end - start,
      stretch: 1,
      trimHead: start - at(head),
      trimTail: at(tail) - end,
      fadeIn: at(head + c.fadeIn) - at(head),
      fadeOut: at(tail) - at(tail - c.fadeOut),
    },
    notes: notes.map((n) => ({
      ...n,
      step: map(n.step),
      length: map(n.step + n.length) - map(n.step),
      ...(n.expression
        ? { expression: n.expression.map((e) => ({ ...e, at: map(n.step + e.at) - map(n.step) })) }
        : {}),
    })),
  }
}

export async function renderSong(p: Project, opts: RenderOptions = {}) {
  const w = opts.window
  if (!w?.start) return renderRange(p, opts)
  const rate = opts.rate ?? 48000
  const t = p.production?.timeline
  const grid = t?.changes?.length ? conductor(t, p.bpm) : undefined
  const frame = (n: number) => Math.round(rate * (grid ? grid.at(n) : (n * 15) / p.bpm))
  // Seek and continuous playback use the same bounded history. The delay has
  // four feedback taps, the room has a 1.25 s RT60. Dry windows pay no cost.
  let history = 0
  for (const l of t?.lanes ?? []) {
    if (l.frozen) continue
    let needed = 0
    for (const m of (l.moves ?? []).slice().reverse()) {
      const warm =
        m.kind === 'delay'
          ? 4
          : m.kind === 'room'
            ? 2.5
            : m.kind === 'saturation'
              ? 0.45
              : m.kind === 'filter'
                ? 0.12
                : 0
      if (!warm || frame(m.to) <= w.start - needed || frame(m.from) >= w.start + w.frames) continue
      needed = Math.max(needed, Math.min(w.start - frame(m.from), needed + Math.ceil(warm * rate), 8 * rate))
    }
    history = Math.max(history, needed)
  }
  if (!history) return renderRange(p, opts)
  const full = await renderRange(
    p,
    {
      ...opts,
      window: { ...w, start: w.start - history, frames: w.frames + history },
    },
    history,
  )
  const result = stereo(w.frames, rate)
  for (let ch = 0; ch < 2; ch++) result.copyToChannel(full.getChannelData(ch).subarray(history), ch)
  return result
}
async function renderRange(p: Project, opts: RenderOptions, overlap = 0) {
  const rate = opts.rate ?? 48000,
    dt = 15 / p.bpm,
    prod = p.production,
    song = prod?.timeline
  if (p.patch?.nodes.some((n) => !n.bypass && (n.kind === 'plugin' || n.kind === 'input')))
    throw Error('Record or bypass live inputs and native plugins before printing the production mix.')
  const clock = song?.changes?.length ? conductor(song, p.bpm) : undefined
  const seconds = songDuration(p)
  if (seconds && seconds > 1200) throw Error('Render up to twenty minutes at a time.')
  const extra = Math.round((opts.tailSeconds ?? 0) * rate)
  const frames = opts.window?.frames ?? Math.round((seconds ?? 0) * rate) + extra
  const offsetFrame = opts.window?.start ?? 0
  if (
    opts.window &&
    !opts.window.mix &&
    (!opts.rawLane || song?.lanes.length !== 1 || song.lanes[0].chain.length)
  )
    throw Error('Window rendering requires a dry strip')
  const keys = new Map<string, AudioBuffer>(),
    buses = new Map<string, AudioBuffer>()
  const base = { ...p, production: undefined }
  let shared = opts.patternCache
  if (opts.window && !shared) {
    shared = windowCaches.get(p) ?? new PatternCache()
    windowCaches.set(p, shared)
  }
  const patterns = new Map<string, AudioBuffer>()
  const decode = new OfflineAudioContext(2, 1, rate)
  let yielded = performance.now()
  const deadline = async () => {
    opts.signal?.throwIfAborted()
    if (performance.now() - yielded > 12) {
      await new Promise<void>((r) => setTimeout(r, 0))
      yielded = performance.now()
      opts.signal?.throwIfAborted()
    }
  }
  // Keep the common shared loops hot without retaining an audio buffer per variation.
  const variants = new Map<string, AudioBuffer>()
  async function pattern(id: string, overrides?: Clip['patternNotes']) {
    const cache = overrides ? variants : patterns
    const key = overrides ? id + JSON.stringify(overrides) : id
    let b = cache.get(key)
    if (!b) {
      const tracks = base.tracks.map((t) => {
        const notes = overrides?.[t.id]
        const part = notes ? { ...t, notes } : t
        return id === 'mix' ? part : { ...part, solo: false, muted: t.id !== id }
      })
      const patch = id === 'mix' ? base.patch : undefined
      const produce = () => renderPattern({ ...base, patch, tracks }, 1, rate)
      // External sources may change without a project edit. Never reuse these across renders.
      const reusable = shared && !patch?.nodes.some((n) => n.sample || n.pads || n.kind === 'script')
      b = await (shared && reusable
        ? shared.get(
            JSON.stringify([
              id,
              rate,
              base.bpm,
              patch,
              id === 'mix' ? tracks : tracks.find((t) => t.id === id),
            ]),
            produce,
          )
        : produce())
      if (overrides && cache.size >= 2) cache.delete(cache.keys().next().value!)
      cache.set(key, b)
    }
    return b
  }
  let initial: SeekStates | undefined
  async function frozenGrains(fx: Processor, start: number) {
    // A frozen feedback loop holds the beginning of the song indefinitely.
    // Rebuild that ring once for all frozen inserts, even on a late seek.
    if (!initial) {
      initial = new WeakMap()
      const all = [...(prod?.master ?? []), ...(song?.lanes ?? []).flatMap((l) => l.chain)]
      let limit = 0
      for (const f of all) {
        if (f.kind !== 'grainDelay' || !f.freeze || f.bypass || !f.amount) continue
        const time = clockStage(f, clock, p.bpm)
        const delay = Math.min(
          8 * rate,
          Math.max(128, Math.round((time.at ?? 0.235) * rate), ...(time.periods ?? []).map((v) => v * rate)),
        )
        const grain = Math.max(64, 2 * Math.round((0.036 * rate) / (f.density ?? 1)))
        limit = Math.max(limit, Math.ceil(delay) + grain * 6 + 4)
      }
      await renderRange(p, {
        rate,
        signal: opts.signal,
        patternCache: shared,
        seekStates: initial,
        window: { mix: true, start: 0, frames: Math.min(start, limit) },
      })
    }
    return initial.get(fx)?.lines
  }
  async function apply(b: AudioBuffer, chain: Processor[], id: string) {
    for (const [i, fx] of chain.entries()) {
      if (fx.bypass) continue
      await deadline()
      const t = performance.now()
      opts.onInsert?.(id, i, b, fx.key ? keys.get(fx.key) : undefined, false)
      const timed = byId.get(id)?.moves?.filter((m) => m.kind === 'insert' && m.slot === i) ?? []
      const source = timed.length ? stereo(b.length, rate) : undefined
      if (source) for (let ch = 0; ch < 2; ch++) source.copyToChannel(b.getChannelData(ch), ch)
      const pad = latencyFrames(fx)
      const work = pad ? stereo(b.length + pad, b.sampleRate) : b
      if (pad) for (let ch = 0; ch < 2; ch++) work.copyToChannel(b.getChannelData(ch), ch)
      if (opts.seekStates && fx.amount && kernelKinds.includes(fx.kind)) {
        // Carry detector, filter and gain history between pre-roll blocks.
        const seed = opts.seekStates.get(fx) ?? {}
        renderInsert(work, fx, fx.key ? keys.get(fx.key) : undefined, seed, overlap)
        opts.seekStates.set(fx, seed)
      } else if (
        fx.amount &&
        ((opts.seekStates &&
          [
            'tapDelay',
            'fdn',
            'irMorph',
            'bandComp',
            'deEss',
            'carve',
            'nyBus',
            'adaptiveNotch',
            'spectralMatch',
            'stereoBands',
            'djFilter',
            'modalBody',
            'grainDelay',
          ].includes(fx.kind)) ||
          (offsetFrame && ['grainDelay', 'djFilter', 'modalBody'].includes(fx.kind)))
      ) {
        const skip = opts.seekStates ? overlap : 0
        const seed: StageSeed = opts.seekStates?.get(fx) ?? { frame: offsetFrame + skip }
        if (fx.kind === 'grainDelay' && fx.freeze && !seed.lines && seed.frame)
          seed.lines = await frozenGrains(fx, seed.frame)
        const process = makeStage(rate, clockStage(fx, clock, p.bpm), seed)
        const key = fx.key ? keys.get(fx.key) : undefined
        // Local automation needs pre-roll, but the previous chunk already fed
        // those frames into the persistent feedback lines.
        process(
          work.getChannelData(0).subarray(skip),
          work.getChannelData(1).subarray(skip),
          work.length - skip,
          key?.getChannelData(0).subarray(skip),
          key?.getChannelData(1).subarray(skip),
          (offsetFrame + skip) / rate,
        )
        opts.seekStates?.set(fx, seed)
      } else
        await applyProcessor(
          work,
          clockStage(fx, clock, p.bpm),
          fx.key ? keys.get(fx.key) : undefined,
          opts.signal,
          opts.exportStrips?.pool ?? opts.previewPool,
        )
      if (pad) for (let ch = 0; ch < 2; ch++) b.getChannelData(ch).set(work.getChannelData(ch).subarray(pad))
      if (fx.space && fx.amount) await convolve(b, roomIR(decode, fx.space), fx)
      if (fx.ir && fx.amount) await convolve(b, await decodeSample(decode, fx.ir), fx)
      if (source)
        for (const m of timed) {
          const frame = (s: number) => Math.round((clock ? clock.at(s) : dt * s) * rate) - offsetFrame
          if (frame(m.from) >= b.length || frame(m.to) <= 0) continue
          const alt = stereo(b.length + pad, rate)
          for (let ch = 0; ch < 2; ch++) alt.copyToChannel(source.getChannelData(ch), ch)
          const target = { ...fx, amount: m.amount, ...m.settings }
          if (target.amount) {
            await applyProcessor(
              alt,
              clockStage(target, clock, p.bpm),
              fx.key ? keys.get(fx.key) : undefined,
              opts.signal,
              opts.previewPool,
            )
            if (pad) for (let ch = 0; ch < 2; ch++) alt.getChannelData(ch).copyWithin(0, pad)
            if (target.space) await convolve(alt, roomIR(decode, target.space), target)
            if (target.ir) await convolve(alt, await decodeSample(decode, target.ir), target)
          }
          blendInsert(b, alt, m, id, frame(m.from), frame(m.to), opts.onMove)
        }
      opts.onInsert?.(id, i, b, fx.key ? keys.get(fx.key) : undefined, true)
      opts.inspect?.push(inspectSignal(id + '/' + (i + 1) + ' ' + fx.kind, b, performance.now() - t))
    }
    return b
  }
  const out = song
    ? opts.window && !opts.window.mix
      ? undefined
      : stereo(frames, rate)
    : await pattern('mix')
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
  const ordered = laneOrder(lanes)
  // Trace audio, sends and control dependencies backwards. A muted strip may
  // still be a required key, and a closed bus can feed another processor.
  const needed = new Set<string>()
  if (opts.lane) needed.add(opts.lane)
  else {
    for (const l of lanes)
      if (opts.inspect || (!l.mute && inSolo(l) && (!l.parent || l.send))) needed.add(l.id)
    for (const fx of prod?.master ?? []) if (fx.key && !fx.bypass) needed.add(fx.key)
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const l = ordered[i]
    if (!l.mute && inSolo(l) && ((l.parent && needed.has(l.parent)) || (l.send && needed.has(l.send))))
      needed.add(l.id)
    if (needed.has(l.id)) for (const f of l.chain) if (f.key && !f.bypass) needed.add(f.key)
  }
  const renderLanes = ordered.filter((l) => needed.has(l.id))
  // Run independent strips on separate Web Audio render threads. Keep the
  // summation order fixed and cap in-flight PCM even on memory-limited devices.
  if (
    (!opts.window || (opts.samples && opts.window.mix && !overlap)) &&
    !opts.lane &&
    !opts.inspect &&
    !opts.seekStates &&
    (frames > rate * 10 || opts.samples) &&
    renderLanes.length > 1 &&
    !prod?.master.some((f) => f.key) &&
    renderLanes.every(
      (l) => !l.parent && !l.send && !l.vca && l.source !== 'group' && !l.chain.some((f) => f.key),
    )
  ) {
    // During a short streamed window a single pending bank must not hold up
    // the unused render threads for the other strips. Keep the same PCM cap.
    const batch = Math.min(
      opts.samples?.attacks && frames < rate * 8 ? 10 : 5,
      Math.max(1, Math.floor((144 * 1024 * 1024) / (frames * 8))),
    )
    const patternCache = opts.patternCache ?? new PatternCache()
    let done = 0
    opts.progress?.(0, renderLanes.length)
    for (let i = 0; i < renderLanes.length; i += batch) {
      const group = renderLanes.slice(i, i + batch)
      const stems = await Promise.all(
        group.map(async (lane) => {
          const b = await renderRange(p, {
            ...opts,
            patternCache,
            lane: lane.id,
            onLane: undefined,
            progress: undefined,
          })
          opts.progress?.(++done, renderLanes.length)
          return b
        }),
      )
      for (const [j, lane] of group.entries()) {
        opts.onLane?.(lane, stems[j])
        add(out!, stems[j])
      }
    }
    return apply(out!, prod?.master ?? [], 'master')
  }
  let completed = 0
  for (const lane of renderLanes) {
    opts.progress?.(completed++, renderLanes.length)
    await deadline()
    const clips = performanceClips(lane)
    const begin = performance.now()
    const reused = await opts.exportStrips?.read(lane.id, frames, rate)
    const b = reused ?? buses.get(lane.id) ?? stereo(frames, rate)
    buses.delete(lane.id)
    // Isolated drum keys share the original performance and window origin.
    const originalClock = clock,
      strip = lane
    async function drawVoice(target: AudioBuffer, clip: Clip, keys?: number[]) {
      const performance = conductorPhrase(strip, clip, sourceNotes(p, strip, clip), dt, originalClock)
      const { lane, notes, clock } = performance
      let c = performance.c
      // Allow releases after the last note, preserving explicit trims and fades.
      if (
        extra &&
        seconds &&
        !c.reverse &&
        !c.fadeOut &&
        !c.trimTail &&
        c.stretch === 1 &&
        Math.abs((clock ? clock.at(c.at + c.length) : (c.at + c.length) * dt) - seconds) < 1 / rate &&
        !notes.some((n) => n.step >= c.offset + c.length)
      ) {
        c = { ...c, length: c.length + extra / (dt * rate) }
      }
      const length = Math.ceil(
        (c.offset + (c.length + ((c.reverse ? c.trimHead : c.trimTail) ?? 0)) / c.stretch) * dt * rate,
      )
      if (length > rate * 1200) throw Error('Clip source is too long')
      // A local instrument needs no packets. Render a short phrase once
      // while the recordings arrive, then reuse the exact dry PCM at seams.
      const localPhrase =
        opts.samples?.attacks &&
        length <= rate * 24 &&
        !lane.bank &&
        !lane.pack &&
        !lane.releaseSample &&
        ['membrane', 'drums', 'drumRoom', 'lead', 'bass', 'pad', 'modalKeys', 'electricBass'].includes(
          lane.source,
        )
      if (
        opts.window &&
        !localPhrase &&
        (length > rate * 10 || (opts.samples?.attacks && !c.reverse && c.stretch === 1 && !clock))
      ) {
        // Bound long clips too. Keep held notes, release tails and stretch grains.
        const step = (frame: number) => (clock ? clock.step(frame / rate) : frame / rate / dt)
        const logical = (f: number) =>
          c.offset + (c.reverse ? c.at + c.length - step(f) : step(f) - c.at) / c.stretch
        const a = logical(offsetFrame),
          z = logical(offsetFrame + frames)
        const lo = Math.max(0, Math.min(a, z) - 7 / dt),
          hi = Math.max(
            0,
            Math.max(a, z) +
              (opts.samples?.attacks && !c.reverse && c.stretch === 1 && !clock ? 0.003 : 0.2) / dt,
          )
        const subset = notes.filter(
          (n) => n.step + n.length * 1.4 + (lane.pack ? 11 : 6) / dt >= lo && n.step < hi,
        )
        if (!subset.length) return
        let origin = lo
        for (const n of subset) {
          // Independent strokes can resume with the original ordinal. Acoustic
          // drum envelopes are below -160 dB after the existing 7 s lookback.
          const resumable =
            !lane.bank &&
            !lane.pack &&
            !lane.releaseSample &&
            (seekTake(lane, n) ||
              spentPluck(lane, n, (lo - n.step) * dt) ||
              (['winds', 'clarinet', 'trumpet', 'pipe', 'dizi', 'shakuhachi'].includes(lane.source) &&
                (lane.breathSeconds ?? 6) <= 6 &&
                !lane.human) ||
              ['drumRoom', 'membrane'].includes(lane.source) ||
              (['violin', 'strings', 'cello'].includes(lane.source) && (n.style ?? lane.style) === 'tremolo'))
          if (!resumable) origin = Math.min(origin, n.step - 0.04 / dt)
        }
        // Keep k-rate AudioParams on the same render-quantum boundaries as
        // the full take, even when the requested window starts mid-block.
        const start = Math.floor((Math.max(0, origin) * dt * rate) / 128) * 128
        const sliceFrames = Math.max(1, Math.min(length, Math.ceil(hi * dt * rate)) - start)
        opts.onVoice?.(sliceFrames)
        const source = await cachedVoice(lane, notes, dt, sliceFrames, rate, start, keys, opts.samples)
        placeClip(target, source, c, dt, clock, offsetFrame, start)
        return
      }
      opts.onVoice?.(length)
      const full = await cachedVoice(lane, notes, dt, length, rate, 0, keys, opts.samples)
      placeClip(target, full, c, dt, clock, offsetFrame)
    }
    if (!reused) {
      if (lane.frozen) {
        const audio = await decodeSample(decode, lane.frozen)
        placeClip(
          b,
          audio,
          {
            ...lane.clips[0],
            trimHead: 0,
            trimTail: 0,
            at: 0,
            length: audio.duration / dt,
            offset: 0,
            stretch: 1,
            gain: 1,
            reverse: false,
            fadeIn: 0,
            fadeOut: 0,
          },
          dt,
          undefined,
          offsetFrame,
        )
      } else
        for (const c of clips) {
          const at = (s: number) => (clock ? clock.at(s) : s * dt)
          if (
            opts.window &&
            (at(c.at + c.length) * rate <= offsetFrame || at(c.at) * rate >= offsetFrame + frames)
          )
            continue
          if (c.samples.length)
            placeClip(b, await decodeSample(decode, c.samples[c.take]), c, dt, clock, offsetFrame)
          else if (lane.source === 'mix' || IDS.some((id) => id === lane.source))
            placeClip(b, await pattern(lane.source, playedPattern(lane, c)), c, dt, clock, offsetFrame)
          else await drawVoice(b, c)
        }
      if (lane.moves?.length && !lane.frozen) {
        const at = (s: number) => (clock ? clock.at(s) : s * dt)
        await mixPassages(
          b,
          lane,
          offsetFrame,
          at,
          async (part, keys) => {
            const stem = stereo(frames, rate)
            // A rendered mix may be split into its four voices for listening.
            if (lane.source !== 'mix' && IDS.some((k) => k === lane.source) && part !== lane.source)
              return stem
            for (const c of clips) {
              if (
                at(c.at + c.length) * rate <= offsetFrame ||
                at(c.at) * rate >= offsetFrame + frames ||
                c.samples.length
              )
                continue
              let voice: AudioBuffer
              if (lane.source === 'mix' || lane.source === part) {
                const overrides = playedPattern(lane, c)
                const notes = overrides?.[part] ?? p.tracks.find((t) => t.id === part)!.notes
                voice = await pattern(
                  part,
                  keys?.length ? { [part]: notes.filter((n) => keys.includes(n.pitch)) } : overrides,
                )
              } else {
                await drawVoice(stem, c, keys)
                continue
              }
              placeClip(stem, voice, c, dt, clock, offsetFrame)
            }
            return stem
          },
          opts.onMove,
        )
      }
      opts.inspect?.push(inspectSignal(lane.id, b, performance.now() - begin))
      if (!lane.frozen) await apply(b, lane.chain, lane.id)
      if (opts.lane === lane.id && opts.rawLane) return b
      fader(lane, b, dt, clock, lane.vca ? byId.get(lane.vca) : undefined, offsetFrame)
      opts.exportStrips?.store(lane.id, b)
    }
    if (opts.lane === lane.id) return b
    if (keep.has(lane.id)) keys.set(lane.id, b)
    if (lane.mute || !inSolo(lane)) continue
    opts.onLane?.(lane, b)
    function bus(id: string) {
      if (!buses.has(id)) buses.set(id, stereo(frames, rate))
      return buses.get(id)!
    }
    add(lane.parent ? bus(lane.parent) : out!, b)
    if (lane.send) add(bus(lane.send), b, lane.sendGain ?? 0.25, dt, lane.sendAutomation, clock, offsetFrame)
  }
  if (opts.lane) throw Error('Unknown track')
  opts.inspect?.push(inspectSignal('sum', out!))
  opts.progress?.(completed, renderLanes.length)
  return apply(out!, prod?.master ?? [], 'master')
}

// Bound the dry stem cache by bytes. Modelled and bundled voices are
// immutable for a fixed performance. Exclude personal and optional banks.
// Share in-flight synthesis across adjacent windows. Keep a full 128-lane
// bank of two-second stereo phrases resident to avoid cyclic LRU eviction.
const pendingVoices = new Map<string, Promise<AudioBuffer>>()
const memo = new Map<string, AudioBuffer>()
let memoBytes = 0
export function clearVoiceCache() {
  pendingVoices.clear()
  memo.clear()
  memoBytes = 0
}
async function cachedVoice(
  l: Lane,
  notes: ReturnType<typeof sourceNotes>,
  dt: number,
  length: number,
  rate: number,
  origin = 0,
  keys?: number[],
  samples?: RenderOptions['samples'],
) {
  if (l.bank || l.pack || l.releaseSample || length * 8 > 192 * 1024 * 1024)
    return renderPlayer(l, notes, dt, length, rate, origin, keys)
  const {
    name,
    id,
    volume,
    pan,
    solo,
    locked,
    mute,
    chain,
    clips,
    automation,
    panAutomation,
    sendAutomation,
    moves,
    musicalRole,
    parent,
    send,
    sendGain,
    vca,
    ...voice
  } = l
  const key = JSON.stringify([voice, notes, dt, length, rate, origin, keys])
  let audio = memo.get(key)
  if (audio) {
    memo.delete(key)
    memo.set(key, audio)
    return audio
  }
  const existing = pendingVoices.get(key)
  if (existing && !samples) return existing
  const work = renderPlayer(l, notes, dt, length, rate, origin, keys, samples)
  if (!samples) pendingVoices.set(key, work)
  let current = false
  try {
    audio = await work
  } finally {
    current = samples ? !samples.signal?.aborted : pendingVoices.get(key) === work
    if (current && !samples) pendingVoices.delete(key)
  }
  if (current && !memo.has(key)) {
    memo.set(key, audio)
    memoBytes += audio.length * 8
    while (memoBytes > 256 * 1024 * 1024 || memo.size > 256) {
      const first = memo.keys().next().value!
      memoBytes -= memo.get(first)!.length * 8
      memo.delete(first)
    }
  }
  return audio
}

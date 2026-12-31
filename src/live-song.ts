import { alignment, latencyFrames } from './latency.ts'
import type { Project } from './types.ts'
import type { Lane } from './production.ts'
import { renderSong, PatternCache } from './song-render.ts'
import { joinLoop } from './audio.ts'

import { RackRoute, loadImpulses } from './rack-route.ts'
import { processEffect } from './production-fx.ts'
import { autoPrint, LiveRack, prepareRack, realtime, splitInserts } from './live-rack.ts'
import { conductor } from './conductor.ts'
import { StemStream } from './stream.ts'
export const maxGraphLead = 0.5
// Estimate the audible feedback horizon for transport and for offline spot checks.
export function seekHistorySeconds(master: Lane['chain'], lanes: Lane[]) {
  // Allow a compressor's release to decay before the seek. Cascaded
  // processors need the input history of the effects that precede them.
  const releaseMs: Record<string, number> = {
    compressor: 98,
    opto: 420,
    fet: 65,
    vca: 105,
    variMu: 275,
    sidechain: 98,
    dynamicEq: 98,
    transient: 40,
    master: 98,
    spectralDuck: 98,
    bandTransient: 98,
    deRoom: 98,
    bandComp: 85,
    deEss: 85,
    nyBus: 83,
    carve: 130,
    adaptiveNotch: 120,
  }
  function horizon(f: Lane['chain'][number]) {
    if (!f.amount || f.bypass) return 0
    const release = releaseMs[f.kind]
    if (release) {
      // The six-band tail detector can decay at half the nominal release rate.
      const tail = f.kind === 'deRoom' || f.kind === 'bandTransient'
      return Math.max(0.25, (f.release ?? release) * (tail ? 0.028 : 0.014))
    }
    switch (f.kind) {
      case 'equalizer':
        return Math.max(
          0.1,
          (14 * (f.q ?? 0.85) * 10 ** ((f.gain ?? -3) / 40)) / (Math.PI * (f.frequency ?? 1000)),
        )
      case 'grainDelay': {
        // Frozen grains use the initial ring, independent of the seek distance.
        if (f.freeze) return 0.1
        const interval = f.syncBeats ? f.syncBeats * 1.5 : (f.at ?? 0.235)
        const grain = 0.072 / (f.density ?? 1)
        const period = Math.min(8, interval) + grain * (1 + (f.scatter ?? 0))
        return Math.max(
          2,
          period * (2 + Math.ceil(12 / -Math.log(Math.max(0.001, 0.92 * (f.depth ?? 0.35))))),
        )
      }
      case 'modalBody':
        return (f.decay ?? 0.85) * 1.8
      case 'spectralMatch':
        return 3
      case 'fdn':
        return (f.decay ?? 2.4) * 1.5
      case 'tapDelay':
        return Math.max(
          3,
          (f.at ?? 0.18) *
            (2 + Math.ceil(12 / Math.max(0.12, -Math.log(Math.max(0.001, 0.877 * (f.depth ?? 0.35)))))),
        )
      case 'irMorph':
        return 0.35
      default:
        return 0
    }
  }
  const history = (chain: typeof master) => chain.reduce((t, f) => t + horizon(f), 0)
  return Math.min(192, history(master) + Math.max(0, ...lanes.map((l) => history(splitInserts(l).live))))
}

// Percent of the 128-frame render quantum, rounded to 0.1 percentage point.
export function blockBudget(ms: number, rate: number) {
  return Math.round((ms * rate) / 128) / 10
}
// Compare identical probe input through the two executors before a requested print.
export async function stripProbe(l: Lane, rate: number, p: Project) {
  const n = Math.ceil(rate * 0.65)
  const c = new OfflineAudioContext(2, n, rate)
  const buf = c.createBuffer(2, n, rate)
  for (let k = 0; k < 2; k++) {
    const data = buf.getChannelData(k)
    for (let i = 0; i < n * 0.6; i++)
      data[i] = 0.22 * Math.cos((0.05 + k * 0.09) * i + 0.000008 * i * i) * Math.exp(-(i % 2900) / 1300)
  }
  await prepareRack(c as unknown as AudioContext)
  const node = c.createBufferSource()
  node.buffer = buf
  const rack = new LiveRack(c as unknown as AudioContext, true)
  try {
    node.connect(rack.node).connect(c.destination)
    const clock = conductor(p.production!.timeline!, p.bpm)
    rack.set(l.chain, clock, 0, 0)
    await rack.configured()
    node.start()
    const live = await c.startRendering()
    for (const effect of l.chain) processEffect(buf, effect)
    let e = 0,
      s = 0
    for (let k = 0; k < 2; k++) {
      const a = live.getChannelData(k),
        b = buf.getChannelData(k)
      for (let i = 0; i < n; i++) {
        e += (a[i] - b[i]) ** 2
        s += a[i] ** 2
      }
    }
    if (!Number.isFinite(e + s) || s < 1e-8) throw Error('Inconclusive strip probe')
    return Math.max(-160, 10 * Math.log10(e / s))
  } finally {
    rack.dispose()
  }
}
export function streamSong(p: Project) {
  const t = p.production?.timeline
  return (
    !!t &&
    conductor(t, p.bpm).duration * 48000 * 8 * t.lanes.filter((l) => l.source !== 'group').length >
      320 * 1024 * 1024
  )
}
export function directSong(p: Project) {
  const t = p.production?.timeline
  if (!t) return false
  const streamed = streamSong(p)
  const master = p.production!.master.filter((f) => !f.bypass)
  if (master.some((f) => !realtime(f))) return false
  const frozen = localPrints(p)
  if (streamed && frozen.reduce((n, f) => n + f.bytes, 0) > 320 * 1024 * 1024) return false
  return frozen.every((f) => f.bytes <= 320 * 1024 * 1024)
}
// Collect just the audio and key sources feeding an offline prefix. Downstream
// gain, pan and live inserts remain on the existing strip.
export function printInputs(lanes: Lane[], target: Lane) {
  const selected = new Set([target.id])
  const controls = new Set<string>()
  for (const id of selected) {
    const l = lanes.find((x) => x.id === id)!
    if (l.vca && l !== target) controls.add(l.vca)
    const effects = id === target.id ? splitInserts(l).print : l.chain
    for (const f of effects) if (f.key && !f.bypass) selected.add(f.key)
    if (l.source === 'group')
      for (const child of lanes) if (child.parent === id || child.send === id) selected.add(child.id)
  }
  const solo = lanes.some((l) => l.solo)
  return lanes
    .filter((l) => selected.has(l.id) || controls.has(l.id))
    .map((l) => {
      if (l.id === target.id)
        return {
          ...l,
          chain: splitInserts(l).print,
          parent: undefined,
          send: undefined,
          solo: false,
          vca: undefined,
        }
      if (!selected.has(l.id)) return { ...l, chain: [], parent: undefined, send: undefined, solo: false }
      let audible = !solo || l.source === 'group'
      for (let a: Lane | undefined = l; a && !audible; a = lanes.find((x) => x.id === a?.parent))
        if (a.solo) audible = true
      return {
        ...l,
        solo: false,
        mute: l.mute || !audible,
        parent: l.parent && selected.has(l.parent) ? l.parent : undefined,
        send: l.send && selected.has(l.send) ? l.send : undefined,
      }
    })
}
export function localPrints(p: Project) {
  const t = p.production?.timeline
  if (!t) return []
  const seconds = conductor(t, p.bpm).duration
  return t.lanes.flatMap((l) => {
    const prefix = splitInserts(l).print
    return !prefix.length
      ? []
      : [
          {
            lane: l.id,
            inputs: printInputs(t.lanes, l).map((x) => x.id),
            through: prefix.map((f) => f.kind),
            seconds,
            bytes: Math.ceil(seconds * 48000) * 8,
          },
        ]
  })
}
function signature(p: Project, l: Lane) {
  const {
    pan,
    volume,
    mute,
    solo,
    locked,
    name,
    parent,
    vca,
    send,
    sendGain,
    automation,
    panAutomation,
    sendAutomation,
    chain,
    ...source
  } = l
  const pattern =
    l.source === 'mix' ? [p.patch, p.tracks] : p.tracks.find((t) => t.id === l.from || t.id === l.source)
  return JSON.stringify([
    p.bpm,
    p.production!.timeline!.bars,
    p.production!.timeline!.changes,
    splitInserts(l).print,
    source,
    pattern,
  ])
}
type Strip = {
  input: GainNode
  source: DelayNode
  rack: RackRoute
  send: GainNode
  main: GainNode
  gate?: { on: number; at: number }
  stream?: StemStream
  player?: AudioBufferSourceNode
  key: string
}
export class LiveSong {
  private patterns = new PatternCache()
  private slices = new PatternCache(36 * 1024 * 1024)
  private masterFrames = 0
  private warmSeconds = 0
  private context?: { byID: Map<string, Lane>; duration: number; bytes: number }
  private freezeReason(id: string) {
    const env = this.context,
      lane = env?.byID.get(id)
    if (!lane || !env) return 'Master'
    if (this.cached.has(id)) return ''
    if (this.pinned.has(id)) return 'Pinned'
    if (lane.source === 'group') return 'Bus'
    if (lane.locked || lane.mute || lane.frozen) return 'Locked / muted / frozen'
    if (lane.moves?.some((m) => m.kind === 'insert')) return 'Printed insert'
    if (!lane.chain.some((f) => !f.bypass && f.amount)) return 'No active FX'
    if (lane.chain.some((f) => !f.bypass && (f.key || f.ir || f.space || !realtime(f) || latencyFrames(f))))
      return 'Sidechain / IR / latency'
    if (
      this.cached.size >= 4 ||
      env.bytes + env.duration * 48000 * 8 * (this.cached.size + 1) > 160 * 1024 * 1024
    )
      return 'PCM > 160 MiB / 4'
    if ((this.comparisons.get(id) ?? -120) > -54) return 'Δ > −54 dB'
    if (!this.strips.get(id)?.rack.timing.blocks) return 'Measuring'
    return ''
  }
  private strips = new Map<string, Strip>()
  private output: GainNode
  private bus: GainNode
  private route = ''
  private links = new Map<string, DelayNode>()
  private master?: RackRoute
  private eco = false
  private cached = new Map<string, string>()
  private comparisons = new Map<string, number>()
  private preparing = false
  private nextAttempt = 0
  private pinned = new Set<string>()
  pin(id: string) {
    if (!this.strips.has(id) || this.cached.has(id)) return false
    if (this.pinned.has(id)) this.pinned.delete(id)
    else this.pinned.add(id)
    this.strips.get(id)!.rack.quality(this.eco && !this.pinned.has(id))
    return true
  }
  diagnostics() {
    const list = Array.from(this.strips, ([id, s]) => ({
      id,
      ...s.rack.timing,
      pinned: this.pinned.has(id),
      name: this.context?.byID.get(id)?.name ?? id,
      reason: this.freezeReason(id),
      window: s.stream?.metrics(),
      frozen: this.cached.has(id),
      errorDb: this.comparisons.get(id),
    }))
    if (this.master)
      list.push({
        id: 'Master',
        name: 'Master',
        reason: 'Master',
        pinned: false,
        window: undefined,
        ...this.master.timing,
        frozen: false,
        errorDb: undefined,
      })
    return list
      .map((x) => {
        const budgetPct = blockBudget(x.mean, this.ctx.sampleRate)
        const latency =
          x.id === 'Master'
            ? this.masterFrames
            : (this.context?.byID.get(x.id)?.chain ?? []).reduce(
                (s, f) => s + (f.bypass ? 0 : latencyFrames(f)),
                0,
              )
        const deadline = x.window?.margin
        return {
          ...x,
          budgetPct,
          latency,
          preRoll: this.warmSeconds,
          warning: x.invalid
            ? 'invalid'
            : deadline != null && deadline < 180
              ? 'buffer'
              : budgetPct >= 80
                ? 'cpu'
                : undefined,
        }
      })
      .sort((a, b) => b.mean + b.p99 * 0.15 - (a.mean + a.p99 * 0.15))
  }
  async restore(p: Project, id: string, position: (t: number) => number, valid: () => boolean) {
    const cached = this.cached.get(id)
    if (!cached || this.preparing) return false
    this.preparing = true
    this.cached.delete(id)
    this.nextAttempt = this.ctx.currentTime + 15
    try {
      if (await this.sync(p, position, valid)) {
        this.comparisons.delete(id)
        return true
      }
      this.cached.set(id, cached)
      return false
    } catch (e) {
      this.cached.set(id, cached)
      throw e
    } finally {
      this.preparing = false
    }
  }
  async relieve(p: Project, position: (t: number) => number, valid: () => boolean, selected?: string) {
    // Only cache independent tracks and leave the dry source and session editable.
    const timeline = p.production?.timeline
    if (
      !timeline ||
      this.dead ||
      this.preparing ||
      this.cached.size >= 4 ||
      (!selected && this.ctx.currentTime < this.nextAttempt)
    )
      return
    const row = this.diagnostics().find((d) => (!selected || d.id === selected) && !d.frozen && !d.reason)
    if (!row) return
    this.preparing = true
    this.nextAttempt = this.ctx.currentTime + 8
    try {
      const lane = timeline.lanes.find((l) => l.id === row.id)!
      {
        const errorDb = await stripProbe(lane, this.ctx.sampleRate, p)
        if (!valid() || this.dead) return false
        this.comparisons.set(row.id, errorDb)
        if (errorDb > -54) return false
      }
      this.cached.set(row.id, JSON.stringify(lane.chain))
      if (!(await this.sync(p, position, valid))) {
        this.cached.delete(row.id)
        return false
      }
      return true
    } catch {
      this.cached.delete(row.id)
    } finally {
      this.preparing = false
    }
  }
  get reduced() {
    return this.eco
  }
  private budgetHold = 0
  quality(eco: boolean) {
    // Reserve capacity for the output guard, scheduler and upstream nodes.
    let total = 0
    for (const s of this.strips.values()) total += s.rack.timing.mean
    if (total > (128000 / this.ctx.sampleRate) * 0.56) this.budgetHold = this.ctx.currentTime + 6
    eco = eco || this.ctx.currentTime < this.budgetHold
    if (this.eco === eco) return
    this.eco = eco
    this.master?.quality(eco)
    for (const [id, s] of this.strips) s.rack.quality(eco && !this.pinned.has(id))
  }
  private dead = false
  stats = { windows: 0, late: 0, errors: 0, cacheHits: 0 }
  streaming = false
  renders = 0
  changes = 0
  constructor(
    private ctx: AudioContext,
    private destination: AudioNode,
  ) {
    this.bus = ctx.createGain()
    this.output = ctx.createGain()
    this.output.connect(this.destination)
  }
  private make() {
    const input = this.ctx.createGain(),
      rack = new RackRoute(this.ctx, input),
      main = this.ctx.createGain(),
      send = this.ctx.createGain()
    input.channelCountMode = 'explicit'
    input.channelCount = 2
    rack.node.port.postMessage({ eco: this.eco })
    const source = this.ctx.createDelay(1)
    source.connect(input)
    return { input, source, rack, send, main, key: '' } as Strip
  }
  private adjust(g: GainNode, v: number, t: number) {
    const p = g.gain
    p.cancelScheduledValues(t)
    p.setTargetAtTime(v, t, 0.003)
  }
  private drop(s: Strip, time: number) {
    s.stream?.stop(time)
    if (s.player) {
      const player = s.player
      player.onended = () => player.disconnect()
      player.stop(time + 0.024)
    }
    setTimeout(
      () => {
        s.source.disconnect()
        s.input.disconnect()
        s.rack.dispose()
        s.main.disconnect()
        s.send.disconnect()
      },
      Math.max(90, (time - this.ctx.currentTime) * 1000 + 80),
    )
    this.adjust(s.main, 0, time)
    this.adjust(s.send, 0, time)
  }
  async sync(p: Project, position: (time: number) => number, valid: () => boolean, offlineUntil = 0) {
    await prepareRack(this.ctx)
    if (!valid() || this.dead) return
    if (!this.master) {
      this.master = new RackRoute(this.ctx, this.bus, true)
      this.master.node.connect(this.output)
    }
    if (this.cached.size) {
      const song = p.production!.timeline!
      const lanes = song.lanes.map((l) => {
        if (!this.cached.has(l.id)) return l
        if (l.frozen || JSON.stringify(l.chain) !== this.cached.get(l.id)) {
          this.cached.delete(l.id)
          this.comparisons.delete(l.id)
          return l
        }
        const temp = { ...l }
        autoPrint.add(temp)
        return temp
      })
      p = { ...p, production: { ...p.production!, timeline: { ...song, lanes } } }
    }
    const timeline = p.production!.timeline!,
      { lanes, bars, changes } = timeline
    const clock = conductor(timeline, p.bpm),
      { span, duration } = clock
    const master = p.production!.master.filter((f) => !f.bypass)
    this.masterFrames = master.reduce((s, f) => s + latencyFrames(f), 0)
    const ir = await loadImpulses(this.ctx, [...master, ...lanes.flatMap((l) => splitInserts(l).live)])
    if (!valid() || this.dead) return
    const printed = localPrints(p)
    this.context = {
      byID: new Map(lanes.map((l) => [l.id, l])),
      duration,
      bytes: printed.reduce((n, x) => n + (this.cached.has(x.lane) ? 0 : x.bytes), 0),
    }
    const printing = new Set(printed.map((f) => f.lane))
    const plan = alignment(
      lanes.map((l) => ({ ...l, chain: splitInserts(l).live })),
      master,
    )
    const inlet = (id?: string) => (id ? plan.strips.get(id)!.input : plan.master.input)
    const link = (node: AudioNode, n: number, key: string) => {
      if (!n) return node
      const tag = key + '/' + n
      let delay = this.links.get(tag)
      if (!delay) {
        delay = this.ctx.createDelay(1)
        delay.delayTime.value = n / this.ctx.sampleRate
        node.connect(delay)
        this.links.set(tag, delay)
      }
      return delay
    }
    const lookup = (target?: string) => (id: string, offset: number) => {
      const src = this.strips.get(id)?.rack.node
      if (src) return link(src, inlet(target) + offset - plan.arrival(id), 'key/' + id)
    }
    const keyOf = (chain: typeof master) =>
      chain.map((f) => [f.bypass ? null : f.key, f.ir, latencyFrames(f)])
    const routing = JSON.stringify([
      keyOf(master),
      [...printing],
      lanes.map((l) => [l.id, l.parent, l.send, keyOf(splitInserts(l).live)]),
    ])
    const streamed = !!offlineUntil || streamSong(p)
    if (streamed && lanes.length >= 96 && !this.changes) {
      this.budgetHold = this.ctx.currentTime + 12
      this.quality(true)
    }
    const siblings = new Map<string, Map<number, Promise<AudioBuffer>>>()
    const pending = new Map<string, { buffer?: AudioBuffer; stream?: StemStream; key: string }>()
    const prime = clock.at(((position(this.ctx.currentTime) % span) + span) % span)
    for (const l of lanes) {
      if (l.source === 'group' && !printing.has(l.id)) continue
      const inputs = printInputs(lanes, l)
      const key =
        String(streamed) +
        signature(p, l) +
        (inputs.length > 1 ? JSON.stringify([inputs.filter((x) => x.id !== l.id), p.tracks, p.patch]) : '')
      if (this.strips.get(l.id)?.key === key) continue
      const one = {
        ...p,
        production: {
          timeline: {
            bars,
            changes,
            lanes: inputs,
          },
          master: [],
        },
      }
      if (streamed && !printing.has(l.id)) {
        // Only dry, immutable sibling recordings in this sync may share PCM.
        // Pan, gain, sends, dynamics and all worklet state remain per-lane.
        let shared: Map<number, Promise<AudioBuffer>> | undefined
        if (
          inputs.length === 1 &&
          !l.bank &&
          !l.pack &&
          !l.frozen &&
          !l.clips.some((c) => c.samples.length)
        ) {
          const dry = signature(p, { ...l, id: '', clips: l.clips.map((c) => ({ ...c, id: '' })) })
          shared = siblings.get(dry) ?? new Map()
          siblings.set(dry, shared)
        }
        // A later clip edit can reuse previously rendered, immutable windows.
        // Keep the entire overlapping clip to preserve phrasing and alternation.
        const slices =
          shared && !l.releaseSample && !p.patch
            ? {
                pool: this.slices,
                key: (a: number, b: number) => {
                  // Invalidate a cached tail if its source in the effect pre-roll changed.
                  const history = l.moves?.some((m) =>
                    ['delay', 'room', 'filter', 'saturation'].includes(m.kind),
                  )
                    ? 8 * 48000
                    : 0
                  const clips = l.continuePhrase
                    ? l.clips
                    : l.clips.filter(
                        (c) => clock.at(c.at) * 48000 < b && clock.at(c.at + c.length) * 48000 > a - history,
                      )
                  return [
                    a,
                    b,
                    signature(p, { ...l, id: '', clips: clips.map((c) => ({ ...c, id: '' })) }),
                  ].join('/')
                },
              }
            : undefined
        const stream = new StemStream(
          this.ctx,
          one,
          l.id,
          duration,
          this.stats,
          this.patterns,
          shared,
          slices,
          !offlineUntil && lanes.length >= 96,
        )
        await stream.prime(prime)
        if (this.dead || !valid()) return
        pending.set(l.id, { stream, key })
        this.renders++
        continue
      }
      const buffer = await renderSong(one, { lane: l.id, rawLane: true, patternCache: this.patterns })
      if (this.dead || !valid()) return
      pending.set(l.id, { buffer: joinLoop(buffer), key })
      this.renders++
    }
    if (!valid() || this.dead) return
    for (const l of lanes) if (!this.strips.has(l.id)) this.strips.set(l.id, this.make())
    this.streaming = streamed
    // A cold, wide graph can consume more than one hardware quantum before
    // its last strip is connected. Reserve this lead only during graph startup.
    // Reconstruct feedback lines on the main thread. Never replay history in one audio callback.
    let states: import('./stage-dsp.ts').SeekStates | undefined
    const rate = this.ctx.sampleRate
    if (!this.changes && prime > 0) {
      const seconds = Math.min(prime, seekHistorySeconds(master, lanes))
      this.warmSeconds = seconds
      const frames = Math.round(seconds * rate)
      if (frames) {
        states = new WeakMap()
        for (let left = frames; left > 0;) {
          if (!valid() || this.dead) return
          const chunk = Math.min(left, rate * 8)
          await renderSong(p, {
            rate,
            seekStates: states,
            patternCache: this.patterns,
            window: { mix: true, start: Math.round(prime * rate) - left, frames: chunk },
          })
          left -= chunk
        }
        if (!valid() || this.dead) return
      }
    }
    const cold = streamed && !this.changes && pending.size >= 16
    const lead = cold
      ? Math.min(maxGraphLead, 0.085 + 0.0025 * pending.size + (this.ctx.baseLatency || 0))
      : streamed
        ? 0.075
        : 0.025
    const ready = this.ctx.currentTime + (pending.size ? Math.max(lead, this.ctx.baseLatency || 0) : 0.002)
    const t = states ? (Math.ceil((ready * rate) / 128) * 128) / rate : ready
    if (states) {
      // A fade before the feedback line erases the very samples we just restored.
      this.output.gain.setValueAtTime(0, t)
      this.output.gain.linearRampToValueAtTime(1, t + 0.008)
    }
    const step = ((position(t) % span) + span) % span
    const byId = new Map(lanes.map((l) => [l.id, l]))
    for (const [id, s] of this.strips)
      if (!byId.has(id)) {
        this.drop(s, t)
        this.strips.delete(id)
        this.pinned.delete(id)
      }
    if (routing !== this.route) {
      for (const d of this.links.values()) d.disconnect()
      this.links.clear()
      for (const s of this.strips.values()) {
        s.rack.node.disconnect()
        s.rack.node.connect(s.main, 0)
        s.rack.node.connect(s.send, 1)
      }
    }
    const solo = lanes.some((l) => l.solo)
    for (const l of lanes) {
      const s = this.strips.get(l.id)!
      if (routing !== this.route) {
        s.source.delayTime.setValueAtTime(inlet(l.id) / this.ctx.sampleRate, t)
        s.main.disconnect()
        s.send.disconnect()
        if (!l.parent || !printing.has(l.parent))
          link(s.main, inlet(l.parent) - plan.arrival(l.id), 'main/' + l.id).connect(
            l.parent ? this.strips.get(l.parent)!.input : this.bus,
          )
        if (l.send && !printing.has(l.send))
          link(s.send, inlet(l.send) - plan.arrival(l.id), 'send/' + l.id).connect(
            this.strips.get(l.send)!.input,
          )
      }
      const change = pending.get(l.id)
      if (change || (l.source === 'group' && !printing.has(l.id) && (s.player || s.stream))) {
        if (s.stream) {
          s.stream.stop(t)
          s.stream = undefined
          s.key = ''
        }
        if (s.player) {
          const old = s.player,
            fade = (old as AudioBufferSourceNode & { fader: GainNode }).fader
          this.adjust(fade, 0, t)
          old.onended = () => {
            old.disconnect()
            fade.disconnect()
          }
          old.stop(t + 0.024)
          s.player = undefined
          s.key = ''
        }
        if (change?.stream) {
          s.stream = change.stream
          const scheduled = s.stream.start(s.source, t, clock.at(step), offlineUntil, !!states)
          if (offlineUntil) await scheduled
          s.key = change.key
        } else if (change?.buffer) {
          const player = this.ctx.createBufferSource(),
            fader = this.ctx.createGain()
          player.buffer = change.buffer
          player.loop = true
          player.connect(fader).connect(s.source)
          fader.gain.setValueAtTime(states ? 1 : 0, t)
          fader.gain.linearRampToValueAtTime(1, t + 0.006)
          player.start(t, clock.at(step))
          s.player = Object.assign(player, { fader })
          s.key = change.key
        }
      }
      let audible = !solo || l.source === 'group'
      for (let n: Lane | undefined = l; n && !audible; n = n.parent ? byId.get(n.parent) : undefined)
        audible = n.solo
      const vca = l.vca ? byId.get(l.vca) : undefined
      const on = audible && !l.mute ? 1 : 0
      // A pan or insert edit shouldn't reschedule every main and send.
      // An earlier command still has to replace a transition waiting for pre-roll.
      if (s.gate?.on !== on || t < s.gate.at) {
        this.adjust(s.main, on, t)
        this.adjust(s.send, on, t)
        s.gate = { on, at: t }
      }
      s.rack.set(splitInserts(l).live, clock, t, clock.at(step), lookup(l.id), ir, l, vca, states)
    }
    this.master.set(master, clock, t, clock.at(step), lookup(), ir, undefined, undefined, states)
    const first = !this.changes
    this.route = routing
    if (first && (this.ctx.state === 'running' || 'startRendering' in this.ctx)) {
      await Promise.all([
        this.master.configured(),
        ...[...this.strips.values()].map((s) => s.rack.configured()),
      ])
      if (this.dead || !valid()) return
    }
    this.changes++
    return { step, start: t, span, duration, clock }
  }
  stop(t: number) {
    this.dead = true
    this.adjust(this.bus, 0, t)
    for (const s of this.strips.values()) this.drop(s, t)
    this.strips.clear()
    this.patterns.clear()
    setTimeout(
      () => {
        this.bus.disconnect()
        for (const d of this.links.values()) d.disconnect()
        this.links.clear()
        this.output.disconnect()
        this.master?.dispose()
      },
      Math.max(50, (t - this.ctx.currentTime) * 1000 + 55),
    )
  }
}

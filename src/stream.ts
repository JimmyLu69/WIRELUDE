import type { Project } from './types.ts'
import { renderSong, type PatternCache } from './song-render.ts'
const rate = 48000
let stripe = 0
export type StreamStats = {
  windows: number
  late: number
  errors: number
  lastError?: string
  cacheHits: number
  shared?: number
  reused?: number
}
export class StemStream {
  private cache = new Map<number, Promise<AudioBuffer>>()
  private primed = new Map<number, AudioBuffer>()
  private active = new Set<AudioBufferSourceNode>()
  private fader: GainNode
  private timer?: ReturnType<typeof setTimeout>
  private dead = false
  private cost = 0.35
  private times: number[] = []
  private anchorMargin = Infinity
  private failures = 0
  private missCount = 0
  private worst = 0
  private recovered = 0
  private fault = false
  private cursor = 0
  // Spread deadline work across the prefetch interval for independent lanes.
  private stripe = (stripe++ * 53) % 128
  private scheduledUntil = 0
  private extra = false
  private leadSeconds() {
    // Keep render jitter in the prefetch budget even after a few fast hits.
    const recent = this.times.slice(-16).sort((a, b) => a - b)
    const p95 = (recent[Math.ceil(0.95 * recent.length) - 1] ?? 0) / 1000
    const base = Math.max(this.extra ? 1.85 : 0.85, this.cost * 2 + 0.6, p95 * 1.4 + 0.35)
    // A wide mix can otherwise queue dozens of graph edits in one output
    // interval. Spread work earlier without shortening the slowest lane's lead.
    const spread = this.wide && this.count > 2 ? 1.45 : 0.384
    return Math.min(2.75, base) + (this.stripe / 128) * Math.min(spread, Math.max(0, 2.75 - base))
  }
  private stableWindows = 0
  private maxSourceFrames = 0
  metrics() {
    const times = this.times.toSorted((a, b) => a - b)
    return {
      p95: times[Math.ceil(times.length * 0.95) - 1] ?? 0,
      p99: times[Math.ceil(times.length * 0.99) - 1] ?? 0,
      worst: this.worst,
      maxSourceSeconds: this.maxSourceFrames / rate,
      maxSourceBytes: this.maxSourceFrames * 8,
      margin: Number.isFinite(this.anchorMargin) ? this.anchorMargin : null,
      late: this.missCount,
      errors: this.failures,
      recovered: this.recovered,
      prepare: this.extra ? 2 : 1,
      cached: this.cache.size,
      targetMs: Math.round(1000 * this.leadSeconds()),
      aheadMs: Math.max(0, Math.round(1000 * (this.scheduledUntil - this.ctx.currentTime))),
      bytes: Math.min(this.frames, Math.ceil(this.frames / this.count) + 384) * 8 * this.cache.size,
      stepSeconds: this.cursor,
    }
  }
  private count: number
  private frames: number
  private anchor = 0
  constructor(
    private ctx: AudioContext,
    private p: Project,
    private lane: string,
    private duration: number,
    private stats: StreamStats,
    private patterns?: PatternCache,
    private shared?: Map<number, Promise<AudioBuffer>>,
    private slices?: { pool: PatternCache; key: (a: number, b: number) => string },
    private wide = false,
  ) {
    this.fader = ctx.createGain()
    this.frames = Math.round(rate * duration)
    this.count = Math.max(1, Math.ceil(duration / 3))
  }
  private edge(i: number) {
    return Math.round((i * this.frames) / this.count)
  }
  private slot(t: number) {
    return Math.floor((t / this.duration) * this.count) % this.count
  }
  private entry = 0
  // In wide sessions the graph lock for adding and retiring a gain on
  // every lane can stall the worklet clock. Apply the same 8 ms ramps to
  // new PCM before sharing. The entry window may begin inside a crossfade.
  private blend(i: number) {
    if (!this.wide || this.ctx.sampleRate !== rate || this.count === 1) return ''
    return i && i !== this.entry ? 'both' : 'tail'
  }
  private read(i: number) {
    const cached = this.cache.get(i)
    if (cached) {
      this.stats.cacheHits++
      return cached
    }
    const start = this.edge(i),
      end = this.edge(i + 1)
    const frames = Math.min(this.frames, end + 384) - start
    const blend = this.blend(i)
    const begin = performance.now()
    const found = this.shared?.get(i)
    if (found) this.stats.shared = (this.stats.shared ?? 0) + 1
    const render = () =>
      renderSong(this.p, {
        patternCache: this.patterns,
        lane: this.lane,
        rawLane: true,
        onVoice: (n) => {
          this.maxSourceFrames = Math.max(n, this.maxSourceFrames)
        },
        window: { start, frames },
      }).then((b) => {
        // Window edge fades are applied exactly once, before publishing the PCM.
        if (!i || i === this.count - 1)
          for (let ch = 0; ch < 2; ch++) {
            const x = b.getChannelData(ch)
            for (let k = 0; k < Math.min(192, x.length); k++) {
              if (!i) x[k] *= k / 192
              if (i === this.count - 1) x[x.length - 1 - k] *= k / 192
            }
          }
        if (blend)
          for (let ch = 0; ch < 2; ch++) {
            const x = b.getChannelData(ch)
            for (let k = 0; k < 384; k++) {
              if (blend === 'both') x[k] *= k / 384
              if (i < this.count - 1) x[end - start + k] *= 1 - k / 384
            }
          }
        return b
      })
    const hits = this.slices?.pool.hits
    const pcm =
      found ??
      (this.slices ? this.slices.pool.get(blend + this.slices.key(start, start + frames), render) : render())
    if (this.slices?.pool.hits !== hits) this.stats.reused = (this.stats.reused ?? 0) + 1
    if (!found && this.shared) {
      const group = this.shared
      group.set(i, pcm)
      while (group.size > 3) group.delete(group.keys().next().value!)
      void pcm.catch(() => {
        if (group.get(i) === pcm) group.delete(i)
      })
    }
    const work = pcm.then((b) => {
      const ms = performance.now() - begin
      this.times.push(ms)
      if (this.times.length > 64) this.times.shift()
      this.worst = Math.max(this.worst, ms)
      this.cost = Math.max(this.cost * 0.75, ms / 1000)
      if (this.cost > 0.75) this.extra = true
      // Increase look-ahead under load, then release the extra PCM after recovery.
      if (!found) {
        const elapsed = (performance.now() - begin) / 1000
        if (elapsed > (0.3 * this.duration) / this.count) {
          this.extra = true
          this.stableWindows = 0
        } else if (this.extra && elapsed < (0.1 * this.duration) / this.count && ++this.stableWindows >= 8) {
          this.extra = false
          this.stableWindows = 0
        }
      }
      this.stats.windows++
      return b
    })
    this.cache.set(i, work)
    while (this.cache.size > (this.extra ? 4 : 3)) this.cache.delete(this.cache.keys().next().value!)
    return work
  }
  async prime(pos: number) {
    const i = this.slot(pos)
    this.entry = i
    const next = (i + 1) % this.count
    // Keep failed reads in the cache until the transport reaches that slot.
    // The scheduler reports each one once and preserves the time of healthy audio.
    const slots = i === next ? [i] : [i, next]
    const attempts = await Promise.allSettled(slots.map((slot) => this.read(slot)))
    if (this.dead) return
    attempts.forEach((attempt, j) => {
      if (attempt.status === 'fulfilled') this.primed.set(slots[j], attempt.value)
    })
  }
  start(input: AudioNode, time: number, pos: number, offlineUntil = 0, warm = false) {
    this.fader.connect(input)
    this.fader.gain.setValueAtTime(warm ? 1 : 0, time)
    this.fader.gain.linearRampToValueAtTime(1, time + 0.008)
    this.anchor = time - pos
    return this.schedule(this.slot(pos), time, offlineUntil)
  }
  private async schedule(i: number, minTime: number, offlineUntil = 0): Promise<void> {
    try {
      // Schedule the initial attack synchronously. A cached Promise would still
      // yield until every strip finished building its rack and automation.
      const ready = this.primed.get(i)
      let b = ready
      if (!b) {
        try {
          b = await this.read(i)
        } catch (err) {
          if (this.dead) return
          this.cache.delete(i)
          this.stats.errors++
          this.failures++
          this.fault = true
          this.stats.lastError = this.lane + ' @ ' + (this.edge(i) / rate).toFixed(3) + ' s · ' + String(err)
          // A failed window is silent. Keep the original transport anchor and
          // retry this slot only on the next lap, never in a tight retry loop.
        }
      }
      this.primed.clear()
      if (this.dead) return
      const begin = this.anchor + this.edge(i) / rate
      const end = this.anchor + this.edge(i + 1) / rate
      const t = Math.max(minTime, begin, this.ctx.currentTime)
      const due = Math.max(begin, minTime)
      this.cursor = this.edge(i) / rate
      if (!ready) {
        this.anchorMargin = (due - this.ctx.currentTime) * 1000
        this.extra = this.cost > 0.75 || this.anchorMargin < 180 || (this.extra && this.anchorMargin < 720)
      }
      if (t > due + 0.001) {
        this.stats.late++
        this.missCount++
        this.stableWindows = 0
        this.extra = true
      }
      if (b && this.fault && t < end) {
        this.fault = false
        this.recovered++
      }
      if (b && t < end) {
        const blend = this.blend(i)
        const rampIn = i && t === begin && blend !== 'both'
        const rampOut = i < this.count - 1 && !blend
        const node = this.ctx.createBufferSource(),
          g = rampIn || rampOut ? this.ctx.createGain() : undefined
        node.buffer = b
        this.active.add(node)
        if (g) node.connect(g).connect(this.fader)
        else node.connect(this.fader)
        if (g && rampIn) {
          // A fractional frame may start the source one sample before the
          // automation event. Default unity here doubles that seam sample.
          g.gain.value = 0
          g.gain.setValueAtTime(0, t)
          g.gain.linearRampToValueAtTime(1, t + 0.008)
        }
        if (g && rampOut) {
          g.gain.setValueAtTime(1, end)
          g.gain.linearRampToValueAtTime(0, end + 0.008)
        }
        const release = () => {
          node.disconnect()
          g?.disconnect()
        }
        node.onended = () => {
          this.active.delete(node)
          // Every lane ends at the same seam. These nodes are silent, so
          // retire them in batches instead of taking all graph locks at once.
          if (this.wide && !this.dead) setTimeout(release, this.stripe * 5)
          else release()
        }
        node.start(t, t - begin)
        this.scheduledUntil = end
      }
      const next = (i + 1) % this.count
      // Prepare the next block as soon as the current one is scheduled.
      if (!this.cache.has(next)) void this.read(next).catch(() => this.cache.delete(next))
      if (this.extra && this.count > 2) {
        const more = (next + 1) % this.count
        if (!this.cache.has(more)) void this.read(more).catch(() => this.cache.delete(more))
      }
      if (!next) this.anchor += this.duration
      // OfflineAudioContext renders faster than wall time. Schedule all the
      // relevant windows before starting the clock in a bounded diagnostic.
      if (offlineUntil) {
        if (end < offlineUntil) return this.schedule(next, end, offlineUntil)
        return
      }
      this.timer = setTimeout(
        () => void this.schedule(next, end),
        Math.max(0, (end - this.ctx.currentTime - this.leadSeconds()) * 1000),
      )
    } catch (err) {
      if (!this.dead) {
        this.stats.errors++
        this.stats.lastError = String(err)
      }
    }
  }
  stop(time: number) {
    this.dead = true
    clearTimeout(this.timer)
    this.cache.clear()
    this.primed.clear()
    this.fader.gain.cancelScheduledValues(time)
    this.fader.gain.setTargetAtTime(0, time, 0.003)
    for (const n of this.active) n.stop(time + 0.03)
    setTimeout(() => this.fader.disconnect(), Math.max(75, 1000 * (time - this.ctx.currentTime) + 75))
  }
}

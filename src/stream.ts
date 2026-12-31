import type { Project } from './types.ts'
import { renderSong, type PatternCache } from './song-render.ts'
const rate = 48000
export type StreamStats = {
  windows: number
  late: number
  errors: number
  lastError?: string
  cacheHits: number
}
export class StemStream {
  private cache = new Map<number, Promise<AudioBuffer>>()
  private primed = new Map<number, AudioBuffer>()
  private active = new Set<AudioBufferSourceNode>()
  private fader: GainNode
  private timer?: ReturnType<typeof setTimeout>
  private dead = false
  private cost = 0.35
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
  private read(i: number) {
    const cached = this.cache.get(i)
    if (cached) {
      this.stats.cacheHits++
      return cached
    }
    const start = this.edge(i),
      end = this.edge(i + 1)
    const frames = Math.min(this.frames, end + 384) - start
    const begin = performance.now()
    const work = renderSong(this.p, {
      patternCache: this.patterns,
      lane: this.lane,
      rawLane: true,
      window: { start, frames },
    }).then((b) => {
      this.cost = Math.max(this.cost * 0.75, (performance.now() - begin) / 1000)
      this.stats.windows++
      if (!i || i === this.count - 1)
        for (let ch = 0; ch < 2; ch++) {
          const x = b.getChannelData(ch)
          for (let k = 0; k < Math.min(192, x.length); k++) {
            if (!i) x[k] *= k / 192
            if (i === this.count - 1) x[x.length - 1 - k] *= k / 192
          }
        }
      return b
    })
    this.cache.set(i, work)
    while (this.cache.size > (this.cost > 1 ? 4 : 3)) this.cache.delete(this.cache.keys().next().value!)
    return work
  }
  async prime(pos: number) {
    const i = this.slot(pos)
    const next = (i + 1) % this.count
    const [now, after] = await Promise.all([this.read(i), this.read(next)])
    if (!this.dead) {
      this.primed.set(i, now)
      this.primed.set(next, after)
    }
  }
  start(input: AudioNode, time: number, pos: number) {
    this.fader.connect(input)
    this.fader.gain.setValueAtTime(0, time)
    this.fader.gain.linearRampToValueAtTime(1, time + 0.008)
    this.anchor = time - pos
    void this.schedule(this.slot(pos), time)
  }
  private async schedule(i: number, minTime: number) {
    try {
      // Schedule the initial attack synchronously. A cached Promise would still
      // yield until every strip finished building its rack and automation.
      const ready = this.primed.get(i)
      const b = ready ?? (await this.read(i))
      this.primed.clear()
      if (this.dead) return
      const begin = this.anchor + this.edge(i) / rate
      const end = this.anchor + this.edge(i + 1) / rate
      const t = Math.max(minTime, begin, this.ctx.currentTime)
      if (t > Math.max(begin, minTime) + 0.001) this.stats.late++
      if (t < end) {
        const node = this.ctx.createBufferSource(),
          g = this.ctx.createGain()
        node.buffer = b
        this.active.add(node)
        node.connect(g).connect(this.fader)
        if (i && t === begin) {
          g.gain.setValueAtTime(0, t)
          g.gain.linearRampToValueAtTime(1, t + 0.008)
        }
        if (i < this.count - 1) {
          g.gain.setValueAtTime(1, end)
          g.gain.linearRampToValueAtTime(0, end + 0.008)
        }
        node.onended = () => {
          node.disconnect()
          g.disconnect()
          this.active.delete(node)
        }
        node.start(t, t - begin)
      }
      const next = (i + 1) % this.count
      // Prepare the next block as soon as the current one is scheduled.
      if (!this.cache.has(next)) void this.read(next).catch(() => this.cache.delete(next))
      if (this.cost > 1 && this.count > 2) {
        const more = (next + 1) % this.count
        if (!this.cache.has(more)) void this.read(more).catch(() => this.cache.delete(more))
      }
      if (!next) this.anchor += this.duration
      this.timer = setTimeout(
        () => void this.schedule(next, end),
        Math.max(
          0,
          (end - this.ctx.currentTime - Math.min(2.75, Math.max(0.85, this.cost * 2 + 0.6))) * 1000,
        ),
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

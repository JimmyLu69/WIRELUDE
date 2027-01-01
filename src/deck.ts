import type { Engine } from './audio.ts'
import { joinLoop } from './audio.ts'
import { measureMaster } from './space-meter.ts'
import { conductor } from './conductor.ts'
import type { Project } from './types.ts'
import { audibleDifference } from './audible.ts'
import { renderSong } from './song-render.ts'
import { changes, noteView, selectedEdits } from './cherry.ts'
import { applyEdits } from './core.ts'
import { mergeVersion } from './versions.ts'

export async function parallelMap<T, U>(items: T[], fn: (item: T, index: number) => Promise<U>, limit = 2) {
  const results: U[] = []
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(items.length, limit) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await fn(items[index], index)
      }
    }),
  )
  return results
}
export function grid(p: Project) {
  const clock = conductor(p.production?.timeline ?? { bars: p.patch?.bars ?? 8 }, p.bpm)
  return {
    duration: clock.duration,
    bars: clock.markers.map((m) => clock.at(m.start)),
    beats: clock.markers.flatMap((m) =>
      Array.from({ length: m.beats }, (_, i) => clock.at(m.start + (i * 16) / m.unit)),
    ),
  }
}
export function nextEdge(now: number, start: number, duration: number, points: number[]) {
  const elapsed = Math.max(0, now - start),
    cycle = Math.floor(elapsed / duration)
  return start + cycle * duration + (points.find((x) => x > elapsed - cycle * duration + 0.00001) ?? duration)
}
export function levels(buffers: AudioBuffer[]) {
  const readings = buffers.map(measureMaster),
    quietest = Math.min(...readings.map((r) => r.integrated))
  if (!Number.isFinite(quietest)) throw Error('Cannot compare silence or a very short excerpt')
  const target = Math.min(quietest, ...readings.map((r) => r.integrated - r.truePeak - 1))
  return readings.map((r) => 10 ** ((target - r.integrated) / 20))
}
export function rangeLoop(buffer: AudioBuffer, from: number, to: number) {
  const rate = buffer.sampleRate,
    first = Math.max(0, Math.floor(from * rate)),
    end = Math.min(buffer.length, Math.ceil(to * rate))
  if (end <= first) throw Error('Choose a longer excerpt')
  if (!first && end === buffer.length) return joinLoop(buffer)
  const out = new AudioBuffer({ sampleRate: rate, length: end - first, numberOfChannels: 2 })
  for (let c = 0; c < 2; c++) out.copyToChannel(buffer.getChannelData(c).subarray(first, end), c)
  return joinLoop(out)
}
export async function compareAudio(projects: Project[], range: boolean) {
  const clocks = projects.map(grid)
  if (clocks.some((x) => JSON.stringify(x) !== JSON.stringify(clocks[0])))
    throw Error('Choose versions with the same tempo and meter')
  if (clocks[0].duration * projects.length > 640) throw Error('Choose fewer versions or a shorter timeline')
  const all = await parallelMap(projects, (p) => renderSong(p))
  if (all.some((b) => b.length !== all[0].length)) throw Error('Version lengths differ')
  const different = range
    ? all
        .slice(1)
        .map((b) => audibleDifference(all[0], b))
        .filter((x) => x.changed)
    : []
  const start = different.length ? Math.min(...different.map((d) => d.from)) : 0
  const end = different.length ? Math.max(...different.map((d) => d.to)) : all[0].duration
  const buffers = all.map((x) => rangeLoop(x, Math.max(0, start - 0.25), Math.min(x.duration, end + 0.25)))
  return { buffers, gains: levels(buffers), seconds: buffers[0].duration }
}
type Port = ReturnType<Engine['openDeck']>
export class LoopBank {
  private rows: { node: AudioBufferSourceNode; fader: GainNode }[] = []
  private pending?: { undo: () => void; time: number }
  anchor = 0
  duration = 0
  constructor(private bus: Port) {}
  get now() {
    return this.bus.ctx.currentTime
  }
  get active() {
    return !this.bus.closed
  }
  get scheduled() {
    return !!this.pending && this.now < this.pending.time
  }
  get elapsed() {
    return this.duration ? Math.max(0, this.now - this.anchor) % this.duration : 0
  }
  start(buffers: AudioBuffer[], gains: number[], repeat?: { buffers: AudioBuffer[]; start: number }) {
    if (!buffers.length || buffers.some((b) => b.length !== buffers[0].length))
      throw Error('Loop lengths differ')
    if (!this.active) return
    this.duration = buffers[0].duration
    this.anchor = this.now + 0.07
    for (const [i, b] of buffers.entries()) this.attach(b, this.anchor, repeat?.buffers[i], repeat?.start)
    this.mix(gains, this.anchor)
  }
  private attach(buffer: AudioBuffer, time: number, repeat?: AudioBuffer, start = 0) {
    const { ctx, out } = this.bus,
      node = ctx.createBufferSource(),
      fader = ctx.createGain()
    node.buffer = repeat ?? buffer
    node.loop = true
    if (repeat) {
      const first = ctx.createBufferSource()
      first.buffer = buffer
      first.connect(fader)
      first.start(time)
      this.bus.sources.add(first)
      first.onended = () => {
        this.bus.sources.delete(first)
        first.disconnect()
      }
      node.loopStart = start
    }
    fader.gain.value = 0
    node.connect(fader).connect(out)
    if (repeat) node.start(time + this.duration, start)
    else node.start(time, Math.max(0, time - this.anchor) % this.duration)
    this.bus.sources.add(node)
    node.onended = () => {
      this.bus.sources.delete(node)
      node.disconnect()
      fader.disconnect()
    }
    this.rows.push({ node, fader })
  }
  mix(gains: number[], time = this.now + 0.008, fade = 0.025) {
    if (!this.active) return
    if (gains.length !== this.rows.length || gains.some((x) => !Number.isFinite(x) || x < 0 || x > 2))
      throw Error('Invalid levels')
    this.rows.forEach(({ fader }, i) => {
      const g = fader.gain
      g.cancelAndHoldAtTime(this.now + 0.001)
      g.setValueAtTime(g.value, time)
      g.linearRampToValueAtTime(gains[i], time + fade)
    })
  }
  // Remove a queued switch while the old loop is still at full gain.
  revoke() {
    if (!this.active || !this.pending || this.now >= this.pending.time - 0.012) return false
    this.pending.undo()
    this.pending = undefined
    return true
  }
  replace(buffer: AudioBuffer, time: number) {
    if (!this.active) return
    if (Math.abs(buffer.duration - this.duration) > 0.0001) throw Error('Keep the current tempo and length')
    if (time < this.now + 0.005) throw Error('Missed boundary')
    this.attach(buffer, time)
    this.mix([0, 1], time, 0.016)
    const previous = this.rows.shift()!
    const replacement = this.rows[0]
    // Defer disposal until the crossfade. An already scheduled stop cannot be
    // cancelled reliably in every browser.
    const dispose = () => {
      if (!this.active) return
      if (this.now < time) {
        timer = setTimeout(dispose, Math.max(50, (time - this.now) * 1000))
        return
      }
      previous.node.stop(Math.max(this.now, time + 0.03))
      if (this.pending?.time === time) this.pending = undefined
    }
    let timer = setTimeout(dispose, Math.max(0, (time - this.now) * 1000))
    this.pending = {
      time,
      undo: () => {
        clearTimeout(timer)
        replacement.node.stop()
        previous.fader.gain.cancelScheduledValues(time)
        previous.fader.gain.setValueAtTime(1, this.now + 0.001)
        this.rows = [previous]
      },
    }
  }
  close() {
    this.bus.cancel()
  }
}
export function combineParts(base: Project, projects: Project[], assignments: Record<string, number>) {
  let combined = base
  for (const [id, i] of Object.entries(assignments)) {
    if (i < 0 || !projects[i]) continue
    const selected = noteView(base, changes(base, projects[i])).filter(
      (r) =>
        r.pitch != null &&
        ((id === r.track && !(id === 'drums' && (assignments['drums/' + r.pitch] ?? -1) >= 0)) ||
          id === r.lane ||
          (r.track === 'drums' && id === 'drums/' + r.pitch)),
    )
    if (!selected.length) continue
    const part = applyEdits(base, selectedEdits(base, selected))
    const m = mergeVersion(base, part, combined)
    if (m.conflicts.length) throw Error(m.conflicts.join(', '))
    if (m.edits.length) combined = applyEdits(combined, m.edits)
  }
  const edits = selectedEdits(base, changes(base, combined))
  if (!edits.length) throw Error('Select a part with note changes')
  return edits
}

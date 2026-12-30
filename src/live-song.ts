import type { Project } from './types.ts'
import type { Lane } from './production.ts'
import { renderSong } from './song-render.ts'
import { joinLoop } from './audio.ts'

import { LiveRack, prepareRack, realtime, splitInserts } from './live-rack.ts'
import { conductor } from './conductor.ts'
export function directSong(p: Project) {
  const t = p.production?.timeline
  if (!t) return false
  const bytes = conductor(t, p.bpm).duration * 48000 * 8 * t.lanes.filter((l) => l.source !== 'group').length
  const master = p.production!.master.filter((f) => !f.bypass)
  if (
    bytes > 320 * 1024 * 1024 ||
    master.some((f) => !realtime(f)) ||
    new Set(master.map((f) => f.key).filter(Boolean)).size > 1
  )
    return false
  return t.lanes.every((l) => {
    const { live, print } = splitInserts(l)
    return (
      !print.some((f) => l.source === 'group' || f.key) &&
      new Set(live.filter((f) => !f.bypass && f.key).map((f) => f.key)).size <= 1
    )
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
  rack: LiveRack
  send: GainNode
  main: GainNode
  player?: AudioBufferSourceNode
  key: string
}
export class LiveSong {
  private strips = new Map<string, Strip>()
  private bus: GainNode
  private route = ''
  private master?: LiveRack
  private eco = false
  quality(eco: boolean) {
    if (this.eco === eco) return
    this.eco = eco
    this.master?.node.port.postMessage({ eco })
    for (const s of this.strips.values()) s.rack.node.port.postMessage({ eco })
  }
  private dead = false
  renders = 0
  changes = 0
  constructor(
    private ctx: AudioContext,
    private destination: AudioNode,
  ) {
    this.bus = ctx.createGain()
  }
  private make() {
    const input = this.ctx.createGain(),
      rack = new LiveRack(this.ctx),
      main = this.ctx.createGain(),
      send = this.ctx.createGain()
    input.channelCountMode = 'explicit'
    input.channelCount = 2
    input.connect(rack.node)
    rack.node.port.postMessage({ eco: this.eco })
    return { input, rack, send, main, key: '' } as Strip
  }
  private adjust(g: GainNode, v: number, t: number) {
    const p = g.gain
    p.cancelScheduledValues(t)
    p.setTargetAtTime(v, t, 0.003)
  }
  private drop(s: Strip, time: number) {
    if (s.player) {
      const player = s.player
      player.onended = () => player.disconnect()
      player.stop(time + 0.024)
    }
    setTimeout(
      () => {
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
  async sync(p: Project, position: (time: number) => number, valid: () => boolean) {
    await prepareRack(this.ctx)
    if (!valid() || this.dead) return
    if (!this.master) {
      this.master = new LiveRack(this.ctx, true)
      this.bus.connect(this.master.node).connect(this.destination)
    }
    const timeline = p.production!.timeline!,
      { lanes, bars, changes } = timeline
    const clock = conductor(timeline, p.bpm),
      { span, duration } = clock
    const master = p.production!.master.filter((f) => !f.bypass)
    const keyOf = (chain: typeof master) => chain.find((f) => !f.bypass && f.key)?.key
    const routing = JSON.stringify([
      keyOf(master),
      lanes.map((l) => [l.id, l.parent, l.send, keyOf(splitInserts(l).live)]),
    ])
    const pending = new Map<string, { buffer: AudioBuffer; key: string }>()
    for (const l of lanes) {
      if (l.source === 'group') continue
      const key = signature(p, l)
      if (this.strips.get(l.id)?.key === key) continue
      const one = {
        ...p,
        production: {
          timeline: {
            bars,
            changes,
            lanes: [{ ...l, chain: splitInserts(l).print, parent: undefined, send: undefined }],
          },
          master: [],
        },
      }
      const buffer = await renderSong(one, { lane: l.id, rawLane: true })
      if (this.dead || !valid()) return
      pending.set(l.id, { buffer: joinLoop(buffer), key })
      this.renders++
    }
    if (!valid() || this.dead) return
    for (const l of lanes) if (!this.strips.has(l.id)) this.strips.set(l.id, this.make())
    const t = this.ctx.currentTime + (pending.size ? Math.max(0.025, this.ctx.baseLatency || 0) : 0.002)
    const step = ((position(t) % span) + span) % span
    const byId = new Map(lanes.map((l) => [l.id, l]))
    for (const [id, s] of this.strips)
      if (!byId.has(id)) {
        this.drop(s, t)
        this.strips.delete(id)
      }
    if (routing !== this.route) {
      for (const s of this.strips.values()) {
        s.rack.node.disconnect()
        s.rack.node.connect(s.main, 0)
        s.rack.node.connect(s.send, 1)
      }
      const hook = (chain: typeof master, dest: LiveRack) => {
        const id = keyOf(chain)
        if (id) this.strips.get(id)?.rack.node.connect(dest.node, 0, 1)
      }
      hook(master, this.master)
      for (const l of lanes) hook(splitInserts(l).live, this.strips.get(l.id)!.rack)
    }
    const solo = lanes.some((l) => l.solo)
    for (const l of lanes) {
      const s = this.strips.get(l.id)!
      if (routing !== this.route) {
        s.main.disconnect()
        s.send.disconnect()
        s.main.connect(l.parent ? this.strips.get(l.parent)!.input : this.bus)
        if (l.send) s.send.connect(this.strips.get(l.send)!.input)
      }
      const change = pending.get(l.id)
      if (change || (l.source === 'group' && s.player)) {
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
        if (change) {
          const player = this.ctx.createBufferSource(),
            fader = this.ctx.createGain()
          player.buffer = change.buffer
          player.loop = true
          player.connect(fader).connect(s.input)
          fader.gain.setValueAtTime(0, t)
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
      this.adjust(s.main, on, t)
      this.adjust(s.send, on, t)
      s.rack.set(splitInserts(l).live, clock, t, clock.at(step), l, vca)
    }
    this.master.set(master, clock, t, clock.at(step))
    this.route = routing
    this.changes++
    return { step, start: t, span, duration, clock }
  }
  stop(t: number) {
    this.dead = true
    this.adjust(this.bus, 0, t)
    for (const s of this.strips.values()) this.drop(s, t)
    this.strips.clear()
    setTimeout(
      () => {
        this.bus.disconnect()
        this.master?.dispose()
      },
      Math.max(50, (t - this.ctx.currentTime) * 1000 + 55),
    )
  }
}

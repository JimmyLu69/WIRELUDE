import type { Project } from './types.ts'
import type { Lane } from './production.ts'
import { renderSong } from './song-render.ts'
import { joinLoop } from './audio.ts'

// Keep summing and faders on the audio thread. Nonlinear shared processing
// must be printed after the actual sum and cannot be distributed over stems.
export function directSong(p: Project) {
  const t = p.production?.timeline
  if (!t || t.changes?.length || p.production!.master.some((f) => !f.bypass && f.kind !== 'trim'))
    return false
  const bytes = ((t.bars * 240) / p.bpm) * 48000 * 8 * t.lanes.filter((l) => l.source !== 'group').length
  return (
    bytes <= 320 * 1024 * 1024 &&
    !t.lanes.some(
      (l) =>
        l.chain.some((f) => !f.bypass && (l.source === 'group' || f.key)) ||
        l.automation.length ||
        l.panAutomation?.length ||
        l.sendAutomation?.length,
    )
  )
}
function signature(p: Project, l: Lane) {
  const { pan, volume, mute, solo, locked, name, parent, vca, send, sendGain, ...source } = l
  const pattern =
    l.source === 'mix' ? [p.patch, p.tracks] : p.tracks.find((t) => t.id === l.from || t.id === l.source)
  return JSON.stringify([p.bpm, p.production!.timeline!.bars, source, pattern])
}
type Strip = {
  input: GainNode
  left: GainNode
  right: GainNode
  send: GainNode
  main: GainNode
  player?: AudioBufferSourceNode
  key: string
}
export class LiveSong {
  private strips = new Map<string, Strip>()
  private bus: GainNode
  private route = ''
  private dead = false
  renders = 0
  changes = 0
  constructor(
    private ctx: AudioContext,
    destination: AudioNode,
  ) {
    this.bus = ctx.createGain()
    this.bus.connect(destination)
  }
  private make() {
    const c = this.ctx,
      input = c.createGain(),
      split = c.createChannelSplitter(2),
      join = c.createChannelMerger(2)
    const left = c.createGain(),
      right = c.createGain(),
      main = c.createGain(),
      send = c.createGain()
    input.channelCountMode = 'explicit'
    input.channelCount = 2
    input.connect(split)
    split.connect(left, 0)
    split.connect(right, 1)
    left.connect(join, 0, 0)
    right.connect(join, 0, 1)
    join.connect(main)
    join.connect(send)
    left.gain.value = right.gain.value = 0
    return { input, left, right, send, main, key: '' } as Strip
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
    this.adjust(s.main, 0, time)
    this.adjust(s.send, 0, time)
  }
  async sync(p: Project, position: (time: number) => number, valid: () => boolean) {
    const { lanes, bars } = p.production!.timeline!,
      span = bars * 16,
      duration = (bars * 240) / p.bpm
    const routing = JSON.stringify(lanes.map((l) => [l.id, l.parent, l.send]))
    const pending = new Map<string, { buffer: AudioBuffer; key: string }>()
    for (const l of lanes) {
      if (l.source === 'group') continue
      const key = signature(p, l)
      if (this.strips.get(l.id)?.key === key) continue
      const one = {
        ...p,
        production: { timeline: { bars, lanes: [{ ...l, parent: undefined, send: undefined }] }, master: [] },
      }
      const buffer = await renderSong(one, { lane: l.id, rawLane: true })
      if (this.dead || !valid()) return
      pending.set(l.id, { buffer: joinLoop(buffer), key })
      this.renders++
    }
    if (!valid() || this.dead) return
    const t = this.ctx.currentTime + (pending.size ? 0.025 : 0.002)
    const step = ((position(t) % span) + span) % span
    const byId = new Map(lanes.map((l) => [l.id, l]))
    for (const [id, s] of this.strips)
      if (!byId.has(id)) {
        this.drop(s, t)
        this.strips.delete(id)
      }
    for (const l of lanes) if (!this.strips.has(l.id)) this.strips.set(l.id, this.make())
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
          player.start(t, (step / span) * duration)
          s.player = Object.assign(player, { fader })
          s.key = change.key
        }
      }
      let audible = !solo || l.source === 'group'
      for (let n: Lane | undefined = l; n && !audible; n = n.parent ? byId.get(n.parent) : undefined)
        audible = n.solo
      const vca = l.vca ? byId.get(l.vca) : undefined
      const volume = audible && !l.mute && !vca?.mute ? l.volume * (vca?.volume ?? 1) : 0
      this.adjust(s.left, volume * Math.sqrt(1 - l.pan), t)
      this.adjust(s.right, volume * Math.sqrt(1 + l.pan), t)
      this.adjust(s.send, l.sendGain ?? 0.25, t)
    }
    this.adjust(
      this.bus,
      p.production!.master.reduce(
        (g, f) => (f.bypass ? g : g * (1 + f.amount * (10 ** ((f.gain ?? 0) / 20) - 1))),
        1,
      ),
      t,
    )
    this.route = routing
    this.changes++
    return { step, start: t, span, duration }
  }
  stop(t: number) {
    this.dead = true
    this.adjust(this.bus, 0, t)
    for (const s of this.strips.values()) this.drop(s, t)
    this.strips.clear()
    setTimeout(() => this.bus.disconnect(), Math.max(50, (t - this.ctx.currentTime) * 1000 + 55))
  }
}

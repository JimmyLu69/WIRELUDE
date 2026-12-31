import { roomIR, positionIR } from './spaces.ts'
import { latencyFrames } from './latency.ts'
import { LiveRack } from './live-rack.ts'
import type { Lane, Processor } from './production.ts'
import type { Conductor } from './conductor.ts'
import { decodeSample } from './samples.ts'
export async function loadImpulses(ctx: BaseAudioContext, all: Processor[]) {
  const buffers = new Map<string, AudioBuffer>()
  for (const f of all)
    if (f.space && !f.bypass && f.amount) buffers.set('space:' + f.space, roomIR(ctx, f.space))
    else if (!f.bypass && f.ir && f.amount && !buffers.has(f.ir)) {
      let b = await decodeSample(ctx, f.ir)
      if (b.duration > 12 || ![1, 2, 4].includes(b.numberOfChannels))
        throw Error('Use a mono, stereo or four-channel impulse up to 12 seconds')
      if (b.sampleRate !== ctx.sampleRate) {
        const offline = new OfflineAudioContext(
          b.numberOfChannels,
          Math.ceil(b.duration * ctx.sampleRate),
          ctx.sampleRate,
        )
        const source = offline.createBufferSource()
        source.buffer = b
        source.connect(offline.destination)
        source.start()
        b = await offline.startRendering()
      }
      buffers.set(f.ir, b)
    }
  return buffers
}
export function segments(chain: Processor[]) {
  const blocks: { fx: Processor[]; key?: string; ir?: string }[] = []
  let chunk: (typeof blocks)[number] = { fx: [] }
  for (const f of chain) {
    const key = f.bypass ? undefined : f.key
    if (key && chunk.key && (chunk.key !== key || chunk.fx.some(latencyFrames))) {
      blocks.push(chunk)
      chunk = { fx: [] }
    }
    if (key) chunk.key = key
    chunk.fx.push(f)
    if (!f.bypass && f.amount && (f.ir || f.space)) {
      chunk.ir = f.space ? 'space:' + f.space : f.ir
      blocks.push(chunk)
      chunk = { fx: [] }
    }
  }
  blocks.push(chunk)
  return blocks
}
// Keep the channel fader and outputs stationary. Insert native streaming convolvers
// between worklets and partition detector inputs without summing unrelated keys.
export class RackRoute {
  private tail: LiveRack
  private signature = ''
  private retire?: (t: number) => void
  private prefix: { processor: LiveRack; wet?: GainNode; dry?: GainNode }[] = []
  constructor(
    private ctx: AudioContext,
    private input: GainNode,
    master = false,
  ) {
    this.tail = new LiveRack(ctx, master)
  }
  get node() {
    return this.tail.node
  }
  async configured() {
    await Promise.all([this.tail, ...this.prefix.map((p) => p.processor)].map((p) => p.configured()))
  }
  get timing() {
    const rows = [this.tail, ...this.prefix.map((p) => p.processor)].map((p) => p.timing)
    const hottest = rows.reduce((a, b) => (a.mean >= b.mean ? a : b))
    return {
      ...hottest,
      mean: rows.reduce((n, r) => n + r.mean, 0),
      invalid: rows.reduce((n, r) => n + r.invalid, 0),
    }
  }
  quality(eco: boolean) {
    for (const r of [this.tail, ...this.prefix.map((p) => p.processor)]) r.node.port.postMessage({ eco })
  }
  set(
    chain: Processor[],
    clock: Conductor,
    time: number,
    offset: number,
    lookup: (k: string, frames: number) => AudioNode | undefined,
    buffers: Map<string, AudioBuffer>,
    l?: Lane,
    vca?: Lane,
    states?: import('./stage-dsp.ts').SeekStates,
  ) {
    const blocks = segments(chain)
    const signature = JSON.stringify(
      blocks.map((b) => [b.ir, b.key, b.ir && b.fx.at(-1)?.micDistance, b.ir && b.fx.at(-1)?.micAngle]),
    )
    if (signature !== this.signature) {
      this.retire?.(time)
      this.signature = signature
      const ctx = this.ctx,
        entry = ctx.createGain(),
        fade = ctx.createGain()
      this.input.connect(entry)
      let prev: AudioNode = entry
      const prefix: typeof this.prefix = []
      for (const block of blocks.slice(0, -1)) {
        const processor = new LiveRack(ctx, true)
        prev.connect(processor.node)
        prev = processor.node
        if (block.ir) {
          const convolver = ctx.createConvolver()
          convolver.buffer = positionIR(buffers.get(block.ir)!, block.fx.at(-1)!)
          const dry = ctx.createGain(),
            wet = ctx.createGain(),
            sum = ctx.createGain()
          prev.connect(dry).connect(sum)
          prev.connect(convolver).connect(wet).connect(sum)
          prev = sum
          prefix.push({ processor, dry, wet })
        } else prefix.push({ processor })
      }
      prev.connect(fade).connect(this.node)
      if (this.retire) {
        fade.gain.setValueAtTime(0, time)
        fade.gain.linearRampToValueAtTime(1, time + 0.012)
      }
      this.prefix = prefix
      this.retire = (t) => {
        fade.gain.cancelScheduledValues(t)
        fade.gain.setTargetAtTime(0, t, 0.003)
        setTimeout(
          () => {
            try {
              this.input.disconnect(entry)
            } catch {}
            entry.disconnect()
            fade.disconnect()
            for (const v of prefix) v.processor.dispose()
          },
          Math.max(64, (t - ctx.currentTime) * 1000 + 64),
        )
      }
    }
    let frames = 0
    for (const [i, b] of blocks.entries()) {
      const s = this.prefix[i],
        r = s?.processor ?? this.tail
      for (const f of b.fx) {
        if (b.key && f.key === b.key && !f.bypass) lookup(b.key, frames)?.connect(r.node, 0, 1)
        frames += latencyFrames(f)
      }
      if (s?.wet && s.dry) {
        const amount = b.fx.at(-1)!.amount
        s.wet.gain.setTargetAtTime(amount, Math.max(0, time - 0.01), 0.002)
        s.dry.gain.setTargetAtTime(1 - amount, Math.max(0, time - 0.01), 0.002)
      }
      r.set(b.fx, clock, time, offset, s ? undefined : l, s ? undefined : vca, states)
    }
  }
  dispose() {
    this.retire?.(this.ctx.currentTime)
    this.tail.dispose()
  }
}

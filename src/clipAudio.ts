import type { PatchNode, Unit } from './patchTypes.ts'
import type { SongClock } from './songClock.ts'

// Reverse once per decoded recording, never mutate the shared source.
const reversed = new WeakMap<AudioBuffer, AudioBuffer>()
function backwards(ctx: BaseAudioContext, source: AudioBuffer) {
  let copy = reversed.get(source)
  if (!copy) {
    copy = ctx.createBuffer(source.numberOfChannels, source.length, source.sampleRate)
    for (let i = 0; i < source.numberOfChannels; i++) {
      const dst = copy.getChannelData(i)
      dst.set(source.getChannelData(i))
      dst.reverse()
    }
    reversed.set(source, copy)
  }
  return copy
}

// Schedule against the transport clock, including a partial first cycle on seek.
// No buffer the size of a whole arrangement is allocated for each lane.
export function clipUnit(
  ctx: BaseAudioContext,
  n: PatchNode,
  buffers: Map<string, AudioBuffer>,
  dt: number,
  count: number,
  clock?: SongClock,
): Unit {
  const at = clock?.at ?? ((step: number) => step * dt)
  const output = ctx.createGain()
  output.gain.value = n.params.level
  const params: Record<string, AudioParam> = { level: output.gain }
  const groups: GainNode[] = []
  const mix = n.kind === 'beats' ? ctx.createConstantSource() : undefined
  const active = new Set<AudioBufferSourceNode>()
  if (mix) {
    params.mix = mix.offset
    mix.offset.value = n.params.mix
    for (const index of [0, 1]) {
      const bus = ctx.createGain(),
        strength = ctx.createGain()
      bus.gain.value = 1 - index
      strength.gain.value = index ? 1 : -1
      mix.connect(strength).connect(bus.gain)
      bus.connect(output)
      groups.push(bus)
    }
    mix.start()
  }
  const clips = (n.clips ?? []).map((clip) => {
    const file = buffers.get(clip.sample)
    if (!file) throw Error('Missing clip recording · ' + clip.sample.slice(0, 8))
    const source = clip.reverse ? backwards(ctx, file) : file
    const length = Math.min(clip.portion, 1 - clip.offset)
    const start = clip.reverse ? Math.max(0, 1 - clip.offset - length) : clip.offset
    return {
      clip,
      source,
      sourceTime: start * file.duration,
      rate: (length * file.duration) / (at(clip.step + clip.length) - at(clip.step)),
    }
  })
  return {
    output,
    params,
    scheduleCycle(time, offset) {
      for (const { clip, source, sourceTime, rate } of clips) {
        const begin = Math.max(clip.step, offset)
        const end = Math.min(count, clip.step + clip.length)
        if (end <= begin || !clip.level) continue
        const on = time + (at(begin) - at(offset))
        const off = time + (at(end) - at(offset))
        const fade = Math.min((off - on) / 3, 0.0025)
        const env = ctx.createGain()
        env.gain.setValueAtTime(0, on)
        env.gain.linearRampToValueAtTime(clip.level, on + fade)
        env.gain.setValueAtTime(clip.level, off - fade)
        env.gain.linearRampToValueAtTime(0, off)
        const src = ctx.createBufferSource()
        src.buffer = source
        src.playbackRate.value = rate
        src.connect(env).connect(groups[clip.lane % 2] ?? output)
        src.onended = () => {
          active.delete(src)
          src.disconnect()
          env.disconnect()
        }
        src.start(on, sourceTime + (at(begin) - at(clip.step)) * rate)
        src.stop(off)
        active.add(src)
      }
    },
    dispose() {
      for (const src of active) {
        src.stop()
        src.disconnect()
      }
      active.clear()
      mix?.stop()
      mix?.disconnect()
      groups.forEach((node) => node.disconnect())
    },
  }
}

import type { Patch, PatchNode, Unit } from './patchTypes.ts'

// A return is the only graph edge allowed to cut a cycle. Bypass silences
// the delayed edge while retaining the unprocessed main connection.
export function returnUnit(ctx: BaseAudioContext, n: PatchNode): Unit {
  const input = ctx.createGain(),
    delay = ctx.createDelay(4),
    regen = ctx.createGain(),
    clip = ctx.createWaveShaper()
  const p = n.params
  const limit = p.limit
  clip.curve = Float32Array.from({ length: 8193 }, (_, i) => Math.max(-limit, Math.min(limit, i / 4096 - 1)))
  delay.delayTime.value = Math.max(128 / ctx.sampleRate, p.time)
  regen.gain.value = p.feedback
  if (!n.bypass) input.connect(delay).connect(regen).connect(clip)
  return {
    input,
    output: input,
    taps: { Through: input, Return: clip },
    params: { time: delay.delayTime, feedback: regen.gain },
    dispose() {
      delay.disconnect()
      regen.disconnect()
      clip.disconnect()
    },
  }
}

export function externalCarrier(ctx: BaseAudioContext, n: PatchNode): Unit {
  const input = ctx.createGain(),
    split = ctx.createChannelSplitter(2),
    output = ctx.createGain()
  output.gain.value = n.params.level
  input.connect(split)
  split.connect(output, 0)
  return {
    input,
    output,
    params: { level: output.gain },
    dispose() {
      split.disconnect()
    },
  }
}

export function configureSpeakers(ctx: BaseAudioContext, patch: Patch, scheduled = new Set<string>()) {
  const count = patch.nodes.reduce(
    (total, n) =>
      n.kind === 'output' && (!n.bypass || scheduled.has(n.id)) && n.params.channel
        ? Math.max(total, n.params.channel + n.params.stereo)
        : total,
    2,
  )
  if (count > ctx.destination.maxChannelCount && count > 2)
    throw Error(
      'The current audio device exposes ' +
        ctx.destination.maxChannelCount +
        ' outputs. Choose a lower output channel or Master.',
    )
  if (ctx.destination.channelCount !== count && ctx.destination.maxChannelCount >= count)
    ctx.destination.channelCount = count
}

export function assignOutput(
  ctx: BaseAudioContext,
  input: AudioNode,
  master: AudioNode,
  n: PatchNode,
  offline: boolean,
) {
  const { limit, channel, stereo } = n.params
  let source = input
  if (limit > 0) {
    const clip = ctx.createWaveShaper()
    clip.curve = Float32Array.from({ length: 8193 }, (_, i) =>
      Math.max(-limit, Math.min(limit, i / 4096 - 1)),
    )
    source = source.connect(clip)
  }
  const size = ctx.destination.channelCount
  // Stereo bounces include all hardware buses rather than silently losing the cue mix.
  if (!channel || (offline && channel + stereo > size)) {
    source.connect(master)
    return
  }
  const merger = ctx.createChannelMerger(size)
  if (stereo) {
    const pair = ctx.createGain()
    pair.channelCountMode = 'explicit'
    pair.channelCount = 2
    const split = ctx.createChannelSplitter(2)
    source.connect(pair).connect(split)
    split.connect(merger, 0, channel - 1)
    split.connect(merger, 1, channel)
  } else source.connect(merger, 0, channel - 1)
  merger.connect(master)
}

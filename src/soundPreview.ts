import type { PatchNode } from './patchTypes'
import { createEffect, prepareEffects } from './effects'
import { createVoice, voiceSpecs } from './voices'
import { makeNode } from './patch'
import { prepareAcoustic, acousticPresets } from './voices-acoustic.ts'
import { prepareStrings } from './voices-strings'
import { decodeSample } from './samples'

// Use a single isolated note for instruments. The effect input is a fixed,
// asymmetric test burst with transients and harmonics (no microphone or song).
export function probe(ctx: OfflineAudioContext) {
  const src = ctx.createBufferSource()
  const b = ctx.createBuffer(2, ctx.sampleRate, ctx.sampleRate)
  const l = b.getChannelData(0),
    r = b.getChannelData(1)
  for (let i = 0; i < l.length; i++) {
    const t = i / ctx.sampleRate
    const x = 2 * Math.PI * 147 * t
    const window = Math.min(1, t * 1400, (1 - t) * 100) * Math.exp(-4.5 * t)
    const hit =
      (0.44 * Math.sin(x) +
        0.24 * Math.sin(2 * x) +
        0.15 * Math.sin(5 * x) +
        0.1 * Math.sin(17 * x) +
        0.07 * Math.sin(39 * x)) *
      window
    l[i] = hit
    r[i] = hit * 0.58
  }
  src.buffer = b
  src.start(0.008)
  return src
}

export async function soundPreview(
  node: PatchNode,
  bpm: number,
  match = true,
  rate = 48000,
  pitch = 57,
  dry = false,
  velocity = 0.8,
  source = -1,
) {
  const ctx = new OfflineAudioContext(2, Math.floor(rate * 2.4), rate)
  const voice = Object.hasOwn(voiceSpecs, node.kind)
  const recording =
    !voice && source >= 0
      ? makeNode(
          'acoustic',
          'probe',
          0,
          0,
          Object.values(acousticPresets).find((v) => v.instrument === source),
        )
      : undefined
  if (recording) await prepareAcoustic(ctx, source)
  if (node.kind === 'acoustic') await prepareAcoustic(ctx, node.params.instrument)
  if (node.kind === 'karplusStrong') await prepareStrings(ctx)
  if (!voice && !dry) await prepareEffects(ctx)
  const byId = new Map<string, AudioBuffer>()
  if (!dry && node.kind === 'convolutionRoom' && node.sample)
    byId.set(node.sample, await decodeSample(ctx, node.sample))
  const unit = voice
    ? createVoice(ctx, node)
    : createEffect(ctx, dry ? { ...node, kind: 'gain', params: { gain: 1 } } : node, bpm, { byId })
  if (!unit?.output) throw Error('Unavailable')
  const player = recording ? createVoice(ctx, recording) : undefined
  try {
    unit.output.connect(ctx.destination)
    if (unit.input) {
      if (player?.output) {
        player.output.connect(unit.input)
        player.trigger?.(0.008, 0.77, [57, 40, 69, 52, 72, 64, 72, 52, 64, 64][source], velocity)
      } else probe(ctx).connect(unit.input)
    }
    if (voice) unit.trigger?.(0.008, 0.77, pitch, velocity)
    const buffer = await ctx.startRendering()
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)]
    let sum = 0,
      peak = 0
    for (const data of channels)
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] *= Math.min(1, (data.length - 1 - i) / (0.04 * rate)))
        if (i < rate) sum += v * v
        peak = Math.max(peak, Math.abs(v))
      }
    if (!Number.isFinite(peak)) throw Error('Invalid audio')
    const rms = Math.sqrt(sum / (2 * rate))
    // Matching is only for audition. No trim is written into the patch.
    const trim = Math.min(0.5 / Math.max(peak, 1e-9), match ? 0.075 / Math.max(0.0125, rms) : 1)
    for (const data of channels) for (let i = 0; i < data.length; i++) data[i] *= trim
    return buffer
  } finally {
    player?.dispose?.()
    unit.dispose?.()
  }
}

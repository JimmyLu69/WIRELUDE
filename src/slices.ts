import { control, choice, bank, tau, gain } from './voices-tools.ts'
import { mod, note } from './events-kit.ts'
import { detectEvents } from './detection.ts'
import { arrangement, firstSaved, savedCuts } from './beatAnalysis.ts'
import type { ModuleSpec, PatchNode, Unit } from './patchTypes.ts'
const region = {
  level: control('Level', 0.42),
  start: control('Start', 0, 0, 0.999, 0.001),
  length: control('Length', 1, 0.001, 1, 0.001),
  bars: control('Bars', 1, 1, 16, 1),
  mode: choice('Launch', ['Transport', 'Keys']),
  speed: control('Speed', 1, 0.25, 4, 0.01, '×'),
  reverse: choice('Direction', ['Forward', 'Reverse']),
  loop: choice('Playback', ['Once', 'Loop'], 1),
}
export const sliceSpecs: Record<string, ModuleSpec> = {
  sampleFinder: {
    name: 'Sample finder',
    group: 'Sources',
    inputs: ['events'],
    description: 'Drag a region in the waveform. Loop it, flip it, fit it to the bar or save the selection.',
    params: {
      ...region,
      fit: choice('Fit', ['Original', 'Stretch to bars']),
      shift: control('Offset', 0, -500, 500, 1, 'ms'),
    },
    modulatable: ['level', 'speed'],
  },
  beatBloks: {
    name: 'Beat blocks',
    group: 'Sources',
    inputs: ['events'],
    description:
      'Select regions by section, bar, beat, subdivision or attack. Saved regions play at their own lengths. Negative numbers reverse a block. Zero is a rest.',
    params: {
      ...region,
      count: control('Slices', 8, 4, 32, 1),
      offset: control('Offset', 0, -32, 32, 1),
      meter: control('Source beats per bar', 4, 1, 12, 1),
    },
    modulatable: ['level', 'speed'],
  },
  debugAudioSource: {
    name: 'Test signal',
    group: 'Sources',
    description:
      'Calibration signals at low level. Generate a log sweep, alternating stereo tone or impulse train.',
    params: {
      level: control('Level', 0.06, 0, 1, 0.01),
      pattern: choice('Signal', ['Sine', 'Sweep', 'Impulse', 'Left / right', 'DC · left only']),
      period: control('Seconds', 2, 0.25, 8, 0.25),
      pitch: control('Frequency', 440, 30, 18000, 1, 'Hz'),
    },
    modulatable: ['level'],
  },
}
export function blocks(n: PatchNode) {
  const count = n.params.count
  const saved = savedCuts(n).length
  const sequence = n.text
    ?.trim()
    .split(/[ ,\n]+/)
    .filter(Boolean)
    .map(Number)
    .filter(
      (x) =>
        Number.isInteger(x) &&
        (Math.abs(x) <= count || (Math.abs(x) >= firstSaved && Math.abs(x) < firstSaved + saved)),
    )
    .slice(0, 128)
  return sequence?.length ? sequence : Array.from({ length: count }, (_, i) => i + 1)
}
export function blockEdges(n: PatchNode) {
  const count = n.params.count ?? 1
  const points = n.pattern?.map((e) => e.step) ?? []
  if (
    n.kind === 'beatBloks' &&
    points.length === count &&
    points[0] === 0 &&
    points.every((v, i) => v >= 0 && v < 1 && (!i || v > points[i - 1]))
  )
    return [...points, 1]
  return Array.from({ length: count + 1 }, (_, i) => i / count)
}
export function analyzeBlocks(n: PatchNode, source: AudioBuffer) {
  const start = Math.floor(n.params.start * source.length)
  const end = Math.min(source.length, start + Math.floor(n.params.length * source.length))
  const seconds = (end - start) / source.sampleRate
  if (seconds > 120) throw Error('Select up to two minutes for onset detection.')
  const hits = detectEvents(
    'audioToPulse',
    source.getChannelData(0).subarray(start, end),
    source.sampleRate,
    120,
  )
  const regions = [
    0,
    ...hits.map((hit) => hit.step / 8 / seconds).filter((v) => v > 0.003 && v < 0.997),
  ].slice(0, 32)
  if (regions.length < 4) throw Error('Fewer than four attacks. Use equal slices or choose a longer region.')
  return regions.map((v, i) => note(v, i, (regions[i + 1] ?? 1) - v, 1))
}
export function remap(ctx: BaseAudioContext, node: PatchNode, source: AudioBuffer) {
  const p = node.params
  if (node.kind === 'beatBloks' && blocks(node).some((x) => Math.abs(x) >= firstSaved)) {
    const plan = arrangement(node, source, blocks(node), blockEdges(node))
    const out = ctx.createBuffer(Math.min(2, source.numberOfChannels), plan.frames, source.sampleRate)
    for (let ch = 0; ch < out.numberOfChannels; ch++) {
      const src = source.getChannelData(ch),
        dest = out.getChannelData(ch)
      for (const piece of plan.pieces) {
        const { start, end, at, size, index } = piece
        if (!index) continue
        const fade = Math.min(64, Math.floor(size / 5))
        for (let i = 0; i < size; i++) {
          const j = Math.floor((i * (end - start)) / size)
          dest[at + i] =
            src[index < 0 ? end - 1 - j : start + j] *
            (fade ? Math.min(1, i / fade, (size - 1 - i) / fade) : 1)
        }
      }
      if (p.reverse) dest.reverse()
    }
    return out
  }
  const start = Math.floor(p.start * source.length)
  const frames = Math.max(1, Math.min(source.length - start, Math.floor(p.length * source.length)))
  const order = node.kind === 'beatBloks' ? blocks(node) : [1]
  const result = ctx.createBuffer(Math.min(2, source.numberOfChannels), frames, source.sampleRate)
  const slices = p.count ?? 1
  const edges = blockEdges(node)
  for (let channel = 0; channel < result.numberOfChannels; channel++) {
    const src = source.getChannelData(channel),
      out = result.getChannelData(channel)
    for (let j = 0; j < order.length; j++) {
      const index = order[j]
      if (!index) continue
      const base = Math.floor((j / order.length) * frames),
        size = Math.floor(((j + 1) / order.length) * frames) - base
      const slice = (((Math.abs(index) - 1 + (p.offset ?? 0)) % slices) + slices) % slices
      for (let i = 0; i < size; i++) {
        const k = (index < 0 ? size - 1 - i : i) / size
        const at = (edges[slice] + k * (edges[slice + 1] - edges[slice])) * frames
        const a = Math.floor(at),
          f = at - a
        const fade = Math.min(1, i / 64, (size - i - 1) / 64)
        out[base + i] = fade * (src[start + a] * (1 - f) + src[start + Math.min(frames - 1, a + 1)] * f)
      }
    }
    if (p.reverse) out.reverse()
  }
  return result
}
function testAudio(ctx: BaseAudioContext, p: Record<string, number>) {
  const signal = ctx.createBuffer(2, Math.floor(ctx.sampleRate * p.period), ctx.sampleRate)
  if (p.pattern === 4) {
    signal.getChannelData(0).fill(1)
    return signal
  }
  for (let i = 0; i < signal.length; i++) {
    const t = i / ctx.sampleRate,
      period = p.period
    const slope = Math.log(1000) / period
    const y =
      p.pattern === 2
        ? +(i === 0)
        : Math.sin(tau * (p.pattern === 1 ? (20 * Math.expm1(slope * t)) / slope : p.pitch * t)) *
          Math.min(1, t * 120, (period - t) * 120)
    signal.getChannelData(p.pattern === 3 && t >= period / 2 ? 1 : 0)[i] = y
    if (p.pattern !== 3) signal.getChannelData(1)[i] = y
  }
  return signal
}
export function sliceUnit(
  ctx: BaseAudioContext,
  n: PatchNode,
  input: AudioBuffer | undefined,
  bpm: number,
  start: number,
  elapsed: number,
  beats: number,
): Unit | undefined {
  if (!Object.hasOwn(sliceSpecs, n.kind)) return
  const p = n.params
  const { unit, output, params, play, dc } = bank(ctx, p.level)
  const buffer = n.kind === 'debugAudioSource' ? testAudio(ctx, p) : input ? remap(ctx, n, input) : undefined
  if (!buffer) return unit()
  const plan = n.kind === 'beatBloks' && input ? arrangement(n, input, blocks(n), blockEdges(n)) : undefined
  const fit =
    (n.kind === 'beatBloks' && !plan?.native) || p.fit ? (buffer.duration * bpm) / (60 * p.bars * beats) : 1
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.loop = p.loop !== 0
  if (n.kind !== 'debugAudioSource') {
    const ratio = ctx.createGain()
    ratio.gain.value = fit
    source.playbackRate.value = 0
    dc(p.speed, 'speed').connect(ratio).connect(source.playbackRate)
  } else params.speed = source.playbackRate
  source.connect(output)
  const at = elapsed * (p.speed ?? 1) * fit + (p.shift ?? 0) / 1000
  if (!p.mode && (source.loop || at < buffer.duration)) {
    const delay = source.loop ? 0 : Math.max(0, -at) / ((p.speed ?? 1) * fit)
    play(source, start + delay, undefined, source.loop ? mod(at, buffer.duration) : Math.max(0, at))
  }
  if (n.kind === 'debugAudioSource') return unit()
  const parts = n.kind === 'beatBloks' ? blocks(n).length : 1
  return unit((time, gate, pitch, velocity) => {
    const sample = ctx.createBufferSource(),
      part = mod(Math.round(pitch) - 60, parts)
    const piece = plan?.native ? plan.pieces[p.reverse ? parts - 1 - part : part] : undefined
    const width = piece ? piece.size / buffer.sampleRate : buffer.duration / parts
    const offset = piece
      ? (p.reverse ? buffer.length - piece.at - piece.size : piece.at) / buffer.sampleRate
      : part * width
    sample.buffer = buffer
    sample.playbackRate.value = p.speed * fit
    sample.connect(gain(ctx, velocity)).connect(output)
    if (width > 0) play(sample, time, time + Math.min(gate, width / sample.playbackRate.value), offset)
  })
}

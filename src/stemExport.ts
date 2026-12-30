import { channel, instrument } from './audio.ts'
import { directPatch, stepsFor } from './patch.ts'
import { buildGraph, prepareGraph } from './patchAudio.ts'
import { songClock } from './songClock.ts'
import { latencyPlan } from './effects-latency.ts'
import type { Project } from './types.ts'

type Tap = { id: string; name: string }
export type StemOptions = {
  tracks: boolean
  modules: Tap[]
  format: 'f32' | 'pcm24'
  rate: number
  tail: number
}
type File = { filename: string; file: Blob }
type Meta = Tap & {
  source: 'track' | 'module'
  filename: string
  peak: number
  compensatedFrames: number
  clipped: number
}
export function wave(
  buffer: AudioBuffer,
  pair: number,
  skip: number,
  frames: number,
  format: StemOptions['format'],
) {
  const size = format === 'pcm24' ? 3 : 4
  const header = new DataView(new ArrayBuffer(size === 3 ? 44 : 56))
  const tag = (i: number, s: string) => new Uint8Array(header.buffer).set(new TextEncoder().encode(s), i)
  const bytes = frames * size * 2
  tag(0, 'RIFF')
  header.setUint32(4, header.byteLength + bytes - 8, true)
  tag(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, size === 3 ? 1 : 3, true)
  header.setUint16(22, 2, true)
  header.setUint32(24, buffer.sampleRate, true)
  header.setUint32(28, buffer.sampleRate * size * 2, true)
  header.setUint16(32, size * 2, true)
  header.setUint16(34, size * 8, true)
  if (size === 4) {
    tag(36, 'fact')
    header.setUint32(40, 4, true)
    header.setUint32(44, frames, true)
  }
  tag(header.byteLength - 8, 'data')
  header.setUint32(header.byteLength - 4, bytes, true)
  const parts: BlobPart[] = [header.buffer]
  const a = buffer.getChannelData(pair * 2),
    b = buffer.getChannelData(pair * 2 + 1)
  let peak = 0,
    clipped = 0
  if (skip + frames > a.length) throw Error('Invalid stem timing')
  for (let base = 0; base < frames; base += 65536) {
    const count = Math.min(frames - base, 65536)
    const data = new DataView(new ArrayBuffer(count * 2 * size))
    for (let i = 0; i < count; i++)
      for (let j = 0; j < 2; j++) {
        const sample = (j ? b : a)[base + i + skip]
        if (!Number.isFinite(sample)) throw Error('Invalid audio sample')
        peak = Math.max(peak, Math.abs(sample))
        const at = (2 * i + j) * size
        if (size === 4) data.setFloat32(at, sample, true)
        else {
          if (Math.abs(sample) > 1) clipped++
          const v = Math.max(-8388608, Math.min(8388607, Math.round(sample * 8388608)))
          data.setUint16(at, v & 65535, true)
          data.setInt8(at + 2, v >> 16)
        }
      }
    parts.push(data.buffer)
  }
  return { file: new Blob(parts, { type: 'audio/wav' }), peak, clipped }
}

// Every requested tap observes one graph pass, including its sidechains.
// No per-track normalization or master processing. Keep leading silence.
export async function renderStemBuffers(project: Project, options: StemOptions, probeSeconds?: number) {
  const { rate, format, modules, tracks, tail } = options
  const patch = project.patch ?? directPatch()
  const clock = songClock(patch)
  const seconds = clock?.duration ?? (stepsFor(patch) * 15) / project.bpm
  const sourceFrames = Math.round(seconds * rate)
  const frames = sourceFrames + Math.round(tail * rate)
  const count = (tracks ? project.tracks.length : 0) + modules.length
  if (
    ![44100, 48000, 96000].includes(rate) ||
    ![0, 1, 3, 6].includes(tail) ||
    !['pcm24', 'f32'].includes(format) ||
    !count ||
    count > 16 ||
    modules.length > 8 ||
    new Set(modules.map((t) => t.id)).size !== modules.length
  )
    throw Error('Invalid stem settings')
  const plan = latencyPlan(patch, rate)
  const offset = (t: Tap) => plan.arrival.get(t.id) ?? 0
  const size =
    (probeSeconds ? Math.min(frames, Math.round(rate * probeSeconds)) : frames) +
    Math.max(0, ...modules.map(offset))
  if (seconds > 300 || size * count * 8 > 320 * 1024 * 1024)
    throw Error('This render exceeds the memory budget. Choose fewer taps or a shorter loop.')
  const ctx = new OfflineAudioContext(count * 2, size, rate)
  const mix = ctx.createChannelMerger(count * 2)
  const p = { ...project, patch }
  const samples = modules.length ? await prepareGraph(ctx, p) : undefined
  const buffers =
    tracks || patch.nodes.some((n) => n.kind === 'trackIn')
      ? await Promise.all(project.tracks.map((t) => instrument(t, project.bpm, rate, clock)))
      : []
  const graph = samples ? buildGraph(ctx, p, ctx.createGain(), samples, 0, 0, true) : undefined
  const taps: Array<Tap & { source: 'track' | 'module'; skip: number }> = []
  function attach(t: Tap, source: 'track' | 'module', target: AudioNode, skip = 0) {
    const stereo = ctx.createGain()
    stereo.channelCount = 2
    stereo.channelCountMode = 'explicit'
    const split = ctx.createChannelSplitter(2)
    target.connect(stereo).connect(split)
    split.connect(mix, 0, taps.length * 2)
    split.connect(mix, 1, taps.length * 2 + 1)
    taps.push({ id: t.id, name: t.name, source, skip })
  }
  try {
    const solo = project.tracks.some((t) => t.solo)
    buffers.forEach((buffer, i) => {
      const track = project.tracks[i],
        tap = ctx.createGain()
      channel(ctx, tap, buffer, 0, 0, undefined, clock, seconds).set(track, solo)
      if (graph) tap.connect(graph.tracks[i])
      if (tracks) attach(track, 'track', tap)
    })
    for (const t of modules) {
      const output = graph?.outputs.get(t.id)
      if (!output) throw Error('Output unavailable · ' + t.name)
      attach(t, 'module', output, offset(t))
    }
    mix.connect(ctx.destination)
    const start = performance.now()
    const rendered = await ctx.startRendering()
    return { rendered, taps, frames, sourceFrames, elapsedMs: performance.now() - start }
  } finally {
    graph?.stop(0)
  }
}

export async function exportStems(project: Project, options: StemOptions) {
  const { rendered, taps, frames, sourceFrames } = await renderStemBuffers(project, options)
  const { rate, format, tail } = options
  const patch = project.patch ?? directPatch()
  const clock = songClock(patch)
  const files: File[] = [],
    stems: Meta[] = []
  taps.forEach(({ id, name, source, skip }, i) => {
    const { file, peak, clipped } = wave(rendered, i, skip, frames, format)
    const filename =
      String(i + 1).padStart(2, '0') + '-' + source + '-' + id.replace(/[^a-z0-9_-]/gi, '_') + '.wav'
    files.push({ file, filename })
    stems.push({ id, name, source, filename, peak, clipped, compensatedFrames: skip })
  })
  const manifest = {
    project: project.name,
    bpm: project.bpm,
    beatFrames: clock
      ? Array.from({ length: Math.ceil(clock.span / 4) }, (_, beat) => Math.round(clock.at(beat * 4) * rate))
      : undefined,
    sampleRate: rate,
    format,
    frames,
    sourceFrames,
    originFrame: 0,
    bars: patch.bars ?? 8,
    beats: patch.beats ?? 4,
    beatUnit: patch.beatUnit ?? 4,
    tail,
    stems,
  }
  files.push({
    filename: 'manifest.json',
    file: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
  })
  return { files, manifest }
}

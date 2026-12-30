import { applyEdits } from './core.ts'
import { inspectSources, printMix } from './mix-feedback.ts'
import { outlet, stepsFor } from './patch.ts'
import { fingerprint } from './mix-analysis.ts'
import { measureMaster } from './space-meter.ts'
import { songClock } from './songClock.ts'
import { renderStemBuffers } from './stemExport.ts'
import { renderSong, songDuration } from './song-render.ts'
import { inspectSignal, stereo, type Diagnostic } from './production-fx.ts'
import type { Processor, Production } from './production.ts'
import type { Edit, Project } from './types.ts'
export const mixStyles = ['clear', 'warm', 'punch'] as const
export type MixStyle = (typeof mixStyles)[number]
export function referenceProfile(b: AudioBuffer) {
  const m = measureMaster(b)
  if (!Number.isFinite(m.integrated)) throw Error('No measurable reference audio')
  return {
    lufs: m.integrated,
    peak: m.truePeak,
    crest: m.samplePeak - m.integrated,
    bands: fingerprint(b).bands.map((x) => x.percent),
  }
}
const clamp = (a: number, b: number, c: number) => Math.max(b, Math.min(c, a))
const duration = (p: Project) =>
  songDuration(p) ?? songClock(p.patch)?.duration ?? (stepsFor(p.patch) * 15) / p.bpm
type Result = Awaited<ReturnType<typeof printMix>>
export async function mixLab(
  p: Project,
  options: {
    master?: number
    target?: number
    ceiling?: number
    reference?: ReturnType<typeof referenceProfile>
    preferred?: MixStyle
  } = {},
  progress?: (mode: string) => void,
  signal?: AbortSignal,
) {
  const { master = 0.8, reference, ceiling = -2 } = options
  const target = clamp(options.target ?? reference?.lufs ?? -16, -30, -10)
  const locked = p.tracks.filter((t) => t.locked).map((t) => t.id)
  const fixed = (l: import('./production.ts').Lane) =>
    l.locked || locked.some((id) => l.source === 'mix' || l.source === id || l.from === id)
  const partial = !!locked.length || p.production?.timeline?.lanes.some(fixed)
  if (
    partial &&
    (p.production?.timeline
      ? p.production.timeline.lanes.every((l) => fixed(l) || l.source === 'group' || l.mute)
      : p.tracks.every((t) => t.locked || t.muted))
  )
    throw Error('No unlocked sound sources')
  if (p.patch?.nodes.some((n) => !n.bypass && ['plugin', 'input'].includes(n.kind)))
    throw Error('Record or bypass live modules first')
  progress?.('Original')
  const base = await printMix(p, master),
    before = base.metrics
  if (before.integratedLufs === null) throw Error('Silent mix')
  const sources = await inspectSources(p)
  const conflict = sources.conflicts.find(
    (c) => !p.production?.timeline?.lanes.some((l) => l.id === c.b && fixed(l)),
  )
  const index = reference
    ? before.bands
        .map((x, i) => x.percent - reference.bands[i])
        .reduce((a, b, i, values) => (b > values[a] ? i : a), 0)
    : undefined
  const hz = index != null ? [45, 105, 320, 1000, 4200, 10500][index] : (conflict?.hz ?? 320)
  const variants: {
    style: MixStyle
    edits: Edit[]
    metrics: Result['metrics']
    audio: AudioBuffer
    verified: boolean
    passes: number
    score: number
  }[] = []
  const list = [...mixStyles].sort(
    (a, b) => Number(b === options.preferred) - Number(a === options.preferred),
  )
  for (const style of list) {
    signal?.throwIfAborted()
    progress?.(style)
    const value: Production = structuredClone(p.production ?? { master: [] })
    const amount = style === 'clear' ? 0.58 : 0.35
    const edits: Edit[] = []
    const fx: Processor[] = [
      {
        kind: 'equalizer',
        frequency: clamp(hz, 20, 17000),
        gain: style === 'warm' && hz < 180 ? -1 : -3.2,
        amount,
      },
    ]
    if (style === 'clear') fx.push({ kind: 'resonance', amount: 0.17 })
    if (style === 'warm')
      fx.push({ kind: 'saturation', amount: 0.12, gain: 2 }, { kind: 'reverb', amount: 0.14 })
    if (style === 'punch')
      fx.push({ kind: 'transient', amount: 0.26, gain: 3 }, { kind: 'compressor', gain: -14, amount: 0.38 })
    if (value.timeline) {
      const lanes = value.timeline.lanes
      if (conflict) {
        const lane = lanes.find((l) => l.id === conflict.b)
        if (lane && !fixed(lane) && !lane.frozen && !lanes.some((l) => l.chain.some((f) => f.key)))
          lane.chain.push({
            kind: 'sidechain',
            key: conflict.a,
            amount,
            frequency: clamp(conflict.hz, 20, 18000),
          })
      }
      for (const [i, l] of lanes.entries())
        if (!fixed(l) && l.source !== 'group' && !l.mute)
          l.pan = clamp(l.pan + (i % 2 ? 1 : -1) * (style === 'clear' ? 0.11 : 0.04), -1, 1)
    } else {
      const rival = p.patch?.nodes.find((n) => n.id === conflict?.b && n.kind === 'trackIn')
      for (const [i, t] of p.tracks.entries()) {
        if (t.locked || t.muted || !t.notes.length) continue
        const set: Partial<Pick<typeof t, 'volume' | 'pan' | 'delay'>> = {}
        if ((rival?.params.track === i || conflict?.b === t.id) && t.volume > 0)
          set.volume = t.volume * (1 - 0.15 * amount)
        if (i > 1) set.pan = clamp(t.pan + (i === 2 ? -1 : 1) * (style === 'clear' ? 0.12 : 0.04), -1, 1)
        if (i === 3 && style === 'warm') set.delay = clamp(t.delay + 0.04, 0, 1)
        if (partial)
          Object.assign(set, {
            cutoff: clamp(t.cutoff * (style === 'warm' ? 0.86 : style === 'clear' ? 1.1 : 1), 80, 16000),
            volume: set.volume ?? t.volume,
          })
        if (Object.keys(set).length) edits.push({ op: 'track', track: t.id, set })
      }
      if (conflict)
        fx.push({ kind: 'sidechain', amount: amount * 0.52, frequency: clamp(conflict.hz, 20, 18000) })
    }
    const trim: Processor = { kind: 'master', amount: 1, gain: 0 }
    if (!partial) value.master.push(...fx, trim)
    else if (value.timeline)
      for (const l of value.timeline.lanes)
        if (!fixed(l) && l.source !== 'group' && !l.frozen && !l.mute) l.chain.push(...fx, trim)
    if (!partial || value.timeline) edits.push({ op: 'production', value })
    const gains = edits.flatMap((e) =>
      e.op === 'track' && e.set.volume != null ? [{ set: e.set, base: e.set.volume }] : [],
    )
    let result = await printMix(applyEdits(p, edits), master)
    let passes = 1
    for (; passes < 3; passes++) {
      signal?.throwIfAborted()
      const m = result.metrics
      if (m.inputPeakDbtp == null || m.integratedLufs == null) break
      const gain = clamp(
        (trim.gain ?? 0) + Math.min(ceiling - 0.16 - m.inputPeakDbtp, target - m.integratedLufs),
        -18,
        9,
      )
      if (Math.abs(gain - trim.gain!) < 0.12) break
      trim.gain = gain
      if (partial) for (const g of gains) g.set.volume = clamp(g.base * 10 ** (gain / 20), 0, 1)
      result = await printMix(applyEdits(p, edits), master)
    }
    const m = result.metrics
    const verified =
      m.integratedLufs != null &&
      m.inputPeakDbtp !== null &&
      m.inputPeakDbtp <= ceiling + 0.04 &&
      !m.clippedSamples &&
      !m.overloadFrames &&
      m.limiterReductionDb < 0.01
    const difference = reference
      ? m.bands.reduce((s, b, i) => s + Math.abs(b.percent - reference.bands[i]), 0) / 10 +
        Math.abs((m.samplePeakDbfs ?? 0) - (m.integratedLufs ?? 0) - reference.crest) * 0.35
      : 0
    const score =
      Math.abs(target - (m.integratedLufs ?? -100)) +
      difference +
      (verified ? 0 : 100) +
      (style === options.preferred ? -0.25 : 0)
    variants.push({ style, edits, metrics: m, audio: result.buffer, verified, passes, score })
  }
  const all = [base, ...variants.map((v) => ({ metrics: v.metrics, buffer: v.audio }))]
  const matched = Math.min(
    ...all.map((v) =>
      Math.min(
        v.metrics.integratedLufs ?? -100,
        (v.metrics.integratedLufs ?? -100) - 1.5 - (v.metrics.truePeakDbtp ?? 0),
      ),
    ),
  )
  for (const v of all) {
    const factor = 10 ** ((matched - (v.metrics.integratedLufs ?? -100)) / 20)
    for (let i = 0; i < 2; i++) {
      const row = v.buffer.getChannelData(i)
      for (let j = 0; j < row.length; j++) row[j] *= factor
    }
  }
  return {
    original: base.buffer,
    before,
    reference,
    variants: variants.sort((a, b) => a.score - b.score),
    matched,
    target,
    ceiling,
    sources,
  }
}
export type LabResult = Awaited<ReturnType<typeof mixLab>>
export function labReport({ original: _, variants, ...rest }: LabResult) {
  return { ...rest, variants: variants.map(({ audio: _, ...v }) => v) }
}
export async function diagnoseProject(p: Project, profile = false) {
  const rows: Diagnostic[] = [],
    unavailable: string[] = []
  const patch = p.patch
  if (patch?.nodes.some((n) => !n.bypass && (n.kind === 'input' || n.kind === 'plugin')))
    throw Error('Record or bypass live sources first')
  const nodes =
    patch?.nodes.filter((n) => !n.bypass && (outlet(n.kind) === 'audio' || n.kind === 'output')) ?? []
  const size = Math.max(1, Math.min(8, Math.floor(36e6 / (48000 * Math.max(1, duration(p))))))
  const pending = new Set(nodes)
  const sorted: typeof nodes = []
  while (pending.size) {
    const ids = new Set(Array.from(pending, (n) => n.id))
    for (const n of pending) {
      if (!patch?.cables.some((c) => c.to === n.id && ids.has(c.from))) {
        sorted.push(n)
        pending.delete(n)
      }
    }
    if (pending.size === ids.size) break
  }
  sorted.push(...pending)
  async function batch(group: typeof nodes) {
    const t = performance.now()
    try {
      const { taps, rendered, frames } = await renderStemBuffers(p, {
        tracks: !patch,
        modules: group.map((n) => ({ id: n.id, name: n.kind })),
        format: 'f32',
        rate: 48000,
        tail: 0,
      })
      const b = stereo(frames)
      for (const [i, tap] of taps.entries()) {
        for (let c = 0; c < 2; c++)
          b.getChannelData(c).set(rendered.getChannelData(2 * i + c).subarray(tap.skip, tap.skip + frames))
        rows.push(inspectSignal(tap.id, b))
      }
    } catch (e) {
      if (group.length > 1) for (const n of group) await batch([n])
      else if (group.length) unavailable.push(group[0].id)
      else throw e
    }
    return performance.now() - t
  }
  const start = performance.now()
  if (!patch) await batch([])
  for (let i = 0; i < sorted.length; i += size) await batch(sorted.slice(i, i + size))
  // A tap processes its upstream graph. Use a fixed window and expose wall
  // time separately from the full-length, in-place rack timings.
  const profiles: { id: string; wallMs: number; seconds: number; realtimePct: number }[] = []
  if (profile)
    for (const n of sorted) {
      if (unavailable.includes(n.id)) continue
      const { elapsedMs, rendered } = await renderStemBuffers(
        p,
        { tracks: false, modules: [{ id: n.id, name: n.kind }], format: 'f32', rate: 48000, tail: 0 },
        2,
      )
      profiles.push({
        id: n.id,
        wallMs: +elapsedMs.toFixed(2),
        seconds: rendered.duration,
        realtimePct: +(elapsedMs / rendered.duration / 10).toFixed(2),
      })
    }
  if (p.production) await renderSong(p, { inspect: rows })
  const first = rows.find((r) => r.clipped || r.invalid)
  const fixes: Edit[] = []
  if (first && !p.tracks.some((t) => t.locked)) {
    const n = nodes.find((n) => n.id === first.id),
      track = p.tracks.find((t) => t.id === first.id && !patch)
    const factor = 0.78 / Math.max(1, first.peak)
    if (n && n.params.gain > 0 && !n.automation?.gain)
      fixes.push({ op: 'module', id: n.id, set: { gain: n.params.gain * factor } })
    if (track) fixes.push({ op: 'track', track: track.id, set: { volume: track.volume * factor } })
    if (!fixes.length && p.production && first.peak > 0) {
      const value = structuredClone(p.production)
      const lane = value.timeline?.lanes.find((l) => l.id === first.id.split('/')[0])
      const trim: Processor = { kind: 'master', amount: 1, gain: Math.max(-18, 20 * Math.log10(factor)) }
      if (lane && !lane.locked && !lane.frozen) {
        if (first.id === lane.id && lane.clips.length) for (const c of lane.clips) c.gain *= factor
        else if (first.id === lane.id && lane.source === 'group') {
          for (const source of value.timeline!.lanes)
            if (!source.locked && (source.parent === lane.id || source.send === lane.id))
              source.volume *= factor
        } else lane.chain.unshift(trim)
      } else if (first.id === 'sum' && value.timeline) {
        for (const source of value.timeline.lanes)
          if (!source.parent && !source.locked) source.volume *= factor
      } else if (first.id.startsWith('master/')) value.master.unshift(trim)
      if (JSON.stringify(value) !== JSON.stringify(p.production)) fixes.push({ op: 'production', value })
    }
    if (fixes.length)
      try {
        applyEdits(p, fixes)
      } catch {
        fixes.length = 0
      }
  }
  return {
    profiles,
    rows,
    unavailable,
    first: first?.id ?? null,
    fixes,
    ms: Math.round(performance.now() - start),
  }
}

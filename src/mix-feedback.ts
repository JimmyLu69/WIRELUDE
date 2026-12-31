import { encodeWav, exportWav, type OutputStats } from './audio.ts'
import { applyEdits } from './core.ts'
import { conflicts, fingerprint, measureMix, rounded, type Fingerprint } from './mix-analysis.ts'
import { stepsFor, outlet } from './patch.ts'
import { songClock } from './songClock.ts'
import { renderSong, songDuration } from './song-render.ts'
import { renderStemBuffers } from './stemExport.ts'
import type { Edit, Project, TrackId } from './types.ts'

import { stereoAdvice } from './stereo-advice.ts'
export type ListenOptions = {
  targetLufs?: number
  ceilingDb?: number
  focus?: TrackId
  passes?: number
  master?: number
  compareWith?: Project
}
type Measurement = ReturnType<typeof measureMix>
const level = (dB: number) => 10 ** (dB / 20)
const active = (p: Project) =>
  p.tracks.filter(
    (t) => !t.muted && (!p.tracks.some((t) => t.solo) || t.solo) && t.volume > 0 && t.notes.length,
  )
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))
const scalar = (v: number) => Math.round(v * 1e6) / 1e6

export async function printMix(p: Project, master: number) {
  let stats!: OutputStats
  const file = await exportWav(p, master, (v) => {
    stats = v
  })
  // Analyze the actual encoded PCM. Preserve overload evidence from before the safety stage.
  const pcm = new Int16Array(await file.arrayBuffer(), 44)
  const buffer = new AudioBuffer({
    length: pcm.length / 2,
    sampleRate: stats.sampleRate,
    numberOfChannels: 2,
  })
  for (let i = 0; i < 2; i++) {
    const x = buffer.getChannelData(i)
    for (let j = 0; j < x.length; j++) x[j] = pcm[2 * j + i] / 32768
  }
  return { buffer, metrics: measureMix(buffer, stats) }
}

// Follow audio cables upstream to the first generators. Never compare a processor with its own input.
export async function inspectSources(p: Project) {
  if (p.production?.timeline) {
    const lanes = p.production.timeline.lanes.filter((l) => l.source !== 'group' && !l.mute)
    const prints = new Map<string, Fingerprint>()
    const wanted = new Set(lanes.map((l) => l.id))
    await renderSong(p, {
      onLane: (lane, b) => {
        if (wanted.has(lane.id)) prints.set(lane.id, fingerprint(b))
      },
    })
    return { sources: Array.from(prints.keys()), truncated: false, conflicts: conflicts(prints) }
  }
  const patch = p.patch
  const upstream = new Set(
    patch?.nodes.filter((n) => n.kind === 'output' && !n.bypass && n.params.gain > 0).map((n) => n.id),
  )
  for (const id of upstream)
    for (const c of patch?.cables ?? []) {
      if (c.to !== id || c.port !== 'audio' || c.tap === 'Return' || c.amount === 0) continue
      const node = patch!.nodes.find((n) => n.id === c.from)!
      if (
        ['bus', 'trackIn'].includes(node.kind) &&
        !node.bypass &&
        node.params.gain === 0 &&
        !node.automation?.gain
      )
        continue
      if (
        node.kind === 'audioRouter' &&
        !node.automation?.route &&
        !patch!.cables.some((w) => w.to === node.id && w.port === '@route') &&
        Number(c.tap ?? 1) !== node.params.route
      )
        continue
      upstream.add(c.from)
    }
  const sources =
    patch?.nodes.filter(
      (n) =>
        upstream.has(n.id) &&
        !n.bypass &&
        outlet(n.kind) === 'audio' &&
        !patch.cables.some((c) => c.to === n.id && c.port === 'audio'),
    ) ?? []
  const modules = sources.map((n) => ({ id: n.id, name: n.name ?? n.kind }))
  const truncated = false
  const ids = patch ? modules.map((n) => n.id) : active(p).map((t) => t.id)
  if (ids.length < 2) return { sources: ids, truncated, conflicts: [] }
  const stems = new Map<string, Fingerprint>()
  const seconds = songClock(p.patch)?.duration ?? (stepsFor(p.patch) * 15) / p.bpm
  const batch = Math.max(1, Math.min(8, Math.floor(32e6 / Math.max(48000 * seconds, 1))))
  for (let first = 0; first < Math.max(1, modules.length); first += batch) {
    const { rendered, taps, frames } = await renderStemBuffers(p, {
      tracks: !patch,
      modules: modules.slice(first, first + batch),
      rate: 48000,
      tail: 0,
      format: 'f32',
    })
    const pair = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: 48000 })
    taps.forEach((tap, i) => {
      if (!ids.some((x) => x === tap.id)) return
      for (let ch = 0; ch < 2; ch++)
        pair.getChannelData(ch).set(rendered.getChannelData(i * 2 + ch).subarray(tap.skip, tap.skip + frames))
      stems.set(tap.id, fingerprint(pair))
    })
  }
  return { sources: ids, truncated, conflicts: conflicts(stems) }
}
type Sources = Awaited<ReturnType<typeof inspectSources>>

function editableOutputs(p: Project) {
  const patch = p.patch
  if (!patch || p.tracks.some((t) => t.locked)) return []
  const outs = patch.nodes.filter(
    (n) =>
      n.kind === 'output' &&
      !n.bypass &&
      n.params.gain > 0 &&
      patch.cables.some((c) => c.to === n.id && c.port === 'audio' && c.amount !== 0),
  )
  if (outs.some((n) => n.params.limit > 0)) return []
  const automated = outs.some(
    (n) =>
      n.params.channel ||
      n.automation?.gain ||
      n.cc?.gain != null ||
      n.cc14?.gain != null ||
      patch.cables.some((c) => c.to === n.id && c.port === '@gain') ||
      patch.nodes.some(
        (c) =>
          c.cues?.some((q) => q.target === n.id) ||
          c.scenes?.some((s) => s.values.some((v) => v.target === n.id)) ||
          c.targets?.includes(n.id),
      ),
  )
  return automated ? [] : outs
}

function suggest(p: Project, delta: number, competitor?: string) {
  const edits: Edit[] = []
  if (p.production?.timeline) {
    const partial = p.production.timeline.lanes.some((l) => l.locked)
    const value = structuredClone(p.production)
    for (const l of value.timeline!.lanes)
      if (!l.locked && !l.mute && (partial ? l.source !== 'group' : !l.parent))
        l.volume = scalar(Math.min(2, l.volume * level(delta)))
    return [{ op: 'production', value }] as Edit[]
  }
  if (p.patch) {
    for (const n of editableOutputs(p)) {
      const gain = scalar(Math.min(1.5, n.params.gain * level(delta)))
      if (gain > 0 && gain !== n.params.gain) edits.push({ op: 'module', id: n.id, set: { gain } })
    }
  } else
    for (const t of active(p)) {
      if (t.locked) continue
      const volume = scalar(Math.min(1, t.volume * level(delta - (t.id === competitor ? 2 : 0))))
      if (volume > 0 && volume !== t.volume) edits.push({ op: 'track', track: t.id, set: { volume } })
    }
  return edits
}

function normalizePair(a: Awaited<ReturnType<typeof printMix>>, b: Awaited<ReturnType<typeof printMix>>) {
  const quiet = Math.min(a.metrics.integratedLufs!, b.metrics.integratedLufs!)
  const trim = Math.max(
    0,
    ...[a, b].map(({ metrics: m }) => m.truePeakDbtp! + quiet - m.integratedLufs! + 1.5),
  )
  const gains = [a, b].map(({ metrics: m }) => quiet - trim - m.integratedLufs!)
  for (const [i, { buffer }] of [a, b].entries()) {
    const factor = level(gains[i])
    for (let ch = 0; ch < 2; ch++) {
      const x = buffer.getChannelData(ch)
      for (let j = 0; j < x.length; j++) x[j] *= factor
    }
  }
  return { matchedLufs: rounded(quiet - trim), trimDb: gains.map(rounded) }
}

export async function listenMix(
  project: Project,
  options: ListenOptions = {},
  progress?: (pass: number) => void,
  signal?: AbortSignal,
) {
  const { targetLufs = -16, ceilingDb = -1.5, passes = 2, master = 0.8, focus } = options
  for (const p of [project, options.compareWith]) {
    if (!p) continue
    if ((songDuration(p) ?? songClock(p.patch)?.duration ?? (stepsFor(p.patch) * 15) / p.bpm) > 1200)
      throw Error('Mix check supports up to 20 minutes.')
    if (p.patch?.nodes.some((n) => !n.bypass && ['input', 'plugin'].includes(n.kind)))
      throw Error('Record or bypass live sources first.')
  }
  const p = project
  const comparison = options.compareWith
  const check = (i: number) => {
    signal?.throwIfAborted()
    progress?.(i)
  }
  check(0)
  const baseline = await printMix(p, master)
  signal?.throwIfAborted()
  const sources = await inspectSources(p)
  const before = baseline.metrics
  let best = baseline,
    next = p,
    edits: Edit[] = [],
    outcome = 'measured',
    afterSources = sources
  const attempts: {
    pass: number
    accepted: boolean
    inputPeakDbtp: number | null
    integratedLufs: number | null
    limiterReductionDb: number
  }[] = []
  const rivals =
    focus && !p.patch
      ? sources.conflicts
          .filter((c) => c.a === focus || c.b === focus)
          .map((c) => (c.a === focus ? c.b : c.a))
      : []
  const rival = rivals.find((id) => active(p).some((t) => !t.locked && t.id === id))
  function excess(m: Measurement) {
    return Math.max(0, (m.inputPeakDbtp ?? -120) - ceilingDb, m.limiterReductionDb)
  }
  function error(m: Measurement) {
    return Math.abs((m.integratedLufs ?? -120) - targetLufs)
  }
  function balance(s: Sources) {
    const row = s.conflicts.find((c) => (c.a === focus && c.b === rival) || (c.b === focus && c.a === rival))
    return row ? (row.a === focus ? 1 : -1) * row.balanceDb : undefined
  }
  if (comparison) {
    check(1)
    best = await printMix(comparison, master)
    signal?.throwIfAborted()
    afterSources = await inspectSources(comparison)
    outcome = 'compared'
  } else if (before.integratedLufs == null) outcome = 'silent'
  else
    for (let pass = 1; pass <= passes; pass++) {
      const m = best.metrics
      const desired = Math.min(ceilingDb - 0.12 - m.inputPeakDbtp!, targetLufs - m.integratedLufs!)
      const competitor = pass === 1 ? rival : undefined
      const delta = Math.abs(desired) < 0.25 ? 0 : clamp(desired, -12, 9)
      if (!delta && !competitor) {
        if (!edits.length) outcome = 'within-limits'
        break
      }
      const changes = suggest(next, delta, competitor)
      if (!changes.length) {
        if (!edits.length) outcome = 'no-editable-level'
        break
      }
      check(pass)
      const candidate = applyEdits(next, changes)
      const print = await printMix(candidate, master)
      signal?.throwIfAborted()
      const result = print.metrics
      const scan = competitor ? await inspectSources(candidate) : undefined
      const betterBalance = scan && (balance(scan) ?? Infinity) > (balance(sources) ?? 0) + 0.5
      const safer = excess(result) < excess(m) - 0.05
      const accepted =
        result.integratedLufs !== null &&
        result.clippedSamples <= m.clippedSamples &&
        result.overloadFrames <= m.overloadFrames &&
        result.limiterReductionDb <= m.limiterReductionDb + 0.02 &&
        (safer ||
          (excess(result) <= 0.05 &&
            (error(result) < error(m) - 0.1 || (betterBalance && error(result) <= error(m) + 2.1))))
      attempts.push({
        pass,
        accepted: !!accepted,
        inputPeakDbtp: result.inputPeakDbtp,
        integratedLufs: result.integratedLufs,
        limiterReductionDb: result.limiterReductionDb,
      })
      if (!accepted) {
        if (!edits.length) outcome = 'no-improvement'
        break
      }
      best = print
      next = candidate
      edits = edits.concat(changes)
      afterSources = scan ?? (await inspectSources(next))
      outcome = 'verified'
    }
  signal?.throwIfAborted()
  // Merge repeated knob edits so the proposed draft is identical to the measured last pass.
  edits = [
    ...new Map(edits.map((e) => [e.op === 'track' ? e.track : e.op === 'module' ? e.id : '', e])).values(),
  ]
  const pair =
    (comparison || edits.length) && before.integratedLufs != null && best.metrics.integratedLufs != null
      ? normalizePair(baseline, best)
      : null
  const warnings = [
    ...([p, comparison].some((proj) =>
      proj?.patch?.nodes.some((n) => n.kind === 'output' && !n.bypass && n.params.limit > 0),
    )
      ? ['output-hard-clip-enabled']
      : []),
    ...(before.flatTopRuns ? ['flat-top-runs'] : []),
    ...(best.metrics.overloadFrames ? ['overload-before-limiter'] : []),
    ...(best.metrics.truePeakDbtp != null && best.metrics.truePeakDbtp > ceilingDb + 0.05
      ? ['peak-above-target']
      : []),
    ...(focus && p.patch ? ['focus-arrangement-only'] : []),
  ]
  const report = {
    outcome,
    warnings,
    master,
    targetLufs,
    ceilingDb,
    focus,
    attempts,
    before,
    after: best.metrics,
    stereoAdvice: stereoAdvice(p, best.metrics.correlation),
    sources: sources.sources,
    afterSources: afterSources.sources,
    truncated: sources.truncated || afterSources.truncated,
    conflicts: sources.conflicts,
    afterConflicts: afterSources.conflicts,
    locked: p.tracks.filter((t) => t.locked).map((t) => t.id),
    edits,
    pair,
  }
  return { report, a: baseline.buffer, b: pair || comparison ? best.buffer : null }
}

export type MixReport = Awaited<ReturnType<typeof listenMix>>['report']
export async function wav64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let data = ''
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(data)
}
export async function renderCheck(p: Project, options: ListenOptions & { exportPair?: boolean }) {
  const { report, a, b } = await listenMix(p, options)
  if (options.exportPair && b && report.pair)
    return { report, a: await wav64(encodeWav(a)), b: await wav64(encodeWav(b)) }
  return { report }
}

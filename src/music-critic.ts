import { applyEdits } from './core.ts'
import { scoreMap, harmony } from './score-map.ts'
import { printMix, inspectSources } from './mix-feedback.ts'
import { spectrum } from './voices-analog.ts'
import { rounded } from './mix-analysis.ts'
import type { Project, Edit } from './types.ts'
import { advise, ordered, scoped, wins, type Scope } from './committee.ts'

export const goals = ['balanced', 'warm', 'clear', 'punch', 'natural'] as const
export type MusicOptions = Scope & {
  compareWith?: Project
  preferredRole?: string
  weights?: Record<string, number>
  goal?: (typeof goals)[number]
  target?: number
  ceiling?: number
  master?: number
  budget?: number
  budgetMs?: number
}
type Metrics = Awaited<ReturnType<typeof printMix>>['metrics']
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b))

// Independent acoustic estimate. Skip unpitched frames and aggregate prominent local
// peaks, not all bins. Scores and audio are kept separate for patches and private clips.
export function evidence(b: AudioBuffer, bars: number, offsets?: number[]) {
  const x = b.getChannelData(0),
    y = b.getChannelData(1),
    chroma = Array(12).fill(0)
  const n = 8192,
    frame = new Float64Array(n)
  const win = Float64Array.from(frame, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
  const perBar = Array.from({ length: bars }, () => Array<number>(12).fill(0))
  let soundBar = 0
  let voiced = 0,
    transients = 0,
    previous = 0,
    tail = 0,
    count = 0
  const levels = Array.from({ length: bars }, () => 0)
  let current = 0
  const hop = Math.round(0.04 * b.sampleRate)
  for (let i = 0; i < x.length; i += hop) {
    let power = 0
    for (let j = i; j < Math.min(i + hop, x.length); j++) power += x[j] ** 2 + y[j] ** 2
    if (offsets) while (current + 1 < bars && i >= offsets[current + 1] * b.sampleRate) current++
    const bar = offsets ? current : Math.floor((i * bars) / x.length)
    levels[bar] += power
    const rms = Math.sqrt(power / (2 * hop))
    if (rms > Math.max(0.01, previous * 1.85)) transients++
    if (previous > 0.01 && previous > rms) {
      tail += rms / previous
      count++
    }
    previous = rms
  }
  for (let i = 0; i < x.length; i += Math.max(n, Math.ceil(x.length / 384))) {
    let a = 0,
      c = 0
    for (let j = 0; j < n; j++) {
      a += (x[i + j] ?? 0) ** 2
      c += (y[i + j] ?? 0) ** 2
    }
    if (a + c < 0.001) continue
    if (offsets) while (soundBar + 1 < bars && i >= offsets[soundBar + 1] * b.sampleRate) soundBar++
    else soundBar = Math.floor((i * bars) / x.length)
    const channel = a > c ? x : y
    for (let j = 0; j < n; j++) frame[j] = (channel[i + j] ?? 0) * win[j]
    const { real, imag } = spectrum(frame)
    const power = (j: number) => Math.hypot(real[j], imag[j])
    let peak = 0
    for (let j = 8; j < Math.floor((2100 * n) / b.sampleRate); j++) peak = Math.max(peak, power(j))
    if (!peak) continue
    for (let j = 8; j < Math.floor((2100 * n) / b.sampleRate); j++) {
      const l = power(j - 1),
        m = power(j),
        r = power(j + 1)
      if (m < peak * 0.24 || m <= l || m <= r) continue
      const hz = ((j + (0.5 * (l - r)) / (l - 2 * m + r)) * b.sampleRate) / n
      const pc = Math.round(69 + 12 * Math.log2(hz / 440)) % 12
      chroma[pc] += m ** 1.6
      perBar[soundBar][pc] += m ** 1.6
      voiced++
    }
  }
  return {
    audioKey: harmony(chroma),
    harmonicHints: perBar.map((h, i) => ({
      bar: i + 1,
      estimate: h.filter((v) => v > 0).length >= 3 ? harmony(h, true) : null,
    })),
    spectralPeaks: voiced,
    barDb: levels.map((v, i) =>
      v
        ? rounded(
            10 *
              Math.log10(
                v /
                  (2 *
                    (offsets
                      ? Math.max(1, ((offsets[i + 1] ?? b.duration) - offsets[i]) * b.sampleRate)
                      : b.length / bars)),
              ),
          )
        : null,
    ),
    attacksPerSecond: rounded(transients / b.duration),
    decayRetention: count ? rounded(tail / count) : null,
  }
}
export async function musicReview(
  p: Project,
  opts: MusicOptions = {},
  signal?: AbortSignal,
  show?: (s: string) => void,
) {
  const { master = 0.8, target = -16, ceiling = -1.5, goal = 'balanced', budget = 0, budgetMs = 60000 } = opts
  const start = performance.now(),
    score = scoreMap(p)
  show?.('Analysis')
  const { buffer, metrics: before } = await printMix(p, master)
  const audio = evidence(
    buffer,
    score.sections.length,
    p.production?.timeline ? score.sections.map((x) => x.seconds) : undefined,
  )
  signal?.throwIfAborted()
  const sources = await inspectSources(p)
  const low = before.bands[1].percent + before.bands[2].percent,
    air = before.bands[4].percent + before.bands[5].percent
  const crowded = sources.conflicts[0],
    flat = score.parts.filter((x) => x.mechanical).map((x) => x.id)
  const repeat = score.sections.filter((x) => x.repeatOf).length
  const issue = before.overloadFrames || before.clippedSamples || before.limiterReductionDb > 0.01
  const flags = [
    ...(issue ? ['overload'] : []),
    ...(score.inferredKey?.alternative || audio.audioKey?.alternative ? ['ambiguous key'] : []),
    ...(low > 72 ? ['low-mid buildup'] : []),
    ...(air > 40 ? ['bright'] : []),
    ...(flat.length ? ['uniform velocity and timing'] : []),
    ...(repeat >= score.sections.length * 0.65 ? ['repeated bars'] : []),
    ...(crowded && crowded.overlapPct >= 32 ? ['masking risk'] : []),
    ...((before.correlation ?? 0) < -0.12 ? ['mono risk'] : []),
    ...((audio.decayRetention ?? 0) > 0.93 && audio.attacksPerSecond < 2 ? ['sustained energy'] : []),
  ]
  const roles = await advise(p, score, {
    ...opts,
    goal,
    flags,
    air,
    low,
    hz: crowded?.hz,
    rival: crowded?.b,
    peak: before.inputPeakDbtp,
  })
  const candidates = ordered(roles)
  const { global } = scoped(p, opts)
  const timbre = character(buffer, before, audio)
  const emotion = mood(score, timbre)
  const critique = flags.map((flag) => ({
    flag,
    detail:
      flag === 'masking risk'
        ? crowded
        : flag === 'repeated bars'
          ? score.sections.filter((b) => b.repeatOf).map((b) => b.bar)
          : flag === 'uniform velocity and timing'
            ? flat
            : flag === 'ambiguous key'
              ? [score.inferredKey, audio.audioKey]
              : flag === 'mono risk'
                ? before.correlation
                : flag === 'low-mid buildup'
                  ? low
                  : flag === 'bright'
                    ? air
                    : flag === 'overload'
                      ? before.inputPeakDbtp
                      : audio.decayRetention,
    action: roles.find(
      (r) =>
        r.role ===
        (flag === 'masking risk'
          ? 'Mix engineer'
          : flag === 'repeated bars'
            ? 'Arranger'
            : flag === 'uniform velocity and timing'
              ? 'Performer'
              : flag === 'ambiguous key'
                ? 'Composer'
                : flag === 'overload'
                  ? 'Mastering'
                  : 'Sound designer'),
    )?.decision,
  }))
  const assess = (m: Metrics, s: typeof score, contrast: number) => {
    const high = m.bands[4].percent + m.bands[5].percent
    const bass = m.bands[1].percent + m.bands[2].percent
    const expression = s.parts.reduce(
      (n, v) => n + Math.min(0.12, v.velocityDeviation) * Math.min(1, v.notes / 8),
      0,
    )
    const jumps = s.music.melody.reduce((n, v) => n + v.unanswered, 0)
    const punch = Math.abs(13 - (m.crestDb ?? 0))
    const balance =
      Math.abs(52 - bass) * 0.026 + Math.abs(high - 16) * 0.019 + Math.abs(22 - m.bands[2].percent) * 0.034
    const clarity = Math.max(0, m.bands[2].percent - 12) * 0.09 + Math.max(0, 7 - high) * 0.04
    const warm = high * 0.11 + Math.max(0, 35 - bass) * 0.025
    const performance = -expression * 3 + Math.min(6, jumps) * 0.02 - Math.min(5, contrast) * 0.06
    const development = opts.development
      ? Math.abs(3.5 - contrast) * 0.22 +
        Math.min(8, jumps) * 0.045 +
        (0.24 * s.sections.filter((t) => t.repeatOf).length) / s.sections.length -
        expression
      : 0
    const art =
      development +
      (goal === 'warm'
        ? warm
        : goal === 'clear'
          ? clarity + 0.08 * balance
          : goal === 'punch'
            ? punch * 0.4
            : goal === 'natural'
              ? performance + 0.03 * punch
              : balance + 0.14 * punch + performance * 0.45) +
      Math.max(0, -(m.correlation ?? 0)) * 0.8
    const health =
      Math.max(0, (m.inputPeakDbtp ?? 0) - ceiling) * 4 +
      10 * +(!!m.overloadFrames || !!m.clippedSamples || m.limiterReductionDb > 0.01)
    return { art, cost: health + art + Math.min(12, Math.abs((m.integratedLufs ?? -100) - target)) * 0.025 }
  }
  const contrast = (a: typeof audio) => {
    const bars = a.barDb.filter((v): v is number => v !== null)
    const mean = bars.reduce((s, v) => s + v, 0) / Math.max(1, bars.length)
    return Math.sqrt(bars.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, bars.length))
  }
  let best = before,
    edits: Edit[] = [],
    reason = budget ? 'budget' : 'analysis only'
  const original = assess(before, score, contrast(audio))
  let champion = original
  const trials: {
    round: number
    role: string
    accepted: boolean
    cost: number
    lufs: number | null
    peak: number | null
    safe: boolean
    musicalDelta: number
    elapsedMs: number
    reason: string
    edits: Edit[]
    matchedGainDb: number | null
    affectedBars: number[]
    levelMatchedDeltaDb: (number | null)[]
  }[] = []
  const seen = new Set<string>()
  let comparison: ReturnType<typeof compareReports> | undefined
  if (opts.compareWith) {
    const b = await printMix(opts.compareWith, master)
    const bs = scoreMap(opts.compareWith)
    const ba = evidence(
      b.buffer,
      bs.sections.length,
      opts.compareWith.production?.timeline ? bs.sections.map((s) => s.seconds) : undefined,
    )
    comparison = compareReports(
      before,
      b.metrics,
      score,
      bs,
      original.art - assess(b.metrics, bs, contrast(ba)).art,
      ceiling,
    )
  }
  for (let i = 0; i < Math.min(budget, 8); i++) {
    signal?.throwIfAborted()
    if (performance.now() - start >= budgetMs) {
      reason = 'time limit'
      break
    }
    if (before.integratedLufs == null || before.inputPeakDbtp == null) {
      reason = 'silence'
      break
    }
    // Re-audition compatible layers together only after independent safe trials.
    if (opts.development && i === candidates.length && i === 3) {
      const viable = trials.filter((t) => t.safe && t.musicalDelta > 0)
      const used = new Set<string>(),
        joint: Edit[] = []
      for (const t of viable)
        for (const e of t.edits) {
          const k = e.op === 'region' ? e.lane + '/' + e.clip : e.op === 'replace' ? e.track : ''
          if (k && !used.has(k)) {
            used.add(k)
            joint.push(e)
          }
        }
      if (viable.length > 1 && joint.length)
        candidates.push({
          role: 'Producer',
          decision: 'Combine compatible edits',
          focus: 'development',
          evidence: 'safe independent trials',
          edits: joint,
          priority: 0,
        })
    }
    const branch = candidates[i]
    if (!branch) {
      reason = !i ? 'locked' : 'converged'
      break
    }
    const round = performance.now()
    show?.(branch.role + ' · ' + (i + 1) + ' / ' + budget)
    const candidate = structuredClone(branch.edits)
    if (global && !opts.development) {
      const insert = candidate.find((e) => e.op === 'production')
      const value = insert?.value ?? structuredClone(p.production ?? { master: [] })
      const gain = clamp(
        Math.min(target - before.integratedLufs, ceiling - before.inputPeakDbtp - 0.75),
        -18,
        9,
      )
      if (value.master.length < 24 && Math.abs(gain) > 0.05) {
        value.master.push({ kind: 'trim', gain, amount: 1 })
        // Set master compensation first so a later region edit cannot be overwritten.
        if (!insert) candidate.unshift({ op: 'production', value })
      }
    }
    const project = applyEdits(p, candidate)
    if (!hasMusicalChange(p, project)) continue
    const signature = JSON.stringify(project)
    if (seen.has(signature)) continue
    seen.add(signature)
    const { buffer: b, metrics: m } = await printMix(project, master)
    signal?.throwIfAborted()
    const snapshot = scoreMap(project)
    const acoustic = evidence(
      b,
      snapshot.sections.length,
      project.production?.timeline ? snapshot.sections.map((s) => s.seconds) : undefined,
    )
    const test = assess(m, snapshot, contrast(acoustic))
    const safe =
      m.inputPeakDbtp != null &&
      m.inputPeakDbtp <= ceiling + 0.02 &&
      m.integratedLufs != null &&
      m.limiterReductionDb < 0.01 &&
      !m.overloadFrames &&
      !m.clippedSamples &&
      (!before.correlation || before.correlation < 0 || (m.correlation ?? 0) >= -0.05)
    const delta = champion.art - test.art
    const accepted = wins(safe, champion.cost, test.cost, delta)
    const expired = performance.now() - start > budgetMs
    trials.push({
      round: i + 1,
      role: branch.role,
      accepted: accepted && !expired,
      cost: rounded(test.cost),
      lufs: m.integratedLufs,
      peak: m.inputPeakDbtp,
      safe,
      affectedBars: snapshot.sections
        .filter(
          (s, i) =>
            s.notes !== score.sections[i].notes ||
            s.chord?.name !== score.sections[i].chord?.name ||
            snapshot.music.arc[i].activity !== score.music.arc[i].activity,
        )
        .map((s) => s.bar),
      levelMatchedDeltaDb: acoustic.barDb.map((db, i) =>
        db == null || audio.barDb[i] == null || m.integratedLufs == null
          ? null
          : rounded(db - audio.barDb[i]! + before.integratedLufs! - m.integratedLufs),
      ),
      musicalDelta: Math.round((original.art - test.art) * 10000) / 10000,
      elapsedMs: Math.round(performance.now() - round),
      reason: expired
        ? 'time limit'
        : !safe
          ? 'safety'
          : accepted
            ? 'improved'
            : delta <= 0.001
              ? 'no musical gain'
              : 'tradeoff',
      edits: safe ? candidate : [],
      matchedGainDb: m.integratedLufs == null ? null : rounded(before.integratedLufs - m.integratedLufs),
    })
    if (expired) {
      reason = 'time limit'
      break
    }
    if (accepted) {
      champion = test
      best = m
      edits = candidate
    }
  }
  if (budget && trials.length && !edits.length && reason !== 'time limit') reason = 'no improvement'
  return {
    score,
    audio,
    timbre,
    emotion,
    critique,
    preferredRole: opts.preferredRole,
    comparison,
    sources,
    flags,
    roles: roles.map(({ edits, ...r }) => ({ ...r, changes: edits.length })),
    before,
    best,
    trials,
    edits,
    stop: reason,
    goal,
    elapsedMs: Math.round(performance.now() - start),
    renders: 1 + trials.length + Number(!!comparison),
    rubric: {
      baseline: rounded(original.art),
      selected: rounded(champion.art),
      method: 'Goal-specific acoustic and score proxies. Lower is better. No listener preference assumed.',
    },
  }
}

function character(b: AudioBuffer, m: Metrics, a: ReturnType<typeof evidence>) {
  let mid = 0,
    side = 0,
    events = 0,
    dark = 0,
    bright = 0,
    prev = 0,
    energy = 0
  const l = b.getChannelData(0),
    r = b.getChannelData(1)
  const hop = Math.round(b.sampleRate / 100)
  for (let i = 0; i < l.length; i++) {
    mid += (l[i] + r[i]) ** 2
    side += (l[i] - r[i]) ** 2
    energy += l[i] ** 2 + r[i] ** 2
    if (i > 0) bright += (l[i] - l[i - 1]) ** 2 + (r[i] - r[i - 1]) ** 2
    dark += l[i] ** 2 + r[i] ** 2
    if (i % hop === hop - 1) {
      if (energy > 0.0001 * hop && energy > 4 * prev) events++
      prev = energy
      energy = 0
    }
  }
  return {
    bands: m.bands,
    crestDb: m.crestDb,
    correlation: m.correlation,
    sidePct: mid + side ? rounded((100 * side) / (mid + side)) : null,
    brightness: dark ? rounded(Math.sqrt(bright / dark)) : null,
    transientRate: rounded(events / b.duration),
    decay: a.decayRetention,
    attacksPerSecond: a.attacksPerSecond,
  }
}
function mood(score: ReturnType<typeof scoreMap>, tone: ReturnType<typeof character>) {
  const key = score.inferredKey
  if (tone.brightness === null) return { label: 'unknown', confidence: 0, cues: [] }
  const active = score.tempo >= 120 || tone.transientRate > 5
  const minor = key?.name.endsWith('minor')
  return {
    label: key
      ? active
        ? minor
          ? 'tense'
          : 'energetic'
        : minor
          ? 'reflective'
          : 'relaxed'
      : active
        ? 'active'
        : 'subdued',
    confidence: !key || key.alternative || score.partial ? 0.28 : 0.55,
    cues: [score.tempo + ' BPM', key?.name, tone.transientRate + ' onsets/s'],
    method: 'Descriptive cues only. Subjective interpretation may vary.',
  }
}
function compareReports(
  a: Metrics,
  b: Metrics,
  left: ReturnType<typeof scoreMap>,
  right: ReturnType<typeof scoreMap>,
  delta: number,
  ceiling: number,
) {
  const level =
    a.integratedLufs == null || b.integratedLufs == null ? null : Math.min(a.integratedLufs, b.integratedLufs)
  return {
    original: a,
    draft: b,
    matchLufs: level,
    gainsDb: level === null ? null : [level - a.integratedLufs!, level - b.integratedLufs!],
    musicalDelta: rounded(delta),
    draftSafe:
      b.integratedLufs != null &&
      b.inputPeakDbtp != null &&
      b.inputPeakDbtp <= ceiling &&
      !b.overloadFrames &&
      !b.clippedSamples &&
      b.limiterReductionDb < 0.01,
    originalScore: left.music,
    draftScore: right.music,
  }
}

export function hasMusicalChange(a: Project, b: Project) {
  const stripped = (p: Project) => [
    p.tracks,
    p.patch,
    p.production?.timeline,
    p.production?.master.filter((f) => f.kind !== 'trim') ?? [],
  ]
  return JSON.stringify(stripped(a)) !== JSON.stringify(stripped(b))
}

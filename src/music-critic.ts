import { audibleDifference } from './audible.ts'
import { passage } from './passage.ts'
import { playability } from './playability.ts'
import { profileDelta, pulseEstimate, soundProfile, distance, type Profile } from './hearing.ts'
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
  reference?: Profile
  learned?: number[]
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
function significant(h: number[]) {
  const min = Math.max(...h) * 0.04
  return h.map((n) => (n >= min ? n : 0))
}
export function evidence(b: AudioBuffer, bars: number, offsets?: number[]) {
  const x = b.getChannelData(0),
    y = b.getChannelData(b.numberOfChannels - 1),
    chroma = Array(12).fill(0)
  const n = 8192,
    frame = new Float64Array(n)
  const win = Float64Array.from(frame, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
  const perBar = Array.from({ length: bars }, () => Array<number>(12).fill(0))
  let soundBar = 0
  let voiced = 0,
    transients = 0,
    previous = 0,
    hold = 0,
    tail = 0,
    count = 0
  const levels = Array.from({ length: bars }, () => 0)
  let current = 0
  const hop = Math.round(0.01 * b.sampleRate)
  const onsets: number[] = [],
    frames: { seconds: number; bar: number; pitches: number[]; chord: string | null; confidence: number }[] =
      []
  const rmsByBar = Array.from({ length: bars }, () => 0)
  for (let i = 0; i < x.length; i += hop) {
    let power = 0
    for (let j = i; j < Math.min(i + hop, x.length); j++) power += x[j] ** 2 + y[j] ** 2
    if (offsets) while (current + 1 < bars && i >= offsets[current + 1] * b.sampleRate) current++
    const bar = offsets ? current : Math.floor((i * bars) / x.length)
    levels[bar] += power
    const rms = Math.sqrt(power / (2 * hop))
    rmsByBar[bar] = Math.max(rmsByBar[bar], rms)
    const seconds = i / b.sampleRate
    if (rms > Math.max(0.008, hold * 1.8) && seconds - (onsets.at(-1) ?? -1) >= 0.065) {
      transients++
      onsets.push(rounded(seconds))
    }
    if (previous > 0.01 && previous > rms) {
      tail += rms / previous
      count++
    }
    hold = Math.max(rms, hold * 0.88)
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
    const candidates: { hz: number; m: number }[] = []
    for (let j = 8; j < Math.floor((2100 * n) / b.sampleRate); j++) {
      const l = power(j - 1),
        m = power(j),
        r = power(j + 1)
      if (m < peak * 0.24 || m <= l || m <= r) continue
      const hz = ((j + (0.5 * (l - r)) / (l - 2 * m + r)) * b.sampleRate) / n
      candidates.push({ hz, m })
    }
    // Suppress weak integer overtones before scoring a simultaneous pitch set.
    const fundamentals = candidates
      .filter(
        ({ hz, m }, j) =>
          !candidates.slice(0, j).some((low) => {
            const ratio = hz / low.hz
            return (
              ratio > 1.95 && ratio < 8.1 && Math.abs(ratio - Math.round(ratio)) < 0.036 && low.m > m * 1.15
            )
          }),
      )
      .sort((a, b) => b.m - a.m)
    if (!fundamentals.length || fundamentals.length > 14) continue
    const local = Array<number>(12).fill(0)
    const pitches: number[] = []
    for (const { hz, m } of fundamentals.slice(0, 7)) {
      const midi = Math.round(69 + 12 * Math.log2(hz / 440))
      if (midi < 20 || midi > 108) continue
      pitches.push(midi)
      const pc = midi % 12
      local[pc] += m ** 1.6
      chroma[pc] += m ** 1.6
      perBar[soundBar][pc] += m ** 1.6
      voiced++
    }
    const chord = local.filter((n) => n > 0).length >= 3 ? harmony(local, true) : null
    if (pitches.length)
      frames.push({
        seconds: rounded(i / b.sampleRate),
        bar: soundBar + 1,
        pitches,
        chord: chord && chord.coverage >= 0.78 ? chord.name : null,
        confidence: chord ? rounded(Math.min(1, chord.coverage * (0.5 + chord.margin * 2))) : 0,
      })
  }
  // Keep frame evidence intact, but don't report a one-frame detour as a
  // chord change when both adjacent observations agree within this bar.
  const stable = frames.filter((f, i) => {
    const a = frames[i - 1],
      b = frames[i + 1]
    return (
      !a ||
      !b ||
      a.bar !== f.bar ||
      b.bar !== f.bar ||
      b.seconds - a.seconds > 0.35 ||
      !a.chord ||
      a.chord !== b.chord ||
      f.chord === a.chord ||
      f.confidence > Math.max(a.confidence, b.confidence)
    )
  })
  const changes = stable.filter(
    (f, i) => i === 0 || f.chord !== stable[i - 1].chord || f.seconds - stable[i - 1].seconds > 0.35,
  )
  const acousticSections = rmsByBar.flatMap((rms, i) => {
    const prev = rmsByBar[i - 1] ?? 0
    const shift = 20 * Math.log10((rms + 0.0001) / (prev + 0.0001))
    return !i || Math.abs(shift) > 7
      ? [
          {
            bar: i + 1,
            peakRms: rounded(rms),
            shiftDb: i ? rounded(shift) : null,
            state: rms < 0.0002 ? 'quiet' : 'active',
          },
        ]
      : []
  })
  return {
    onsets: onsets.slice(0, 512),
    pulse: pulseEstimate(onsets.slice(0, 512)),
    frames,
    changes,
    acousticSections,
    activity: rmsByBar.map((v) => v > 0.0002),
    audioKey: harmony(significant(chroma)),
    harmonicHints: perBar.map((h, i) => ({
      bar: i + 1,
      estimate: significant(h).filter((v) => v > 0).length >= 3 ? harmony(significant(h), true) : null,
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
export function ensemble(p: Project) {
  const lanes =
    p.production?.timeline?.lanes.filter((l) => l.source !== 'group' && !l.mute) ??
    p.tracks.filter((t) => !t.muted)
  if (lanes.length <= 1) return 'solo' as const
  if (lanes.length >= 6) return 'layered' as const
  if (
    lanes.some((l) => ['membrane', 'rustykit', 'drumRoom', 'drums'].includes('source' in l ? l.source : l.id))
  )
    return 'rhythmic' as const
  return 'ensemble' as const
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
  opts = passage(p, score, opts)
  if ((opts.parts || opts.preserveMelody || opts.section || opts.firstBar || opts.lastBar) && !opts.strategy)
    opts = { ...opts, development: true }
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
  const profile = soundProfile(buffer, before.bands)
  const ref = opts.reference
  const roles = await advise(p, score, {
    ...opts,
    goal,
    flags,
    air,
    low,
    hz: crowded?.hz,
    rival: crowded?.b,
    toneShift: ref ? clamp((ref.air - profile.air) * 0.22, -4, 4) : undefined,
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
  const assess = (m: Metrics, s: typeof score, contrast: number, sound: Profile) => {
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
    const development =
      opts.development || opts.strategy
        ? Math.abs(3.5 - contrast) * 0.22 +
          Math.min(8, jumps) * 0.045 +
          (0.24 * s.sections.filter((t) => t.repeatOf).length) / s.sections.length -
          expression
        : 0
    const matching = ref ? distance(sound, ref) * 2 : 0
    const learned = profileDelta(profile, sound).reduce((sum, d, i) => sum + d * (opts.learned?.[i] ?? 0), 0)
    const art =
      development +
      matching -
      0.42 * learned +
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
  const original = assess(before, score, contrast(audio), profile)
  let champion = original
  const trials: {
    round: number
    role: string
    accepted: boolean
    cost: number
    lufs: number | null
    peak: number | null
    safe: boolean
    profileDelta: number[]
    referenceDistance?: number
    musicalDelta: number
    elapsedMs: number
    reason: string
    edits: Edit[]
    matchedGainDb: number | null
    audible: ReturnType<typeof audibleDifference>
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
      original.art - assess(b.metrics, bs, contrast(ba), soundProfile(b.buffer, b.metrics.bands)).art,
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
      if (viable.length > 1 && joint.length && joint.length <= 128 && !opts.strategy)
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
    if (global && !opts.development && !opts.strategy) {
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
    const candidateProfile = soundProfile(b, m.bands)
    const test = assess(m, snapshot, contrast(acoustic), candidateProfile)
    const safe =
      m.inputPeakDbtp != null &&
      m.inputPeakDbtp <= ceiling + 0.02 &&
      m.integratedLufs != null &&
      m.limiterReductionDb < 0.01 &&
      !m.overloadFrames &&
      !m.clippedSamples &&
      (!before.correlation || before.correlation < 0 || (m.correlation ?? 0) >= -0.05)
    const delta = champion.art - test.art
    const audible = audibleDifference(buffer, b)
    const accepted = audible.changed && wins(safe, champion.cost, test.cost, delta)
    const expired = performance.now() - start > budgetMs
    trials.push({
      round: i + 1,
      role: branch.role,
      audible,
      accepted: accepted && !expired,
      cost: rounded(test.cost),
      lufs: m.integratedLufs,
      peak: m.inputPeakDbtp,
      safe,
      profileDelta: profileDelta(profile, candidateProfile),
      referenceDistance: ref ? distance(candidateProfile, ref) : undefined,
      affectedBars: snapshot.sections
        .filter(
          (s, i) =>
            s.notes !== score.sections[i].notes ||
            s.chord?.name !== score.sections[i].chord?.name ||
            snapshot.music.arc[i].signature !== score.music.arc[i].signature,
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
          : !audible.changed
            ? 'no audible change'
            : accepted
              ? 'improved'
              : delta <= 0.001
                ? 'no musical gain'
                : 'tradeoff',
      edits: safe && audible.changed && !expired ? candidate : [],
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
    context: ensemble(p),
    profile,
    referenceDistance: ref ? distance(profile, ref) : undefined,
    performance: playability(p),
    structure: score.music.arrangement.map((a) => ({
      ...a,
      audibleBars: audio.activity.slice(a.from - 1, a.to).filter(Boolean).length,
      combined:
        a.label === 'rest' && audio.activity.slice(a.from - 1, a.to).some(Boolean)
          ? 'audio or tail'
          : a.label,
    })),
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
    familyHint: !dark
      ? null
      : events / b.duration > 3 && a.frames.length < 2
        ? 'percussive'
        : a.frames.length && a.frames.filter((x) => x.chord).length > a.frames.length * 0.3
          ? 'harmonic ensemble'
          : a.frames.length && events / b.duration < 1
            ? 'sustained pitched'
            : events / b.duration > 2
              ? 'articulated'
              : 'uncertain',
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

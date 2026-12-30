import { applyEdits } from './core.ts'
import { scoreMap, harmony } from './score-map.ts'
import { printMix, inspectSources } from './mix-feedback.ts'
import { spectrum } from './voices-analog.ts'
import { rounded } from './mix-analysis.ts'
import type { Project, Edit } from './types.ts'
import type { Production } from './production.ts'

export const goals = ['balanced', 'warm', 'clear', 'punch', 'natural'] as const
export type MusicOptions = {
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
      voiced++
    }
  }
  return {
    audioKey: harmony(chroma),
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
  const roles = [
    {
      role: 'Composer',
      evidence: score.inferredKey
        ? [score.inferredKey.name, score.inferredKey.alternative].filter(Boolean).join(' / ')
        : 'unknown',
      decision: score.partial ? 'Check scored harmony against audio' : 'Review the chord changes',
    },
    {
      role: 'Arranger',
      evidence: repeat + ' repeated bars',
      decision: repeat ? 'Compare repeated sections' : 'Keep the form',
    },
    {
      role: 'Sound designer',
      evidence: rounded(air) + '% above 2 kHz',
      decision: goal === 'warm' ? 'Soften upper mids' : 'Preserve timbre',
    },
    {
      role: 'Performer',
      evidence: flat.join(', ') || 'varied',
      decision: flat.length && goal === 'natural' ? 'Vary accents' : 'Keep phrasing',
    },
    {
      role: 'Mix engineer',
      evidence: crowded ? crowded.a + ' / ' + crowded.b + ' · ' + crowded.hz + ' Hz' : 'no overlap',
      decision: crowded ? 'Try a narrow cut' : 'Check balance',
    },
    {
      role: 'Mastering',
      evidence: String(before.inputPeakDbtp) + ' dBTP',
      decision: 'Aim for ' + target + ' LUFS within ' + ceiling + ' dBTP',
    },
    {
      role: 'Critic',
      evidence: flags.join(', ') || 'no threshold crossed',
      decision: 'Discard overloads and regressions',
    },
    { role: 'Producer', evidence: goal, decision: budget ? 'Keep best verified proposal' : 'Analysis only' },
  ]
  const cost = (m: Metrics) => {
    const high = m.bands[4].percent + m.bands[5].percent
    const color =
      goal === 'warm'
        ? high * 0.13
        : goal === 'punch'
          ? Math.max(0, 12 - (m.crestDb ?? 0)) * 0.45
          : goal === 'clear'
            ? m.bands[2].percent * 0.09
            : 0
    return rounded(
      Math.abs((m.integratedLufs ?? -100) - target) +
        color +
        Math.max(0, (m.inputPeakDbtp ?? 0) - ceiling) * 4 +
        10 * +(!!m.overloadFrames || !!m.clippedSamples || m.limiterReductionDb > 0.01),
    )
  }
  let best = before,
    edits: Edit[] = [],
    reason = 'budget',
    misses = 0
  const trials: {
    round: number
    accepted: boolean
    cost: number
    lufs: number | null
    peak: number | null
    safe: boolean
  }[] = []
  const locked = p.tracks.filter((t) => t.locked).map((t) => t.id)
  const anyLock = locked.length || p.production?.timeline?.lanes.some((l) => l.locked)
  const editable = (l: NonNullable<Production['timeline']>['lanes'][number]) =>
    !l.locked &&
    !l.mute &&
    !l.frozen &&
    l.source !== 'group' &&
    !locked.some((id) => l.from === id || l.source === id || l.source === 'mix')
  if (!budget) reason = 'analysis only'
  for (let i = 0; i < budget; i++) {
    signal?.throwIfAborted()
    if (performance.now() - start > budgetMs) {
      reason = 'time limit'
      break
    }
    if (best.integratedLufs == null || best.inputPeakDbtp == null) {
      reason = 'silence'
      break
    }
    show?.('A/B ' + (i + 1) + ' / ' + budget)
    const move = clamp(
      Math.min(target - best.integratedLufs, ceiling - 0.22 - best.inputPeakDbtp) - misses * 0.42,
      -14,
      8,
    )
    const ratio = 10 ** (move / 20)
    const project = edits.length ? applyEdits(p, edits) : structuredClone(p)
    const value: Production = project.production ?? { master: [] }
    const candidate: Edit[] = []
    const lanes = value.timeline?.lanes.filter(editable) ?? []
    if (value.timeline && !lanes.length) {
      reason = 'locked'
      break
    }
    if (i === 0 && goal === 'natural') {
      for (const l of lanes) if (flat.includes(l.id)) l.human = Math.max(l.human, 0.21)
      if (!value.timeline)
        for (const t of project.tracks)
          if (!t.locked && flat.includes(t.id)) {
            candidate.push({
              op: 'replace',
              track: t.id,
              from: 0,
              to: 128,
              notes: t.notes.map((n) => ({
                ...n,
                velocity: clamp(n.velocity * (n.step % 4 ? 0.94 : 1.04), 0.01, 1),
              })),
            })
          }
    } else if (edits.length) candidate.push(...edits.filter((e) => e.op === 'replace'))
    const chain =
      lanes.find((l) => l.id === crowded?.b)?.chain ??
      lanes[0]?.chain ??
      (!anyLock ? value.master : undefined)
    if (chain && chain.length < 22 && i === 0) {
      if (goal === 'warm') chain.push({ kind: 'linearEq', amount: 0.65, frequency: 3800, gain: -2 })
      if (goal === 'clear')
        chain.push({
          kind: 'dynamicEq',
          amount: 0.7,
          frequency: clamp(crowded?.hz ?? 330, 40, 15000),
          gain: -3,
          q: 1.6,
          threshold: -30,
        })
      if (goal === 'punch') chain.push({ kind: 'transient', gain: 3, amount: 0.32 })
    }
    if (!anyLock && value.master.length < 24) {
      // A transparent full-band trim follows the musical processing.
      const last = value.master.at(-1)
      if (i && edits.length && last?.kind === 'trim') last.gain = clamp((last.gain ?? 0) + move, -18, 18)
      else value.master.push({ kind: 'trim', amount: 1, gain: move })
    } else if (value.timeline) {
      for (const l of lanes) l.volume = clamp(l.volume * ratio, 0, 2)
    } else
      for (const t of project.tracks)
        if (!t.locked && !t.muted)
          candidate.push({ op: 'track', track: t.id, set: { volume: clamp(t.volume * ratio, 0, 1) } })
    if (value.timeline || value.master.length !== 0) candidate.push({ op: 'production', value })
    if (!candidate.length) {
      reason = 'locked'
      break
    }
    const { metrics: m } = await printMix(applyEdits(p, candidate), master)
    signal?.throwIfAborted()
    const safe =
      m.inputPeakDbtp != null &&
      m.inputPeakDbtp <= ceiling + 0.02 &&
      m.integratedLufs != null &&
      m.limiterReductionDb < 0.01 &&
      !m.overloadFrames &&
      !m.clippedSamples
    const accepted = safe && cost(m) < cost(best) - 0.01
    trials.push({
      round: i + 1,
      accepted,
      cost: cost(m),
      safe,
      lufs: m.integratedLufs,
      peak: m.inputPeakDbtp,
    })
    if (accepted) {
      best = m
      edits = candidate
      misses = 0
    } else if (++misses >= 2) {
      reason = 'no improvement'
      break
    }
    if (accepted && Math.abs(move) < 0.15) {
      reason = 'converged'
      break
    }
  }
  return {
    score,
    audio,
    sources,
    flags,
    roles,
    before,
    best,
    trials,
    edits,
    stop: reason,
    goal,
    elapsedMs: Math.round(performance.now() - start),
  }
}

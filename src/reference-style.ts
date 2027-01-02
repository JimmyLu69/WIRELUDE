import { sectionalVoice, voiceFamily, chooseVoices, ensembleLayers } from './reference-voices.ts'
import { analyzeDetails, resolveIdentity, type Details } from './reference-features.ts'
import { phraseStats } from './reference-phrasing.ts'
import {
  beatMap,
  bandPulse,
  harmonicPulse,
  recoverFeel,
  refinePulse,
  verifyLongPulse,
  type Rhythm,
} from './reference-rhythm.ts'
import { fingerprint } from './mix-analysis.ts'
import { soundProfile } from './hearing.ts'
import { evidence } from './music-critic.ts'
import { defaultProjectBpm } from './demo.ts'
import type { Project } from './types.ts'

export const comparisonBpm = (bpm: number | null, meter: Rhythm['meter']) =>
  bpm && meter === '6/8' ? bpm * 1.5 : bpm
export type Style = {
  bpm: number | null
  confidence: number
  activity: number
  syncopation: number
  bass: number
  bright: number
  width: number
  contrast: number
  minor: number
  energy: number[]
  rhythm?: Rhythm
  detail?: Details
}

export type Reference = {
  id: string
  name: string
  seconds: number
  profile: Style
  levels: number[]
  weight: number
  // Per-role weights are transient controls. The saved profile contains
  // the blended descriptors only, without reference names or ids.
  weights?: Partial<Record<keyof Sources, number>>
}
export type Sources = Record<'groove' | 'tone' | 'mood', string> &
  Partial<Record<'drums' | 'bass' | 'harmony' | 'phrasing' | 'structure' | 'mix', string>>
export const automatic: Sources = { groove: '', tone: '', mood: '' }
export const maxSources = 6
export const fileLimit = 100 * 1024 * 1024
export const bound = (n: number) => Math.min(1, Math.max(0, n))

// Keep only coarse descriptors. Even a long file sends at most 32 seconds
// through the FFT. Meter the whole file so a quiet opening remains visible.
export const regions = ['whole', 'opening', 'middle', 'ending'] as const
export type ReferenceRegion = (typeof regions)[number]

export function regionBounds(duration: number, region: ReferenceRegion) {
  if (!Number.isFinite(duration) || duration < 3) throw Error('short')
  if (duration > 600) throw Error('long')
  if (region === 'whole') return { start: 0, end: duration }
  const i = regions.indexOf(region) - 1
  if (i < 0) throw Error('region')
  const length = Math.max(3, duration / 3)
  const start = ((duration - length) * i) / 2
  return { start, end: Math.min(duration, start + length) }
}
// Downmix center into both sides, alternate the surround pair and retain LFE at reduced gain.
export function stereo(audio: AudioBuffer, start: number, end: number) {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
    audio.getChannelData(i).subarray(start, end),
  )
  if (channels.length <= 2) return [channels[0], channels[1] ?? channels[0]]
  const output = [new Float32Array(end - start), new Float32Array(end - start)]
  channels.forEach((c, i) => {
    const center = i === 2 && channels.length !== 4
    const sub = i === 3 && channels.length >= 6
    const side = channels.length === 5 && i > 2 ? (i - 1) % 2 : i % 2
    for (let ch = 0; ch < 2; ch++) {
      if (!center && !sub && ch !== side) continue
      const gain = (sub ? 0.35 : i < 2 ? 1 : Math.SQRT1_2) / Math.sqrt(channels.length / 2)
      for (let j = 0; j < c.length; j++) output[ch][j] += c[j] * gain
    }
  })
  return output
}

// A worker has typed arrays but no Web Audio globals.
export function planar(channels: Float32Array[], sampleRate: number) {
  const length = channels[0].length
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length,
    duration: length / sampleRate,
    getChannelData: (n: number) => channels[n],
  } as AudioBuffer
}
function allocate(sampleRate: number, length: number, numberOfChannels: number) {
  return typeof AudioBuffer === 'undefined'
    ? planar(
        Array.from({ length: numberOfChannels }, () => new Float32Array(length)),
        sampleRate,
      )
    : new AudioBuffer({ sampleRate, length, numberOfChannels })
}
export function describeReference(
  audio: AudioBuffer,
  region: ReferenceRegion = 'whole',
  whole?: Style,
): {
  guard: NonNullable<ReturnType<typeof phraseStats>>['guard'] | undefined
  seconds: number
  profile: Style
  levels: number[]
  region: ReferenceRegion
  range: { start: number; end: number }
  cue: number
} {
  const { sampleRate } = audio
  const range = regionBounds(audio.duration, region)
  const a = Math.round(range.start * sampleRate),
    b = Math.round(range.end * sampleRate)
  const [left, right] = stereo(audio, a, b)
  const total = left.length
  let first = total,
    last = 0
  // Preserve sample positions of the strongest attack for windows that
  // would otherwise contain only silence (e.g. a long fade or ambience).
  const peaks: number[] = []
  const levels = Array.from({ length: 64 }, (_, bin) => {
    const a = Math.floor((bin * total) / 64),
      end = Math.floor(((bin + 1) * total) / 64)
    let sum = 0
    let peak = 0,
      pos = a
    for (let j = a; j < end; j++) {
      const square = left[j] * left[j] + right[j] * right[j]
      if (square > 1e-16) {
        if (first === total) first = j
        last = j + 1
      }
      sum += square
      if (square > peak) {
        peak = square
        pos = j
      }
    }
    peaks.push(pos)
    return Math.sqrt(sum / (2 * (end - a)))
  })
  const max = Math.max(...levels)
  if (!Number.isFinite(max) || max < 1e-5) throw Error('quiet')
  // A padded export must not turn a continuous performance into eight
  // disjoint excerpts. Ignore only digital silence outside the performance.
  // Keep the complete level envelope and cue in the original timebase.
  // Even a few residual milliseconds can move the beat detector across a
  // frame boundary. Trim in samples, retaining normal sub-frame attack gaps.
  const padding = (n: number) => (last - first >= 8 * sampleRate && n >= sampleRate / 50 ? n : 0)
  const head = padding(first),
    tail = padding(total - last)
  const x = left.subarray(head, total - tail),
    y = right.subarray(head, total - tail)
  const length = x.length,
    duration = length / sampleRate
  const layout = head || tail ? { start: head / total, span: length / total } : undefined
  const binAt = (i: number) =>
    Math.min(7, Math.max(0, Math.floor(((((i + 0.5) * total) / 8 - head) * 8) / length)))
  const slice = Math.min(Math.floor(length / 8), 4 * sampleRate)
  const view = allocate(sampleRate, slice * 8, 2)
  const strength = Math.min(100, 0.13 / max)
  for (let i = 0; i < 8; i++) {
    let start = Math.round(((i + 0.5) * length) / 8 - slice / 2)
    if (duration > 32) {
      const lo = Math.floor(((head + (i * length) / 8) * 64) / total)
      const hi = Math.ceil(((head + ((i + 1) * length) / 8) * 64) / total)
      const bins = levels.slice(lo, hi)
      const loudest = Math.max(...bins)
      if (loudest > 0) {
        let power = 0
        for (let j = start; j < start + slice; j++) power += x[j] * x[j] + y[j] * y[j]
        if (Math.sqrt(power / (2 * slice)) < loudest * 0.15) {
          const attack = peaks[lo + bins.indexOf(loudest)] - head
          start = Math.max(
            Math.floor((i * length) / 8),
            Math.min(Math.floor(((i + 1) * length) / 8) - slice, attack - Math.floor(slice / 2)),
          )
        }
      }
    }
    for (const ch of [0, 1]) {
      const src = ch ? y : x
      const buf = view.getChannelData(ch)
      for (let j = 0; j < slice; j++) buf[i * slice + j] = src[start + j] * strength
    }
  }
  // Short transients can fall entirely between the selected windows.
  // Report insufficient evidence rather than attaching a made-up genre.
  const data = evidence(view, 8)
  if (!data.activity.some(Boolean)) throw Error('quiet')
  const fp = fingerprint(view)
  const bands = fp.bands
  const spectrum = soundProfile(view, bands)
  const key = data.audioKey
  const color =
    key && key.coverage >= 0.66
      ? (key.name.endsWith('minor') ? 1 : -1) * Math.min(0.5, 0.18 + 3 * key.margin)
      : 0
  const time = beatMap(
    view,
    data.onsets,
    duration > 32,
    duration > 32 ? planar([x, y], sampleRate) : undefined,
  )
  const habits = phraseStats(view, duration > 32, time.bpm)
  const fallback =
    time.bpm === null ||
    (time.rhythm.division === 1 && time.rhythm.certainty < 0.24 && time.rhythm.speed.every((v) => v === 1))
      ? habits?.steady
      : undefined
  let { bpm } = fallback ?? time
  let { confidence } = fallback ?? time
  const { sync } = fallback ?? time
  const rhythm = fallback
    ? {
        ...time.rhythm,
        division: 2,
        swing: fallback.swing,
        alternative: fallback.bpm >= 120 ? Math.round(fallback.bpm / 2) : fallback.bpm * 2,
      }
    : time.rhythm
  const fixed = duration <= 32 && rhythm.speed.every((v) => v === 1)
  if (fixed && bpm && duration >= 5 && confidence < 0.92) bpm = refinePulse(view, bpm)
  let disputed = false
  const subdivision = { mixed: false }
  let feel = bpm && fixed ? recoverFeel(view, bpm, rhythm, subdivision) : rhythm
  if (duration > 32 && bpm && (feel.division === 1 || feel.certainty < 0.3)) {
    const verified = verifyLongPulse(
      x,
      y,
      sampleRate,
      bpm,
      feel.speed.some((s) => s !== 1),
    )
    if (verified !== bpm) {
      disputed = Math.abs(verified - bpm) > 2
      feel = {
        ...feel,
        speed: Array(8).fill(1),
        alternative: bpm,
        accents: [0, 0, 0, 0],
        certainty: 0,
        feel: undefined,
      }
      bpm = verified
    }
  }
  if (bpm && fixed && feel.division !== 3 && duration >= 4 && confidence < 0.92) {
    const cross = recoverFeel(view, bpm, { ...rhythm, accents: [0, 0, 0, 0], certainty: 0 })
    if (
      cross.division === 3 &&
      cross.certainty > Math.max(0.14, feel.certainty) &&
      cross.feel &&
      Math.min(cross.feel.weights[1], cross.feel.weights[2]) > 0.18
    )
      feel = cross
  }
  // A loud downbeat can hide every other compound pulse. Require two stable
  // intermediate attacks per faster beat before accepting the doubled rate.
  if (bpm && bpm <= 80 && fixed && feel.certainty <= 0.31) {
    const fast = recoverFeel(view, bpm * 2, { ...rhythm, accents: [0, 0, 0, 0], certainty: 0 }, subdivision)
    if (
      fast.feel &&
      fast.accents.some(Boolean) &&
      ((fast.division === 3 &&
        fast.certainty > 0.24 &&
        Math.min(fast.feel.weights[1], fast.feel.weights[2]) > 0.18) ||
        (fast.division === 2 && fast.feel.weights[1] > 0.14 && fast.certainty > feel.certainty + 0.06) ||
        (bpm <= 65 &&
          (fast.division ?? 1) > 1 &&
          fast.feel.weights[1] > 0.11 &&
          fast.certainty >= feel.certainty - 0.05))
    ) {
      feel = { ...fast, alternative: bpm }
      bpm *= 2
    }
  }
  // Four disjoint bass-onset windows can also resolve short performances.
  // Require at least four bars of support, and never erase a tempo map.
  const uncertainTriple =
    fixed &&
    region === 'whole' &&
    !feel.manualMeter &&
    ((feel.meter === '6/8' && subdivision.mixed && feel.certainty < 0.46) ||
      (feel.meter === '3/4' && feel.certainty < 0.32 && feel.division !== 3))
  let bassGrid =
    (region === 'whole' || duration > 32) &&
    !feel.manualMeter &&
    feel.speed.every((k) => k === 1) &&
    (!bpm || (duration <= 32 && duration * bpm >= 16 * 60 && (feel.certainty < 0.24 || uncertainTriple)))
      ? harmonicPulse(x, y, sampleRate)
      : undefined
  // For a weak three-beat accent, require the full-band grid as well
  // as bass attacks before overriding the meter. A short trim can leave
  // fewer than three full-length windows for the offset test below.
  let confirmation =
    uncertainTriple && bpm && bassGrid?.meter === '4/4' && bassGrid.confidence > 0.46
      ? bandPulse(x, y, sampleRate)
      : undefined
  const straightGrid =
    confirmation &&
    bpm &&
    Math.abs(confirmation.bpm - bpm) <= 2 &&
    !confirmation.ternary &&
    confirmation.support.every((s) => s > 0.4)
  if (uncertainTriple && !straightGrid && feel.certainty >= 0.24) bassGrid = undefined
  // A bass ostinato can mark every other beat. Check several phase
  // offsets before borrowing its meter, keeping the full-band pulse.
  if (
    bassGrid &&
    bpm &&
    duration >= 15 &&
    bassGrid.meter === '4/4' &&
    Math.abs(bpm - 2 * bassGrid.bpm) <= 2 &&
    bassGrid.confidence > 0.35
  ) {
    const pulse = bpm
    const same = [0.25, 0.5, 0.75]
      .map((t) => {
        const offset = Math.round(sampleRate * t)
        return harmonicPulse(x.subarray(offset), y.subarray(offset), sampleRate)
      })
      .filter((g) => g && g.meter === '4/4' && Math.abs(2 * g.bpm - pulse) <= 2 && g.confidence > 0.35)
    if ((same.length >= 2 || straightGrid) && (feel.division !== 3 || feel.certainty < 0.24)) {
      // A dotted pulse can be misread as a half-speed bass. Preserve the
      // lower candidate for arbitration when both thirds are audible.
      if (fixed && bassGrid.bpm <= 82 && feel.certainty <= 0.24) confirmation ??= bandPulse(x, y, sampleRate)
      if (
        !confirmation?.ternary ||
        !confirmation.alternate ||
        Math.abs(confirmation.alternate - bassGrid.bpm) > 2
      )
        bassGrid = {
          ...bassGrid,
          bpm,
          confidence: Math.max(bassGrid.confidence, ...same.map((g) => g!.confidence)),
        }
    }
  }
  // Short clips can start between beats. Recheck the low-band grid at
  // independent offsets before accepting a competing 4:3 pulse.
  if (
    region === 'whole' &&
    fixed &&
    duration >= 15 &&
    !feel.manualMeter &&
    feel.certainty < 0.16 &&
    (!bpm || (bassGrid && Math.abs(Math.abs(Math.log2(bpm / bassGrid.bpm)) - Math.log2(4 / 3)) < 0.05))
  ) {
    const votes = [
      bassGrid,
      ...[0.25, 0.5, 0.75].map((seconds) => {
        const offset = Math.round(sampleRate * seconds)
        return harmonicPulse(x.subarray(offset), y.subarray(offset), sampleRate)
      }),
    ].filter((v) => v != null)
    const winner = votes
      .sort((a, b) => b.confidence - a.confidence)
      .find(
        (v) =>
          v.confidence >= 0.32 &&
          duration * v.bpm >= 960 &&
          votes.filter((w) => w.meter === v.meter && Math.abs(w.bpm - v.bpm) <= 2).length >= (bpm ? 3 : 2),
      )
    if (winner && (!bpm || (feel.division !== 3 && confidence < 0.8))) {
      const old = bpm
      bpm = winner.bpm
      bassGrid = winner
      feel = recoverFeel(view, bpm, { ...feel, accents: [0, 0, 0, 0], certainty: 0 })
      feel = {
        ...feel,
        meter: winner.meter,
        certainty: winner.confidence,
        alternative: old && Math.abs(old - bpm) > 2 ? old : null,
      }
      confidence = winner.confidence
    } else if (!bpm && !bassGrid && votes.length === 1 && votes[0].confidence >= 0.33) {
      const estimate = refinePulse(view, votes[0].bpm)
      if (Math.abs(estimate - votes[0].bpm) <= 1) bassGrid = votes[0]
    }
  }
  const recovered =
    bassGrid &&
    (duration > 32 ||
      (duration * bassGrid.bpm >= 16 * 60 &&
        (!bpm || (Math.abs(bpm - bassGrid.bpm) <= 2 && bassGrid.confidence > 0.46))))
      ? bassGrid
      : undefined
  if (recovered) {
    if (!bpm && duration <= 32) {
      // An independent offset reduces the influence of the first transient.
      const skip = Math.round(sampleRate * 0.5)
      const shifted = harmonicPulse(x.subarray(skip), y.subarray(skip), sampleRate)
      const stable =
        shifted &&
        shifted.meter === recovered.meter &&
        Math.abs(shifted.bpm - recovered.bpm) <= 2 &&
        shifted.confidence > recovered.confidence
          ? shifted
          : recovered
      bpm = refinePulse(view, stable.bpm)
    }
    bpm ??= recovered.bpm
    feel = {
      ...feel,
      meter: recovered.meter,
      certainty: recovered.confidence,
      division: (feel.division ?? 1) > 1 ? feel.division : 2,
      alternative: null,
    }
  }
  // A corrected pulse invalidates accents found at the old tempo. Measure
  // independent continuous windows again before declaring the meter unknown.
  if (bpm && duration > 32 && feel.certainty <= 0.24 && feel.speed.every((v) => v === 1)) {
    const width = Math.min(Math.floor(x.length / 4), Math.round(sampleRate * 16))
    const votes = [0, 1, 2, 3]
      .map((i) => {
        const start = Math.round(((x.length - width) * i) / 3)
        const part = planar([x.subarray(start, start + width), y.subarray(start, start + width)], sampleRate)
        return recoverFeel(part, bpm!, { ...feel, accents: [0, 0, 0, 0], certainty: 0 })
      })
      .filter((v) => v.certainty > 0.24)
    if (votes.length >= 3 && votes.every((v) => v.meter === votes[0].meter)) {
      feel = {
        ...feel,
        meter: votes[0].meter,
        division: votes[0].division,
        triplet: votes[0].triplet,
        feel: votes[0].feel,
        certainty: votes.reduce((a, v) => a + v.certainty, 0) / 4,
        accents: votes[0].accents,
      }
    } else if (!feel.manualMeter) {
      // A trim can weaken the window votes even at a stable tempo.
      // Only supply a missing meter when the bass agrees on that tempo.
      const grid = harmonicPulse(x, y, sampleRate)
      if (grid && grid.confidence > 0.46 && Math.abs(grid.bpm - bpm) <= 2)
        feel = { ...feel, meter: grid.meter, certainty: grid.confidence }
    }
  }
  let reliability = recovered?.confidence ?? bound(disputed ? Math.min(0.6, confidence) : confidence)
  // A coherent meter alone is not evidence for the correct counting
  // speed. Arbitrate only on continuous, fixed-tempo passages.
  if (
    fixed &&
    region === 'whole' &&
    !feel.manualMeter &&
    (!time.bpm || feel.certainty <= 0.24 || (bpm != null && bpm <= 82 && confidence < 0.92))
  ) {
    const vote = confirmation ?? bandPulse(x, y, sampleRate)
    if (vote && vote.score > 0.26 && vote.support.filter((x) => x > 0.25).length >= 2) {
      const prior = bpm
      const low = bassGrid ?? (prior && prior <= 82 ? harmonicPulse(x, y, sampleRate) : undefined)
      const compound = !!(
        low &&
        prior &&
        low.confidence > 0.4 &&
        [vote.bpm, vote.alternate].some((v) => v != null && Math.abs(v - low.bpm) <= 2) &&
        ((Math.abs(low.bpm * 1.5 - prior) <= 2 && feel.certainty <= 0.24) ||
          (vote.ternary &&
            vote.alternate &&
            Math.abs(vote.alternate - low.bpm) <= 2 &&
            ((Math.abs(low.bpm - prior) <= 2 && rhythm.certainty <= 0.24) ||
              (Math.abs(2 * low.bpm - prior) <= 2 && feel.certainty <= 0.24))))
      )
      const candidate = compound ? low!.bpm : vote.bpm
      const corroborated = low && Math.abs(low.bpm - candidate) <= 2
      const changed = !prior || Math.abs(candidate - prior) > 2
      const half = prior && Math.abs(prior - candidate * 2) <= 2
      // Mixed subdivisions can give the slow alias a confident accent.
      // Require a corroborating faster beat across all three bands.
      const doubleTime =
        prior &&
        Math.abs(candidate - 2 * prior) <= 2 &&
        subdivision.mixed &&
        !vote.ternary &&
        vote.support.every((s) => s > 0.35) &&
        vote.score > Math.max(0.46, 0.75 * vote.peak) &&
        (!low || Math.abs(low.bpm - prior) <= 2)
      if (
        compound ||
        (changed && !half && (corroborated || doubleTime || (!time.bpm && vote.peak > 0.42))) ||
        (!changed && feel.certainty <= 0.24 && vote.score > 0.38)
      ) {
        const fresh = recoverFeel(view, candidate, { ...feel, certainty: 0, accents: [0, 0, 0, 0] })
        const triple = fresh.division === 3 && fresh.meter === '6/8' && fresh.certainty > 0.28
        const meter = compound || triple ? '6/8' : fresh.certainty > 0.32 ? fresh.meter : '4/4'
        bpm = candidate
        reliability = Math.min(0.89, vote.score + 0.17)
        feel = {
          ...fresh,
          meter,
          certainty: Math.max(fresh.certainty, Math.min(0.66, vote.score)),
          ...(compound ? { division: 3, triplet: 1 } : {}),
          alternative:
            changed && prior ? prior : vote.alternate === candidate ? vote.bpm : (vote.alternate ?? null),
        }
      }
    }
  }
  // Where a triplet overlay competes with straight sixteenths, a short
  // excerpt alone cannot distinguish alternating accents from compound time.
  const contested = feel.meter === '6/8' && subdivision.mixed
  // A selection can be too short to distinguish a bar from a beat.
  // Borrow only the pulse and meter, never notes or the full-track guard.
  if (
    region !== 'whole' &&
    audio.duration >= 8 &&
    (contested || feel.certainty < (audio.duration > 32 ? 0.24 : 0.28)) &&
    !feel.manualMeter
  ) {
    const prior = whole ?? describeReference(audio).profile
    if (prior.bpm && prior.confidence >= 0.3 && prior.rhythm?.speed.every((v) => v === 1)) {
      const shift = bpm ? Math.abs(Math.log2(bpm / prior.bpm)) : 0
      const alias = Math.abs(shift - 1) < 0.065
      const corroborated =
        bpm &&
        feel.division === 1 &&
        feel.speed.filter((k) => Math.abs(k * bpm! - prior.bpm!) <= 2).length >= 3
      const short = audio.duration <= 32
      const weakSubdivision =
        short &&
        feel.certainty < 0.1 &&
        feel.division === 1 &&
        prior.rhythm.certainty > 0.3 &&
        Math.abs(shift - Math.log2(4 / 3)) < 0.065
      const sharedGrid =
        contested && prior.rhythm.meter === '4/4' && prior.rhythm.certainty > 0.24 && shift < 0.03
      if (
        (sharedGrid ||
          (!contested &&
            (!short ||
              (prior.bpm * audio.duration >= 16 * 60 &&
                prior.rhythm.certainty > 0.27 &&
                prior.rhythm.certainty > feel.certainty + 0.05)))) &&
        (!bpm || alias || weakSubdivision || shift < 0.14) &&
        (feel.speed.every((v) => v === 1) || corroborated)
      ) {
        const old = bpm
        bpm = prior.bpm
        reliability = old === bpm ? reliability : prior.confidence * 0.9
        feel = {
          ...feel,
          speed: prior.rhythm.speed,
          ...(sharedGrid ? { division: 4, triplet: 0, feel: prior.rhythm.feel } : {}),
          alternative: old && old !== bpm ? old : feel.alternative,
          ...(prior.rhythm.certainty > 0.24
            ? { meter: prior.rhythm.meter, certainty: prior.rhythm.certainty * 0.9 }
            : {}),
          ...(!old || alias || weakSubdivision
            ? {
                division: prior.rhythm.division,
                accents: prior.rhythm.accents,
                feel: prior.rhythm.feel,
                swing: prior.rhythm.swing,
                triplet: prior.rhythm.triplet,
              }
            : {}),
        }
      }
    }
  }
  // Match the conductor's quarter-note clock. The displayed pulse in 6/8
  // is a dotted quarter, and the spectral index stores seconds.
  if (habits?.guard.grid) habits.guard.grid.bpm = comparisonBpm(bpm, feel.meter)
  const profile: Style = {
    bpm,
    confidence: reliability,
    rhythm: feel,
    activity: bound(data.attacksPerSecond / 5.5),
    syncopation: bound(sync),
    bass: bound((bands[0].percent + bands[1].percent) / 100),
    bright: bound(spectrum.air / 25),
    width: bound(spectrum.width * 2),
    contrast: bound(spectrum.motion / 16),
    minor: 0.5 + color,
    energy: Array.from({ length: 8 }, (_, i) =>
      bound(Math.sqrt(levels.slice(i * 8, i * 8 + 8).reduce((a, v) => a + v * v, 0) / 8) / max),
    ),
  }
  profile.detail = analyzeDetails(
    view,
    duration,
    profile.energy,
    data,
    fp,
    spectrum,
    bpm,
    levels.map((v) => v / max),
    layout,
  )
  const align = <T>(values: T[]) => (layout ? values.map((_, i) => values[binAt(i)]) : values)
  if (layout) feel.speed = align(feel.speed)
  if (habits) profile.detail.backing = align(habits.backing)
  if (habits && habits.phrasing.clarity > 0.21) {
    profile.detail.lines = align(habits.lines)
    profile.detail.expression = habits.expression
    profile.detail.phrasing = habits.phrasing
    profile.detail.color = habits.color
  }
  if (profile.detail.sections && habits) {
    const d = profile.detail
    const family = voiceFamily(d)
    for (const section of profile.detail.sections) {
      const bin = Math.min(7, Math.floor(section.start * 8))
      const part = d.backing?.[bin]
      if (family === 'keys' && (part?.hammer ?? 0) > 0.46) section.color = 'keys'
      if (family === 'bowed') section.color = sectionalVoice(d, bin) ?? section.color
    }
  }
  const previewLength = Math.min(total, 12 * sampleRate)
  const cue = Math.max(
    0,
    Math.min(total - previewLength, peaks[levels.indexOf(max)] - Math.floor(previewLength / 3)),
  )
  return {
    guard: habits?.guard,
    seconds: audio.duration,
    profile,
    levels: levels.map((t) => Math.sqrt(t / max)),
    region,
    range,
    cue: (a + cue) / sampleRate,
  }
}

// The excerpt is used only for a local audition. It never enters Style,
// project edits, exported files or the metadata passed to the generator.
export function referenceExcerpt(audio: AudioBuffer, measurement: ReturnType<typeof describeReference>) {
  const start = Math.round(measurement.cue * audio.sampleRate)
  const length = Math.min(12 * audio.sampleRate, Math.round(measurement.range.end * audio.sampleRate) - start)
  const preview = allocate(audio.sampleRate, length, Math.min(2, audio.numberOfChannels))
  const channels = stereo(audio, start, start + length)
  let peak = 0
  for (let c = 0; c < preview.numberOfChannels; c++) {
    const out = preview.getChannelData(c)
    out.set(channels[c])
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]))
  }
  if (peak > 0.55)
    for (let c = 0; c < preview.numberOfChannels; c++) {
      const out = preview.getChannelData(c)
      for (let i = 0; i < out.length; i++) out[i] *= 0.55 / peak
    }
  return preview
}

export function blendReferences(refs: Reference[], sources: Sources = automatic, align = true): Style {
  return referenceBlend(refs, sources, align).profile
}
const follows = {
  drums: 'groove',
  bass: 'tone',
  harmony: 'mood',
  phrasing: 'mood',
  structure: 'mood',
  mix: 'tone',
} as const
type Role = keyof Sources
// Editing a silent, nonparticipating row must not detach every other row
// from its parent. A zero on an inherited or pinned contributor still counts.
export function hasRoleWeights(refs: Reference[], sources: Sources, role: Role) {
  const parent = role in follows ? follows[role as keyof typeof follows] : role
  return refs.some((r) => {
    const explicit = r.weights?.[role]
    return (
      explicit != null &&
      (explicit > 0 ||
        r.weight > 0 ||
        (parent !== role && (r.id === sources[parent] || (r.weights?.[parent] ?? 0) > 0)))
    )
  })
}
// An explicit role is independent of its parent. A zero is a veto, never a missing value.
function inputs(refs: Reference[], sources: Sources, role: Role) {
  const inherited = role in follows ? follows[role as keyof typeof follows] : role
  const which = hasRoleWeights(refs, sources, role) || sources[role] ? role : inherited
  const pin = refs.find((r) => r.id === sources[which])
  const weight = (r: Reference) => r.weights?.[which] ?? r.weight
  return { pin, weight, which }
}
export function roleShares(refs: Reference[], sources: Sources, role: Role) {
  const { pin, weight } = inputs(refs, sources, role)
  const raw = refs.map((r) => (pin ? Number(r === pin) : weight(r)))
  const sum = raw.reduce((a, b) => a + b, 0)
  return raw.map((x) => (sum ? x / sum : 0))
}
export function unassigned(refs: Reference[], sources: Sources = automatic) {
  return (['groove', 'tone', 'mood', ...Object.keys(follows)] as Role[]).find((k) => {
    const { pin, weight } = inputs(refs, sources, k)
    return !pin && !refs.some((r) => weight(r) > 0)
  })
}
export function referenceBlend(refs: Reference[], sources: Sources = automatic, align = true) {
  const leads = {} as Record<keyof Sources, string>
  const used = new Set<string>()
  if (!refs.length) throw Error('empty')
  // Establish one canonical summation and tie order independent of file
  // name, random UUID, or drag order. Explicit source choices still win.
  // A saved profile can have the same measurements in a different field
  // order. Sort object keys recursively, preserving musical array order.
  const keyOf = (p: Style) =>
    JSON.stringify(p, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    )
  const keys = new Map(refs.map((r) => [r, keyOf(r.profile)]))
  const compare = (a: Reference, b: Reference) => {
    const evidence = (r: Reference) =>
      r.profile.confidence + (r.profile.rhythm?.certainty ?? 0) + (r.profile.rhythm?.manualMeter ? 2 : 0)
    return (
      b.weight - a.weight ||
      evidence(b) - evidence(a) ||
      (a.profile.bpm ?? Infinity) - (b.profile.bpm ?? Infinity) ||
      (keys.get(a)! < keys.get(b)! ? -1 : keys.get(a)! > keys.get(b)! ? 1 : 0)
    )
  }
  function channel(which: keyof Sources) {
    const { pin, weight } = inputs(refs, sources, which)
    const weighted = refs.map((r) => ({ ...r, weight: weight(r) }))
    for (const [i, r] of weighted.entries()) keys.set(r, keys.get(refs[i])!)
    // Equivalent inputs must cast the same vote as a single source with
    // their combined role weight. Keep every guard, even for identical profiles.
    const buckets = new Map<string, Reference>()
    for (const r of pin ? [pin] : weighted.filter((r) => r.weight > 0).sort(compare)) {
      used.add(r.id)
      const key = keys.get(r)!
      const prior = buckets.get(key)
      if (prior) prior.weight += r.weight
      else buckets.set(key, r)
    }
    const list = [...buckets.values()].sort(compare)
    if (!list.length) throw Error('weights: ' + which)
    const mean = (f: (p: Style) => number, subset = list) => {
      const weight = (r: Reference) => (pin || list.length === 1 ? 1 : r.weight)
      return (
        subset.reduce((v, r) => v + weight(r) * f(r.profile), 0) / subset.reduce((v, r) => v + weight(r), 0)
      )
    }
    leads[which] = list[0].id
    for (const r of list) used.add(r.id)
    return { mean, list, leader: list[0].profile, pinned: !!pin }
  }
  const groove = channel('groove'),
    tone = channel('tone'),
    mood = channel('mood'),
    drums = channel('drums'),
    bass = channel('bass'),
    harmonic = channel('harmony'),
    phrasing = channel('phrasing'),
    structure = channel('structure'),
    mix = channel('mix')
  type Group = ReturnType<typeof channel>
  function blendBlock<T extends Record<string, number | undefined>>(
    group: Group,
    select: (d: Details) => T | undefined,
  ): T | undefined {
    const subset = group.list.filter((r) => r.profile.detail && select(r.profile.detail))
    if (!subset.length) return
    const keys = new Set(subset.flatMap((r) => Object.keys(select(r.profile.detail!)!)))
    return Object.fromEntries(
      [...keys].flatMap((k) => {
        const available = subset.filter((r) => select(r.profile.detail!)![k] != null)
        return available.length ? [[k, bound(group.mean((p) => select(p.detail!)![k]!, available))]] : []
      }),
    ) as T
  }
  // Only selected groups participate. Unused files must not silently upgrade v1 recipes.
  const participants = [groove, tone, mood, drums, bass, harmonic, phrasing, structure, mix].flatMap(
    (g) => g.list,
  )
  const defaults = participants.find((r) => r.profile.detail)?.profile.detail
  let detail: Details | undefined
  if (defaults) {
    const palette = blendBlock(tone, (d) => d.palette) ?? { ...defaults.palette }
    palette.bass = blendBlock(bass, (d) => d.palette)?.bass ?? palette.bass
    palette.drums = blendBlock(drums, (d) => d.palette)?.drums ?? palette.drums
    const form = defaults.form.map((_, i) => {
      const { role, repeat, ...features } = (structure.leader.detail ?? defaults).form[i]
      const section =
        blendBlock(structure, (d) => {
          const { role, repeat, ...f } = d.form[i]
          return f
        }) ?? features
      const energy = structure.mean((p) => p.energy[i])
      return {
        ...section,
        drums: blendBlock(drums, (d) => ({ x: d.form[i].drums }))?.x ?? section.drums,
        bass: blendBlock(bass, (d) => ({ x: d.form[i].bass }))?.x ?? section.bass,
        chords: blendBlock(harmonic, (d) => ({ x: d.form[i].chords }))?.x ?? section.chords,
        role: energy < 0.023 ? ('rest' as const) : role === 'rest' ? ('flow' as const) : role,
        repeat,
      }
    })
    // Use the structure leader's boundaries and map each other source by
    // normalized position, so unequal section counts remain interoperable.
    const sections = structure.leader.detail?.sections?.map((span, j, all) => {
      const t = (span.start + (all[j + 1]?.start ?? 1)) / 2
      const offset = Math.min(7, Math.floor(t * 8))
      const here = (p: Style) => p.detail?.sections?.findLast((s) => s.start <= t)
      const avg = (
        g: Group,
        key: 'drums' | 'bass' | 'chords' | 'density' | 'space' | 'register' | 'melody' | 'bright',
      ) => bound(g.mean((p) => here(p)?.[key] ?? p.detail?.form[offset][key] ?? 0.25))
      const energy = bound(structure.mean((p) => here(p)?.energy ?? p.energy[offset]))
      return {
        ...span,
        energy,
        color: here(tone.leader)?.color ?? ('keys' as const),
        role: energy < 0.023 ? ('rest' as const) : span.role === 'rest' ? ('flow' as const) : span.role,
        drums: avg(drums, 'drums'),
        density: avg(drums, 'density'),
        bass: avg(bass, 'bass'),
        chords: avg(harmonic, 'chords'),
        register: avg(tone, 'register'),
        space: avg(tone, 'space'),
        melody: avg(tone, 'melody'),
        bright: avg(tone, 'bright'),
      }
    })
    const lines = form.map((_, i) => blendBlock(phrasing, (d) => d.lines?.[i]))
    const backing = form.map((_, i) => {
      const band = blendBlock(tone, (d) => d.backing?.[i])
      const low = blendBlock(bass, (d) => d.backing?.[i])
      const kit = blendBlock(drums, (d) => d.backing?.[i])
      const shape = blendBlock(structure, (d) => d.backing?.[i])
      const performance = blendBlock(phrasing, (d) => d.backing?.[i])
      const chord = blendBlock(harmonic, (d) => d.backing?.[i])
      if (!band && !low && !kit) return undefined
      return {
        contrary: performance?.contrary,
        turnover: chord?.turnover,
        hammer: band?.hammer,
        reed: band?.reed,
        bow: band?.bow,
        bassLag: low?.bassLag,
        lowGate: low?.lowGate,
        kitAccent: kit?.kitAccent,
        airGate: kit?.airGate,
        spread: chord?.spread,
        swell: shape?.swell,
        breath: performance?.breath,
        layers: band?.layers,
        sustain: band?.sustain,
        offbeat: low?.offbeat,
        bassMotion: low?.bassMotion,
        pulse: low?.pulse,
        kit: kit?.kit,
        shuffle: kit?.shuffle,
        lock: low?.lock,
        texture: band?.texture,
        reply: band?.reply,
      }
    })
    detail = {
      lines: lines.every((x) => x !== undefined) ? lines : undefined,
      backing: backing.every((x) => x !== undefined) ? backing : undefined,
      sections,
      palette,
      phrasing: blendBlock(phrasing, (d) => d.phrasing),
      expression: blendBlock(phrasing, (d) => d.expression),
      color: blendBlock(tone, (d) => d.color),
      tone: {
        width: bound(tone.mean((p) => p.detail?.tone?.width ?? p.width)),
        body: bound(tone.mean((p) => p.detail?.tone?.body ?? p.detail?.mix.body ?? 0.25)),
        sub: bound(tone.mean((p) => p.detail?.tone?.sub ?? p.detail?.mix.sub ?? 0)),
      },
      harmony: blendBlock(harmonic, (d) => d.harmony) ?? defaults.harmony,
      mix: blendBlock(mix, (d) => d.mix) ?? defaults.mix,
      form,
    }
  }
  // Old files contain no meter or swing. An explicitly pinned v1 groove
  // should retain its straight grid even when another source adds v2 timbre.
  const timed = groove.list.filter((r) => r.profile.bpm != null)
  // Resolve each double-time family before weighting it against unrelated
  // pulses. Moving an unrelated fader must not re-interpret the family.
  const clocks = new Map<Style, number>()
  if (align && !groove.pinned && timed.length > 1) {
    const evidence = (p: Style) =>
      p.confidence * 0.3 + (p.rhythm?.certainty ?? 0) * 0.25 - Math.abs(Math.log2(p.bpm! / 110))
    const remaining = new Set(
      [...timed].sort(
        (a, b) =>
          evidence(b.profile) - evidence(a.profile) || a.profile.bpm! - b.profile.bpm! || compare(a, b),
      ),
    )
    const groups = []
    for (const seed of remaining) {
      const pulse = seed.profile.bpm!
      const members = [...remaining].filter((r) => {
        const distance = Math.abs(Math.log2(r.profile.bpm! / pulse))
        return distance < 0.025 || Math.abs(distance - 1) < 0.06
      })
      for (const r of members) remaining.delete(r)
      const byStrength = (a: Reference, b: Reference) =>
        b.weight * (1 + evidence(b.profile) * 0.2) - a.weight * (1 + evidence(a.profile) * 0.2) ||
        compare(a, b)
      const near = members.filter((r) => Math.abs(Math.log2(r.profile.bpm! / pulse)) < 0.5).sort(byStrength)
      const far = members.filter((r) => !near.includes(r)).sort(byStrength)
      const sum = (items: Reference[]) => items.reduce((s, r) => s + r.weight, 0)
      // Moving off zero must not flip a dominant pulse. Crossfade the
      // octave interpretation only as the competing vote becomes material.
      const ratio = far.length ? sum(near) / sum(far) : 1
      const amount = bound((ratio - 0.1) / 0.7)
      const anchor = far.length && amount < 0.5 ? far[0] : near[0]
      if (far.length) {
        const factor = far[0].profile.bpm! > pulse ? 2 : 0.5
        for (const r of near)
          if (amount < 1) clocks.set(r.profile, r.profile.bpm! * (amount + (1 - amount) * factor))
        for (const r of far)
          if (amount > 0) clocks.set(r.profile, r.profile.bpm! * (1 - amount + amount / factor))
      }
      groups.push({
        anchor,
        members: [anchor, ...members.filter((r) => r !== anchor).sort(byStrength)],
        weight: sum(members),
      })
    }
    groups.sort(
      (a, b) => b.weight - a.weight || b.members.length - a.members.length || compare(a.anchor, b.anchor),
    )
    timed.splice(0, timed.length, ...groups.flatMap((x) => x.members))
  }
  const clock =
    !groove.leader.bpm && groove.leader.rhythm?.manualMeter
      ? groove.leader
      : (timed[0]?.profile ?? groove.leader)
  const pulse: Rhythm | undefined =
    (clock.rhythm?.manualMeter ? clock.rhythm : undefined) ??
    timed.find((r) => (r.profile.rhythm?.certainty ?? 0) > 0.24)?.profile.rhythm ??
    timed.find((r) => r.profile.rhythm)?.profile.rhythm ??
    groove.leader.rhythm ??
    groove.list.find((r) => r.profile.rhythm)?.profile.rhythm ??
    (detail
      ? {
          meter: '4/4',
          certainty: 0,
          swing: 0.5,
          triplet: 0,
          accents: [1, 0.6, 0.8, 0.6],
          speed: Array(8).fill(1),
          alternative: null,
        }
      : undefined)
  // Default values from an unmeasured hit are not a straight groove.
  // Keep its instrument weight, but don't dilute real subdivisions, swing,
  // accents or bass offsets. A source pinned alone still owns its role.
  const withPulse = (r: Reference) => {
    const { bpm, rhythm } = r.profile
    return (
      rhythm &&
      (bpm != null ||
        rhythm.accents.some(Boolean) ||
        rhythm.feel?.weights.some(Boolean) ||
        rhythm.triplet > 0 ||
        rhythm.swing > 0.5)
    )
  }
  const beats = drums.list.filter(withPulse)
  const grid = beats.length ? beats : drums.list
  const timing = grid.filter((r) => r.profile.rhythm?.feel?.weights.some(Boolean))
  // A weighted mean of two valid 0.1 delays can round to 0.10000000000000002
  // and cause the style file to reject its own output.
  const delay = (value: number) => Math.max(-0.1, Math.min(0.1, value))
  // A missing subdivision has no measured onset. Keep its zero strength
  // in the dynamics, without interpreting it as a perfectly timed hit.
  const offsetAt = (i: number) => {
    const hits = timing.filter((r) => r.profile.rhythm!.feel!.weights[i] > 0)
    return hits.length ? delay(drums.mean((p) => p.rhythm!.feel!.offsets[i], hits)) : 0
  }
  const delays = bass.list.filter(
    (r) =>
      r.profile.rhythm?.feel?.bassDelay != null && (withPulse(r) || r.profile.rhythm.feel.bassDelay !== 0),
  )
  const rhythm = pulse && {
    ...pulse,
    ...(pulse.manualMeter && !groove.pinned && groove.list.length > 1 ? { manualMeter: false } : {}),
    division: grid[0].profile.rhythm?.division,
    feel:
      timing.length || delays.length
        ? {
            offsets: pulse.accents.map((_, i) => offsetAt(i)),
            weights: pulse.accents.map((_, i) =>
              timing.length ? bound(drums.mean((p) => p.rhythm!.feel!.weights[i], timing)) : 0,
            ),
            bassDelay: delays.length
              ? delay(bass.mean((p) => p.rhythm!.feel!.bassDelay!, delays))
              : undefined,
          }
        : undefined,
    swing: Math.min(
      0.75,
      Math.max(
        0.5,
        drums.mean((p) => p.rhythm?.swing ?? 0.5, grid),
      ),
    ),
    triplet: bound(drums.mean((p) => p.rhythm?.triplet ?? 0, grid)),
    accents: pulse.accents.map((v, i) => bound(drums.mean((p) => p.rhythm?.accents[i] ?? v, grid))),
    speed: pulse.speed.map((_, i) =>
      Math.min(
        2,
        Math.max(
          0.5,
          groove.mean((p) => p.rhythm?.speed[i] ?? 1, timed.length ? timed : undefined),
        ),
      ),
    ),
  }
  // Resolve instrumentation against its own reference before applying
  // cross-source timing, phrasing, harmony or mix. Persist the decision.
  if (detail) {
    const locked = (group: Group) => {
      const p = group.leader
      if (!p.detail || !p.rhythm) return
      return chooseVoices(p, p.detail, 'balanced', p.rhythm)
    }
    // Averages can describe an instrument that none of the sources contain.
    // Keep distinct families for the melody, harmony and rhythm section.
    // Evaluate the individual recordings before averaging their expression.
    function ensemble() {
      if (tone.list.length < 2) return
      const members = tone.list.flatMap(({ profile: p, weight, id }) => {
        if (!p.detail || !p.rhythm) return []
        const family = voiceFamily(p.detail)
        return [
          {
            family,
            layered: !!ensembleLayers(p.detail),
            id,
            identity: p.detail.identity,
            voices: chooseVoices(p, p.detail, 'balanced', p.rhythm),
            weight,
            presence: weight * p.detail.form.reduce((v, f) => v + f.melody, 0),
          },
        ]
      })
      if (members.length < 2) return
      // Elect each role independently. Secondary voices contribute continuously
      // even below the old 45% eligibility cliff. Favor an acoustic soloist
      // in close ties when the synth already carries drums and bass.
      const rank = (v: (typeof members)[number]) =>
        (v.weight * 4 + v.presence) *
        (['electronic', 'chip'].includes(v.family ?? '') ? 0.82 : !v.family || v.family === 'keys' ? 1 : 1.1)
      members.sort((a, b) => rank(b) - rank(a))
      const main = members[0]
      leads.tone = main.id
      const other = members.find((v) => v.family !== main.family) ?? members[1]
      const common = members.every((m) => m.voices.lead === main.voices.lead)
      const bed = common ? members.find((m) => m.layered && m.weight >= main.weight * 0.4) : undefined
      const keys = members.find((v) => v.family === 'keys' && v !== main)
      const partner = keys && rank(keys) >= rank(other) * 0.65 ? keys : other
      const support = partner.weight / (main.weight + partner.weight)
      const harmony = partner === keys && support >= 0.16 ? partner.voices.lead : main.voices.pad
      const answer =
        support >= 0.16 && !keys && partner.family !== 'electronic' && partner.family !== 'chip'
          ? partner.voices.lead
          : main.voices.answer
      // Store anonymous, normalized role shares. Repeated instruments
      // share one lane even when several references contribute the color.
      const byVoice = new Map<typeof main.voices.lead, number>()
      for (const m of members) {
        // Reimported profiles can specify a replacement lead while retaining
        // the previous ensemble. As in playback, use the actual soloist if
        // the saved allocation cannot assign it a phrase.
        const id = m.identity
        const lead = m.voices.lead
        const players = id?.players?.filter((x) => x.share > 0)
        // Pre-player-list recipes stored only the partner and its fraction.
        // Expand those votes only for a new mix, preserving the old ordering
        // when a single recipe is replayed. A stale list is never a legacy duet.
        const support = id?.support ?? 0
        const active = players?.some((x) => x.voice === lead)
          ? players
          : !players && id?.inferred && id.duet && id.duet !== lead && support > 0 && support < 1
            ? [
                { voice: lead, share: 1 - support },
                { voice: id.duet, share: support },
              ]
            : [{ voice: lead, share: 1 }]
        for (const { voice, share } of active)
          byVoice.set(voice, (byVoice.get(voice) ?? 0) + m.weight * share)
      }
      const voices = [...byVoice].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      const active = voices.slice(0, maxSources)
      if (!active.some(([v]) => v === main.voices.lead))
        active[active.length - 1] = voices.find(([v]) => v === main.voices.lead)!
      const total = active.reduce((a, [, b]) => a + b, 0)
      const players = active.map(([voice, weight]) => ({ voice, share: weight / total }))
      return {
        family: main.family,
        players,
        support,
        duet: partner.voices.lead,
        parts: common ? { ...(bed ?? main).voices } : { ...main.voices, pad: harmony, answer },
      }
    }
    const auto = ensemble()
    // A zero on an already silent source must not turn the remaining
    // performance into a pinned solo and suppress its sectional handoffs.
    const requested = (role: Role) => {
      const { weight } = inputs(refs, sources, role)
      return refs.some((r) => weight(r) !== r.weight)
    }
    // Borrowing phrasing or rhythm must not reclassify the only instrument
    // source using the other recording's vibrato, pulse or chord density.
    const borrowed =
      tone.list.length === 1 &&
      [groove, drums, bass, harmonic, phrasing].some((group) =>
        group.list.some((r) => keys.get(r) !== keys.get(tone.list[0])),
      )
    const selectedTone =
      tone.pinned ||
      (tone.list.length === 1 &&
        requested('tone') &&
        refs.some((r) => r.weight > 0 && keys.get(r) !== keys.get(tone.list[0])))
    const singleTone = selectedTone || borrowed
    const band = singleTone ? locked(tone) : auto?.parts
    const strongest = (role: 'drums' | 'bass', g: Group, score: (p: Style) => number) => {
      const selected = g.list.reduce((a, b) =>
        a.weight * score(a.profile) >= b.weight * score(b.profile) ? a : b,
      )
      leads[role] = selected.id
      const p = selected.profile
      return p.detail && p.rhythm ? chooseVoices(p, p.detail, 'balanced', p.rhythm) : undefined
    }
    const low = bass.pinned
      ? locked(bass)
      : (auto || requested('bass')) && strongest('bass', bass, (p) => p.bass)
    const kit = drums.pinned
      ? locked(drums)
      : (auto || requested('drums') || singleTone) &&
        strongest('drums', drums, (p) => p.confidence * (p.detail?.palette.drums ?? 0))
    const existing = tone.list.length === 1 ? tone.leader.detail?.identity : undefined
    const prior = existing && resolveIdentity(existing)
    if (band || low || kit) {
      const parts = {
        ...band,
        ...(low ? { bass: low.bass } : {}),
        ...(kit ? { drums: kit.drums, percussion: kit.percussion } : {}),
      }
      detail.identity = {
        family: auto?.family ?? (band ? voiceFamily(tone.leader.detail!) : prior?.family),
        support: auto?.support,
        ...(auto && !sources.tone
          ? {
              inferred: true,
              players: auto.players as NonNullable<Details['identity']>['players'],
              duet: auto.duet as NonNullable<Details['identity']>['duet'],
            }
          : prior?.players || (prior?.inferred && prior.duet)
            ? { players: prior.players, inferred: true, duet: prior.duet, support: prior.support }
            : borrowed && !selectedTone && !prior?.parts.lead
              ? { inferred: true }
              : {}),
        parts: { ...prior?.parts, ...parts } as NonNullable<Details['identity']>['parts'],
      }
    } else if (prior) detail.identity = prior
  }
  if (timed.length) leads.groove = timed[0].id
  const anchor = timed[0]?.profile.bpm
  const aligned = (p: Style) => clocks.get(p) ?? p.bpm!
  // Near-octave folding can put a valid pair (104 and 200) just outside
  // the style format's range. Keep the same tempo for playback and saving.
  const bpm = anchor ? Math.max(60, Math.min(200, Math.round(groove.mean(aligned, timed)))) : null
  // Agreement after folding is not certainty about which pulse to count.
  // Only cap overconfident results, in proportion to the competing vote.
  const alias = timed.find(({ profile: p }) => aligned(p) !== p.bpm)
  const ambiguity = alias ? groove.mean((p) => Number(aligned(p) !== p.bpm), timed) : 0
  if (rhythm && alias) rhythm.alternative = alias.profile.bpm
  const profile: Style = {
    bpm,
    ...(rhythm ? { rhythm } : {}),
    ...(detail ? { detail } : {}),
    confidence: Math.min(
      1 - 0.44 * Math.min(ambiguity, 1 - ambiguity),
      bound(
        groove.mean(
          (p) => p.confidence * (p.bpm && bpm ? 1 - 0.75 * bound(Math.abs(Math.log2(aligned(p) / bpm))) : 1),
          timed.length ? timed : undefined,
        ),
      ),
    ),
    activity: bound(drums.mean((p) => p.activity)),
    syncopation: bound(drums.mean((p) => p.syncopation)),
    bass: bound(bass.mean((p) => p.bass)),
    bright: bound(tone.mean((p) => p.bright)),
    width: bound(mix.mean((p) => p.width)),
    contrast: bound(mood.mean((p) => p.contrast)),
    minor: bound(harmonic.mean((p) => p.minor)),
    energy: Array.from({ length: 8 }, (_, i) => bound(structure.mean((p) => p.energy[i]))),
  }
  const meterSource = groove.list.find((r) => r.profile.rhythm === pulse)?.id
  return { profile, leads, used, meterSource }
}

// An attack followed by silence has no inter-onset interval. Averaging
// activity over the silent tail used to turn it into a slow tempo change.
// Keep this fallback out of the measured profile and the blend's votes.
export function referenceClock(
  s: Style,
  project?: Pick<Project, 'bpm' | 'production'>,
): { bpm: number; meter: Rhythm['meter'] } {
  const meter = s.rhythm?.meter ?? '4/4'
  if (s.bpm != null) return { bpm: s.bpm, meter }
  const peak = Math.max(...s.energy)
  const active = s.energy.flatMap((v, i) => (v > peak * 0.1 ? [i] : []))
  if (
    s.detail &&
    !s.detail.phrasing &&
    s.activity < 0.05 &&
    active.length &&
    active.at(-1)! - active[0] <= 1
  ) {
    const first = project?.production?.timeline?.changes?.[0]
    const start = first?.bar === 0 ? first : undefined
    const quarter = start?.bpm ?? project?.bpm ?? defaultProjectBpm
    const inherited =
      start?.beats === 6 && start.unit === 8 ? '6/8' : start?.beats === 3 && start.unit === 4 ? '3/4' : meter
    const chosen = s.rhythm?.manualMeter || (s.rhythm?.certainty ?? 0) > 0.24 ? meter : inherited
    const bpm =
      chosen === '6/8' ? Math.min(160, Math.round(quarter / 1.5)) : Math.min(200, Math.round(quarter))
    return { bpm: Math.max(60, bpm), meter: chosen }
  }
  return { bpm: Math.round(80 + 48 * s.activity), meter }
}

export function tempo(s: Style) {
  return referenceClock(s).bpm
}

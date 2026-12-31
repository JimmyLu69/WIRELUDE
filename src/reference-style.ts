import { analyzeDetails, type Details } from './reference-features.ts'
import { beatMap, type Rhythm } from './reference-rhythm.ts'
import { fingerprint } from './mix-analysis.ts'
import { soundProfile } from './hearing.ts'
import { evidence } from './music-critic.ts'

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
}
export type Sources = Record<'groove' | 'tone' | 'mood', string> &
  Partial<Record<'drums' | 'bass' | 'harmony' | 'structure' | 'mix', string>>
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
export function describeReference(audio: AudioBuffer, region: ReferenceRegion = 'whole') {
  const { sampleRate } = audio
  const range = regionBounds(audio.duration, region)
  const a = Math.round(range.start * sampleRate),
    b = Math.round(range.end * sampleRate)
  const [x, y] = stereo(audio, a, b)
  const length = x.length,
    duration = length / sampleRate
  // Preserve sample positions of the strongest attack for windows that
  // would otherwise contain only silence (e.g. a long fade or ambience).
  const peaks: number[] = []
  const levels = Array.from({ length: 64 }, (_, bin) => {
    const a = Math.floor((bin * length) / 64),
      end = Math.floor(((bin + 1) * length) / 64)
    let sum = 0
    let peak = 0,
      pos = a
    for (let j = a; j < end; j++) {
      const square = x[j] * x[j] + y[j] * y[j]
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
  const slice = Math.min(Math.floor(length / 8), 4 * sampleRate)
  const view = allocate(sampleRate, slice * 8, 2)
  const strength = Math.min(100, 0.13 / max)
  for (let i = 0; i < 8; i++) {
    let start = Math.round(((i + 0.5) * length) / 8 - slice / 2)
    if (duration > 32) {
      const bins = levels.slice(i * 8, i * 8 + 8)
      const loudest = Math.max(...bins)
      if (loudest > 0) {
        let power = 0
        for (let j = start; j < start + slice; j++) power += x[j] * x[j] + y[j] * y[j]
        if (Math.sqrt(power / (2 * slice)) < loudest * 0.15) {
          const attack = peaks[i * 8 + bins.indexOf(loudest)]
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
  const { bpm, confidence, sync, rhythm } = beatMap(view, data.onsets, duration > 32)
  const profile: Style = {
    bpm,
    confidence: bound(confidence),
    rhythm,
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
  profile.detail = analyzeDetails(view, duration, profile.energy, data, fp, spectrum, bpm)
  const previewLength = Math.min(length, 12 * sampleRate)
  const cue = Math.max(
    0,
    Math.min(length - previewLength, peaks[levels.indexOf(max)] - Math.floor(previewLength / 3)),
  )
  return {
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
  if (!refs.length) throw Error('empty')
  function channel(which: keyof Sources) {
    const parent = { drums: 'groove', bass: 'tone', harmony: 'mood', structure: 'mood', mix: 'tone' } as const
    const inherited = which in parent ? parent[which as keyof typeof parent] : which
    const pin = refs.find((r) => r.id === (sources[which] || sources[inherited]))
    const list = pin ? [pin] : refs.filter((r) => r.weight > 0)
    if (!list.length) throw Error('weights')
    const mean = (f: (p: Style) => number, subset = list) => {
      const weight = (r: Reference) => (pin ? 1 : r.weight)
      return (
        subset.reduce((v, r) => v + weight(r) * f(r.profile), 0) / subset.reduce((v, r) => v + weight(r), 0)
      )
    }
    return { mean, list, leader: list.slice().sort((a, b) => b.weight - a.weight)[0].profile }
  }
  const groove = channel('groove'),
    tone = channel('tone'),
    mood = channel('mood'),
    drums = channel('drums'),
    bass = channel('bass'),
    harmonic = channel('harmony'),
    structure = channel('structure'),
    mix = channel('mix')
  type Group = ReturnType<typeof channel>
  function blendBlock<T extends Record<string, number>>(
    group: Group,
    select: (d: Details) => T,
  ): T | undefined {
    const subset = group.list.filter((r) => r.profile.detail)
    if (!subset.length) return
    const first = select(subset[0].profile.detail!)
    return Object.fromEntries(
      Object.keys(first).map((k) => [k, bound(group.mean((p) => select(p.detail!)[k], subset))]),
    ) as T
  }
  const first = refs.find((r) => r.weight > 0 && r.profile.detail)?.profile.detail
  let detail: Details | undefined
  if (first || Object.values(sources).some((id) => refs.find((r) => r.id === id)?.profile.detail)) {
    const defaults = first ?? refs.find((r) => r.profile.detail)!.profile.detail!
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
    detail = {
      palette,
      harmony: blendBlock(harmonic, (d) => d.harmony) ?? defaults.harmony,
      mix: blendBlock(mix, (d) => d.mix) ?? defaults.mix,
      form,
    }
  }
  // Old files contain no meter or swing. An explicitly pinned v1 groove
  // should retain its straight grid even when another source adds v2 timbre.
  const pulse: Rhythm | undefined =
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
  const rhythm = pulse && {
    ...pulse,
    swing: Math.min(
      0.75,
      Math.max(
        0.5,
        drums.mean((p) => p.rhythm?.swing ?? 0.5),
      ),
    ),
    triplet: bound(drums.mean((p) => p.rhythm?.triplet ?? 0)),
    accents: pulse.accents.map((v, i) => bound(drums.mean((p) => p.rhythm?.accents[i] ?? v))),
    speed: pulse.speed.map((_, i) =>
      Math.min(
        2,
        Math.max(
          0.5,
          groove.mean((p) => p.rhythm?.speed[i] ?? 1),
        ),
      ),
    ),
  }
  const timed = groove.list.filter((r) => r.profile.bpm != null)
  const anchor = timed.slice().sort((a, b) => b.weight - a.weight)[0]?.profile.bpm
  const bpm = anchor
    ? Math.round(
        groove.mean((p) => {
          const ratio = p.bpm! / anchor
          return align && Math.abs(Math.log2(ratio)) > 0.94 && Math.abs(Math.log2(ratio)) < 1.06
            ? anchor
            : p.bpm!
        }, timed),
      )
    : null
  return {
    bpm,
    ...(rhythm ? { rhythm } : {}),
    ...(detail ? { detail } : {}),
    confidence: bound(
      groove.mean(
        (p) => p.confidence * (p.bpm && bpm ? 1 - 0.75 * bound(Math.abs(Math.log2(p.bpm / bpm))) : 1),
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
}

export function tempo(s: Style) {
  return s.bpm ?? Math.round(80 + 48 * s.activity)
}

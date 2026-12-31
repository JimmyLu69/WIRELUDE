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
}

export type Reference = {
  id: string
  name: string
  seconds: number
  profile: Style
  levels: number[]
  weight: number
}
export type Sources = Record<'groove' | 'tone' | 'mood', string>
export const automatic: Sources = { groove: '', tone: '', mood: '' }
export const maxSources = 6
export const fileLimit = 100 * 1024 * 1024
export const bound = (n: number) => Math.min(1, Math.max(0, n))

// Keep only coarse descriptors. Even a long file sends at most 32 seconds
// through the FFT. Meter the whole file so a quiet opening remains visible.
export function describeReference(audio: AudioBuffer) {
  const { length, sampleRate, duration } = audio
  if (duration < 3) throw Error('short')
  if (duration > 600) throw Error('long')
  const x = audio.getChannelData(0),
    y = audio.getChannelData(audio.numberOfChannels - 1)
  const levels = Array.from({ length: 64 }, (_, bin) => {
    const a = Math.floor((bin * length) / 64),
      end = Math.floor(((bin + 1) * length) / 64)
    let sum = 0
    for (let j = a; j < end; j++) sum += x[j] * x[j] + y[j] * y[j]
    return Math.sqrt(sum / (2 * (end - a)))
  })
  const max = Math.max(...levels)
  if (!Number.isFinite(max) || max < 1e-5) throw Error('quiet')
  const slice = Math.min(Math.floor(length / 8), 4 * sampleRate)
  const view = new AudioBuffer({ numberOfChannels: 2, sampleRate, length: slice * 8 })
  const strength = Math.min(100, 0.13 / max)
  for (let i = 0; i < 8; i++) {
    const start = Math.round(((i + 0.5) * length) / 8 - slice / 2)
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
  const spectrum = soundProfile(view)
  const key = data.audioKey
  const color =
    key && key.coverage >= 0.66
      ? (key.name.endsWith('minor') ? 1 : -1) * Math.min(0.5, 0.18 + 3 * key.margin)
      : 0
  const pulse = data.pulse
  const bpm = pulse ? (pulse.bpm > 180 ? Math.round(pulse.bpm / 2) : pulse.bpm) : null
  // How often are intervals shorter than, or between, whole beats?
  // Skip slice joins. Only the share survives, never the onset times.
  const intervals: number[] = data.onsets.slice(1).flatMap((end, j) => {
    const start = data.onsets[j]
    if (!bpm || (duration > 32 && Math.floor(start / 4) !== Math.floor(end / 4))) return []
    const beats = ((end - start) * bpm) / 60
    return [Math.abs(beats - Math.round(beats)) > 0.18 ? 1 : 0]
  })
  const profile: Style = {
    bpm,
    confidence: pulse?.confidence ?? 0,
    activity: bound(data.attacksPerSecond / 5.5),
    syncopation: intervals.length ? intervals.reduce((a, v) => a + v, 0) / intervals.length : 0,
    bass: bound(spectrum.bass / 100),
    bright: bound(spectrum.air / 25),
    width: bound(spectrum.width * 2),
    contrast: bound(spectrum.motion / 16),
    minor: 0.5 + color,
    energy: Array.from(
      { length: 8 },
      (_, i) => Math.sqrt(levels.slice(i * 8, i * 8 + 8).reduce((a, v) => a + v * v, 0) / 8) / max,
    ),
  }
  return { seconds: duration, profile, levels: levels.map((x) => Math.sqrt(x / max)) }
}

export function blendReferences(refs: Reference[], sources: Sources = automatic): Style {
  if (!refs.length) throw Error('empty')
  function channel(which: keyof Sources) {
    const pin = refs.find((r) => r.id === sources[which])
    const list = pin ? [pin] : refs.filter((r) => r.weight > 0)
    if (!list.length) throw Error('weights')
    const mean = (f: (p: Style) => number, subset = list) => {
      const weight = (r: Reference) => (pin ? 1 : r.weight)
      return (
        subset.reduce((v, r) => v + weight(r) * f(r.profile), 0) / subset.reduce((v, r) => v + weight(r), 0)
      )
    }
    return { mean, list }
  }
  const groove = channel('groove'),
    tone = channel('tone'),
    mood = channel('mood')
  const timed = groove.list.filter((r) => r.profile.bpm != null)
  return {
    bpm: timed.length ? Math.round(groove.mean((p) => p.bpm!, timed)) : null,
    confidence: groove.mean((p) => p.confidence),
    activity: groove.mean((p) => p.activity),
    syncopation: groove.mean((p) => p.syncopation),
    bass: tone.mean((p) => p.bass),
    bright: tone.mean((p) => p.bright),
    width: tone.mean((p) => p.width),
    contrast: mood.mean((p) => p.contrast),
    minor: mood.mean((p) => p.minor),
    energy: Array.from({ length: 8 }, (_, i) => mood.mean((p) => p.energy[i])),
  }
}

export function tempo(s: Style) {
  return s.bpm ?? Math.round(80 + 48 * s.activity)
}

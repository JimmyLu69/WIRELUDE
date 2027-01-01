import type { Details } from './reference-features.ts'
import type { Style } from './reference-style.ts'
import type { Direction } from './reference-sketch.ts'
import type { Rhythm } from './reference-rhythm.ts'
import type { TrackId } from './types.ts'
import type { Lane } from './production.ts'
type Voice = Lane['source']
type Part = TrackId | 'texture' | 'answer' | 'percussion' | 'strings'
const bound = (x: number) => Math.max(0, Math.min(1, x))
// Compare families before choosing an arrangement. A swung offbeat or a
// triplet describes timing, not the presence of a particular instrument.
export function voiceFamily(detail: Details) {
  if (detail.identity?.family) return detail.identity.family
  const c = detail.color
  if (!c || !detail.phrasing) return
  const { hollow, brilliance, lowPulse, decay } = c
  const { separation = 0, rake = 0, vibrato = 0, slide = 0 } = detail.expression ?? {}
  if (hollow > 0.34 && brilliance < 0.55) return 'chip'
  // Sustained, wide modulation alone can look like a bowed section.
  // Require concurrent low-frequency pulses and bass support as well.
  const bassBed = detail.palette.bass * lowPulse
  const sustainedModulation = vibrato * (1 - separation) * (1 - rake)
  // Spectral motion, low attacks and sub energy corroborate one another.
  // A stereo remaster cannot disqualify a strong mono synthesis signature.
  if (detail.tone) {
    const evidence =
      0.32 * bound(bassBed / 0.4) +
      0.22 * bound(detail.tone.sub / 0.05) +
      0.18 * bound(detail.palette.synth / 0.28) +
      0.22 * bound(sustainedModulation / 0.5) +
      0.06 * bound(detail.tone.width / 0.6)
    if (evidence > 0.83 && sustainedModulation > 0.21 && bassBed > 0.25 && detail.tone.sub > 0.018)
      return 'electronic'
  }
  const attack = bound(decay * 3 + separation * 0.35 + rake * 0.6)
  const pluck = 0.4 * brilliance + 0.33 * attack + 0.27 * (1 - bound(lowPulse * 3))
  const brass =
    0.42 * brilliance +
    0.22 * bound(lowPulse * 1.8) +
    0.18 * (1 - attack) +
    0.1 * (1 - hollow) +
    0.08 * detail.palette.sustain
  const bowed = 0.5 * detail.palette.strings + 0.25 * detail.palette.sustain + 0.25 * Math.max(vibrato, slide)
  const reed = 0.42 * hollow + 0.38 * detail.palette.winds + 0.2 * (1 - attack)
  if (detail.palette.guitar > 0.52 && attack > 0.66 && lowPulse > 0.22) return 'guitar'
  if (pluck > 0.56 && pluck > brass && lowPulse < 0.24) return 'zither'
  if (brass > 0.66 && brass > Math.max(pluck, bowed, reed)) return 'brass'
  if (bowed > 0.65 && vibrato + slide > 0.35) return 'bowed'
  if (reed > 0.52) return 'reed'
  if (decay > 0.41 && lowPulse < 0.24 && detail.palette.sustain < 0.49) return 'keys'
}
export function chooseVoices(style: Style, detail: Details, direction: Direction, r: Rhythm) {
  const p = detail.palette,
    h = detail.harmony
  const { width, body, sub } = detail.tone ?? {
    width: style.width,
    body: detail.mix.body,
    sub: detail.mix.sub,
  }
  // Wide, sustained harmony can also sit under a bright, tightly pulsed
  // rhythm section. In that case favor a picked or electronic rhythm section.
  const percussive = !!detail.backing && style.bright > 0.52 && p.drums > 0.62 && r.meter === '4/4'
  const sequenced = percussive && sub > 0.022 && r.swing < 0.54 && style.activity > 0.55
  const chamber = !percussive && p.strings > 0.5 && p.sustain > 0.36 && width > 0.36
  const mellow = body > 0.55 && style.bright < 0.26 && r.swing > 0.53
  const jazz = r.swing > 0.57 && h.seventh > 0.18 && !mellow
  const electric = sequenced || (p.synth > 0.56 && (p.synth > p.guitar || sub > 0.12))
  const plucked = p.guitar > 0.52 && p.guitar > p.keys * 0.73
  const sparse = direction === 'sparse'
  const voices: Record<Part, Voice> = {
    drums: electric ? 'membrane' : plucked || mellow ? 'rustykit' : 'drumRoom',
    bass: chamber || jazz ? 'doubleBass' : p.bass > 0.54 || percussive ? 'electricBass' : 'pickedbass',
    lead: mellow
      ? 'feltkeys'
      : jazz
        ? 'archtop'
        : chamber || p.winds > 0.47
          ? 'clarinet'
          : electric
            ? 'modalKeys'
            : plucked
              ? 'guitar'
              : sparse
                ? 'harp'
                : 'piano',
    pad: mellow
      ? 'modalKeys'
      : jazz
        ? 'piano'
        : chamber || width > 0.5
          ? 'strings'
          : electric
            ? 'modalKeys'
            : style.bright > 0.4
              ? 'piano'
              : 'feltkeys',
    texture: electric || mellow ? 'modalKeys' : jazz ? 'piano' : plucked ? 'guitar' : 'harp',
    answer: chamber ? 'winds' : jazz ? 'trumpet' : 'violin',
    strings: chamber ? 'cello' : 'strings',
    percussion: 'drumRoom',
  }
  if (detail.color && detail.phrasing) {
    const family = voiceFamily(detail)
    const tight = p.drums > 0.68 && style.activity > 0.61 && !jazz && !mellow && !chamber
    if ((tight && !electric) || family === 'chip') voices.drums = 'drums'
    if (family === 'electronic') {
      voices.drums = 'membrane'
      voices.bass = 'bass'
      voices.lead = 'lead'
      voices.pad = 'pad'
      voices.answer = voices.texture = voices.strings = 'modalKeys'
      voices.percussion = 'drums'
    } else if (family === 'chip') {
      voices.lead = 'lead'
      voices.bass = 'bass'
      voices.pad = 'modalKeys'
      voices.answer = 'modalKeys'
    } else if (family === 'zither') {
      // Sparse, even plucks can use the harp alternative. Keep the
      // zither in all takes when rolls or quick clusters define the tone.
      voices.lead =
        sparse && detail.phrasing.burst < 0.22 && (detail.expression?.rake ?? 0) < 0.25 ? 'harp' : 'guzheng'
      voices.pad = 'feltkeys'
      voices.answer = h.seventh > 0.34 && tight ? 'trumpet' : 'winds'
    } else if (family === 'brass') {
      voices.lead = 'trumpet'
      voices.bass = 'doubleBass'
      voices.pad = 'piano'
      voices.texture = 'harp'
      voices.answer = 'clarinet'
      voices.drums = 'rustykit'
    } else if (family === 'guitar') voices.lead = 'guitar'
    else if (family === 'bowed') voices.lead = 'violin'
    else if (family === 'reed') voices.lead = 'clarinet'
    else if (family === 'keys') {
      voices.lead = sparse ? 'harp' : 'piano'
    }
  }
  return Object.assign(voices, detail.identity?.parts)
}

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
// Independent cues vote together. One displaced attack or a vibrating
// accompaniment must not flip the soloist at a single measurement boundary.
function keyEvidence(d: Details) {
  if (!d.color || !d.expression) return 0
  const { separation, rake, slide, vibrato } = d.expression
  const { lowPulse, hollow, brilliance, decay } = d.color
  if (d.palette.keys < 0.57 || hollow > 0.21 || brilliance > 0.58 || lowPulse < 0.09) return 0
  return (
    0.22 * bound((d.palette.keys - 0.54) / 0.25) +
    0.22 * bound((separation - 0.085) / 0.2) +
    0.16 * bound(((d.tone?.body ?? d.mix.body) - 0.25) / 0.23) +
    0.15 * bound((0.22 - rake) / 0.17) +
    0.12 * bound((0.19 - slide) / 0.16) +
    0.08 * bound((0.79 - vibrato) / 0.4) +
    0.05 * bound((lowPulse - 0.1) / 0.14) -
    // Very soft, sustained attacks in a wide ensemble are weak key evidence.
    0.17 * bound((0.1 - decay) / 0.1) * bound((d.tone?.width ?? 0) * 1.3)
  )
}
// Evaluate the rhythm section separately from the pitched layers. Require
// both sustained harmony and repeated attack evidence across the passage.
// This prevents an isolated bright transient or a sub-heavy kick from
// reclassifying all the parts in a recording.
export function ensembleLayers(d: Details) {
  const p = d.palette,
    c = d.color,
    b = d.backing
  if (
    !b?.length ||
    !c ||
    !d.phrasing ||
    !d.tone ||
    d.identity?.parts.lead ||
    d.tone.sub < 0.1 ||
    p.bass * c.lowPulse < 0.32 ||
    (p.synth < 0.46 && d.tone.sub < 0.2) ||
    d.harmony.seventh < 0.4
  )
    return
  const avg = (fn: (v: NonNullable<typeof b>[number]) => number) =>
    b.reduce((s, x) => s + fn(x), 0) / b.length
  const bed = avg((x) => x.sustain ?? 0)
  const layers = avg((x) => x.layers ?? 0)
  const response = avg((x) => x.reply ?? 0)
  if (layers < 0.48 || bed < 0.45 || response < 0.3) return
  const articulation = avg((x) => x.hammer ?? 0)
  const attack = 0.42 * c.brilliance + 0.32 * articulation + 0.26 * (d.expression?.separation ?? 0)
  const held = 0.45 * bed + 0.3 * p.strings + 0.25 * (d.expression?.vibrato ?? 0)
  const brass = c.brilliance * 0.5 + avg((x) => x.kit ?? 0) * 0.3 + avg((x) => x.reed ?? 0) * 0.2
  const pitched = (attack > held || (c.brilliance > 0.55 && brass > 0.46)) && layers > 0.57
  // Repeated, connected high phrases can enter over the keyboard attacks.
  // Compare wind and bow evidence in the same passages as the upper line.
  // A high chord stab or a single pickup is insufficient.
  const upper = b.filter((_, i) => {
    const line = d.lines?.[i]
    return line && line.clarity > 0.45 && line.center > 0.55 && line.short < 0.6
  })
  // Summing the channels can change the global sustain and vibrato scores.
  // Use local evidence for a wind lead before testing the full chord bed.
  const wind =
    layers > 0.57 &&
    p.synth <= 0.55 &&
    p.keys > p.synth &&
    articulation > 0.42 &&
    upper.length >= b.length / 2 &&
    (upper.filter((part) => (part.reed ?? 0) > Math.max(0.2, part.bow ?? 0)).length >= 2 ||
      (articulation > 0.55 &&
        upper.every((part) => (part.reed ?? 0) > 0.2) &&
        upper.some((part) => (part.reed ?? 0) > (part.bow ?? 0))))
  if (!wind && (p.synth < 0.46 || p.keys < 0.7 || p.sustain < 0.49)) return
  const lead: Voice = wind
    ? 'winds'
    : pitched
      ? p.synth > 0.55
        ? 'lead'
        : 'feltkeys'
      : held > 0.45
        ? 'strings'
        : 'piano'
  const pad: Voice =
    pitched && !wind && (attack > 0.43 || brass > 0.5) ? 'guzheng' : lead === 'piano' ? 'strings' : 'feltkeys'
  const answer: Voice = brass > 0.49 ? 'trumpet' : response > 0.38 ? 'harp' : 'winds'
  return {
    lead,
    pad,
    answer,
    texture: wind ? 'strings' : pitched ? 'feltkeys' : 'winds',
    bass: 'bass',
    drums: 'membrane',
    percussion: 'drums',
  } as const
}
// An isolated chord may have usable local articulation but too few notes
// for a phrase contour. Empty windows contain no instrument evidence.
function chordParts(d: Details) {
  if (
    d.phrasing ||
    !d.backing ||
    d.identity?.parts.lead ||
    !d.tone ||
    d.harmony.confidence < 0.3 ||
    d.palette.keys < 0.5 ||
    d.palette.sustain < 0.4
  )
    return
  const active = d.backing.filter((v) => v.bow != null && v.hammer != null)
  if (!active.length || active.length > 2) return
  const mean = (key: 'hammer' | 'bow' | 'layers' | 'sustain' | 'reed') =>
    active.reduce((a, v) => a + (v[key] ?? 0), 0) / active.length
  const bow = mean('bow'),
    hammer = mean('hammer'),
    layers = mean('layers')
  if (layers < 0.25 || mean('reed') > 0.48) return
  // Separate sustained upper layers from the underlying keyboard attack.
  if (
    (layers > 0.4 &&
      hammer > 0.1 &&
      (bow > 0.2 || (bow > 0.1 && mean('sustain') > 0.5 && d.tone.body > 0.15))) ||
    // Boundaries in a decaying chord can split the attack and bow across
    // windows. Require a separate low layer and evidence for both sounds.
    (d.tone.sub > 0.2 && d.tone.body > 0.15 && layers > 0.35 && bow > 0.1 && hammer + bow > 0.4)
  )
    return { family: 'bowed', lead: 'strings', pad: 'piano' } as const
  if (hammer > 0.25 && bow < 0.15 && d.tone.body < 0.3)
    return { family: 'keys', lead: 'feltkeys', pad: 'strings' } as const
}
// Separate pitched articulation from rhythm-section evidence. Require
// agreement across sections: a kick by itself cannot select the soloist.
function acousticParts(d: Details) {
  const b = d.backing,
    c = d.color,
    p = d.palette,
    f = d.phrasing,
    x = d.expression
  if (!f) return chordParts(d)
  if (!b?.length || !c || !x || !d.tone || d.identity?.parts.lead) return
  const average = (select: (v: NonNullable<Details['backing']>[number]) => number | undefined) =>
    b.reduce((s, v) => s + (select(v) ?? 0), 0) / b.length
  const hammer = average((v) => v.hammer),
    reed = average((v) => v.reed),
    bow = average((v) => v.bow)
  const bed = average((v) => v.sustain),
    layers = average((v) => v.layers)
  const held = 0.42 * p.strings + 0.28 * p.sustain + 0.3 * bed
  const keys = 0.48 * p.keys + 0.32 * hammer + 0.2 * layers
  const hollow = c.hollow > 0.3 && c.brilliance < 0.56
  // The palette includes stereo width. In mono, strong local articulation
  // and sustained harmonics are more reliable than the width bonus.
  if (
    hollow &&
    reed > 0.55 &&
    (p.winds > 0.24 || (reed > 0.65 && bed > 0.5)) &&
    c.decay < 0.25 &&
    f.clarity > 0.55
  )
    return { family: 'reed', lead: 'clarinet', pad: 'strings' } as const
  if (c.decay > 0.4 && d.tone.width < 0.35 && p.drums > 0.55 && p.sustain < 0.46)
    return { family: 'chip', lead: 'lead', pad: 'modalKeys' } as const
  // A connected high line can carry bow modulation over a very strong
  // bass pulse. Require repeated local bows, not just global vibrato.
  const bowed = b.filter((v) => (v.bow ?? 0) > 0.5 && (v.bow ?? 0) > (v.reed ?? 0)).length
  const legato = x.vibrato > 0.69 && x.separation < 0.19
  const repeatedBow = legato && bowed >= b.length / 2 && bow > 0.5
  if (
    (repeatedBow || (legato && bowed > b.length / 2 && p.strings > 0.5)) &&
    p.strings < 0.65 &&
    f.center > 0.54 &&
    c.decay < 0.29
  )
    return { family: 'bowed', lead: 'violin', pad: 'strings' } as const
  // An upper-register rake over a metrical bass can be a plucked
  // melody. A hammer response suggests a different accompanying voice.
  if (
    c.brilliance > 0.58 &&
    c.hollow < 0.12 &&
    (c.lowPulse > 0.24 || hammer > 0.6) &&
    x.separation > 0.2 &&
    p.synth < 0.52 &&
    f.center > 0.52 &&
    (x.rake > 0.09 || (c.decay > 0.25 && x.vibrato < 0.2 && f.short < 0.45)) &&
    x.slide < 0.15 &&
    hammer > 0.39
  )
    return { family: 'zither', lead: 'guzheng', pad: 'feltkeys' } as const
  if (keyEvidence(d) >= 0.77 && d.tone.body > 0.48) return
  const connected =
    bed + 0.08 * x.vibrato > 0.68 &&
    layers > 0.55 &&
    p.strings > 0.55 &&
    f.center > 0.54 &&
    x.separation < 0.15 &&
    c.decay < 0.29 &&
    c.brilliance > 0.4
  if (
    c.brilliance < 0.65 &&
    (connected ||
      (repeatedBow && layers > 0.4 && p.keys > 0.65) ||
      (held + 0.08 * x.vibrato > 0.6 &&
        bow > 0.2 &&
        p.strings > 0.68 &&
        d.tone.width > 0.65 &&
        layers > 0.48 &&
        (x.vibrato > 0.45 || (bed > 0.6 && f.center > 0.54))))
  ) {
    // Strong bows suppress the average hammer score. Check for separate
    // attacks under the melody when the chord bed decays between notes.
    const strikes = b.filter((v) => (v.hammer ?? 0) > (repeatedBow ? 0.1 : 0.2) && (v.sustain ?? 1) < 0.55)
    const comping = p.keys > p.strings && bed < 0.5 && strikes.length >= Math.max(2, b.length / 3)
    return {
      family: 'bowed',
      lead: 'strings',
      pad:
        hammer > 0.62
          ? 'feltkeys'
          : comping || (!connected && hammer > 0.42 && keys > 0.58)
            ? 'piano'
            : 'strings',
    } as const
  }
  // Pedalled keys under a soft, polyphonic bed lack sustained bow
  // movement, even where the overall spectrum looks like strings.
  if (
    keyEvidence(d) >= 0.65 &&
    d.tone.body > 0.55 &&
    layers > 0.6 &&
    hammer > 0.4 &&
    hammer > 2 * bow &&
    bed > 0.45 &&
    f.center < 0.54
  )
    return { family: 'keys', lead: 'piano', pad: 'feltkeys' } as const
  if (
    p.keys > 0.57 &&
    d.tone.body > 0.4 &&
    c.brilliance < 0.2 &&
    !hollow &&
    hammer > 0.42 &&
    bow < 0.15 &&
    x.vibrato < 0.4 &&
    f.short < 0.5
  )
    return {
      family: 'keys',
      lead: 'feltkeys',
      pad: bed > 0.4 && p.synth > 0.35 ? 'pad' : 'modalKeys',
    } as const
  if (keys > 0.64 && d.tone.body > 0.49 && bow < 0.19 && c.brilliance < 0.4 && f.short < 0.35)
    return { family: 'keys', lead: 'piano', pad: 'feltkeys' } as const
  if (
    keys > 0.56 &&
    hammer > 0.48 &&
    x.separation > 0.18 &&
    c.decay > 0.22 &&
    p.synth > 0.58 &&
    c.brilliance > 0.45 &&
    f.motion < 0.4 &&
    bed > 0.4
  )
    return { family: 'keys', lead: 'piano', pad: 'feltkeys' } as const
  if (
    keys > 0.62 &&
    hammer > 0.55 &&
    x.separation > 0.24 &&
    f.short < 0.36 &&
    c.brilliance < 0.48 &&
    bow < 0.22
  )
    return { family: 'keys', lead: 'piano', pad: 'feltkeys' } as const
}
export function voiceFamily(detail: Details) {
  if (detail.identity?.family) return detail.identity.family
  const c = detail.color
  if (!c || !detail.phrasing) return chordParts(detail)?.family
  const layered = ensembleLayers(detail)
  if (layered?.lead === 'winds') return 'reed'
  if (layered) return layered.lead === 'strings' ? 'bowed' : layered.lead === 'lead' ? 'chip' : 'keys'
  const acoustic = acousticParts(detail)
  if (acoustic) return acoustic.family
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
      0.28 * bound(sustainedModulation / 0.46)
    if (detail.tone.sub > 0.16 && detail.palette.synth > 0.65 && bassBed > 0.48) return 'electronic'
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
  // A bright bowed ensemble with connected notes can have very little
  // bass pulse. Sustain and continuous pitch movement outweigh brightness.
  if (
    sustainedModulation > 0.46 &&
    separation < 0.19 &&
    decay < 0.29 &&
    (bowed > 0.68 ||
      (detail.palette.strings > 0.5 &&
        detail.palette.sustain > 0.51 &&
        vibrato > 0.69 &&
        separation < 0.08 &&
        rake < 0.24))
  )
    return 'bowed'
  // Pedalled chords also have a long tail. Require separate attacks,
  // little glide and a polyphonic body before preferring keys to strings.
  if (keyEvidence(detail) >= 0.77) return 'keys'
  if (pluck > 0.56 && pluck > brass && lowPulse < 0.24) return 'zither'
  if (brass > 0.66 && brass > Math.max(pluck, bowed, reed)) return 'brass'
  if (bowed > 0.65 && vibrato + slide > 0.35) return 'bowed'
  if (reed > 0.52) return 'reed'
  if (decay > 0.41 && lowPulse < 0.24 && detail.palette.sustain < 0.49) return 'keys'
}
// Two neighboring bins need to agree on a change of player. A sustained
// ensemble may answer a reed-led opening. Do not override a pinned soloist.
export function pinnedVoice(d: Details) {
  return !!d.identity?.parts.lead && !d.identity.inferred
}
// Read the local articulation independently for each layer. A short,
// percussive passage can sit under a sustained lead and vice versa.
export function sectionLayers(d: Details, bin: number) {
  const band = d.backing
  const current = band?.[bin]
  if (!band || !current) return
  function prominence(key: 'hammer' | 'reed' | 'bow' | 'sustain' | 'reply' | 'texture' | 'kit') {
    const v = current?.[key]
    if (v == null) return 0
    const values = band!.flatMap((b) => b[key] ?? [])
    const baseline = values.reduce((a, b) => a + b, 0) / values.length
    return Math.max(-1, Math.min(1, (v - baseline) * 2.5))
  }
  const hammer = prominence('hammer'),
    wind = prominence('reed'),
    bow = prominence('bow')
  return {
    keys: 0.6 * hammer + 0.4 * prominence('texture'),
    breath: 0.65 * wind + 0.35 * prominence('texture'),
    reply: 0.7 * prominence('reply') + 0.3 * wind,
    strings: 0.7 * bow + 0.3 * prominence('sustain'),
    accent: 0.5 * hammer + 0.5 * prominence('kit'),
  }
}
export function sectionalVoice(d: Details, bin: number) {
  const band = d.backing
  if (!band || pinnedVoice(d) || !band.some((b) => (b.bow ?? 0) > 0.46)) return
  const a = band[bin & ~1],
    b = band[(bin & ~1) + 1]
  if (!a || !b || a.reed == null || b.reed == null || a.bow == null || b.bow == null) return
  const reed = (a.reed + b.reed) / 2,
    bowed = (a.bow + b.bow) / 2
  if (reed > 0.29 && reed > bowed + 0.025 && Math.max(a.hammer ?? 0, b.hammer ?? 0) < 0.5) return 'winds'
  if (bowed > 0.4 && bowed > reed) return 'strings'
}
// A second timbre is worth rendering when envelopes and the spectral
// palette disagree. Pins and distinctive performance families take precedence.
export function leadOptions(style: Style, lead: Voice): Voice[] {
  const d = style.detail
  if (!d || pinnedVoice(d) || !d.color || !d.phrasing) return [lead]
  const family = voiceFamily(d)
  if (
    family === 'keys' &&
    d.palette.strings > 0.65 &&
    d.palette.sustain > 0.46 &&
    (d.expression?.vibrato ?? 0) > 0.32 &&
    (lead === 'piano' || lead === 'feltkeys')
  )
    return [lead, d.tone && d.tone.width > 0.36 ? 'strings' : 'violin']
  if (family === 'bowed' && keyEvidence(d) > 0.56 && (lead === 'strings' || lead === 'violin'))
    return [lead, 'piano']
  if (family) return [lead]
  const p = d.palette
  const dry = bound(d.color.decay * 2 + (d.expression?.separation ?? 0) / 2)
  const candidates: [Voice, number][] = [
    ['piano', p.keys * 0.72 + 0.28 * dry],
    ['clarinet', 0.6 * p.winds + 0.22 * p.sustain + 0.18 * d.color.hollow],
    ['guitar', 0.65 * p.guitar + 0.18 * dry + 0.17 * (d.expression?.rake ?? 0)],
    ['violin', 0.6 * p.strings + 0.23 * p.sustain + 0.17 * (d.expression?.vibrato ?? 0)],
    ['harp', 0.5 * dry + 0.25 * p.keys + 0.25 * (1 - d.color.lowPulse)],
  ]
  if (!['archtop', 'piano', 'guitar', 'feltkeys', 'violin', 'clarinet', 'winds', 'harp'].includes(lead))
    return [lead]
  candidates.sort((a, b) => b[1] - a[1])
  const alt = candidates.find(([v, n]) => v !== lead && n > 0.32 && n >= candidates[0][1] - 0.17)
  return alt ? [lead, alt[0]] : [lead]
}
// Harmony and responses are different jobs. Independent attack, sustain
// and register evidence decides whether a second comping sound is useful.
export function backingOptions(style: Style, pad: Voice): Voice[] {
  const d = style.detail
  if (!d || pinnedVoice(d) || !d.backing || !d.expression || !d.color || d.identity?.duet === pad)
    return [pad]
  const attack = d.backing.reduce((n, b) => n + (b.hammer ?? 0), 0) / d.backing.length
  const sustain = d.backing.reduce((n, b) => n + (b.bow ?? 0), 0) / d.backing.length
  const family = voiceFamily(d)
  if (pad === 'piano' && family === 'keys' && d.palette.winds > 0.25) return [pad, 'clarinet']
  if (pad === 'strings' && (attack > 0.12 || d.color.decay > 0.06)) return [pad, 'harp']
  if (pad === 'harp' && (sustain > 0.1 || d.palette.sustain > 0.4)) return [pad, 'strings']
  if (pad === 'feltkeys' && attack > 0.3) return [pad, 'piano']
  return [pad]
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
      voices.pad = 'harp'
      voices.answer = h.seventh > 0.34 && tight ? 'trumpet' : 'winds'
    } else if (family === 'brass') {
      voices.lead = 'trumpet'
      voices.bass = 'doubleBass'
      voices.pad = 'piano'
      voices.texture = 'harp'
      voices.answer = 'clarinet'
      voices.drums = 'rustykit'
    } else if (family === 'guitar') voices.lead = 'guitar'
    else if (family === 'bowed') {
      const section = p.strings > 0.65 && p.sustain > 0.5 && width > 0.36
      voices.lead = section ? 'strings' : 'violin'
      if (
        section ||
        (p.sustain > 0.5 &&
          p.strings > 0.5 &&
          (detail.expression?.vibrato ?? 0) > 0.69 &&
          (detail.expression?.separation ?? 1) < 0.08)
      ) {
        voices.answer = 'winds'
        voices.bass = 'cello'
        voices.pad = 'strings'
        voices.texture = 'harp'
      }
    } else if (family === 'reed') voices.lead = 'clarinet'
    else if (family === 'keys') {
      // Density changes the writing. Soft hammers and explicit choices
      // below can still select felt keys independently of the arrangement.
      voices.lead = 'piano'
      if (p.keys > 0.65 && h.seventh > 0.26) {
        voices.pad = mellow ? 'feltkeys' : 'piano'
        voices.bass = 'doubleBass'
        voices.answer = 'clarinet'
      }
    }
  }
  // A dry pulse recording without chord or pitched-phrase evidence
  // should not introduce a second sustained piano or pick noise.
  if (!detail.phrasing && h.confidence < 0.16 && p.keys < 0.35 && p.drums > 0.5 && p.sustain < 0.35) {
    voices.pad = p.guitar > 0.4 ? 'guitar' : 'modalKeys'
    if (p.bass > 0.3) voices.bass = 'electricBass'
  }
  const layers = ensembleLayers(detail)
  const articulated = layers ? undefined : acousticParts(detail)
  if (articulated) {
    voices.lead = articulated.lead
    voices.pad = articulated.pad
    if (sub > 0.18 && p.synth > 0.48) {
      voices.bass = 'bass'
      voices.drums = 'membrane'
    }
  }
  Object.assign(voices, layers)
  return Object.assign(voices, detail.identity?.parts)
}

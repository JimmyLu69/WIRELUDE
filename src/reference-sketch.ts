import { arrange } from './reference-arrange.ts'
import { detailSchema } from './reference-features.ts'
import { rhythmSchema } from './reference-rhythm.ts'
import { z } from 'zod'
import { makeClip, makeLane, type Lane } from './production.ts'
import { IDS, type Edit, type Note, type TrackId } from './types.ts'
import { type Style, bound, tempo } from './reference-style.ts'

export const directions = ['balanced', 'sparse', 'driving'] as const
export type Direction = (typeof directions)[number]

// A portable style contains only aggregate descriptors and a seed. Parse
// before use, including on local import, and never serialize file metadata.
const fraction = z.number().finite().min(0).max(1)
const seedNumber = z.number().int().min(0).max(4294967295)
const variants = z.object({ sparse: seedNumber, driving: seedNumber }).strict()
const savedStyle = z
  .object({
    format: z.enum(['wirelude-style-1', 'wirelude-style-2']),
    bars: z.union([z.literal(8), z.literal(16), z.literal(32)]),
    seed: seedNumber,
    variants: variants.optional(),
    repairBacking: z.boolean().optional(),
    repairs: z.object({ balanced: seedNumber, sparse: seedNumber, driving: seedNumber }).strict().optional(),
    profile: z
      .object({
        bpm: z.number().int().min(60).max(200),
        confidence: fraction,
        rhythm: rhythmSchema.optional(),
        detail: detailSchema.optional(),
        activity: fraction,
        syncopation: fraction,
        bass: fraction,
        bright: fraction,
        width: fraction,
        contrast: fraction,
        minor: fraction,
        energy: z.array(fraction).length(8),
      })
      .strict(),
  })
  .strict()
  .refine(
    ({ repairs, bars, format }) =>
      !repairs || (format === 'wirelude-style-2' && Object.values(repairs).every((mask) => mask < 2 ** bars)),
  )
  .refine(({ format, profile }) =>
    format === 'wirelude-style-1' ? !profile.detail : !!profile.detail && !!profile.rhythm,
  )

export function styleFile(
  profile: Style,
  bars: SketchLength,
  seed: number,
  alternate?: z.infer<typeof variants>,
  repairs?: Record<Direction, number>,
  // Multi-direction selectors repair accompanying voices on long takes.
  // Old files and single hand-authored masks retain lead-only repairs.
  repairBacking = !!alternate && bars >= 16,
) {
  return JSON.stringify(
    savedStyle.parse({
      format: profile.detail ? 'wirelude-style-2' : 'wirelude-style-1',
      profile,
      bars,
      ...(repairBacking && repairs && Object.values(repairs).some(Boolean) ? { repairBacking: true } : {}),
      repairs: repairs && Object.values(repairs).some(Boolean) ? repairs : undefined,
      seed,
      ...(alternate && (alternate.driving !== seed || alternate.sparse !== seed)
        ? { variants: alternate }
        : {}),
    }),
  )
}
export function openStyle(text: string) {
  if (text.length > 32768) throw Error('style')
  try {
    return savedStyle.parse(JSON.parse(text))
  } catch {
    throw Error('style')
  }
}

export function restoreTake(file: ReturnType<typeof openStyle>, direction: Direction) {
  const seed = direction === 'balanced' ? file.seed : (file.variants?.[direction] ?? file.seed)
  return referenceSketch(
    file.profile,
    seed,
    direction,
    file.bars,
    file.repairs?.[direction],
    file.repairBacking,
  )
}

// Composition starts from a seed and aggregate measurements. There is no
// sample, note list, chord sequence or per-beat transcription in this API.
export const songLengths = [8, 16, 32] as const
export type SketchLength = (typeof songLengths)[number]
export function referenceSketch(
  style: Style,
  seed: number,
  direction: Direction,
  bars: SketchLength = 8,
  repairs = 0,
  repairBacking = false,
) {
  if (!songLengths.includes(bars)) throw Error('Invalid sketch length')
  if (style.detail && style.rhythm)
    return arrange(style, style.detail, style.rhythm, seed, direction, bars, repairs, repairBacking)
  const sparse = direction === 'sparse',
    driving = direction === 'driving'
  let state = (seed ^ (sparse ? 0x3ef1 : driving ? 0x51f7 : 0x24a9)) >>> 0
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
  const choose = <T>(a: T[]) => a[Math.floor(random() * a.length)]
  const bpm = tempo(style)
  const motion = bound(style.activity + (sparse ? -0.29 : driving ? 0.3 : 0))
  const minor = style.minor === 0.5 ? random() < 0.5 : style.minor > 0.5
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const root = choose([0, 2, 4, 5, 7, 9])
  const key = ['C', '', 'D', '', 'E', 'F', '', 'G', '', 'A'][root] + (minor ? ' minor' : ' major')
  const degree = (d: number) => root + scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7)
  const wrap = (pitch: number, low: number) => low + ((((pitch - low) % 12) + 12) % 12)
  const opening = choose([
    [0, 3, 5, 4],
    [0, 5, 3, 1],
    [0, 2, 3, 4],
    [0, 4, 5, 3],
  ])
  const theme = [...opening, opening[0], opening[1], choose([3, 4]), 0]
  const phrases = Array.from({ length: bars / 8 }, (): Record<TrackId, Note[]> => ({
    drums: [],
    bass: [],
    lead: [],
    pad: [],
  }))
  let notes = phrases[0]
  const contour = choose([
    [0, 1, 2, 1],
    [2, 0, 1, 2],
    [0, 2, 3, 2],
    [1, 2, 1, 0],
  ])
  const bright = style.bright > 0.34
  const wide = style.width > 0.37
  const sounds: Record<TrackId, Lane['source']> = {
    drums: style.bass > 0.58 || driving ? 'membrane' : 'drumRoom',
    bass: style.bass > 0.54 ? 'electricBass' : sparse ? 'doubleBass' : 'pickedbass',
    lead: sparse
      ? bright
        ? 'harp'
        : 'clarinet'
      : bright
        ? driving
          ? 'guitar'
          : 'archtop'
        : wide
          ? 'winds'
          : 'piano',
    pad: wide || sparse ? 'strings' : bright ? 'piano' : 'feltkeys',
  }
  const instruments = IDS.map((id) => sounds[id])
  const add = (id: TrackId, step: number, pitch: number, length: number, v: number) => {
    notes[id].push({
      step,
      pitch,
      length: Math.min(length, 128 - step),
      velocity: Math.max(0.03, Math.min(1, Math.round(v * (0.94 + 0.09 * random()) * 100) / 100)),
    })
  }
  let lastPitch = 67
  const sync = style.syncopation > 0.34
  const energy = style.energy
  for (const [section, phrase] of phrases.entries()) {
    notes = phrase
    const final = section === phrases.length - 1
    const bridge = section === 2 && bars === 32
    const progression =
      section === 0
        ? theme
        : bridge
          ? [5, 3, 1, 4, 5, 3, 4, 4]
          : final
            ? [...opening, 5, 3, 4, 0]
            : [0, 5, 1, 4, 3, 5, 3, 4]
    for (let bar = 0; bar < 8; bar++) {
      const start = bar * 16,
        chord = progression[bar]
      const index = Math.floor(((section * 8 + bar) * 8) / bars)
      const force =
        (0.57 + 0.43 * (energy[index] ?? 0.6)) * (bridge ? 0.78 : final && section > 0 && bar < 6 ? 1.06 : 1)
      const density = bound(
        motion +
          (bridge ? -0.25 : section > 0 ? (final ? 0.18 : 0.08) : 0) +
          (force - 0.8) * (0.5 + style.contrast) +
          (bar === 3 ? 0.07 : bar === 7 ? -0.18 : 0),
      )
      const lift = bar >= 4 && bar < 7
      // Keep kick and bass accents together. The second phrase varies the pickup.
      const kicks =
        density < 0.3
          ? [0, 10]
          : sync
            ? [0, 6, 8, ...(bar % 2 ? [14] : [])]
            : density > 0.65
              ? [0, 4, 8, 12]
              : [0, 8]
      for (const k of kicks) add('drums', start + k, 36, 1, (k % 4 ? 0.59 : 0.88) * force)
      for (const k of density < 0.3 ? [8] : [4, 12]) add('drums', start + k, 38, 1, 0.72 * force)
      for (let k = 0; k < 16; k += density > 0.28 ? 2 : 4) {
        const open = density > 0.54 && k === 14 && bar % 2
        add('drums', start + k, open ? 46 : 42, 1, (k % 4 ? 0.4 : 0.23) * force)
      }
      if (density > 0.55 && bar % 4 === 3)
        for (const k of [13, 15]) add('drums', start + k, 38, 1, (k === 15 ? 0.6 : 0.3) * force)
      const bass = wrap(36 + degree(chord), 34)
      add('bass', start, bass, density > 0.4 ? 5 : 7, 0.8 * force)
      if (density > 0.4) add('bass', start + (sync ? 6 : 5), bass + 7, 2, 0.52 * force)
      add('bass', start + 8, bass, density > 0.6 ? 3 : 6, 0.67 * force)
      if (density > 0.6) add('bass', start + 12, bass + 12, 2, 0.58 * force)
      if (density > 0.4 && (bar % 2 === 1 || lift) && bar !== 7)
        add('bass', start + 15, wrap(36 + degree(progression[bar + 1]), 34), 1, 0.48 * force)
      const chordTones = [chord, chord + 2, chord + 4]
      for (const [i, d] of chordTones.entries()) {
        const pitch = wrap(48 + degree(d), 51)
        add('pad', start, pitch, density > 0.63 ? 6 : 14, (i === 1 ? 0.52 : 0.43) * force)
        if (density > 0.63) add('pad', start + 8, pitch, 6, 0.32 * force)
      }
      // Reuse a four-note contour as a question and answer. Anchor strong beats
      // to chord tones, keep inner motion close and let the final tonic ring.
      const slots =
        bar === 7
          ? [0, 4, 8]
          : density < 0.26
            ? [2, 8]
            : density < 0.61
              ? sync
                ? [0, 6, 10]
                : [0, 4, 10]
              : sync
                ? [0, 3, 6, 8, 12]
                : [0, 4, 6, 8, 12]
      for (const [i, k] of slots.entries()) {
        const part = contour[(i + (bar % 2) * 2 + (bridge ? 2 : section === 0 ? 0 : bar < 4 ? 1 : 0)) % 4]
        const d =
          bar === 7 && k === 8 ? chord : k % 4 === 0 ? chordTones[part % 3] : chord + part + (lift ? 1 : 0)
        const near = wrap(60 + degree(d), 60)
        const pitch = [near, near + 12]
          .filter((x) => x <= 81)
          .sort((a, b) => Math.abs(a - lastPitch) - Math.abs(b - lastPitch))[0]
        const length = (slots[i + 1] ?? 16) - k
        add(
          'lead',
          start + k,
          pitch,
          Math.max(1, length - (length > 3 ? 1 : 0)),
          (0.55 + (i === 0 ? 0.16 : 0.04)) * force,
        )
        lastPitch = pitch
      }
    }
  }
  notes = phrases[0]
  const edits: Edit[] = [{ op: 'project', bpm: Math.min(180, bpm), key }]
  const lanes = IDS.map((id, i) => {
    const lane = makeLane(sounds[id], ['Drums', 'Bass', 'Lead', 'Harmony'][i])
    lane.from = id
    if (id === 'lead') lane.musicalRole = 'melody'
    if (id === 'pad') lane.musicalRole = 'accompaniment'
    lane.clips = phrases.map((phrase, index) =>
      index === 0 ? makeClip(0, 128) : { ...makeClip(index * 128, 128), localNotes: true, notes: phrase[id] },
    )
    lane.touch = 0.2 + style.contrast * 0.4
    lane.room = i < 2 ? 0.02 : 0.05 + style.width * 0.23
    lane.pan = (id === 'lead' ? -0.13 : id === 'pad' ? 0.22 : 0) * (0.6 + style.width)
    lane.volume = [0.49, 0.38 + style.bass * 0.23, 0.57, 0.32][i]
    lane.pedal = 0.18 + style.width * 0.22
    lane.noise = 0.05
    edits.push({ op: 'track', track: id, set: { muted: false, solo: false } })
    edits.push({ op: 'replace', track: id, from: 0, to: 128, notes: notes[id] })
    return lane
  })
  edits.push({
    op: 'production',
    value: {
      master: [],
      timeline: {
        bars,
        lanes,
        ...(bpm > 180 ? { changes: [{ bar: 0, bpm, beats: 4, unit: 4 as const }] } : {}),
      },
    },
  })
  return {
    edits,
    instruments,
    bpm,
    key,
    direction,
    notes,
    bars,
    phrases,
    seed,
    repairs: 0,
    repairBacking: false,
  }
}

import { z } from 'zod'
import { chordRoot as root, harmony as recognize } from './score-map.ts'
import { expressionSchema, phrasingSchema, colorSchema, backingSchema } from './reference-phrasing.ts'
import { ratio, mean } from './reference-rhythm.ts'
import type { Fingerprint } from './mix-analysis.ts'
import type { evidence } from './music-critic.ts'
import type { Profile } from './hearing.ts'

// Only built-in, pitched voices can be assigned to pitched parts. Never
// persist lane ids, external samples or a reference's actual notes.
const pitched = z.enum([
  'lead',
  'pad',
  'bass',
  'modalKeys',
  'pickedbass',
  'doubleBass',
  'electricBass',
  'clarinet',
  'archtop',
  'strings',
  'feltkeys',
  'harp',
  'piano',
  'guitar',
  'winds',
  'violin',
  'trumpet',
  'cello',
  'guzheng',
])
const kit = z.enum(['drums', 'membrane', 'rustykit', 'drumRoom'])
const identity = z
  .object({
    family: z.enum(['electronic', 'chip', 'zither', 'brass', 'guitar', 'bowed', 'reed', 'keys']).optional(),
    support: ratio.optional(),
    inferred: z.boolean().optional(),
    duet: pitched.optional(),
    players: z
      .array(z.object({ voice: pitched, share: ratio }).strict())
      .min(1)
      .max(6)
      .refine(
        (xs) =>
          new Set(xs.map((x) => x.voice)).size === xs.length &&
          Math.abs(xs.reduce((s, x) => s + x.share, 0) - 1) < 1e-5,
      )
      .optional(),
    parts: z
      .object({
        lead: pitched,
        pad: pitched,
        bass: pitched,
        answer: pitched,
        texture: pitched,
        strings: pitched,
        drums: kit,
        percussion: kit,
      })
      .partial()
      .strict(),
  })
  .strict()
type Identity = z.infer<typeof identity>
// Older recipes may still carry both the previous player list and its
// two-voice fallback after an explicit change of lead. Neither allocation
// describes the replacement. Keep the chosen parts without the old handoffs.
export function resolveIdentity(id: Identity): Identity {
  const lead = id.parts.lead
  return lead && id.players && !id.players.some((x) => x.voice === lead && x.share > 0)
    ? { parts: id.parts, family: id.family }
    : id
}
const toneIdentity = z.object({ width: ratio, body: ratio, sub: ratio }).strict()
const palette = z
  .object({
    drums: ratio,
    bass: ratio,
    keys: ratio,
    strings: ratio,
    guitar: ratio,
    synth: ratio,
    winds: ratio,
    register: ratio,
    sustain: ratio,
  })
  .strict()
const mix = z
  .object({ sub: ratio, low: ratio, body: ratio, space: ratio, compression: ratio, drive: ratio })
  .strict()
const harmony = z
  .object({
    major7: ratio.optional(),
    dominant7: ratio.optional(),
    minor7: ratio.optional(),
    sus2: ratio.optional(),
    sus4: ratio.optional(),
    ninth: ratio.optional(),
    hold: ratio.optional(),
    fifths: ratio.optional(),
    seconds: ratio.optional(),
    thirds: ratio.optional(),
    resolution: ratio.optional(),
    inversion: ratio.optional(),
    borrowing: ratio.optional(),
    applied: ratio.optional(),
    smooth: ratio.optional(),
    seventh: ratio,
    extension: ratio,
    minor: ratio,
    rate: ratio,
    modulation: ratio,
    cadence: ratio,
    confidence: ratio,
  })
  .strict()
const section = z
  .object({
    density: ratio,
    bass: ratio,
    bright: ratio,
    space: ratio,
    register: ratio,
    drums: ratio,
    melody: ratio,
    chords: ratio,
    change: ratio,
    repeat: z.number().int().min(-1).max(6),
    role: z.enum(['rest', 'opening', 'build', 'peak', 'break', 'return', 'flow', 'outro']),
  })
  .strict()
const passage = section
  .extend({
    start: ratio,
    energy: ratio,
    repeat: z.number().int().min(-1).max(14),
    color: z.enum(['strings', 'guitar', 'keys', 'synth', 'winds']),
  })
  .strict()
export type Passage = z.infer<typeof passage>
export const detailSchema = z
  .object({
    sections: z.array(passage).min(1).max(16).optional(),
    palette,
    phrasing: phrasingSchema.optional(),
    expression: expressionSchema.optional(),
    lines: z.array(phrasingSchema).length(8).optional(),
    backing: z.array(backingSchema).length(8).optional(),
    color: colorSchema.optional(),
    tone: toneIdentity.optional(),
    identity: identity.transform(resolveIdentity).optional(),
    mix,
    harmony,
    form: z.array(section).length(8),
  })
  .strict()
  .refine(
    (s) =>
      s.form.every((v, i) => v.repeat < i) &&
      (!s.sections ||
        s.sections.every(
          (p, i) => p.repeat < i && p.start < 1 && (i ? p.start > s.sections![i - 1].start : p.start === 0),
        )),
  )
export type Details = z.infer<typeof detailSchema>
type Data = ReturnType<typeof evidence>
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const share = <T>(arr: T[], test: (x: T) => boolean) =>
  arr.length ? arr.filter(test).length / arr.length : 0
// Pool simultaneous pitch support within a beat. A passing melody note
// or ringing cymbal should not turn one chord into many root changes.
function harmonicFrames(data: Data, duration: number, bpm: number | null) {
  if (!bpm || data.frames.length < 16) return data.frames
  const groups = new Map<string, Data['frames']>()
  for (const frame of data.frames) {
    const cut = duration > 32 ? Math.floor(frame.seconds / 4) : 0
    const id = cut + '/' + Math.floor(((frame.seconds - cut * 4) * bpm) / 60)
    const cell = groups.get(id) ?? []
    cell.push(frame)
    groups.set(id, cell)
  }
  return Array.from(groups.values()).map((group) => {
    if (group.length < 2) return group[0]
    const bins = Array.from({ length: 12 }, () => [] as number[])
    for (const f of group) {
      const used = new Set<number>()
      for (const note of f.pitches) {
        if (!used.has(note % 12)) bins[note % 12].push(note)
        used.add(note % 12)
      }
    }
    const pcs = bins
      .map((p, pc) => ({ p, pc }))
      .filter((c) => c.p.length >= group.length * 0.4)
      .sort((a, b) => b.p.length - a.p.length)
      .slice(0, 6)
    if (pcs.length < 3) return group[Math.floor(group.length / 2)]
    const hist = bins.map((a, k) => (pcs.some((c) => c.pc === k) ? a.length ** 1.5 : 0))
    const pitches = pcs.map(({ p }) => p.sort((a, b) => a - b)[Math.floor(p.length / 2)])
    const estimated = recognize(hist, true)
    let chord = estimated && estimated.coverage >= 0.76 ? estimated.name : null
    // A sustained ninth can defeat the triad detector. Confirm both the
    // third and fifth and select the best-supported seventh underneath.
    for (const { pc } of pcs) {
      const has = (n: number) => hist[(pc + n) % 12] > 0
      if (!has(2) || !has(7) || !(has(3) || has(4)) || !(has(10) || has(11))) continue
      const reduced = hist.slice()
      reduced[(pc + 2) % 12] = 0
      const color = recognize(reduced, true)
      if (color && root(color.name) === pc && color.name.endsWith('7')) {
        chord = color.name
        break
      }
    }
    return {
      ...group[0],
      pitches,
      chord,
      confidence: chord ? Math.min(1, mean(pcs.map(({ p }) => p.length / group.length))) : 0,
    }
  })
}
function harmonyStats(data: Data, duration: number, bpm: number | null) {
  const frames = harmonicFrames(data, duration, bpm)
  const voiced = frames.filter((f) => f.pitches.length >= 3)
  const chords = voiced.filter((f) => f.chord)
  // Infer chord qualities before reducing frames to order-free statistics.
  // Prefer a complete quality over a subset and break inversions with the bass.
  const colors = voiced.map((f) => {
    const pcs = [...new Set([...f.pitches].sort((a, b) => a - b).map((n) => n % 12))]
    const matches = pcs.map((root) => {
      const has = (d: number) => pcs.includes((root + d) % 12)
      const seventh = has(7) && (has(3) || has(4)) && (has(10) || has(11))
      const quality = seventh
        ? has(3) && has(10)
          ? 'minor7'
          : has(11)
            ? 'major7'
            : 'dominant7'
        : !has(3) && !has(4) && has(7)
          ? has(2)
            ? 'sus2'
            : has(5)
              ? 'sus4'
              : null
          : null
      return { quality, ninth: seventh && has(2), score: seventh ? 4 + +has(2) : quality ? 3 : 0 }
    })
    return matches.sort((a, b) => b.score - a.score)[0]
  })
  const amount = (key: string) => share(colors, (c) => c.quality === key)
  const seventh = share(voiced, (f) => {
    if (f.chord?.endsWith('7')) return true
    const pcs = new Set(f.pitches.map((n) => n % 12))
    return [...pcs].some((root) => {
      const has = (d: number) => pcs.has((root + d) % 12)
      return (has(3) || has(4)) && has(7) && (has(10) || has(11))
    })
  })
  const edges = chords
    .slice(1)
    .filter(
      (f, i) =>
        chords[i].chord !== f.chord &&
        f.seconds - chords[i].seconds < Math.max(0.8, 72 / (bpm ?? 100)) &&
        (duration <= 32 || Math.floor(f.seconds / 4) === Math.floor(chords[i].seconds / 4)),
    )
  const changes = chords
    .slice(1)
    .flatMap((f, i) => (edges.includes(f) ? [(root(f.chord!) - root(chords[i].chord!) + 12) % 12] : []))
  // Conditional rates keep a dominant resolution distinct from an ordinary
  // fourth. Never record the starting key or ordered transitions.
  const valid = chords.slice(1).flatMap((f, i) => {
    const prior = chords[i],
      a = root(prior.chord!),
      b = root(f.chord!)
    if (!edges.includes(f) || a < 0 || b < 0 || a === b) return []
    const motion = mean(f.pitches.map((p) => Math.min(...prior.pitches.map((q) => Math.abs(q - p)))))
    return [{ interval: (b - a + 12) % 12, dominant: /^[A-G][#b♯♭]?7$/.test(prior.chord!), motion }]
  })
  const dominant = valid.filter((e) => e.dominant)
  // Analyze bass inversions and tonal color without retaining a root map.
  const key = data.audioKey
  const center = key && key.coverage >= 0.64 ? root(key.name) : -1
  const minor = key?.name.endsWith('minor')
  const degrees = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const clean = chords.filter((f) => f.confidence >= 0.38)
  const colorRates =
    clean.length >= 6
      ? {
          inversion: share(clean, (f) =>
            [3, 4, 5, 7, 10, 11].includes((Math.min(...f.pitches) - root(f.chord!) + 120) % 12),
          ),
          ...(center < 0
            ? {}
            : {
                borrowing: share(clean, (f) => {
                  const pc = (root(f.chord!) - center + 12) % 12
                  return !degrees.includes(pc) || (pc === 5 && /m7?$/.test(f.chord!) !== minor)
                }),
                applied: share(clean, (f) => {
                  const j = chords.indexOf(f)
                  const next = chords[j + 1]
                  return (
                    !!next &&
                    edges.includes(next) &&
                    /^[A-G][#b♯♭]?7$/.test(f.chord!) &&
                    (root(next.chord!) - root(f.chord!) + 12) % 12 === 5 &&
                    root(next.chord!) !== center
                  )
                }),
              }),
        }
      : {}
  // Sustained local pitch distributions, never retain the roots or their sequence.
  const global = new Set(frames.flatMap((f) => f.pitches.map((p) => p % 12)))
  const centers = Array.from({ length: 4 }, (_, i) => {
    const hist = Array(12).fill(0)
    for (const f of voiced) if (Math.floor((f.bar - 1) / 2) === i) for (const p of f.pitches) hist[p % 12]++
    return hist
  })
  const shifts = centers.slice(1).map((b, i) => {
    const a = centers[i],
      norm = Math.sqrt(a.reduce((v, p) => v + p * p, 0) * b.reduce((v, p) => v + p * p, 0))
    return norm ? 1 - a.reduce((v, p, j) => v + p * b[j], 0) / norm : 0
  })
  return {
    ...colorRates,
    ...(valid.length >= 2
      ? {
          fifths: share(valid, (e) => [5, 7].includes(e.interval)),
          seconds: share(valid, (e) => [1, 2, 10, 11].includes(e.interval)),
          thirds: share(valid, (e) => [3, 4, 8, 9].includes(e.interval)),
          smooth: share(valid, (e) => e.motion <= 2.5),
          ...(dominant.length ? { resolution: share(dominant, (e) => e.interval === 5) } : {}),
        }
      : {}),
    major7: amount('major7'),
    dominant7: amount('dominant7'),
    minor7: amount('minor7'),
    sus2: amount('sus2'),
    sus4: amount('sus4'),
    ninth: share(colors, (c) => c.ninth),
    hold: clamp((Math.min(32, duration) * (bpm ?? 100)) / (60 * 16 * (1 + edges.length))),
    confidence: clamp(chords.length / Math.max(3, frames.length)),
    seventh,
    extension: share(voiced, (f) => new Set(f.pitches.map((p) => p % 12)).size >= 5),
    minor: chords.length ? share(chords, (f) => /m7?$/.test(f.chord!)) : 0.5,
    rate: clamp((edges.length * 120) / (Math.min(32, duration) * (bpm ?? 100))),
    modulation: clamp(mean(shifts) * Math.max(0, global.size - 7) * 0.7),
    cadence: share(changes, (n) => n === 5),
  }
}

export function analyzeDetails(
  view: AudioBuffer,
  duration: number,
  energyByBin: number[],
  data: Data,
  fp: Fingerprint,
  profile: Profile,
  bpm: number | null,
  levels: number[],
  layout?: { start: number; span: number },
): Details {
  const harmony = harmonyStats(data, duration, bpm)
  const [sub, low, body] = fp.bands.map((b) => b.percent / 100)
  const x = view.getChannelData(0),
    y = view.getChannelData(1)
  const dt = view.duration / 8
  const windows = energyByBin.map((_, i) => {
    const energyAt = layout ? Math.floor(8 * layout.start + (i + 0.5) * layout.span) : i
    const energy = energyByBin[energyAt]
    const active = energy > 0.023
    const here = (t: number) => t >= dt * i && t < dt * (i + 1)
    const frames = fp.frames.filter((f) => here(f.time))
    const partials = data.frames.filter((f) => f.bar === i + 1)
    const pitches = partials.flatMap((f) => f.pitches)
    const attacks = data.onsets.filter(here)
    let power = 0,
      bottom = 0,
      air = 0,
      side = 0,
      sum = 0,
      peak = 0
    for (const f of frames)
      f.power.forEach((p, k) => {
        power += p
        if (fp.bins[k] <= 180) bottom += p
        if (fp.bins[k] >= 2000) air += p
      })
    for (let j = Math.floor((view.length * i) / 8); j < Math.floor((view.length * (i + 1)) / 8); j++) {
      side += (x[j] - y[j]) ** 2
      sum += x[j] ** 2 + y[j] ** 2
      peak = Math.max(peak, Math.abs(x[j]), Math.abs(y[j]))
    }
    const crest = peak / Math.sqrt(sum / (view.length / 4) || 1)
    const density = clamp(attacks.length / dt / 5.5)
    const bass = clamp(bottom / (power || 1))
    const bright = clamp((air / (power || 1)) * 4)
    const space = clamp(Math.sqrt(side / (sum || 1)))
    const register = pitches.length ? clamp((mean(pitches) - 32) / 54) : 0.5
    const drums = clamp(density * 0.8 + clamp((crest - 2.5) / 6) * 0.55)
    const melody = share(partials, (f) => f.pitches.some((m) => m >= 55))
    const chords = share(partials, (f) => f.pitches.length >= 3)
    return { active, energy, density, bass, bright, space, register, drums, melody, chords }
  })
  // Texture and harmonic evidence come from the sounding windows. Map
  // them back to the file's bins only for structure and passage decisions.
  const live = windows.filter((r) => r.active)
  const raw = layout
    ? energyByBin.map((level, i) => {
        const j = Math.floor((i + 0.5 - 8 * layout.start) / layout.span)
        return { ...windows[Math.min(7, Math.max(0, j))], active: level > 0.023, energy: level }
      })
    : windows
  const avg = (f: (r: (typeof raw)[number]) => number) => mean(live.map(f))
  const sustain = clamp(
    clamp((14 - profile.crest) / 10) * 0.36 +
      avg((r) => r.chords) * 0.3 +
      (1 - avg((r) => r.density)) * 0.19 +
      avg((r) => r.melody) * 0.15,
  )
  const transient = avg((r) => r.drums)
  const width = avg((r) => r.space)
  const poly = avg((r) => r.chords)
  const air = avg((r) => r.bright)
  const spectralMotion = avg((r) => Math.abs(r.bright - air))
  const tonal = share(data.frames, (f) => f.pitches.some((n) => n >= 50 && n <= 90))
  const palette = {
    drums: transient,
    bass: clamp((low + sub) * 2.4 + share(data.frames, (f) => f.pitches.some((n) => n < 49)) * 0.32),
    keys: clamp(0.55 * poly + 0.23 * tonal + 0.22 * (1 - sustain)),
    strings: clamp(poly * 0.32 + sustain * 0.51 + width * 0.31),
    guitar: clamp(0.14 * body + 0.37 * air + 0.26 * transient + 0.24 * spectralMotion + 0.17 * (1 - poly)),
    synth: clamp(1.2 * sub + 0.25 * air + 0.32 * (1 - spectralMotion) * (1 - poly) + 0.2 * width),
    winds: clamp(tonal * (1 - poly) * sustain + 0.21 * width),
    register: avg((r) => r.register),
    sustain,
  }
  // These are matching targets, not estimates of an exact signal chain.
  const mix = {
    sub,
    low,
    body,
    space: clamp(0.6 * width + 0.4 * clamp(((data.decayRetention ?? 0.5) - 0.72) * 3) * sustain),
    compression: clamp((14 - profile.crest) / 11),
    drive: clamp(body * 0.23 + air * 0.43 + transient * 0.21 + profile.motion / 160),
  }
  const distance = (a: (typeof raw)[number], b: (typeof raw)[number]) =>
    Math.abs(a.energy - b.energy) * 0.32 +
    Math.abs(a.density - b.density) * 0.2 +
    Math.abs(a.bass - b.bass) * 0.14 +
    Math.abs(a.bright - b.bright) * 0.12 +
    Math.abs(a.chords - b.chords) * 0.12 +
    Math.abs(a.register - b.register) * 0.1
  const peak = raw.reduce(
    (best, r, i) => (r.energy + 0.35 * r.density > raw[best].energy + 0.35 * raw[best].density ? i : best),
    0,
  )
  const form: Details['form'] = raw.map((row, i) => {
    const { active, energy, ...features } = row
    const change = i ? clamp(distance(row, raw[i - 1]) * 3) : 0
    const repeat =
      active && change > 0.24
        ? raw.findIndex((r, j) => r.active && j + 1 < i && distance(row, r) < 0.082)
        : -1
    const diff = energy - (raw[i - 1]?.energy ?? 0)
    return {
      ...features,
      change,
      repeat,
      role: !active
        ? 'rest'
        : repeat >= 0
          ? 'return'
          : i === 0
            ? 'opening'
            : peak === i
              ? 'peak'
              : diff > 0.17
                ? 'build'
                : diff < -0.22
                  ? 'break'
                  : i === 7
                    ? 'outro'
                    : 'flow',
    }
  })
  // Locate changes at 1/64 resolution. Smooth over attacks, then suppress
  // adjacent peaks before assigning texture and return links to real spans.
  const rms = (a: number[]) => Math.sqrt(mean(a.map((x) => x * x)))
  const novelty = levels.map((_, i) => {
    const a = rms(levels.slice(Math.max(0, i - 4), i)),
      b = rms(levels.slice(i, i + 4))
    const spectral = i % 8 === 0 ? form[i / 8].change : 0
    return { i, value: Math.abs(a - b) + 0.42 * spectral + (a < 0.023 !== b < 0.023 ? 0.48 : 0) }
  })
  const cuts = [0, 64]
  for (const { i, value } of novelty.sort((a, b) => b.value - a.value)) {
    if (cuts.length >= 17 || value < 0.28) break
    if (cuts.every((k) => Math.abs(k - i) >= 3)) cuts.push(i)
  }
  cuts.sort((a, b) => a - b)
  const sections: Passage[] = []
  for (let k = 0; k < cuts.length - 1; k++) {
    const a = cuts[k],
      b = cuts[k + 1],
      energy = clamp(rms(levels.slice(a, b)))
    const group = levels.slice(a, b).map((_, j) => raw[Math.floor((a + j) / 8)])
    const avg = (key: keyof (typeof raw)[number]) => clamp(mean(group.map((f) => Number(f[key]))))
    const features = {
      density: avg('density'),
      drums: avg('drums'),
      bass: avg('bass'),
      register: avg('register'),
      melody: avg('melody'),
      chords: avg('chords'),
      space: avg('space'),
      bright: avg('bright'),
    }
    const row = { ...features, active: energy >= 0.023, energy }
    const last = sections[k - 1]
    const delta = energy - (last?.energy ?? 0)
    const repeat =
      energy >= 0.023
        ? sections.findIndex(
            (other, j) =>
              j + 1 < k && other.energy >= 0.023 && distance(row, { ...other, active: true }) < 0.08,
          )
        : -1
    const color =
      sub > 0.2 && features.drums > 0.25
        ? 'synth'
        : features.chords > 0.46 && features.space > 0.36
          ? 'strings'
          : features.bright > 0.5 && features.drums > 0.28
            ? 'guitar'
            : features.melody > 0.52 && features.chords < 0.18
              ? 'winds'
              : features.bass > 0.48 && features.drums > 0.28
                ? 'synth'
                : 'keys'
    const role =
      energy < 0.023
        ? 'rest'
        : !k
          ? 'opening'
          : repeat >= 0
            ? 'return'
            : energy > 0.86
              ? 'peak'
              : delta > 0.16
                ? 'build'
                : delta < -0.19
                  ? 'break'
                  : k === cuts.length - 2
                    ? 'outro'
                    : 'flow'
    sections.push({
      ...features,
      start: a / 64,
      energy,
      role,
      color,
      repeat,
      change: last ? clamp(3 * distance(row, { ...last, active: true })) : 0,
    })
  }
  return { harmony, palette, mix, form, sections, tone: { width: clamp(profile.width * 2), body, sub } }
}

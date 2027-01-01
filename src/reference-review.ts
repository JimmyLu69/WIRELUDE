import { sampleSession, type SampleProgress } from './sample-stream.ts'
import { barEnergy, unmetered } from './reference-arrange.ts'
import { conflicts, shortlist, screen, writing } from './reference-selection.ts'
import type { MotifIndex } from './reference-distance.ts'
import { backingOptions, leadOptions } from './reference-voices.ts'
import { sourceNotes, type Lane } from './production.ts'
import { applyEdits } from './core.ts'
import { conductor } from './conductor.ts'
import { renderSong } from './song-render.ts'
import { bound, describeReference, type Style } from './reference-style.ts'
import { openStyle, referenceSketch, restoreTake, type Direction } from './reference-sketch.ts'
import { mean } from './reference-rhythm.ts'
import type { Project } from './types.ts'

type Sketch = ReturnType<typeof referenceSketch> & {
  alternatives?: { seed: number; repairs: number; repairBacking?: boolean }[]
}
const similarity = (errors: number[]) => Math.round(100 * (1 - bound(mean(errors.map(Math.abs)))))
type Axis = 'rhythm' | 'harmony' | 'tone' | 'structure' | 'dynamics' | 'mix'
const gap = (a: number[], b: number[]) => mean(a.map((v, i) => Math.abs(v - b[i])))
// Each requested trait has a separate availability test. During an audition
// the baseline and challenger can be scored on the exact intersection.
export function compareStyles(target: Style, measured: Style, common: Style[] = []) {
  const errors: Record<Axis, number[]> = {
    rhythm: [],
    harmony: [],
    tone: [],
    structure: [],
    dynamics: [],
    mix: [],
  }
  let wanted = 0,
    available = 0
  function metric<T>(
    axis: Axis,
    read: (s: Style) => T | undefined | null,
    distance: (a: T, b: T) => number,
    weight = 1,
  ) {
    const a = read(target)
    if (a == null) return
    wanted += weight
    const b = read(measured)
    if (b == null || common.some((s) => read(s) == null)) return
    available += weight
    errors[axis].push(Math.abs(distance(a, b)))
  }
  const scalar = (axis: Axis, read: (s: Style) => number | undefined, scale = 1) =>
    metric(axis, read, (a, b) => scale * (a - b))
  metric(
    'rhythm',
    (s) => s.bpm,
    (a, b) => Math.min(1, Math.abs(Math.log2(a / b))),
  )
  scalar('rhythm', (s) => (s.bpm ? s.syncopation : undefined))
  scalar('rhythm', (s) => s.activity)
  metric(
    'rhythm',
    (s) => s.rhythm?.speed,
    (a, b) => 4 * gap(a, b),
  )
  const pulse = (s: Style) => (s.rhythm?.accents.some(Boolean) ? s.rhythm : undefined)
  metric(
    'rhythm',
    (s) => pulse(s)?.accents,
    (a, b) => 2 * gap(a, b),
  )
  scalar('rhythm', (s) => pulse(s)?.swing, 4)
  scalar('rhythm', (s) => pulse(s)?.triplet)
  metric(
    'rhythm',
    (s) => pulse(s)?.division,
    (a, b) => +(a !== b),
  )
  metric(
    'rhythm',
    (s) => (s.rhythm && (s.rhythm.manualMeter || s.rhythm.certainty > 0.24) ? s.rhythm.meter : undefined),
    (a, b) => +(a !== b),
  )
  const feel = (s: Style) => (s.rhythm?.feel?.weights.some(Boolean) ? s.rhythm.feel : undefined)
  metric('rhythm', (s) => feel(s)?.weights, gap)
  metric(
    'rhythm',
    (s) => feel(s)?.offsets,
    (a, b) => 5 * gap(a, b),
  )
  scalar('rhythm', (s) => s.rhythm?.feel?.bassDelay, 5)
  for (const k of [
    'bassMotion',
    'offbeat',
    'pulse',
    'kit',
    'lock',
    'shuffle',
    'texture',
    'reply',
    'layers',
    'sustain',
    'bassLag',
    'lowGate',
    'kitAccent',
    'airGate',
    'spread',
    'swell',
    'breath',
  ] as const) {
    const axis: Axis =
      k === 'swell' || k === 'kitAccent'
        ? 'dynamics'
        : k === 'spread'
          ? 'harmony'
          : ['texture', 'reply', 'layers', 'sustain', 'breath', 'airGate'].includes(k)
            ? 'tone'
            : 'rhythm'
    const part: number[] = []
    for (let i = 0; i < 8; i++) {
      const read = (s: Style) => s.detail?.backing?.[i]?.[k]
      const a = read(target),
        b = read(measured)
      if (a == null) continue
      wanted += 1 / 8
      if (b == null || common.some((s) => read(s) == null)) continue
      available += 1 / 8
      part.push(Math.abs(a - b))
    }
    if (part.length) errors[axis].push(mean(part))
  }
  scalar('harmony', (s) => s.minor)
  scalar('harmony', (s) => s.detail?.harmony.minor)
  for (const k of [
    'seventh',
    'extension',
    'rate',
    'modulation',
    'cadence',
    'seconds',
    'thirds',
    'fifths',
    'smooth',
    'resolution',
    'inversion',
    'borrowing',
    'applied',
  ] as const)
    scalar('harmony', (s) => s.detail?.harmony[k])
  const colorStart = errors.harmony.length
  for (const k of ['major7', 'dominant7', 'minor7', 'sus2', 'sus4', 'ninth', 'hold'] as const)
    scalar('harmony', (s) => s.detail?.harmony[k])
  const colors = errors.harmony.splice(colorStart)
  if (colors.length)
    errors.harmony.push(
      Math.min(
        1,
        colors.reduce((a, b) => a + b, 0),
      ),
    )
  scalar('tone', (s) => s.bass)
  scalar('tone', (s) => s.bright)
  for (const k of [
    'sustain',
    'drums',
    'register',
    'keys',
    'bass',
    'strings',
    'winds',
    'guitar',
    'synth',
  ] as const)
    scalar('tone', (s) => s.detail?.palette[k])
  for (const k of ['motion', 'short', 'center'] as const)
    metric('tone', (s) => s.detail?.lines?.map((x) => x[k]), gap)
  for (const k of ['center', 'motion', 'span', 'leaps', 'short', 'turns', 'burst'] as const)
    scalar('tone', (s) => s.detail?.phrasing?.[k])
  for (const k of ['hollow', 'brilliance', 'decay', 'lowPulse'] as const)
    scalar('tone', (s) => s.detail?.color?.[k])
  for (const k of ['separation', 'slide', 'vibrato', 'rake', 'accent'] as const)
    scalar('tone', (s) => s.detail?.expression?.[k])
  // Equal-length bins and detected passages are complementary. Compare
  // role occupancy at normalized positions, not by passage array index.
  type Bin = NonNullable<Style['detail']>['form'][number]
  const occupancy = (a: Bin, b: Bin) =>
    mean(
      (['density', 'drums', 'bass', 'melody', 'chords', 'register'] as const).map((k) =>
        Math.abs(a[k] - b[k]),
      ),
    )
  metric(
    'structure',
    (s) => s.detail?.form,
    (a, b) => mean(a.map((x, i) => occupancy(x, b[i]))),
  )
  metric('structure', (s) => s.energy, gap)
  metric(
    'structure',
    (s) => s.energy,
    (a, b) => mean(a.map((e, i) => +(e < 0.023 !== b[i] < 0.023))),
  )
  metric(
    'structure',
    (s) => s.detail?.form,
    (a, b) =>
      2 *
      mean(
        a.map(
          (f, i) =>
            0.3 * +(f.role !== b[i].role) +
            0.35 * +(f.repeat !== b[i].repeat) +
            0.35 * Math.abs(f.change - b[i].change),
        ),
      ),
  )
  metric(
    'structure',
    (s) => s.detail?.sections,
    (a, b) =>
      mean(
        Array.from({ length: 32 }, (_, i) => {
          const u = a.findLast((p) => p.start <= i / 32)!,
            v = b.findLast((p) => p.start <= i / 32)!
          return (
            0.28 * +(u.role !== v.role) +
            0.25 * +(u.color !== v.color) +
            0.22 * Math.abs(u.energy - v.energy) +
            0.25 * occupancy(u, v)
          )
        }),
      ),
  )
  scalar('dynamics', (s) => s.contrast)
  scalar('dynamics', (s) => s.detail?.mix.compression)
  scalar('mix', (s) => s.width)
  for (const k of ['space', 'drive', 'sub', 'body', 'low'] as const) scalar('mix', (s) => s.detail?.mix[k])
  const components = Object.fromEntries(
    Object.entries(errors).map(([axis, values]) => [axis, similarity(values)]),
  ) as Record<Axis, number>
  // A beat, instrument or articulation disagreement cannot disappear
  // altogether in the rounded display of the component means.
  const raw = Number(
    mean(
      Object.values(errors).map((v) => (v.length ? 100 * (1 - bound(mean(v.map(Math.abs)))) : 100)),
    ).toFixed(2),
  )
  const coverage = Number(((100 * available) / wanted).toFixed(2))
  const ref = target.detail,
    obs = measured.detail
  const confidence = Math.round(
    100 *
      mean([
        Math.min(target.confidence, measured.confidence),
        ...(ref && obs ? [Math.min(ref.harmony.confidence, obs.harmony.confidence)] : []),
        ...(ref?.phrasing && obs?.phrasing ? [Math.min(ref.phrasing.clarity, obs.phrasing.clarity)] : []),
      ]),
  )
  return { components, raw, coverage, confidence, score: Number(((raw * coverage) / 100).toFixed(2)) }
}

function excerpt(project: Project, style: Style, center: number, seconds: number) {
  const timeline = project.production!.timeline!
  const clock = conductor(timeline, project.bpm)
  const rate = 24000
  const span = Math.round(rate * clock.duration)
  const frames = Math.min(span, Math.round(rate * seconds))
  const section = (i: number) => clock.at(clock.markers[(i * timeline.bars) / 8]?.start ?? clock.span)
  const start = Math.round(
    Math.max(0, Math.min(span - frames, ((section(center) + section(center + 1)) * rate) / 2 - frames / 2)),
  )
  const bins = Array.from({ length: 8 }, (_, i) => {
    const time = (start + ((i + 0.5) * frames) / 8) / rate
    return Math.floor((clock.barAt(clock.step(time)) * 8) / timeline.bars)
  })
  const energy = bins.map((i) => style.energy[i])
  const target = {
    ...style,
    energy,
    rhythm: style.rhythm ? { ...style.rhythm, speed: bins.map((i) => style.rhythm!.speed[i]) } : undefined,
    detail: style.detail
      ? {
          ...style.detail,
          form: bins.map((i) => style.detail!.form[i]),
          sections: undefined,
          lines: style.detail.lines && bins.map((i) => style.detail!.lines![i]),
          backing: style.detail.backing && bins.map((i) => style.detail!.backing![i]),
        }
      : undefined,
  }
  if (target.bpm && style.rhythm)
    target.bpm = Math.round(target.bpm * mean(bins.map((i) => style.rhythm!.speed[i])))
  return {
    target,
    opts: { rate, window: { start, frames, mix: true } },
    seconds: frames / rate,
    start: start / rate,
  }
}
// Independently compare the playing of each part on matched audio
// excerpts. Missing measurements are unknown, not a perfect match.
export function ensembleMatch(target: Style, heard: Style) {
  type Feature = keyof NonNullable<NonNullable<Style['detail']>['backing']>[number]
  function role(keys: Feature[]) {
    const distances: number[] = []
    for (let i = 0; i < 8; i++)
      for (const k of keys) {
        const a = target.detail?.backing?.[i]?.[k],
          b = heard.detail?.backing?.[i]?.[k]
        if (a != null && b != null) distances.push(Math.abs(a - b))
      }
    return distances.length ? similarity(distances) : null
  }
  return {
    drums: role(['kit', 'kitAccent', 'airGate', 'shuffle']),
    bass: role(['bassMotion', 'bassLag', 'lowGate', 'offbeat', 'lock', 'pulse']),
    lead: role(['breath', 'reply', 'hammer', 'bow', 'reed']),
    harmony: role(['texture', 'layers', 'sustain', 'spread', 'turnover', 'contrary']),
    dynamics: role(['swell']),
  }
}
export function passages(project: Project, style: Style) {
  const loud = style.energy.indexOf(Math.max(...style.energy))
  const other = style.energy
    .map((v, i) => ({ i, v }))
    .filter(({ i, v }) => Math.abs(i - loud) > 1 && v > 0.09 && style.detail?.form[i].role !== 'rest')
    .sort((a, b) => a.v - b.v)[0]
  // Three complete accent cycles plus a margin for a partial beat.
  const duration = (i: number) => {
    const beats = style.rhythm?.meter === '3/4' ? 9 : style.rhythm?.meter === '6/8' ? 7 : 12
    return Math.max(
      3,
      Math.min(9, ((beats + 0.5) * 60) / ((style.bpm ?? project.bpm) * (style.rhythm?.speed[i] ?? 1))),
    )
  }
  if (project.production!.timeline!.bars >= 16) {
    const active = style.energy.flatMap((e, i) =>
      e > 0.09 && style.detail?.form[i].role !== 'rest' ? [i] : [],
    )
    const reprise = active.findLast(
      (i) => (style.detail?.form[i].repeat ?? -1) >= 0 || style.detail?.form[i].role === 'return',
    )
    const sections: ReturnType<typeof excerpt>[] = []
    for (const i of new Set([loud, active[0], reprise ?? active.at(-1), other?.i])) {
      if (i == null) continue
      const cut = excerpt(project, style, i, duration(i))
      if (sections.every((x) => cut.start + cut.seconds <= x.start || x.start + x.seconds <= cut.start))
        sections.push(cut)
      if (sections.length === 3) break
    }
    if (sections.length > 1) return sections
  }
  if (other && style.energy[loud] - other.v > 0.19) {
    const a = excerpt(project, style, loud, duration(loud)),
      b = excerpt(project, style, other.i, duration(other.i))
    if (a.start + a.seconds <= b.start || b.start + b.seconds <= a.start) return [a, b]
  }
  return [excerpt(project, style, loud, Math.max(6, duration(loud)))]
}
// The score pass reads the full arrangement without rendering its audio.
export function inspectScore(p: Project, target: Style) {
  const timeline = p.production!.timeline!,
    clock = conductor(timeline, p.bpm)
  const free = unmetered(target)
  const bars = Array.from({ length: timeline.bars }, () => ({
    chordAttacks: new Set<number>(),
    sounding: [] as [number, number][],
    drums: 0,
    melody: 0,
    bass: 0,
    pad: 0,
    extra: 0,
    power: 0,
  }))
  for (const [i, l] of timeline.lanes.entries())
    for (const c of l.clips)
      for (const n of sourceNotes(p, l, c)) {
        const b = bars[clock.barAt(c.at + n.step)]
        if (!b) continue
        const part =
          l.musicalRole === 'melody'
            ? 'melody'
            : i > 3
              ? 'extra'
              : l.from === 'lead'
                ? 'melody'
                : (l.from ?? 'extra')
        b[part]++
        if (part === 'pad') b.chordAttacks.add(c.at + n.step)
        if (part === 'melody') {
          const start = c.at + n.step,
            end = start + n.length
          for (let j = clock.barAt(start); j < bars.length && clock.markers[j].start < end; j++)
            bars[j].sounding.push([start, end])
        }
        b.power += n.velocity * n.velocity
      }
  const peak = Math.max(1e-7, ...bars.map((b) => b.power))
  const errors = bars.map((b, i) => {
    const t = (i + 0.5) / bars.length,
      j = Math.floor(t * 8)
    const span = target.detail?.sections?.findLast((s) => s.start <= t)
    const f = span ?? target.detail?.form[j]
    const energy = barEnergy(target, i, bars.length, span)
    const silence = energy < 0.023
    const roles = f
      ? [
          !free && f.drums > 0.12,
          (!free || target.bass >= 0.22) && f.bass > 0.015,
          f.melody > 0.16,
          f.chords > 0.26,
        ]
      : []
    const active = [b.drums, b.bass, b.melody, b.pad]
    const layers = mean(roles.map((r, k) => +((r && !silence) !== active[k] > 0)))
    const marker = clock.markers[i]
    const beats = marker.unit === 8 ? marker.beats / 3 : marker.beats
    const perBeat = [
      b.drums / (4 * beats),
      b.bass / beats,
      b.melody / (2 * beats),
      b.chordAttacks.size / beats,
    ]
    const habits = target.detail?.lines?.[j] ?? target.detail?.phrasing
    const expected = [
      f?.density ?? target.activity,
      target.detail?.backing?.[j]?.bassMotion ?? 0.6,
      habits ? 0.18 + 0.46 * habits.motion + 0.22 * habits.short : target.activity,
      1 / beats + (target.detail?.harmony.rate ?? 0) * 0.25,
    ]
    const density = perBeat.map((v, k) =>
      Math.abs(bound(v) - (silence || (roles.length && !roles[k]) ? 0 : expected[k])),
    )
    if (habits && roles[2] && !silence) {
      // Overlapping grace notes occupy the same instant. Clip sustained
      // notes to each bar before measuring the space between gestures.
      let through = marker.start,
        occupied = 0
      for (const [start, end] of b.sounding.sort((a, b) => a[0] - b[0])) {
        occupied += Math.max(0, Math.min(marker.end, end) - Math.max(through, start))
        through = Math.max(through, end)
      }
      density.push(Math.abs(occupied / (marker.end - marker.start) - (0.9 - 0.45 * habits.short)))
    }
    return {
      form: Math.abs(energy - Math.sqrt(b.power / peak)),
      layers,
      density: mean(density),
      notes: active.reduce((v, n) => v + n, 0) + b.extra,
    }
  })
  return {
    meterMatches:
      !target.rhythm?.manualMeter ||
      clock.markers.every((m) => m.beats + '/' + m.unit === target.rhythm!.meter),
    bars: bars.length,
    notes: errors.reduce((a, b) => a + b.notes, 0),
    form: similarity(errors.map((e) => e.form)),
    entries: similarity(errors.map((e) => e.layers)),
    density: similarity(errors.map((e) => e.density)),
  }
}
const changes = [
  'pocket',
  'harmony',
  'melody',
  'orchestration',
  'bass',
  'width',
  'bright',
  'activity',
  'contrast',
  'headroom',
] as const
export type Correction = (typeof changes)[number] | 'candidate' | 'timbre' | 'balance'
type Move = Exclude<Correction, 'headroom' | 'candidate' | 'timbre' | 'balance'>
export function discrepancy(k: Move, target: Style, measured: Style) {
  const a = target.detail,
    b = measured.detail
  if (k === 'pocket') {
    const errors =
      a?.backing?.flatMap((v, i) => {
        const y = b?.backing?.[i]
        return v.bassLag != null && y?.bassLag != null && (v.lock ?? 0) > 0.3 && (y.lock ?? 0) > 0.3
          ? [v.bassLag - y.bassLag]
          : []
      }) ?? []
    return errors.length >= 3 ? mean(errors) : 0
  }
  if (k === 'harmony')
    return a && b && a.harmony.confidence > 0.18 ? a.harmony.seventh - b.harmony.seventh : 0
  if (k === 'melody')
    return a && b ? mean(a.form.map((f) => f.melody)) - mean(b.form.map((f) => f.melody)) : 0
  if (k === 'orchestration') return a && b ? a.palette.sustain - b.palette.sustain : 0
  return target[k] - measured[k]
}
export function correction(k: Move, windows: { target: Style; measured: Style }[]) {
  const values = windows.map((w) => discrepancy(k, w.target, w.measured))
  const opposite = values.some((v) => v > 0.035) && values.some((v) => v < -0.035)
  if (opposite) {
    if (!['harmony', 'melody', 'activity', 'pocket'].includes(k)) return { kind: k, delta: 0 }
    const local = values.findIndex((v) => Math.abs(v) === Math.max(...values.map(Math.abs)))
    return { kind: k, delta: values[local], local }
  }
  return { kind: k, delta: mean(values) }
}
export function adjust(
  sketch: Sketch,
  kind: Exclude<Correction, 'candidate' | 'timbre' | 'balance'>,
  delta: number,
  target: Style,
  region?: { start: number; seconds: number },
) {
  const result = structuredClone(sketch)
  const prod = result.edits.find((e) => e.op === 'production')!.value!
  const lanes = prod.timeline!.lanes
  const size = Math.max(-1, Math.min(1, delta * 1.6))
  if (kind === 'pocket') {
    const clock = conductor(prod.timeline!, sketch.bpm)
    const low = lanes.find((l) => l.from === 'bass')!
    for (const [i, c] of low.clips.entries()) {
      const line = c.localNotes ? c.notes : sketch.phrases[i].bass
      c.notes = line.map((n, j) => {
        const bar = clock.markers[clock.barAt(c.at + n.step)]
        if (
          region &&
          (clock.at(bar.start) >= region.start + region.seconds || clock.at(bar.end) <= region.start)
        )
          return n
        const left = Math.max(bar.start - c.at, j ? line[j - 1].step + 0.02 : 0)
        const right = Math.min(bar.end - c.at - 0.1, (line[j + 1]?.step ?? c.length) - 0.02)
        if (left > right) return n
        const step = Math.max(left, Math.min(right, n.step + size * 0.22))
        return { ...n, step, length: Math.min(n.length, bar.end - c.at - step) }
      })
      c.localNotes = true
    }
    return result
  }
  if (kind === 'harmony' && target.detail) {
    // Color the sounding voicing in place. Never reroll the progression,
    // displace a bass anchor, or add a semitone against a sustained voice.
    const clock = conductor(prod.timeline!, sketch.bpm)
    const h = target.detail.harmony
    const pad = lanes.find((l) => l.from === 'pad')!
    for (const [i, c] of pad.clips.entries()) {
      const source = c.localNotes ? c.notes : sketch.phrases[i].pad
      const groups = new Map<number, typeof source>()
      for (const n of source) {
        const group = groups.get(n.step) ?? []
        group.push(n)
        groups.set(n.step, group)
      }
      const supporting = lanes
        .filter((l) => l !== pad && l.from !== 'drums')
        .flatMap((l) => {
          const clip = l.clips[i]
          return !clip ? [] : clip.localNotes ? clip.notes : sketch.phrases[i][l.from!]
        })
      const colored = [...groups.values()].flatMap((group) => {
        if (group.length < 3 || !size) return group
        const [base, , third] = group
        const b = clock.markers[clock.barAt(c.at + base.step)]
        if (region && (clock.at(b.start) >= region.start + region.seconds || clock.at(b.end) <= region.start))
          return group
        const present = supporting.filter(
          (n) => n.step < base.step + third.length && n.step + n.length > base.step,
        )
        const use = ((Math.imul(1 + b.bar, 0x9e3779b1) + sketch.seed) >>> 0) / 2 ** 32
        if (use > Math.min(1, Math.abs(size) * 1.75)) return group
        if (size < 0)
          return group.filter((n, k) => k < 3 || present.some((v) => v.pitch % 12 === n.pitch % 12))
        if (group.length >= 5) return group
        const seventh = (h.major7 ?? 0) > (h.dominant7 ?? 0) + (h.minor7 ?? 0) ? 11 : 10
        let pitch = base.pitch + (group.length === 3 ? seventh : 14)
        while (pitch < group.at(-1)!.pitch) pitch += 12
        if (
          pitch > 84 ||
          group.some((n) => n.pitch % 12 === pitch % 12) ||
          present.some((n) => n.length > 1.5 && [1, 11].includes((n.pitch - pitch + 120) % 12))
        )
          return group
        return [...group, { ...third, pitch, velocity: third.velocity * 0.84 }]
      })
      c.localNotes = true
      c.notes = colored
      result.phrases[i].pad = colored.map((n) => ({
        ...n,
        step: Math.round(n.step),
        length: Math.max(1, Math.round(n.length)),
      }))
    }
    result.notes.pad = result.phrases[0].pad
    for (const e of result.edits) if (e.op === 'replace' && e.track === 'pad') e.notes = result.notes.pad
    return result
  }
  if (['melody', 'activity', 'orchestration'].includes(kind) && target.detail && target.rhythm) {
    if (kind === 'activity' && unmetered(target)) return result
    const profile = structuredClone(target)
    if (kind === 'activity' || kind === 'melody') {
      profile.activity = bound(profile.activity + size)
      for (const f of [...profile.detail!.form, ...(profile.detail!.sections ?? [])]) {
        f.density = bound(f.density + size)
        if (kind === 'melody') f.melody = bound(f.melody + size)
      }
      if (kind === 'activity' && size < 0 && profile.rhythm!.division === 4) profile.rhythm!.division = 2
    }
    const dir =
      kind === 'orchestration' || kind === 'activity' ? (size > 0 ? 'driving' : 'sparse') : sketch.direction
    const next = referenceSketch(profile, sketch.seed, dir, sketch.bars, sketch.repairs, sketch.repairBacking)
    const other = next.edits.find((e) => e.op === 'production')!.value!.timeline!.lanes
    if (kind === 'orchestration') {
      lanes.splice(4, lanes.length - 4, ...other.slice(4))
      result.instruments = lanes.map((l) => l.source)
    } else {
      const part = kind === 'melody' ? 'lead' : 'drums'
      const original = lanes.find((l) => l.from === part)!
      const replacement = other.find((l) => l.from === part)!
      if (region) {
        const clock = conductor(prod.timeline!, sketch.bpm)
        const inside = (at: number) => {
          const b = clock.markers[clock.barAt(at)]
          return clock.at(b.start) < region.start + region.seconds && clock.at(b.end) > region.start
        }
        for (const [i, clip] of replacement.clips.entries()) {
          const old = original.clips[i]
          const combine = (a: typeof clip.notes, b: typeof clip.notes) =>
            [
              ...a.filter((n) => !inside(clip.at + n.step)),
              ...b.filter((n) => inside(clip.at + n.step)),
            ].sort((u, v) => u.step - v.step)
          clip.notes = combine(
            old.localNotes ? old.notes : sketch.phrases[i][part],
            clip.localNotes ? clip.notes : next.phrases[i][part],
          )
          clip.localNotes = true
          next.phrases[i][part] = combine(sketch.phrases[i][part], next.phrases[i][part])
        }
        next.notes[part] = next.phrases[0][part]
      }
      original.clips = replacement.clips
      result.phrases.forEach((phrase, i) => {
        phrase[part] = next.phrases[i][part]
      })
      result.notes[part] = next.notes[part]
      for (const edit of result.edits)
        if (edit.op === 'replace' && edit.track === part) edit.notes = next.notes[part]
    }
    return result
  }
  for (const l of lanes) {
    if (kind === 'bass' && l.from === 'bass') l.volume *= 1 + 0.35 * size
    if (kind === 'activity' && l.from === 'drums') l.volume *= 1 + 0.32 * size
    if (kind === 'width' && l.from !== 'bass' && l.from !== 'drums') {
      l.pan = Math.max(-0.86, Math.min(0.86, l.pan * (1 + 0.6 * size)))
      l.room = bound(l.room + 0.13 * size)
    }
    if (kind === 'headroom') l.volume *= delta
  }
  if (kind === 'bright')
    prod.master.push({ kind: 'equalizer', frequency: 3400, gain: size * 4, q: 0.75, amount: 0.8 })
  if (kind === 'contrast') {
    const compressor = prod.master.find((f) => f.kind === 'compressor')
    if (!compressor && size < 0) prod.master.push({ kind: 'compressor', amount: -size * 0.38 })
    else
      for (const l of lanes)
        for (const f of l.chain) if (f.kind === 'compressor') f.amount = bound(f.amount - 0.25 * size)
  }
  return result
}

// Accumulate channel power at the existing post-lane/pre-bus tap.
// Retain numbers only. A missing part must not drive a mix correction.
type Stem = 'drums' | 'bass' | 'lead' | 'harmony'
function stemRole(l: Lane): Stem {
  return l.from === 'bass' || l.from === 'drums'
    ? l.from
    : l.musicalRole === 'melody' || (l.from === 'lead' && !l.musicalRole)
      ? 'lead'
      : 'harmony'
}
type Reading = { target: Style; measured: Style; stems: Record<Stem, number | null> }
// The reference is a mix. Compare activity cues, never pretend to know its
// isolated levels. A measured, audible output stem is required to act.
export function roleErrors({ target, measured, stems }: Reading) {
  function error(role: Stem) {
    if (stems[role] == null || !target.detail || !measured.detail) return null
    const key =
      role === 'harmony' ? 'chords' : role === 'lead' ? 'melody' : role === 'bass' ? 'bass' : 'drums'
    const diff =
      role === 'bass'
        ? target.bass - measured.bass
        : mean(target.detail.form.map((x, i) => x[key] - measured.detail!.form[i][key]))
    return Number(diff.toFixed(4))
  }
  return { lead: error('lead'), bass: error('bass'), drums: error('drums'), harmony: error('harmony') }
}
function regionalBalance(windows: Reading[]) {
  if (windows.length < 2) return
  const errors = windows.map(roleErrors)
  const roles: Stem[] = ['lead', 'harmony', 'drums', 'bass']
  return errors
    .flatMap((row, local) =>
      roles.flatMap((role) => {
        const delta = row[role]
        if (
          delta == null ||
          Math.abs(delta) < 0.105 ||
          !errors.some((x) => x[role] != null && Math.abs(x[role]! - delta) > 0.09)
        )
          return []
        return [{ role, local, delta, db: Math.max(-2.5, Math.min(2.5, delta * 8)) }]
      }),
    )
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
}
export function trimPassage(
  sketch: Sketch,
  role: Stem,
  db: number,
  region: { start: number; seconds: number },
) {
  const copy = structuredClone(sketch)
  const song = copy.edits.find((e) => e.op === 'production')!.value!.timeline!
  const clock = conductor(song, copy.bpm)
  let touched = 0
  for (const lane of song.lanes) {
    if (!lane.from || lane.locked || lane.frozen || lane.mute || stemRole(lane) !== role) continue
    for (const [index, c] of lane.clips.entries()) {
      const notes = c.localNotes || c.notes.length ? c.notes : copy.phrases[index][lane.from]
      let changed = false
      const adjusted = notes.map((n) => {
        const at = clock.at(c.at + n.step)
        if (at < region.start || at >= region.start + region.seconds) return n
        touched++
        changed = true
        return { ...n, trimDb: Math.max(-48, Math.min(18, ('trimDb' in n ? Number(n.trimDb ?? 0) : 0) + db)) }
      })
      if (changed) {
        c.notes = adjusted
        c.localNotes = true
      }
    }
  }
  return touched ? copy : undefined
}
export function stemMeters() {
  const energy: Record<Stem, number> = { drums: 0, bass: 0, lead: 0, harmony: 0 }
  return {
    onLane(l: Lane, b: AudioBuffer) {
      const role = stemRole(l)
      let sum = 0
      for (let c = 0; c < b.numberOfChannels; c++) {
        const data = b.getChannelData(c)
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
      }
      if (b.length) energy[role] += sum / (b.length * b.numberOfChannels)
    },
    levels() {
      return Object.fromEntries(
        Object.entries(energy).map(([k, p]) => [k, p > 1e-10 ? Math.round(100 * Math.log10(p)) / 10 : null]),
      ) as Record<Stem, number | null>
    },
  }
}
export function melodyParts(s: Sketch) {
  const song = s.edits.find((e) => e.op === 'production')?.value?.timeline
  if (!song) return []
  const clock = conductor(song, s.bpm)
  const owners: { at: number; index: number }[] = []
  const voices = song.lanes
    .filter((l) => l.musicalRole === 'melody')
    .map((l, index) => {
      let seconds = 0,
        notes = 0
      for (const [i, c] of l.clips.entries()) {
        for (const n of c.localNotes || c.notes.length ? c.notes : s.phrases[i].lead) {
          const at = c.at + n.step
          seconds += clock.at(at + n.length) - clock.at(at)
          owners.push({ at, index })
          notes++
        }
      }
      return {
        source: l.source,
        seconds: Math.round(seconds * 100) / 100,
        notes,
        gain: l.volume,
        entries: [] as number[],
      }
    })
  owners
    .sort((a, b) => a.at - b.at)
    .forEach(({ index, at }, i) => {
      if (owners[i - 1]?.index !== index) voices[index].entries.push(clock.barAt(at) + 1)
    })
  return voices
}
function backingLane(s: Sketch) {
  return s.edits
    .find((e) => e.op === 'production')
    ?.value?.timeline?.lanes.find((l) => l.from === 'pad' && l.name === 'Harmony')
}
function leadLane(s: Sketch) {
  return s.edits
    .find((e) => e.op === 'production')
    ?.value?.timeline?.lanes.find((l) => l.musicalRole === 'melody')
}
export async function refineReference(
  project: Project,
  target: Style,
  original: Sketch,
  passes = 2,
  signal?: AbortSignal,
  notify?: (progress: SampleProgress) => void,
  guards: MotifIndex[] = [],
) {
  const samples = sampleSession(signal, notify)
  const first = applyEdits(project, original.edits)
  const ranges = passages(first, target)
  const range = ranges[0]
  const started = performance.now()
  let renderMs = 0,
    analysisMs = 0
  async function evaluate(p: Project, take: Sketch) {
    const scorecard = inspectScore(p, target)
    // Each excerpt is at most nine seconds of 24 kHz stereo. Keep
    // summation and comparisons ordered, even when completion order varies.
    const cores = typeof navigator === 'undefined' ? 1 : navigator.hardwareConcurrency || 1
    const width = cores >= 8 ? 3 : cores >= 4 ? 2 : 1
    const windows = []
    for (let index = 0; index < ranges.length; index += width) {
      signal?.throwIfAborted()
      const start = performance.now()
      const batch = await Promise.all(
        ranges.slice(index, index + width).map(async (part) => {
          const meters = stemMeters()
          const audio = await renderSong(p, { ...part.opts, signal, samples, onLane: meters.onLane })
          return { part, meters, audio }
        }),
      )
      renderMs += performance.now() - start
      for (const { part, meters, audio } of batch) {
        const heard = performance.now()
        signal?.throwIfAborted()
        let peak = 0
        for (let c = 0; c < audio.numberOfChannels; c++) {
          const x = audio.getChannelData(c)
          for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
        }
        if (!Number.isFinite(peak) || peak < 1e-5) throw Error('No measurable output in the selected passage')
        const measured = describeReference(audio).profile
        const match = compareStyles(part.target, measured)
        windows.push({ peak, measured, stems: meters.levels(), target: part.target, ...match })
        analysisMs += performance.now() - heard
      }
    }
    const measured = windows[0].measured
    const peak = Math.max(...windows.map((w) => w.peak))
    const components = { ...windows[0].components }
    for (const k of Object.keys(components) as (keyof typeof components)[])
      components[k] = Math.round(mean(windows.map((w) => w.components[k])))
    const arrangement = Math.round(
      mean([
        components.rhythm,
        components.harmony,
        components.tone,
        components.structure,
        scorecard.form,
        scorecard.entries,
        scorecard.density,
      ]),
    )
    const mix = Math.round(mean([components.mix, components.dynamics]))
    const coverage = Math.round(mean(windows.map((w) => w.coverage)))
    const confidence = Math.round(mean(windows.map((w) => w.confidence)))
    const raw = Number((0.7 * arrangement + 0.3 * mix).toFixed(2))
    const score = Number(((raw * coverage) / 100).toFixed(2))
    const { independence, compared, shared, coverage: voiceCoverage } = screen(take, guards)
    const roles = windows.map((w) => ensembleMatch(w.target, w.measured))
    const ensemble = Object.fromEntries(
      Object.keys(roles[0]).map((key) => {
        const values = roles.flatMap((r) => r[key as keyof typeof r] ?? [])
        return [key, values.length ? Math.round(mean(values)) : null]
      }),
    ) as ReturnType<typeof ensembleMatch>
    const { musicality, repetition, reprise, structure, theme } = writing(take, target)
    const lead = leadLane(take),
      pad = backingLane(take)
    const quality = {
      instrumentCandidates: lead ? leadOptions(target, lead.source) : [],
      backingCandidates: pad ? backingOptions(target, pad.source) : [],
      melodyParts: melodyParts(take),
      theme,
      structureFit: Math.round(100 * (1 - structure)),
      stems: windows.map((w) => w.stems),
      roleErrors: windows.map(roleErrors),
      style: Number(mean(windows.map((w) => w.score)).toFixed(2)),
      rawStyle: Number(mean(windows.map((w) => w.raw)).toFixed(2)),
      independence,
      ensemble,
      voiceCoverage,
      musicality,
      recurrence: Math.round(100 * repetition),
      developmentFit: Math.round(100 * (1 - reprise)),
      coverage,
      confidence,
      compared,
      shared,
      references: guards.length,
    }
    return {
      windows,
      report: {
        score,
        raw,
        quality,
        components,
        peak,
        bpm: measured.bpm,
        meter: (measured.rhythm?.certainty ?? 0) > 0.24 ? measured.rhythm?.meter : null,
        scorecard,
        arrangement,
        mix,
      },
    }
  }
  let best = original,
    trial = await evaluate(first, original)
  const before = trial.report
  const baseline = trial.windows.map((w) => w.measured)
  const attempts: {
    kind: Correction
    score: number
    peak: number
    kept: boolean
    local?: number
    instrument?: Lane['source']
    role?: Stem
    gainDb?: number
    reason?: string
    paired?: number[]
  }[] = []
  async function audition(
    next: Sketch,
    kind: Correction,
    local?: number,
    role: Stem = 'lead',
    gainDb?: number,
  ) {
    const instrumentLane = role === 'lead' ? leadLane : backingLane
    const report = trial.report
    if (conflicts(next, guards)) {
      attempts.push({ kind, score: report.score, peak: report.peak, kept: false, reason: 'motif-conflict' })
      return
    }
    let tested = await evaluate(applyEdits(project, next.edits), next)
    if (kind === 'timbre') {
      // Match measured role energy on the same passages. Score the
      // adjusted render itself, and leave unknown/silent stems alone.
      const level = instrumentLane(next)!
      const delta = trial.windows.flatMap((w, i) => {
        const a = w.stems[role],
          b = tested.windows[i].stems[role]
        return a == null || b == null ? [] : [a - b]
      })
      const db = Math.max(-5, Math.min(5, mean(delta)))
      if (Math.abs(db) > 0.8) {
        level.volume = Math.max(0.01, Math.min(1, level.volume * 10 ** (db / 20)))
        tested = await evaluate(applyEdits(project, next.edits), next)
      }
    }
    const { score, peak, quality } = tested.report
    const protectedMatch = Object.entries(report.components).every(
      ([k, v]) => v < 85 || tested.report.components[k as keyof typeof report.components] >= v - 4,
    )
    const paired = tested.windows.map((w, i) => {
      const original = trial.windows[i].measured
      const shared = [baseline[i], original, w.measured]
      return compareStyles(w.target, w.measured, shared).raw - compareStyles(w.target, original, shared).raw
    })
    const improvedRole =
      kind !== 'balance' ||
      (local != null &&
        Math.abs(quality.roleErrors[local][role] ?? Infinity) <
          Math.abs(report.quality.roleErrors[local][role] ?? 0) &&
        paired[local] > 0)
    const stableStems = trial.windows.every((w, i) =>
      Object.entries(w.stems).every(
        ([k, v]) => v == null || v < -65 || (tested.windows[i].stems[k as Stem] ?? -Infinity) > -80,
      ),
    )
    const kept =
      improvedRole &&
      stableStems &&
      tested.report.scorecard.meterMatches &&
      (Object.keys(quality.ensemble) as (keyof typeof quality.ensemble)[]).every((k) => {
        const previous = report.quality.ensemble[k]
        return previous == null || (quality.ensemble[k] ?? 0) >= previous - 7
      }) &&
      quality.voiceCoverage >= report.quality.voiceCoverage - 4 &&
      tested.report.raw >= report.raw &&
      quality.rawStyle >= report.quality.rawStyle &&
      paired.every((delta) => delta >= -3) &&
      mean(paired) >= 0 &&
      (mean(paired) > 0 || tested.report.raw > report.raw || report.peak > 0.95) &&
      protectedMatch &&
      peak <= 0.96 &&
      score >= report.score &&
      (score > report.score || report.peak > 0.95) &&
      quality.coverage >= report.quality.coverage - 3 &&
      quality.style >= report.quality.style &&
      quality.recurrence <= report.quality.recurrence + 3 &&
      (quality.musicality ?? 0) >= (report.quality.musicality ?? 0) - 4 &&
      (quality.independence ?? 0) >= (report.quality.independence ?? 0) &&
      tested.windows.every((w, i) => w.score >= trial.windows[i].score - 3)
    attempts.push({
      kind,
      score,
      peak,
      kept,
      local,
      instrument: kind === 'timbre' ? instrumentLane(next)?.source : undefined,
      role: kind === 'timbre' || kind === 'balance' ? role : undefined,
      gainDb,
      paired: paired.map((x) => Number(x.toFixed(2))),
      reason: kept
        ? 'improved'
        : peak > 0.96
          ? 'peak'
          : !stableStems
            ? 'lost-stem'
            : !improvedRole
              ? 'role-fit'
              : paired.some((d) => d < -3)
                ? 'section-regression'
                : score <= report.score
                  ? 'no-gain'
                  : 'quality-guard',
    })
    if (kept) {
      trial = tested
      best = next
    }
  }
  // Rebuild the actual runners-up, not a different shortlist from a
  // shifted seed. Only explicit listening with the local sources may do this.
  if (passes > 0 && guards.length && before.peak <= 0.95) {
    signal?.throwIfAborted()
    const runners =
      original.alternatives?.map((s) =>
        referenceSketch(target, s.seed, original.direction, original.bars, s.repairs, s.repairBacking),
      ) ?? shortlist(target, original.bars, original.seed, guards, original.direction).map((q) => q.take)
    // At most one challenger per role, with a shared candidate budget.
    // Preserve the other half of an intentional duet.
    let testedVoices = 0
    for (const role of ['lead', 'harmony'] as const) {
      const alternate = (
        role === 'lead' ? before.quality.instrumentCandidates : before.quality.backingCandidates
      )[1]
      if (!alternate || (role === 'lead' && before.quality.melodyParts.some((v) => v.source === alternate)))
        continue
      const next = structuredClone(best)
      const part = (role === 'lead' ? leadLane : backingLane)(next)!
      testedVoices++
      part.source = alternate
      part.style = 'natural'
      for (const clip of part.clips)
        for (const note of clip.notes) {
          delete note.style
          delete note.bowDown
        }
      next.instruments = next.edits
        .find((e) => e.op === 'production')!
        .value!.timeline!.lanes.map((l) => l.source)
      await audition(next, 'timbre', undefined, role)
    }
    for (const candidate of runners.filter((s) => s.seed !== original.seed).slice(0, testedVoices ? 1 : 2)) {
      signal?.throwIfAborted()
      await audition(candidate, 'candidate')
    }
  }
  for (let i = 0; i < Math.min(3, Math.max(0, Math.floor(passes))); i++) {
    const { windows, report } = trial
    if (report.peak <= 0.95 && !attempts.some((a) => a.kind === 'balance')) {
      const move = regionalBalance(windows)
      if (move) {
        const next = trimPassage(best, move.role, move.db, ranges[move.local])
        if (next) {
          await audition(next, 'balance', move.local, move.role, move.db)
          continue
        }
      }
    }
    const candidates = changes
      .filter((k) => k !== 'headroom')
      .filter((k) => k !== 'activity' || !unmetered(target))
      .filter((k) => !(!guards.length && (k === 'melody' || k === 'orchestration')))
      .filter((k) => !attempts.some((a) => a.kind === k))
      .map((k) => correction(k, windows))
      .filter(({ kind, local }) => {
        const role =
          kind === 'melody'
            ? 'lead'
            : kind === 'pocket' || kind === 'bass'
              ? 'bass'
              : kind === 'activity'
                ? 'drums'
                : kind === 'harmony'
                  ? 'harmony'
                  : undefined
        if (!role) return true
        return windows.some(
          (w, i) =>
            (local == null || i === local) &&
            w.stems[role] != null &&
            (kind !== 'pocket' || w.stems.drums != null),
        )
      })
    const move =
      report.peak > 0.95
        ? { kind: 'headroom' as const, delta: 0.87 / report.peak }
        : candidates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
    if (!move || Math.abs(move.delta) < 0.035) break
    const local = 'local' in move ? move.local : undefined
    const next = adjust(best, move.kind, move.delta, target, local !== undefined ? ranges[local] : undefined)
    await audition(next, move.kind, local)
  }
  return {
    best,
    report: {
      before,
      after: trial.report,
      attempts,
      start: range.start,
      seconds: ranges.reduce((v, r) => v + r.seconds, 0),
      windows: ranges.map(({ start, seconds }, i) => ({
        start,
        seconds,
        score: trial.windows[i].score,
        before: before.quality.stems[i],
        after: trial.windows[i].stems,
        roleErrors: trial.report.quality.roleErrors[i],
        coverage: trial.windows[i].coverage,
      })),
      timing: {
        totalMs: Math.round(performance.now() - started),
        renderMs: Math.round(renderMs),
        analysisMs: Math.round(analysisMs),
        lastSampleMs: Math.round(samples.progress.loadEnd),
        decodeWorkMs: Math.round(samples.progress.decodeMs),
        memoryHits: samples.progress.cacheHits,
        samples: samples.progress.done,
        bytes: samples.progress.bytes,
        networkBytes: samples.progress.networkBytes ?? 0,
        networkMs: Math.round(samples.progress.networkMs ?? 0),
      },
    },
  }
}
export async function referenceProposal(
  p: Project,
  recipe: string,
  direction: Direction = 'balanced',
  passes = 2,
) {
  const saved = openStyle(recipe)
  const { profile, bars } = saved
  const take = restoreTake(saved, direction)
  const { best, report } = await refineReference(p, profile, take, passes)
  return { direction, bars, report, instruments: best.instruments, edits: best.edits }
}

import type { Edit, Note, Project } from './types.ts'
import type { Clip, PerformanceNote } from './production.ts'
import {
  audibleTracks,
  clipTrackNotes,
  replaceRegion,
  sourceNotes,
  sourceWindow,
  voices,
} from './production.ts'
import { chordRoot, soundingAtBar, fullTheme, type scoreMap } from './score-map.ts'
import type { Scope, scoped } from './committee.ts'
import { resolvePart } from './melodic-role.ts'
import { includesVoice } from './passage.ts'
import { conductor } from './conductor.ts'

export function pulseGrid(length: number, pulses: number, rotate = 0) {
  if (
    !Number.isInteger(length) ||
    length < 1 ||
    length > 128 ||
    !Number.isInteger(pulses) ||
    pulses < 0 ||
    pulses > length
  )
    throw Error('Invalid pulse grid')
  return Array.from(
    { length },
    (_, i) => (((((i - rotate) % length) + length) % length) * pulses) % length < pulses,
  )
}
export const strategies = [
  'develop_motif',
  'reharmonize',
  'orchestrate',
  'generate_transition',
  'create_variations',
  'humanize_performance',
] as const
export type Strategy = (typeof strategies)[number]
type Idea = 'pulse' | 'layers' | 'answer' | Strategy
export function develop(
  p: Project,
  score: ReturnType<typeof scoreMap>,
  selection: ReturnType<typeof scoped>,
  scope: Scope,
  idea: Idea,
) {
  const clock = conductor(p.production?.timeline ?? { bars: 8 }, p.bpm)
  const lo = scope.from ?? 0,
    hi = Math.min(clock.span, scope.to ?? clock.span)
  const result: Edit[] = []
  const subdivision = scope.resolution ?? 4
  const toneNames = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
  const key = score.inferredKey
  const root = toneNames.indexOf(key?.name.split(' ')[0] ?? '')
  const scale = key?.name.endsWith('minor') ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  if (scope.answer) {
    const source = score.music.melody.find((x) => x.id === scope.answer)
    const lane = selection.lanes.find((l) => l.id === scope.targetLane)
    if (
      !source ||
      !lane ||
      lane.id === source.id ||
      lane.source === 'mix' ||
      scope.heldLanes?.includes(lane.id)
    )
      throw Error('Choose an unlocked response lane separate from the melody')
    const replyEnd = Math.min(hi, scope.responseEnd ?? hi)
    const span = hi - lo
    const start = Math.max(0, lo - span)
    const memory = fullTheme(source.memory).filter((n) => n.at < hi && n.at + n.length > start)
    const theme = memory.filter((n) => n.at >= start && n.at < lo)
    if (theme.length < 2) throw Error('Choose a later passage after the theme')
    const seed = (scope.seed ?? 3) % 3
    const floor =
      lane.source === 'cello' ? 36 : lane.source === 'winds' ? 60 : lane.source === 'violin' ? 55 : 48
    const centre = lane.source === 'cello' ? 49 : floor + 12
    let last = centre
    const notes: PerformanceNote[] = []
    for (const [i, n] of theme.entries()) {
      const pos = lo + (n.at - start)
      const bar = clock.markers[clock.barAt(pos)]
      const beat = 16 / bar.unit
      const at = pos + [0, 0.5, 0.25][seed] * beat
      if (
        at >= replyEnd - 0.1 ||
        (scope.preserveCadence && (at >= hi - beat || score.music.harmony[clock.barAt(at)]?.cadence))
      )
        continue
      const active = memory.filter((m) => m.at <= at && m.at + m.length > at)
      const chord =
        score.music.changes.find((c) => c.start <= at && at < c.end)?.chord ??
        score.sections[clock.barAt(at)]?.chord?.name
      const bass = toneNames.indexOf(chord?.match(/^[A-G][♯♭]?/)?.[0] ?? '')
      const intervals = bass >= 0 ? [0, /m(?!aj)/.test(chord!) ? 3 : 4, 7] : scale
      const delta = i ? n.pitch - theme[i - 1].pitch : 0
      const target = last + Math.max(-5, Math.min(5, seed === 1 ? -delta : delta))
      const choices = Array.from({ length: 25 }, (_, j) => floor + j).filter(
        (q) =>
          intervals.includes((q + 12 - Math.max(0, bass < 0 ? root : bass)) % 12) &&
          !active.some((m) => Math.abs(m.pitch - q) < 3),
      )
      const cost = (q: number) =>
        Math.abs(q - target) + Math.abs(q - centre) * 0.22 + (q === last && delta !== 0 ? 2 : 0)
      const pitch = choices.sort((a, b) => cost(a) - cost(b))[0]
      if (pitch == null) continue
      const end = Math.min(
        replyEnd,
        at + Math.max(0.1, n.length * 0.83),
        at + ((theme[i + 1]?.at ?? lo) - n.at) * 0.9,
      )
      if (end - at < 0.05) continue
      notes.push({
        step: at,
        pitch,
        length: end - at,
        velocity: Math.max(0.04, Math.min(0.8, n.v * (active.length ? 0.58 : 0.81))),
        style: 'legato',
      })
      last = pitch
    }
    for (const c of lane.clips) {
      const range = sourceWindow(c, lo, scope.protectEnding ? replyEnd : hi)
      if (!range) continue
      const line: PerformanceNote[] = notes.flatMap((n) => {
        const step = (n.step - c.at) / c.stretch + c.offset
        if (step < range.from || step >= range.to - 0.05) return []
        return [{ ...n, step, length: Math.min(n.length / c.stretch, range.to - step) }]
      })
      if (scope.preserveCadence)
        line.push(
          ...sourceNotes(p, lane, c).filter((n) => {
            const at = c.at + (n.step - c.offset) * c.stretch
            const bar = clock.markers[clock.barAt(at)]
            return (
              n.step >= range.from &&
              n.step < range.to &&
              (at >= hi - 16 / bar.unit || score.music.harmony[bar.bar].cadence)
            )
          }),
        )
      if (
        line.length ||
        (scope.responseEnd != null &&
          !scope.protectEnding &&
          sourceNotes(p, lane, c).some((n) => n.step >= range.from && n.step < range.to))
      )
        result.push({ op: 'region', lane: lane.id, clip: c.id, ...range, notes: line })
    }
    if (!result.length) throw Error('A writable note clip must cover the response')
    return result
  }
  if (idea === 'orchestrate' && !selection.range && selection.lanes.length) {
    const copy = structuredClone(p.production!)
    let changed = false
    for (const l of selection.lanes) {
      if (
        l.pack ||
        l.bank ||
        !voices.some((x) => x === l.source) ||
        l.clips.some((c) => c.samples.length || c.reverse) ||
        !l.clips.some((c) => c.gain)
      )
        continue
      const part = score.parts.find((a) => a.id === l.id)
      if (!part || !includesVoice(scope, part.role, resolvePart(l, score.melodySelection))) continue
      const [min, max] = part.range
      const options =
        part.role === 'rhythm'
          ? (['drumRoom', 'membrane'] as const)
          : part.role === 'bass'
            ? (['electricBass', 'doubleBass'] as const)
            : part.role === 'accompaniment'
              ? (['strings', 'choir'] as const)
              : min >= 60 && max <= 92
                ? (['violin', 'winds'] as const)
                : min >= 40 && max <= 82
                  ? (['guitar', 'piano'] as const)
                  : (['piano', 'strings'] as const)
      const dest = copy.timeline!.lanes.find((a) => a.id === l.id)!
      dest.source = l.source === options[0] ? options[1] : options[0]
      dest.style =
        dest.source === 'winds'
          ? 'legato'
          : dest.source === 'strings' || dest.source === 'violin'
            ? 'bow'
            : 'natural'
      changed = true
    }
    if (changed) return [{ op: 'production' as const, value: copy }]
  }
  function transform(
    id: string,
    notes: PerformanceNote[],
    from: number,
    to: number,
    origin: number,
    stretch: number,
    pattern: boolean,
    line?: PerformanceNote[],
  ) {
    const role = score.parts.find((q) => q.id === id)?.role
    const lane = selection.lanes.find((l) => l.id === id)
    const track = id.includes('/')
      ? id.split('/').at(-1)
      : lane
        ? resolvePart(lane, score.melodySelection)
        : id
    if (!role || !includesVoice(scope, role, track) || !notes.length || to <= from) return
    const out: PerformanceNote[] = []
    const used = new Set(notes.map((n) => n.step + '/' + n.pitch))
    const phrase = notes.filter((n) => n.step >= from && n.step < to).sort((a, b) => a.step - b.step)
    const music = line ?? phrase
    const rhythm = role === 'rhythm' || track === 'drums'
    let eligible = 0
    let counterAt = -Infinity,
      counterPitch = 55 + ((scope.seed ?? 0) % 3)
    const matches = (n: PerformanceNote) =>
      !rhythm ||
      ((!scope.drumKeys?.length || scope.drumKeys.includes(n.pitch)) &&
        !scope.protectedKeys?.includes(n.pitch))
    const contour = music.slice(0, 4)
    const longer = hi - lo >= 24
    const later = music.some((x) => x.step >= lo + (hi - lo) * 0.48)
    let ix =
      line?.filter((n) => n.step >= lo + (hi - lo) * 0.5 && n.step < origin + from * stretch).length ?? 0
    for (const n of phrase) {
      const pos = origin + n.step * stretch
      const m = clock.markers[clock.barAt(pos)]
      const beat = 16 / m.unit
      const progress = (pos - lo) / Math.max(1, hi - lo)
      const phase = (pos - m.start) / beat
      let note = n
      // Keep sustains that extend past a cut on their original pitch and envelope.
      const atEnd = pos + stretch * n.length > hi + 1e-6 || n.step + n.length > to + 1e-6
      const gap = Math.min(hi, m.end) - pos
      if (
        scope.preserveCadence &&
        (score.music.harmony[m.bar]?.cadence ||
          score.music.changes.some((c) => c.cadence && c.start <= pos && pos < c.end) ||
          pos >= hi - beat)
      ) {
        out.push(n)
        continue
      }
      if (
        (scope.preserveMelody || scope.exclude?.includes('lead')) &&
        score.music.leadByBar[m.bar]?.includes(id)
      ) {
        out.push(n)
        continue
      }
      if (!matches(n)) {
        out.push(n)
        continue
      }
      if (scope.followPitch != null && role === 'bass' && !atEnd) {
        const pitch = 36 + (scope.followPitch % 12)
        if (!used.has(n.step + '/' + pitch) || n.pitch === pitch) {
          out.push({ ...n, pitch })
          used.add(n.step + '/' + pitch)
        } else out.push(n)
        continue
      }
      if (scope.direction) {
        const { direction, seed = 3 } = scope
        const i = eligible++
        if (direction === 'rest') continue
        if (atEnd && direction !== 'trim' && direction !== 'enter') {
          out.push(n)
          continue
        }
        if (direction === 'rewrite') {
          const chord =
            score.music.changes.find((c) => c.start <= pos && pos < c.end)?.chord ??
            score.sections[m.bar].chord?.name
          const bass = chordRoot(chord ?? '')
          const suffix = chord?.replace(/^[A-G][♯♭#b]?/, '') ?? ''
          const intervals =
            suffix === 'dim'
              ? [0, 3, 6]
              : suffix === 'sus4'
                ? [0, 5, 7]
                : [0, /^m(?!aj)/.test(suffix) ? 3 : 4, 7]
          if (suffix.endsWith('7')) intervals.push(suffix === 'maj7' ? 11 : 10)
          const pitches =
            bass >= 0 ? intervals.map((d) => (bass + d) % 12) : scale.map((d) => (Math.max(0, root) + d) % 12)
          const end = pos + stretch * n.length
          const others = new Set<number>()
          for (let j = m.bar; j < clock.markers.length && clock.markers[j].start < end; j++)
            for (const e of soundingAtBar(score.sections, j))
              if (e.id !== id && e.at < end && e.at + e.length > pos) others.add(e.pitch)
          const motif = [
            [2, 4, 5, 2, -2, 2, -3, -2],
            [-3, -2, 2, 4, 2, -3, -4, 2],
            [5, 2, -2, -5, -3, 2, 4, -2],
          ][seed % 3]
          const previous = out.at(-1)
          const delta = n.pitch - (phrase[i - 1]?.pitch ?? n.pitch)
          const aim = n.pitch + motif[i % motif.length]
          const cost = (q: number) =>
            Math.abs(q - aim) +
            (previous ? 0.42 * Math.abs(q - previous.pitch - delta) : 0) +
            (others.has(q) ? 1 : 0)
          const pitch = Array.from({ length: 25 }, (_, j) => n.pitch + j - 12)
            .filter(
              (q) =>
                q >= 24 &&
                q <= 108 &&
                pitches.includes(q % 12) &&
                !used.has(n.step + '/' + q) &&
                !others.has(q - 1) &&
                !others.has(q + 1),
            )
            .sort((a, b) => cost(a) - cost(b))[0]
          if (pitch != null) {
            note = { ...n, pitch }
            used.add(n.step + '/' + pitch)
          }
        } else if (direction === 'trim') {
          const trimDb = +((n.trimDb ?? 0) + (scope.gainDb ?? 0)).toFixed(3)
          if (trimDb < -48 || trimDb > 18) throw Error('Note trim outside −48…+18 dB')
          note = { ...n, trimDb }
        } else if (direction === 'enter') {
          note = {
            ...n,
            velocity: Math.max(
              0.01,
              n.velocity * Math.min(1, 0.65 + Math.max(0, pos - lo) / 32) * (0.96 + 0.02 * (seed % 3)),
            ),
          }
        } else if (direction === 'counterline') {
          if (!rhythm && n.step !== counterAt) {
            counterAt = n.step
            const delay = pattern ? 2 : (beat * 0.5) / stretch
            const step = n.step + delay
            const chord =
              score.music.changes.find((c) => c.start <= pos && pos < c.end)?.chord ??
              score.sections[m.bar].chord?.name
            const bass = toneNames.indexOf(chord?.match(/^[A-G][♯♭]?/)?.[0] ?? '')
            const allowed =
              bass >= 0
                ? [0, /^[A-G][♯♭]?m(?!aj)/.test(chord!) ? 3 : 4, 7].map((x) => (x + bass) % 12)
                : root >= 0
                  ? scale.map((x) => (root + x) % 12)
                  : [n.pitch % 12]
            const motive = score.music.melody[0]?.contour ?? []
            const direction = Math.sign(motive[(i + seed) % Math.max(1, motive.length)] ?? (i % 2 ? -1 : 1))
            const target = counterPitch - direction * (2 + (seed % 3))
            const choices = Array.from({ length: 17 }, (_, k) => 48 + k).filter(
              (p) => allowed.includes(p % 12) && !used.has(step + '/' + p),
            )
            const pitch = choices.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0]
            const length = pattern
              ? Math.min(2, Math.floor(to - step))
              : Math.min((beat * 0.65) / stretch, to - step)
            if (pitch != null && length >= (pattern ? 1 : 0.05)) {
              out.push({ pitch, step, length, velocity: Math.max(0.02, Math.min(0.64, n.velocity * 0.72)) })
              counterPitch = pitch
              used.add(step + '/' + pitch)
            }
          }
        } else if (
          direction === 'build' ||
          direction === 'tension' ||
          direction === 'drive' ||
          direction === 'space' ||
          direction === 'release' ||
          direction === 'resolve'
        ) {
          const off = phase % 1 !== 0
          const density =
            direction === 'build'
              ? progress
              : direction === 'drive'
                ? 0.55
                : direction === 'tension'
                  ? 0.32
                  : 0
          if (direction === 'space' && (i + seed) % 3 === 0 && (phase !== 0 || !rhythm)) continue
          if (direction === 'resolve' && rhythm && progress > 0.67 && off) continue
          const gain =
            direction === 'resolve'
              ? 1 - 0.58 * progress
              : direction === 'space'
                ? 0.9
                : direction === 'release'
                  ? 0.84
                  : direction === 'build'
                    ? 0.77 + 0.4 * progress
                    : direction === 'drive'
                      ? off
                        ? 1.11
                        : 0.96
                      : 0.92 + 0.21 * progress
          note = { ...n, velocity: Math.max(0.01, Math.min(1, n.velocity * gain)) }
          if (scope.returnHome && !rhythm && root >= 0) {
            const degrees = role === 'bass' || progress >= 0.7 ? [0] : [0, scale[2], 7]
            const pitch = Array.from({ length: 17 }, (_, j) => n.pitch + j - 8)
              .filter(
                (q) =>
                  q >= 24 &&
                  q <= 108 &&
                  degrees.includes((q - root + 12) % 12) &&
                  (!used.has(n.step + '/' + q) || n.pitch === q),
              )
              .sort((a, b) => Math.abs(a - n.pitch) - Math.abs(b - n.pitch))[0]
            if (pitch != null) {
              note.pitch = pitch
              used.add(n.step + '/' + pitch)
            }
          }
          if (rhythm && density > 0 && ((i * 47 + seed * 13) % 101) / 101 < density) {
            const step = n.step + (pattern ? 1 : (beat * 0.25) / stretch)
            const length = pattern ? 1 : Math.min(0.5, (0.25 * beat) / stretch)
            if (step + length <= to && !used.has(step + '/' + n.pitch)) {
              out.push({ pitch: n.pitch, step, length, velocity: Math.max(0.02, n.velocity * 0.49) })
              used.add(step + '/' + n.pitch)
            }
          }
          if (!rhythm && direction === 'tension' && role === 'accompaniment' && phase === 0 && n.pitch < 90) {
            const pitch = n.pitch + (seed % 2 ? 2 : 1)
            if (!used.has(n.step + '/' + pitch)) {
              out.push({ ...n, pitch, velocity: Math.max(0.02, n.velocity * 0.29) })
              used.add(n.step + '/' + pitch)
            }
          }
          if (!pattern && direction === 'release' && off && n.step + n.length + 0.055 <= to)
            note.step += 0.055
        } else if (direction === 'sparser') {
          if (
            (i + seed) % 3 === 0 &&
            (phase !== 0 || phrase.length < 4 || (!rhythm && i > 0 && phrase[i - 1]?.step === n.step))
          )
            continue
        } else if (direction === 'denser') {
          const step = n.step + (pattern ? 1 : beat / (4 * stretch))
          const length = pattern ? 1 : Math.min(0.5, beat / (4 * stretch))
          if (
            (i + seed) % 3 !== 1 &&
            step + length <= to &&
            !used.has(step + '/' + n.pitch) &&
            (rhythm || step >= n.step + n.length)
          ) {
            out.push({ step, length, velocity: Math.max(0.01, n.velocity * 0.56), pitch: n.pitch })
            used.add(step + '/' + n.pitch)
          }
        } else {
          const off = phase % 1 !== 0
          const gain =
            direction === 'punch'
              ? off
                ? 0.72
                : 1.24
              : direction === 'air'
                ? 0.84
                : off
                  ? 0.78 + 0.03 * (seed % 3)
                  : 1.08
          const step =
            direction === 'groove' && off && !pattern
              ? Math.min(to - n.length, n.step + (0.06 + 0.035 * (seed % 3)) / stretch)
              : n.step
          note = { ...n, step, velocity: Math.min(1, Math.max(0.01, n.velocity * gain)) }
          if (direction === 'air' && !rhythm)
            note.length = Math.min(
              pattern ? Math.floor(to - n.step) : to - n.step,
              pattern ? Math.ceil(n.length * 1.35) : n.length * 1.35,
            )
        }
        out.push(note)
        continue
      }
      if (!atEnd && idea === 'humanize_performance') {
        const rnd = Math.sin(pos * 17.43 + n.pitch * 2.09 + (scope.seed ?? 1) * 0.43)
        const delta = pattern || phase % 1 === 0 ? 0 : (0.047 * rnd) / stretch
        const step = n.step + delta
        note = {
          ...n,
          velocity: Math.max(
            0.01,
            Math.min(1, n.velocity * (0.948 + 0.093 * rnd + (phase % 1 === 0 ? 0.082 : 0))),
          ),
          step: step >= from && step + n.length <= to ? step : n.step,
        }
      }
      if (
        !atEnd &&
        idea === 'reharmonize' &&
        scope.allowPitch &&
        role !== 'rhythm' &&
        role !== 'melody' &&
        root >= 0
      ) {
        // Substitute diatonic thirds while keeping the melody and resolving the final bar.
        const bar = m.bar - clock.barAt(lo)
        const degree = m.end >= hi ? 0 : [5, 3, 1, 4][(((bar + (scope.seed ?? 0)) % 4) + 4) % 4]
        const chord = [0, 2, 4].map((d) => (root + scale[(degree + d) % 7]) % 12)
        const tones = role === 'bass' ? chord.slice(0, 1) : chord
        const pitch = Array.from({ length: 17 }, (_, i) => n.pitch + i - 8)
          .filter(
            (x) =>
              x >= 24 && x <= 96 && tones.includes(x % 12) && (!used.has(n.step + '/' + x) || x === n.pitch),
          )
          .sort((a, b) => Math.abs(a - n.pitch) - Math.abs(b - n.pitch))[0]
        if (pitch) {
          note = { ...n, pitch }
          used.add(n.step + '/' + pitch)
        }
      }
      if (!atEnd && idea === 'generate_transition' && progress >= 0.68) {
        const rise = (progress - 0.68) / 0.32
        note = {
          ...n,
          velocity: Math.max(pattern ? 0.01 : 0.001, Math.min(1, n.velocity * (0.76 + rise * 0.54))),
        }
        if (role === 'rhythm' && [38, 42].includes(n.pitch)) {
          const offset = pattern ? 1 : beat / subdivision / stretch
          for (let j = 1; j <= Math.ceil(rise * 3); j++) {
            const step = n.step + offset * j
            if (step + offset > to || used.has(step + '/' + n.pitch)) continue
            out.push({
              step,
              pitch: n.pitch,
              length: offset,
              velocity: Math.max(0.01, n.velocity * (0.35 + 0.44 * rise)),
            })
            used.add(step + '/' + n.pitch)
          }
        }
      }
      if (!atEnd && idea === 'create_variations') {
        const count = Math.min(128, m.beats * subdivision)
        const hits = pulseGrid(
          count,
          Math.min(count, scope.pulses ?? Math.ceil(count * 0.38)),
          m.bar + (scope.seed ?? 0),
        )
        const emph = phase === 0 || hits[Math.floor(phase * subdivision) % count]
        note = {
          ...n,
          velocity: Math.max(0.01, Math.min(1, n.velocity * (emph ? 1.09 : 0.77))),
          length: emph
            ? n.length
            : pattern
              ? Math.max(1, Math.round(n.length * 0.72))
              : Math.max(0.01, n.length * 0.72),
        }
      }
      if (!atEnd && idea === 'pulse' && (role === 'rhythm' || role === 'bass')) {
        // A pickup or ghost echo on the last beat, preserving the played pitch.
        const offset = pattern ? 1 : beat / (4 * stretch)
        const step = n.step + offset
        const length = pattern ? 1 : Math.min(offset, 0.65)
        if (
          gap <= beat * 2 &&
          step + length <= to &&
          !used.has(step + '/' + n.pitch) &&
          (role === 'rhythm' ? n.pitch === 38 || n.pitch === 42 : n.length <= offset)
        ) {
          out.push({
            step,
            pitch: n.pitch,
            length,
            velocity: Math.max(0.01, n.velocity * (role === 'bass' ? 0.66 : 0.43)),
          })
          used.add(step + '/' + n.pitch)
        }
        note = {
          ...n,
          velocity: Math.min(
            1,
            Math.max(
              0.01,
              n.velocity *
                (pulseGrid(16, 5, m.bar % 4)[Math.floor(phase * 4) % 16]
                  ? 1.08
                  : phase % 1 === 0
                    ? 1.02
                    : 0.88),
            ),
          ),
        }
      }
      if (!atEnd && (idea === 'layers' || idea === 'orchestrate')) {
        if (role === 'accompaniment' && progress < 0.48 && longer && music.length > 1 && later) continue
        if (role === 'rhythm' && [42, 46].includes(n.pitch) && phase % 1 !== 0 && progress < 0.5) continue
        if (role !== 'melody')
          note = { ...n, velocity: Math.max(0.01, n.velocity * (0.68 + 0.32 * progress)) }
      }
      if (
        !atEnd &&
        (idea === 'answer' || idea === 'develop_motif') &&
        role === 'melody' &&
        progress >= 0.5 &&
        contour.length >= 2
      ) {
        const model = contour[ix++ % contour.length]
        const length = pattern
          ? Math.max(1, Math.min(n.length, Math.round(model.length / stretch)))
          : Math.max(0.01, Math.min(n.length, model.length / stretch))
        let pitch = n.pitch
        if (scope.allowPitch) {
          const candidate = contour[0].pitch * 2 - model.pitch
          const change = score.music.changes.find((c) => c.start <= pos && pos < c.end)
          const pc = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'].indexOf(
            change?.chord.match(/^[A-G][♯♭]?/)?.[0] ?? '',
          )
          const allowed = pc >= 0 ? [0, /^[A-G][♯♭]?m(?!aj)/.test(change!.chord) ? 3 : 4, 7] : []
          const choices = Array.from({ length: 15 }, (_, i) => n.pitch + i - 7).filter(
            (x) =>
              x >= 24 &&
              x <= 96 &&
              !used.has(n.step + '/' + x) &&
              (!allowed.length || allowed.includes((x - pc + 12) % 12)),
          )
          pitch = choices.sort((a, b) => Math.abs(a - candidate) - Math.abs(b - candidate))[0] ?? pitch
          used.add(n.step + '/' + pitch)
        }
        note = { ...n, length, pitch, velocity: Math.max(0.01, model.velocity * 0.92) }
      }
      out.push(note)
    }
    if (notes.length - phrase.length + out.length > (pattern ? 512 : 8192))
      throw Error('Selected passage exceeds the note limit. Choose a smaller fill.')
    if (JSON.stringify(phrase) === JSON.stringify(out)) return
    return out.sort((a, b) => a.step - b.step || a.pitch - b.pitch)
  }
  for (const t of selection.tracks) {
    const from = Math.ceil(lo),
      to = Math.min(128, Math.ceil(hi))
    const notes = transform(t.id, t.notes, from, to, 0, 1, true)
    if (notes) result.push({ op: 'replace', track: t.id, from, to, notes: notes as Note[] })
  }
  const overrides = new Map<string, NonNullable<Clip['patternNotes']>>()
  for (const l of selection.lanes) {
    if (scope.heldLanes?.includes(l.id) || (scope.targetLane && l.id !== scope.targetLane)) continue
    const mix = l.source === 'mix'
    const tracks = mix ? audibleTracks(p) : p.tracks.filter((t) => t.id === l.source)
    const parts = tracks.length ? tracks : l.bank || voices.some((v) => v === l.source) ? [undefined] : []
    const clips = l.clips.flatMap((c) => {
      const range = sourceWindow(c, lo, hi)
      return range ? [{ c, ...range }] : []
    })
    for (const t of parts) {
      // Keep the contour in song time, but write each change in its own source coordinates.
      const id = t && mix ? l.id + '/' + t.id : l.id
      const regions = clips.map(({ c, from, to }) => ({
        c,
        from,
        to: t ? Math.min(128, to) : to,
        events: t ? clipTrackNotes(t, c) : sourceNotes(p, l, c),
      }))
      const line = regions
        .flatMap(({ c, from, to, events }) =>
          events
            .filter((n) => n.step >= from && n.step < to)
            .map((n) => ({
              ...n,
              step: c.at + (n.step - c.offset) * c.stretch,
              length: n.length * c.stretch,
            })),
        )
        .sort((a, b) => a.step - b.step || a.pitch - b.pitch)
      for (const { c, from, to, events } of regions) {
        const notes = transform(id, events, from, to, c.at - c.offset * c.stretch, c.stretch, !!t, line)
        if (!notes) continue
        if (t) {
          const local = overrides.get(c.id) ?? { ...c.patternNotes }
          local[t.id] = [...clipTrackNotes(t, c).filter((n) => n.step < from || n.step >= to), ...notes].sort(
            (a, b) => a.step - b.step || a.pitch - b.pitch,
          )
          overrides.set(c.id, local)
        } else result.push({ op: 'region', lane: l.id, clip: c.id, from, to, notes })
      }
    }
  }
  // A whole timeline edit is atomic even if a passage spans hundreds of cuts.
  if (overrides.size || result.length > 128) {
    const copy = structuredClone(p)
    for (const l of copy.production!.timeline!.lanes)
      for (const c of l.clips) {
        const local = overrides.get(c.id)
        if (local) c.patternNotes = local
      }
    for (const e of result) {
      if (e.op !== 'region') throw Error('Select a shorter range (128 edit limit)')
      replaceRegion(copy, e)
    }
    return [{ op: 'production' as const, value: copy.production! }]
  }
  return result
}

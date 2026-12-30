import type { Edit, Note, Project } from './types.ts'
import type { PerformanceNote } from './production.ts'
import { sourceNotes, voices } from './production.ts'
import type { scoreMap } from './score-map.ts'
import type { Scope, scoped } from './committee.ts'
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
type Idea = 'pulse' | 'layers' | 'answer'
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
  function transform(
    id: string,
    notes: PerformanceNote[],
    from: number,
    to: number,
    origin: number,
    stretch: number,
    pattern: boolean,
  ) {
    const role = score.parts.find((q) => q.id === id)?.role
    if (!role || !notes.length || to <= from) return
    const out: PerformanceNote[] = []
    const used = new Set(notes.map((n) => n.step + '/' + n.pitch))
    const phrase = notes.filter((n) => n.step >= from && n.step < to).sort((a, b) => a.step - b.step)
    const contour = phrase.slice(0, 4)
    const longer = hi - lo >= 24
    const later = phrase.some((x) => origin + x.step * stretch >= lo + (hi - lo) * 0.48)
    let ix = 0
    for (const n of phrase) {
      const pos = origin + n.step * stretch
      const m = clock.markers[clock.barAt(pos)]
      const beat = 16 / m.unit
      const progress = (pos - lo) / Math.max(1, hi - lo)
      const phase = (pos - m.start) / beat
      let note = n
      const atEnd = pos + stretch * n.length > hi + 1e-6
      const gap = Math.min(hi, m.end) - pos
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
      if (!atEnd && idea === 'layers') {
        if (role === 'accompaniment' && progress < 0.48 && longer && phrase.length > 1 && later) continue
        if (role === 'rhythm' && [42, 46].includes(n.pitch) && phase % 1 !== 0 && progress < 0.5) continue
        if (role !== 'melody')
          note = { ...n, velocity: Math.max(0.01, n.velocity * (0.68 + 0.32 * progress)) }
      }
      if (!atEnd && idea === 'answer' && role === 'melody' && progress >= 0.5 && contour.length >= 2) {
        const model = contour[ix++ % contour.length]
        const length = Math.min(n.length, model.length)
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
    if (!out.length || notes.length - phrase.length + out.length > (pattern ? 512 : 8192)) return
    if (JSON.stringify(phrase) === JSON.stringify(out)) return
    return out.sort((a, b) => a.step - b.step || a.pitch - b.pitch)
  }
  for (const t of selection.tracks) {
    const from = Math.ceil(lo),
      to = Math.min(128, Math.ceil(hi))
    const notes = transform(t.id, t.notes, from, to, 0, 1, true)
    if (notes) result.push({ op: 'replace', track: t.id, from, to, notes: notes as Note[] })
  }
  for (const l of selection.lanes) {
    if (!l.bank && !voices.some((v) => v === l.source)) continue
    for (const c of l.clips) {
      if (
        !c.gain ||
        c.reverse ||
        c.trimHead ||
        c.trimTail ||
        c.samples.length ||
        c.at >= hi ||
        c.at + c.length <= lo
      )
        continue
      const from = c.offset + Math.max(0, lo - c.at) / c.stretch,
        to = Math.min(16384, c.offset + Math.min(c.length, hi - c.at) / c.stretch)
      const notes = transform(
        l.id,
        sourceNotes(p, l, c),
        from,
        to,
        c.at - c.offset * c.stretch,
        c.stretch,
        false,
      )
      if (notes) result.push({ op: 'region', lane: l.id, clip: c.id, from, to, notes })
    }
  }
  return result.slice(0, 32)
}

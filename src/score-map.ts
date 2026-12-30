import { conductor } from './conductor.ts'
import type { Project } from './types.ts'
import { sourceNotes, type PerformanceNote, type Lane } from './production.ts'
const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const round = (n: number) => Math.round(n * 100) / 100
const scale = [0, 2, 4, 5, 7, 9, 11],
  minor = [0, 2, 3, 5, 7, 8, 10]
export function harmony(hist: number[], chord = false) {
  const total = hist.reduce((a, b) => a + b, 0)
  if (total <= 0 || hist.filter((n) => n > 0).length < (chord ? 2 : 3)) return null
  const shapes = chord
    ? ([
        ['', [0, 4, 7]],
        ['m', [0, 3, 7]],
        ['dim', [0, 3, 6]],
        ['sus4', [0, 5, 7]],
        ['7', [0, 4, 7, 10]],
        ['maj7', [0, 4, 7, 11]],
        ['m7', [0, 3, 7, 10]],
      ] as const)
    : ([
        [' major', scale],
        [' minor', minor],
      ] as const)
  const ranked = names
    .flatMap((n, root) =>
      shapes.map(([suffix, pcs]) => {
        const weights = pcs.map((i) => hist[(i + root) % 12] / total)
        const covered = weights.reduce((a, b) => a + b, 0)
        const missing = weights.filter((x) => x < 0.01).length
        const score =
          covered +
          0.19 * weights[0] +
          0.06 * weights[chord ? 2 : 4] -
          (chord ? 0.17 * missing + 0.045 * (pcs.length - 3) : 0.012 * missing)
        return { name: n + suffix, score, covered }
      }),
    )
    .sort((a, b) => b.score - a.score)
  const top = ranked[0]
  const margin = round(top.score - ranked[1].score)
  return {
    name: top.name,
    coverage: round(top.covered),
    margin,
    alternative: !chord && margin <= 0.03 ? ranked[1].name : undefined,
  }
}
const bins = () => Array<number>(12).fill(0)
export function scoreMap(p: Project) {
  const song = p.production?.timeline,
    bars = song?.bars ?? p.patch?.bars ?? 8
  const clock = conductor(song ?? { bars }, p.bpm)
  const summary = Array.from({ length: bars }, () => ({ chroma: bins(), pattern: [] as string[], notes: 0 }))
  const pcs = bins()
  const rows = new Map<
    string,
    {
      id: string
      role: string
      notes: number
      low: number
      high: number
      sum: number
      square: number
      off: number
      grid: number
    }
  >()
  let audioOnly = 0,
    partial = !!p.patch && !song
  function add(id: string, role: string, n: PerformanceNote, at = n.step, length = n.length) {
    if (at >= clock.span || at + length <= 0) return
    const row = rows.get(id) ?? { id, role, notes: 0, low: 128, high: 0, sum: 0, square: 0, off: 0, grid: 0 }
    row.notes++
    row.sum += n.velocity
    row.square += n.velocity ** 2
    row.low = Math.min(row.low, n.pitch)
    row.high = Math.max(row.high, n.pitch)
    row.off += +(Math.abs(at / 4 - Math.round(at / 4)) > 0.05)
    row.grid += +(Math.abs(at - Math.round(at)) < 0.015)
    rows.set(id, row)
    const bar = clock.barAt(at),
      b = summary[bar]
    b.notes++
    if (b.pattern.length < 1024)
      b.pattern.push([role, round(at - clock.markers[bar].start), n.pitch, round(length)].join('/'))
    if (role === 'rhythm') return
    for (let k = bar; k < bars && clock.markers[k].start < at + length; k++) {
      const weight =
        n.velocity * (Math.min(clock.markers[k].end, at + length) - Math.max(at, clock.markers[k].start))
      pcs[n.pitch % 12] += weight
      summary[k].chroma[n.pitch % 12] += weight
    }
  }
  function role(source: string, from?: string) {
    return ['drums', 'drumRoom', 'rustykit', 'membrane'].includes(source) || from === 'drums'
      ? 'rhythm'
      : ['bass', 'doubleBass', 'electricBass', 'pickedbass'].includes(source) || from === 'bass'
        ? 'bass'
        : ['strings', 'pad', 'choir'].includes(source) || from === 'pad'
          ? 'accompaniment'
          : 'melody'
  }
  const live = p.tracks.filter((t) => !t.muted && t.volume > 0 && (!p.tracks.some((x) => x.solo) || t.solo))
  if (song) {
    const byId = new Map(song.lanes.map((l) => [l.id, l]))
    for (const l of song.lanes) {
      let audible = !song.lanes.some((x) => x.solo)
      for (let a: Lane | undefined = l; a; a = a.parent ? byId.get(a.parent) : undefined) {
        if (a.mute || a.volume === 0) {
          audible = false
          break
        }
        if (a.solo) audible = true
      }
      if (!audible || l.source === 'group') continue
      if (l.frozen) {
        audioOnly++
        continue
      }
      for (const c of l.clips) {
        if (c.samples.length) {
          audioOnly++
          continue
        }
        const place = (id: string, scope: string, notes: PerformanceNote[]) => {
          for (const n of notes) {
            const lo = Math.max(0, (n.step - c.offset) * c.stretch),
              hi = Math.min(c.length, (n.step + n.length - c.offset) * c.stretch)
            if (hi > lo) add(id, scope, n, c.at + (c.reverse ? c.length - hi : lo), hi - lo)
          }
        }
        const t = p.tracks.find((t) => t.id === l.source)
        if (l.source === 'mix') {
          if (p.patch) partial = true
          for (const t of live) place(l.id + '/' + t.id, role(t.id), t.notes)
        } else if (t) place(l.id, role(t.id), t.notes)
        else place(l.id, role(l.source, l.from), sourceNotes(p, l, c))
      }
    }
  } else for (const t of live) for (const n of t.notes) add(t.id, role(t.id), n)
  const seen = new Map<string, number>()
  const sections = summary.map((b, i) => {
    const k = b.pattern.sort().join(';'),
      repeatOf = k ? seen.get(k) : undefined
    if (k && !repeatOf) seen.set(k, i + 1)
    return {
      bar: i + 1,
      seconds: round(clock.at(clock.markers[i].start)),
      chord: harmony(b.chroma, true),
      notes: b.notes,
      repeatOf,
    }
  })
  const parts = Array.from(rows.values(), ({ id, role, notes, low, high, sum, square, off, grid }) => ({
    id,
    role,
    notes,
    range: [low, high],
    velocityDeviation: round(Math.sqrt(Math.max(0, square / notes - (sum / notes) ** 2))),
    offBeatPct: round((100 * off) / notes),
    onGridPct: round((100 * grid) / notes),
    mechanical: notes >= 6 && grid / notes > 0.98 && square / notes - (sum / notes) ** 2 < 0.001,
  }))
  return {
    declaredKey: p.key,
    inferredKey: harmony(pcs),
    tempo: p.bpm,
    parts,
    sections,
    audioOnlyClips: audioOnly,
    partial: partial || !!audioOnly,
  }
}

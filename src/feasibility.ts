import type { Project } from './types.ts'
import { audibleLanes, sourceNotes, analyticalClips } from './production.ts'
import catalog from './recorded.json'
import { acousticInfo, acousticRoot } from './voices-acoustic.ts'
import { fingering, breathGap, recordingIndex } from './players.ts'
import { conductor } from './conductor.ts'
// Indicative writing ranges, not the hard limits of a sample bank.
const registers: Record<string, [number, number]> = {
  piano: [21, 108],
  feltkeys: [21, 108],
  guitar: [40, 88],
  archtop: [40, 88],
  electricBass: [28, 67],
  pickedbass: [28, 67],
  violin: [55, 103],
  cello: [36, 88],
  trumpet: [54, 86],
  clarinet: [50, 94],
  winds: [60, 96],
  pipe: [60, 96],
  shakuhachi: [50, 90],
  dizi: [60, 96],
  erhu: [62, 93],
  guqin: [36, 79],
  pipa: [45, 86],
  guzheng: [38, 86],
}
// These are the available recordings, not a claim that every velocity layer
// was heard. A sample root at the edge of a bank may still be transposed.
const banks = new Map<string, ReturnType<typeof acousticInfo>>()
function bankInfo(source: string, index: number | undefined) {
  const key = index == null ? source : 'recording' + index
  let bank = banks.get(key)
  if (bank) return bank
  if (index != null) bank = acousticInfo(index)
  else if (Object.hasOwn(catalog, source)) {
    const rows = (catalog[source as keyof typeof catalog] as (string | number)[][]).filter(
      (r) => Number(r[1]) > 0,
    )
    bank = {
      keys: [...new Set(rows.map((r) => Number(r[0])))],
      count: rows.length,
      layers: Math.max(...rows.map((r) => Number(r[1]))),
      alternate: rows.some((r) => Number(r[2]) > 1),
      loop: false,
    }
  }
  if (bank) banks.set(key, bank)
  return bank
}
export function playability(p: Project) {
  const timeline = p.production?.timeline
  if (!timeline) return []
  const clock = conductor(timeline, p.bpm)
  return audibleLanes(timeline.lanes).flatMap((l) => {
    const guitar = ['guitar', 'archtop', 'electricBass', 'pickedbass'].includes(l.source)
    const wind = ['pipe', 'winds', 'shakuhachi', 'clarinet', 'trumpet', 'dizi'].includes(l.source)
    const bounds = registers[l.source]
    let range = 0,
      hands = 0,
      breath = 0,
      technique = 0,
      notes = 0
    // A cut is not a breath. Work in conductor time across the entire lane.
    const events = analyticalClips(l)
      .flatMap((c) => {
        if (c.samples.length || !c.gain) return []
        return sourceNotes(p, l, c).flatMap((n) => {
          const lo = Math.max(0, (n.step - c.offset) * c.stretch)
          const hi = Math.min(c.length, (n.step + n.length - c.offset) * c.stretch)
          if (hi <= lo) return []
          return [
            {
              ...n,
              style: n.style ?? l.style,
              step: c.at + (c.reverse ? c.length - hi : lo),
              length: hi - lo,
            },
          ]
        })
      })
      .sort((a, b) => a.step - b.step || a.pitch - b.pitch)
    const frets = guitar
      ? fingering(events, ['electricBass', 'pickedbass'].includes(l.source), l.fretHand)
      : []
    let maxShift: number | null = null
    let layers = 0,
      alternate = false,
      outsideRoots = 0
    let last = -1,
      start = -1
    for (const [i, n] of events.entries()) {
      notes++
      const index = recordingIndex(l.source, n.style)
      const bank = !l.pack && !l.bank ? bankInfo(l.source, index) : undefined
      if (bank) {
        layers = Math.max(bank.layers, layers)
        alternate ||= bank.alternate
        if (l.source !== 'rustykit') {
          const root =
            index == null
              ? bank.keys.reduce((a, b) => (Math.abs(a - n.pitch) <= Math.abs(b - n.pitch) ? a : b))
              : acousticRoot(index, n.pitch)
          if (n.pitch < Math.min(...bank.keys) || n.pitch > Math.max(...bank.keys)) outsideRoots++
          maxShift = Math.max(maxShift ?? 0, Math.abs(root - n.pitch))
        }
      }
      if (bounds && (n.pitch < bounds[0] || n.pitch > bounds[1])) range++
      if (guitar && (!frets[i] || frets[i]?.collision)) hands++
      if (
        guitar &&
        ['slide', 'hammer', 'pull'].includes(n.style) &&
        (!i ||
          frets[i]?.string !== frets[i - 1]?.string ||
          (n.style === 'hammer' && n.pitch <= events[i - 1].pitch) ||
          (n.style === 'pull' && n.pitch >= events[i - 1].pitch))
      )
        technique++
      if (wind) {
        const t = clock.at(n.step),
          end = clock.at(n.step + n.length)
        if (t - last > breathGap) start = t
        if (end - start > (l.breathSeconds ?? 6) + 1e-6) {
          const units = Math.ceil((end - start - 1e-6) / (l.breathSeconds ?? 6)) - 1
          breath += units
          start += units * (l.breathSeconds ?? 6)
        }
        if (last > t + 0.05) technique++
        last = Math.max(last, end)
      }
    }
    return notes
      ? [
          {
            id: l.id,
            source: l.source,
            notes,
            range,
            rangeChecked: !!bounds,
            maxShift,
            recording: layers ? { layers, alternate, outsideRoots } : null,
            hands,
            breath,
            technique,
          },
        ]
      : []
  })
}

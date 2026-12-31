import { instrumentSchema, type InstrumentBank, type Region } from './voices-regions.ts'
import type { Lane, PerformanceNote } from './production.ts'

export type Combination = 'layers' | 'alternate' | 'transition'
export function combineBanks(a: InstrumentBank, b: InstrumentBank, mode: Combination, split = 82) {
  const zones: Region[] = []
  if (mode === 'layers') {
    if (!Number.isInteger(split) || split < 8 || split > 119)
      throw Error('Choose a velocity split between 8 and 119')
    for (const [bank, lo, hi] of [
      [a, 1, split],
      [b, split + 1, 127],
    ] as const) {
      const width = hi - lo + 1
      for (const z of bank.zones)
        zones.push({
          ...z,
          velLo: lo + Math.floor((Math.max(0, z.velLo - 1) * width) / 127),
          velHi: lo + Math.ceil((z.velHi * width) / 127) - 1,
        })
    }
  } else if (mode === 'alternate') {
    const key = (r: Region) =>
      [r.lo, r.hi, r.root, r.velLo, r.velHi, !!r.off, !!r.legato, r.previous, r.cycle].join('/')
    const pools = [a, b].map((bank) => new Set(bank.zones.map(key)))
    if (pools.some((pool, i) => [...pool].some((k) => !pools[1 - i].has(k))))
      throw Error('Alternating takes need matching key ranges and velocity layers')
    for (const [index, bank] of [a, b].entries())
      for (const z of bank.zones) zones.push({ ...z, cycle: 2 * z.cycle, order: z.order * 2 - 1 + index })
  } else {
    const supplied = b.zones.filter((z) => z.legato)
    zones.push(
      ...a.zones.filter((z) => !z.legato),
      ...(supplied.length ? supplied : b.zones.filter((z) => !z.off).map((z) => ({ ...z, legato: true }))),
    )
  }
  return instrumentSchema.parse({ name: (mode + ' · ' + a.name + ' + ' + b.name).slice(0, 96), zones })
}
export function coverage(bank: InstrumentBank, notes: PerformanceNote[]) {
  const attack = bank.zones.filter((z) => !z.legato && !z.off)
  const roots = [...new Set(attack.map((z) => z.root))].sort((a, b) => a - b)
  const distance = notes.map((n) => {
    const zones = attack.filter((z) => n.pitch >= z.lo && n.pitch <= z.hi)
    return zones.length ? Math.min(...zones.map((z) => Math.abs(n.pitch - z.root))) : null
  })
  return {
    roots,
    layers: new Set(attack.map((z) => z.velLo + '/' + z.velHi)).size,
    alternates: Math.max(1, ...attack.map((z) => z.cycle)),
    transitions: bank.zones.filter((z) => z.legato).length,
    release: bank.zones.filter((z) => z.off).length,
    unassigned: distance.filter((d) => d === null).length,
    transposed: distance.filter((d) => d != null && d > 0).length,
    maxShift: distance.reduce<number>((a, b) => Math.max(a, b ?? 0), 0),
  }
}

export const expressionPresets = ['bow', 'breath', 'bend', 'vibrato', 'roll', 'release', 'slur'] as const
export function expressive(
  n: PerformanceNote,
  mode: (typeof expressionPresets)[number],
  index = 0,
): PerformanceNote {
  const point = (pos: number, bend: number, pressure: number, tone: number) => ({
    at: pos * n.length,
    bend,
    pressure,
    tone,
  })
  if (mode === 'roll') return { ...n, style: 'tremolo' }
  if (mode === 'slur') return { ...n, style: 'legato' }
  if (mode === 'release')
    return {
      ...n,
      style: 'soft',
      expression: [point(0, 0, 0.64, 0.65), point(0.6, 0, 0.5, 0.5), point(1, -0.08, 0.14, 0.23)],
    }
  if (mode === 'vibrato')
    return {
      ...n,
      style: 'vibrato',
      expression: [point(0, 0, 0.54, 0.51), point(0.6, 0, 0.8, 0.68), point(1, 0, 0.32, 0.34)],
    }
  if (mode === 'bend')
    return {
      ...n,
      style: 'slide',
      expression: [
        point(0, 0, 0.58, 0.62),
        point(0.31, 2, 0.81, 0.77),
        point(0.66, 1.91, 0.72, 0.69),
        point(0.96, 0, 0.42, 0.42),
      ],
    }
  if (mode === 'bow')
    return {
      ...n,
      style: 'bow',
      bowDown: index % 2 === 0,
      expression: [
        point(0, -0.038, 0.34, 0.43),
        point(0.14, 0, 0.8, 0.77),
        point(0.62, 0.012, 0.61, 0.66),
        point(1, 0, 0.24, 0.35),
      ],
    }
  return {
    ...n,
    style: 'breath',
    expression: [
      point(0, -0.14, 0.33, 0.41),
      point(0.09, 0, 0.73, 0.8),
      point(0.7, 0, 0.57, 0.6),
      point(1, -0.09, 0.18, 0.3),
    ],
  }
}
export function palettes(l: Lane): (typeof expressionPresets)[number][] {
  if (['strings', 'violin', 'cello', 'erhu'].includes(l.source)) return ['bow', 'vibrato', 'slur', 'roll']
  if (['winds', 'pipe', 'dizi', 'shakuhachi', 'trumpet', 'clarinet'].includes(l.source))
    return ['breath', 'vibrato', 'slur', 'release']
  if (
    ['guzheng', 'guqin', 'pipa', 'harp', 'guitar', 'archtop', 'pickedbass', 'electricBass'].includes(l.source)
  )
    return ['bend', 'roll', 'vibrato', 'slur']
  return l.bank ? ['roll', 'slur', 'release'] : []
}

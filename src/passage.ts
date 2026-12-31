import type { Project } from './types.ts'
import type { scoreMap } from './score-map.ts'
import { conductor } from './conductor.ts'
export const sectionNames = ['intro', 'verse', 'chorus', 'bridge', 'outro', 'drop'] as const
export const voiceParts = ['drums', 'bass', 'lead', 'pad', 'rhythm', 'melody', 'accompaniment'] as const
export type Passage = {
  section?: (typeof sectionNames)[number]
  occurrence?: number
  firstBar?: number
  lastBar?: number
  parts?: (typeof voiceParts)[number][]
  preserveMelody?: boolean
  exclude?: string[]
  drumKeys?: number[]
  protectedKeys?: number[]
  protectedBars?: number[]
  guards?: { first: number; last: number; voices: string[]; keys: number[] }[]
  setting?: { source: (typeof import('./production.ts').voices)[number] } | { room: number; slot?: number }
  inferred?: boolean
  strict?: boolean
  direction?:
    | 'rewrite'
    | 'denser'
    | 'sparser'
    | 'trim'
    | 'groove'
    | 'punch'
    | 'air'
    | 'rest'
    | 'enter'
    | 'build'
    | 'tension'
    | 'release'
    | 'resolve'
    | 'space'
    | 'drive'
    | 'counterline'
  gainDb?: number
  heldLanes?: string[]
  answer?: string
  responseEnd?: number
  protectEnding?: boolean
  preserveCadence?: boolean
  returnHome?: boolean
  targetLane?: string
  mixer?: Pick<
    import('./production.ts').MixMove,
    'kind' | 'amount' | 'slot' | 'frequency' | 'startHz' | 'settings'
  >
  request?: string
  followPitch?: number
  from?: number
  to?: number
}
type Score = ReturnType<typeof scoreMap>
export function passage<T extends Passage>(p: Project, score: Score, opts: T): T {
  if (!opts.section && opts.firstBar == null && opts.lastBar == null) return opts
  const clock = conductor(p.production?.timeline ?? { bars: 8 }, p.bpm)
  const part = opts.section
    ? score.music.form.find((f) => f.label === opts.section && f.occurrence === (opts.occurrence ?? 1))
    : undefined
  if (opts.section && !part) throw Error('No matching section. Use analyze_structure or specify bar numbers.')
  const start = Math.max(part?.from ?? 1, opts.firstBar ?? 1),
    end = Math.min(part?.to ?? clock.markers.length, opts.lastBar ?? clock.markers.length)
  if (
    start > end ||
    !clock.markers[start - 1] ||
    !clock.markers[end - 1] ||
    (opts.lastBar ?? 0) > clock.markers.length
  )
    throw Error('Choose bars inside the song')
  const from = Math.max(opts.from ?? 0, clock.markers[start - 1].start),
    to = Math.min(opts.to ?? clock.span, clock.markers[end - 1].end)
  if (from >= to) throw Error('No overlap between section and range')
  return { ...opts, from, to }
}
export function includesVoice(o: Passage, role: string, track?: string) {
  if (
    o.exclude?.some(
      (k) =>
        k === track ||
        k === role ||
        (k === 'drums' && role === 'rhythm') ||
        (k === 'pad' && role === 'accompaniment') ||
        (k === 'lead' && role === 'melody'),
    )
  )
    return false
  if (o.preserveMelody && (role === 'melody' || track === 'lead')) return false
  return (
    !o.parts?.length ||
    o.parts.some(
      (k) =>
        k === role ||
        k === track ||
        ({ drums: 'rhythm', pad: 'accompaniment', lead: 'melody' } as Record<string, string>)[k] === role,
    )
  )
}

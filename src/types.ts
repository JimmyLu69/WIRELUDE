import type { Patch, Harmony } from './patchTypes.ts'
export const IDS = ['drums', 'bass', 'lead', 'pad'] as const
export type TrackId = (typeof IDS)[number]
export const WAVES = ['sine', 'triangle', 'sawtooth', 'square'] as const
export type Wave = (typeof WAVES)[number]
export const liveSource = Symbol('MIDI origin')
export const sustainOffset = Symbol('Elapsed sustain in seconds')
export const takeOrdinal = Symbol('Timeline take')
export const gestureCurve = Symbol('Timeline expression')
export const motionPath = Symbol('Expression transforms')
export const pedalPath = Symbol('Sustain pedals')
export const flushPath = Symbol('Flush points')
export type Note = {
  // Runtime only. Input identity and performance routing never enter saved patterns.
  [liveSource]?: import('./performanceRuntime.ts').Origin
  [motionPath]?: import('./performanceRuntime.ts').Motion
  [pedalPath]?: string[]
  [flushPath]?: string[]
  trimDb?: number
  pan?: number
  pressure?: number
  wheel?: number
  bend?: number
  // In seconds relative to this voice. Populated only by the timeline player.
  [takeOrdinal]?: number
  [sustainOffset]?: number
  [gestureCurve]?: { at: number; bend: number; pressure: number; tone: number }[]
  bendStart?: number
  bendTime?: number
  vibrato?: number
  vibratoRate?: number
  voice?: number
  step: number // 0..127 in sixteenths, eight 4/4 bars
  pitch: number // MIDI 24..96. drums only 36 kick, 38 snare, 42 hat, 46 open hat
  length: number // integer steps 1..128-step
  velocity: number // 0.01..1
}
export type Track = {
  id: TrackId
  name: string
  muted: boolean
  solo: boolean
  locked: boolean
  volume: number // 0..1
  pan: number // -1..1
  wave: Wave
  acoustic?: number // 0 = synth, 1..10 = built-in instruments in catalog order
  drumKit?: number // 0 keeps the original percussion engine, 1..4 select a kit
  cutoff: number // 80..16000 Hz
  resonance: number // .1..12 Q
  attack: number // .001..1 s
  release: number // .02..2 s
  lfoRate: number // .1..12 Hz
  lfoDepth: number // 0..1
  lfoTarget: 'cutoff' | 'volume' | 'off'
  delay: number // 0..1 wet
  notes: Note[]
}
export type Project = {
  version: 1
  name: string
  bpm: number // 60..200, fractional BPM supported
  key: string // display metadata
  patch?: Patch
  production?: import('./production.ts').Production
  tracks: Track[] // IDS order
}
export type TrackPatch = Partial<Omit<Track, 'id' | 'notes' | 'locked'>>
export type Edit =
  | import('./production.ts').RegionEdit
  | { op: 'production'; value: import('./production.ts').Production | null }
  | { op: 'harmony'; value: Harmony | null }
  | { op: 'patch'; value: Patch | null }
  | { op: 'module'; id: string; set: Record<string, number> }
  | { op: 'project'; name?: string; bpm?: number; key?: string }
  | { op: 'track'; track: TrackId; set: TrackPatch }
  | { op: 'lock'; track: TrackId; locked: boolean }
  | { op: 'replace'; track: TrackId; from: number; to: number; notes: Note[] } // absolute steps [from,to) by onset
  | { op: 'transpose'; track: TrackId; from: number; to: number; semitones: number }

export type Draft = { project: Project; label: string; author: string; base: number }
export type Session = {
  revision: number
  project: Project
  draft: Draft | null
  canUndo: boolean
  canRedo: boolean
  activity: { label: string; author: string; time: number }[]
}
export type Action = {
  revision: number
  author?: string
  label?: string
} & (
  | { type: 'apply' | 'propose'; edits: Edit[] }
  | { type: 'accept' | 'reject' | 'undo' | 'redo' }
  | { type: 'load'; project: Project }
)

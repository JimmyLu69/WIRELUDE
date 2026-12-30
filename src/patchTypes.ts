import type { Note } from './types'
import type { InstrumentBank } from './voices-regions.ts'

export type ParamSpec = {
  label: string
  min: number
  max: number
  step: number
  initial: number
  options?: string[]
  unit?: string
}
export type ModuleSpec = {
  name: string
  group: string
  description: string
  inputs?: ('audio' | 'events' | 'control' | 'side')[]
  modulatable?: string[]
  params: Record<string, ParamSpec>
}
export type AudioClip = {
  sample: string
  step: number
  length: number
  level: number
  offset: number
  portion: number
  reverse?: boolean
  lane: number
}
export type Stage = { pitch: number; count: number; gate: 'once' | 'repeat' | 'hold' | 'rest' }
export type Ring = { pitch: number; phase: number; values: number[] }
export type Command = { target: string; key: string; value: number; step: number }
export type Scene = { name: string; values: Command[]; duration?: number }
export type StemSong = {
  name: string
  // Musical position in quarter notes, followed by the tempo in BPM.
  tempo: [number, number][]
  beatOffset: number
  beats?: number
  beatUnit?: number
  bars?: number
  harmony?: Harmony
}
export type PatchNode = {
  localScale?: boolean
  id: string
  kind: string
  x: number
  y: number
  params: Record<string, number>
  bypass?: boolean
  pattern?: Note[]
  stages?: Stage[]
  rings?: Ring[]
  slots?: Note[][]
  muted?: number[]
  cues?: Command[]
  scenes?: Scene[]
  targets?: string[]
  watch?: { target: string; key: string; normalized?: boolean }
  curve?: { x: number; y: number }[]
  text?: string
  sample?: string
  clips?: AudioClip[]
  pads?: Record<string, string>
  bank?: InstrumentBank
  pedals?: { down: number; up: number }[]
  songs?: Record<string, StemSong>
  name?: string
  cc?: Record<string, number>
  cc14?: Record<string, number>
  automation?: Record<string, { step: number; value: number }[]>
}
export type Unit = {
  input?: AudioNode
  output?: AudioNode
  taps?: Record<string, AudioNode>
  scheduleCycle?: (start: number, offset: number) => void
  params?: Record<string, AudioParam>
  dispose?: () => void
  side?: AudioNode
  perform?: (note: Note) => () => void
  expression?: (pressure?: number, wheel?: number, bend?: number) => void
  trigger?: (time: number, duration: number, pitch: number, velocity: number, note?: Note) => void
}
export type Cable = {
  from: string
  tap?: string
  to: string
  port: string
  amount?: number
}
export type Harmony = { root: number; mode: string }
export type Patch = {
  harmony?: Harmony
  nodes: PatchNode[]
  cables: Cable[]
  bars?: number
  beats?: number
  swing?: number
  beatUnit?: number
  swingInterval?: number
  tuning?: number
  transpose?: number
}

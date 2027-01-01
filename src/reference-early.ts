import type { Result } from './reference-cache.ts'

// Browser startup and the editor share these File objects only in memory.
export const intake: {
  ready?: () => Promise<void>
  files: File[]
  weights: WeakMap<File, number>
  pending: WeakMap<File, { work: Promise<Result>; worker: Worker; id: string }>
} = {
  files: [],
  weights: new WeakMap(),
  pending: new WeakMap(),
}

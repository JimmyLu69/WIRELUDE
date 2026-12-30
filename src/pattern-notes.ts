import { z } from 'zod'
import type { Note, TrackId } from './types.ts'

// Arrangement notes and clip-local versions of a loop follow identical limits.
export const STEPS = 128
export const MAX_NOTES = 512
const drumPitches = new Set([36, 38, 42, 46])
const value = (min: number, max: number) => z.number().finite().min(min).max(max)
export const expressions = {
  trimDb: value(-48, 18).optional(),
  pan: z.number().min(-1).max(1).optional(),
  pressure: z.number().min(0).max(1).optional(),
  wheel: z.number().min(0).max(1).optional(),
  bend: z.number().min(-96).max(96).optional(),
  bendStart: z.number().min(-96).max(96).optional(),
  bendTime: z.number().min(0).max(60000).optional(),
  vibrato: z.number().min(0).max(24).optional(),
  vibratoRate: z.number().min(0).max(100).optional(),
  voice: z.number().int().min(0).max(15).optional(),
}
export const patternNotes = z
  .array(
    z
      .object({
        ...expressions,
        step: value(0, STEPS - 1).int(),
        pitch: value(24, 96).int(),
        length: value(1, STEPS).int(),
        velocity: value(0.01, 1),
      })
      .strict()
      .refine((n) => n.step + n.length <= STEPS, 'Note extends beyond the loop'),
  )
  .max(MAX_NOTES)

export function checkNotes(ctx: z.RefinementCtx, id: TrackId, events: Note[], from = 0, to = STEPS) {
  const seen = new Set<number>()
  for (const [index, { step, pitch }] of events.entries()) {
    const code = step * 128 + pitch
    const message =
      step < from || step >= to
        ? 'Note onset outside the replacement range'
        : id === 'drums' && !drumPitches.has(pitch)
          ? 'Drums accept only pitches 36, 38, 42 and 46'
          : seen.has(code)
            ? 'Duplicate note at the same step and pitch'
            : ''
    if (message) {
      ctx.addIssue({ code: 'custom', path: ['notes', index], message })
      return
    }
    seen.add(code)
  }
}

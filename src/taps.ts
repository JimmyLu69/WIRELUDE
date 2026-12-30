import { processEvents } from './events.ts'
import { stereoTaps } from './sections.ts'
import { routerTaps } from './audioRouter.ts'
import { drumTaps } from './voices-drums.ts'
import type { PatchNode, Cable } from './patchTypes.ts'
import type { Note } from './types.ts'
import type { Context } from './events-kit.ts'

const letters = [...'ABCDEFGH']
const numbers = Array.from({ length: 16 }, (_, i) => String(i + 1))
const keys = Array.from({ length: 128 }, (_, i) => 'Key ' + i)
const choices: Record<string, string[]> = {
  drumSynth: drumTaps,
  audioRouter: routerTaps,
  splitter: stereoTaps,
  feedback: ['Through', 'Return'],
  boundsToPulse: ['Min', 'Max'],
  gridSliders: ['1', '2', '3', '4', '5', '6', '7', '8'],
  script: ['1', '2', '3', '4'],
  noteHocket: ['A', 'B'],
  pulseHocket: ['A', 'B'],
  radioSequencer: letters,
  noteStepper: numbers,
  noteSorter: [...numbers, ...keys],
  noteExpression: ['Match', 'Reject', 'A', 'B', 'C', 'D', 'E'],
  noteRouter: ['Main', 'Side', 'Merge', 'Split', 'Low', 'High'],
  pulseRouter: ['A', 'B', 'Merge', 'Alternate', 'Odd', 'Even'],
  noteChain: ['Input', 'Next'],
}
export function taps(kind: string): readonly string[] {
  return Object.hasOwn(choices, kind) ? choices[kind] : []
}
// Colons cannot appear in node IDs. Keep the existing default stream and only
// compute a named stream once, even if several cables listen to that tap.
export function streamId(c: Pick<Cable, 'from' | 'tap'>) {
  return c.tap ? c.from + ':' + c.tap : c.from
}
export function eventsAtTap(n: PatchNode, tap: string, input: Note[], ctx: Context): Note[] {
  const index = taps(n.kind).indexOf(tap)
  if (index < 0) return []
  const run = (overrides: Record<string, number>) =>
    processEvents({ ...n, params: { ...n.params, ...overrides } }, input, ctx)
  switch (n.kind) {
    case 'script':
      return (n.slots?.[index] ?? []).filter((e) => e.step < ctx.steps)
    case 'noteHocket':
    case 'pulseHocket':
    case 'radioSequencer':
      return run({ lane: index })
    case 'noteStepper':
      return index < n.params.count ? run({ lane: index + 1 }) : []
    case 'noteSorter':
      return index < 16 ? run({ index: index + 1 }) : input.filter((e) => Math.round(e.pitch) === index - 16)
    case 'noteExpression':
      if (index < 2) return run({ reject: index })
      return processEvents(
        { ...n, text: n.text?.split('\n')[index - 2] ?? '0', params: { ...n.params, reject: 0 } },
        input,
        ctx,
      )
    case 'noteChain':
      return index === 0 ? input : run({ through: 0 })
    case 'noteRouter':
      return index < 4
        ? run({ route: index })
        : input.filter((e) => e.pitch < n.params.split === (index === 4))
    case 'pulseRouter':
      return index < 4
        ? run({ route: index })
        : input.filter((e) => Math.floor(e.step / n.params.period) % 2 === index - 4)
    default:
      return []
  }
}

import { amount, mod, option, value } from './events-kit.ts'
import { scales } from './events-theory.ts'
import type { PatchNode } from './patchTypes.ts'
import { liveSource, type Note } from './types.ts'

export const keyboardParams = {
  layout: option('Layout', [
    'Custom',
    'Chromatic',
    'Diatonic',
    'Major thirds',
    'Chord tones',
    'Chords',
    'Guitar',
    'Scale rows',
    'Drums',
    'All pads',
  ]),
  scale: option('Scale', Object.keys(scales)),
  octave: value('Octave shift', -4, 4, 0),
  arrangement: option('Arrangement', ['Full', 'Five + chord strip', 'Six + chord strip']),
  latch: option('Latch', ['Off', 'On']),
  strike: amount('Pad velocity', 0.8),
  padBase: value('Drum / pads offset', 0, 112, 0),
  latchChords: option('Latch chord tones', ['Off', 'On']),
  preserveRoot: option('Preserve root', ['Off', 'On'], 1),
}
type Params = Record<string, number>
function stripWidth(p: Params) {
  const split = p.arrangement === 2 || (p.arrangement === 1 && [0, 1, 2, 3, 7].includes(p.layout))
  return split ? Math.min(3, Math.max(0, p.width - (p.arrangement === 1 ? 5 : 6))) : 0
}
export function gridPitches(index: number, p: Params): number[] {
  const x = mod(index, p.width),
    y = Math.floor(index / p.width)
  const root = p.root + 12 * (p.octave ?? 0)
  const strip = stripWidth(p)
  const col = x - strip
  const scale = Object.values(scales)[p.scale] ?? scales.Major
  const degree = (d: number) => root + Math.floor(d / scale.length) * 12 + scale[mod(d, scale.length)]
  const notes = () => {
    if (col < 0) return []
    if (p.arrangement === 2) return [root + y * 6 + col]
    switch (p.layout) {
      case 1:
        return [root + y * 5 + col]
      case 2:
        return strip ? (col > 0 && col < 4 ? [degree(y * 3 + col - 1)] : []) : [degree(y * 3 + col)]
      case 3:
        return [root + y * 4 + col]
      case 4:
        return [degree(y + 2 * (col % 3)) + 12 * Math.floor(col / 3)]
      case 5: {
        const voicings = [
          [0, 2, 4],
          [0, 2, 4, 6],
          [0, 2, 4, 5],
          [-3, 0, 2],
          [0, 3, 4],
          [0, 1, 4],
          [0, 1, 2, 4, 6],
          [0, 1, 2, 3, 4, 6],
        ]
        return (voicings[col] ?? []).map((d) => degree(y + d))
      }
      case 6:
        return [root + 5 * y + col - (y >= 4 ? 1 : 0)]
      case 7: {
        if (scale.length > 8) return []
        if (strip && col === 0) {
          if (scale.length !== 7) return []
          const passing = degree(y % 2 ? 4 : 0) + 12 * Math.floor(y / 2) - 1
          return [passing - Number(scale.includes(mod(passing - root, 12)))]
        }
        const slot = y * 4 + col - (strip ? 1 : 0)
        return slot % 8 < scale.length ? [degree(slot % 8) + Math.floor(slot / 8) * 12] : []
      }
      case 8:
        return y < 4 && col < 4 ? [(p.padBase ?? 0) + 4 * y + col] : []
      case 9:
        return [(p.padBase ?? 0) + index]
      default:
        return [root + y * p.row + col * p.col]
    }
  }
  return notes().filter((n) => n >= 0 && n <= 127)
}

type StripButton = number | 'enabled' | 'chords' | 'keys'
export function stripButton(index: number, p: Params): StripButton | undefined {
  const x = index % p.width,
    y = Math.floor(index / p.width)
  if (x >= stripWidth(p)) return
  if (y === 7) return (['enabled', 'chords', 'keys'] as const)[x]
  const count = (Object.values(scales)[p.scale] ?? scales.Major).length
  if (y < count && y < 7) return (x - 1) * count + y
}
export function chordStrip(p: Params) {
  const tones = new Set([0])
  const state = { enabled: true, chords: !!p.latchChords, keys: !!p.latch }
  const scale = Object.values(scales)[p.scale] ?? scales.Major
  const down = (button: StripButton) => (typeof button === 'number' ? tones.has(button) : state[button])
  function press(button: StripButton) {
    if (typeof button !== 'number') {
      state[button] = !state[button]
      return
    }
    if (button === 0 && p.preserveRoot) return
    if (state.chords && tones.has(button)) {
      tones.delete(button)
      return
    }
    tones.add(button)
    if (!state.chords)
      return () => {
        tones.delete(button)
      }
  }
  function voice(notes: number[]) {
    if (!state.enabled || !stripWidth(p)) return notes
    const keys = new Set<number>()
    for (const key of notes) {
      const pc = mod(key - p.root, 12)
      const d = scale.findLastIndex((x) => x <= pc)
      for (const step of tones) {
        const degree = d + step
        const pitch =
          key - scale[d] + scale[mod(degree, scale.length)] + 12 * Math.floor(degree / scale.length)
        if (pitch >= 0 && pitch <= 127) keys.add(pitch)
      }
    }
    return [...keys].sort((a, b) => a - b)
  }
  return { state, down, press, voice }
}

// Separate real-time pad state from deterministic playback of a recorded pattern.
const liveStrips = new WeakMap<PatchNode, ReturnType<typeof chordStrip>>()
export function liveStrip(node: PatchNode) {
  let strip = liveStrips.get(node)
  if (!strip) {
    strip = chordStrip(node.params)
    liveStrips.set(node, strip)
  }
  return strip
}
export function gridEvents(input: Note[], node: PatchNode, p: Params) {
  const sequence = chordStrip(p)
  const pending = new Map<number, { end: number; release: () => void }>()
  const output: Note[] = []
  for (const n of input) {
    if (n.pitch < p.start) continue
    const i = Math.floor(n.pitch - p.start)
    const origin = n[liveSource]
    const strip = origin ? liveStrip(node) : sequence
    for (const [key, hit] of pending)
      if (hit.end <= n.step) {
        hit.release()
        pending.delete(key)
      }
    const button = stripButton(i, p)
    if (button !== undefined) {
      const release = strip.press(button)
      if (release) {
        if (origin) (origin.onLift ??= new Set()).add(release)
        else pending.set(i, { end: n.step + n.length, release })
      }
    } else {
      for (const pitch of strip.voice(gridPitches(i, p))) output.push({ ...n, pitch })
    }
  }
  return output
}

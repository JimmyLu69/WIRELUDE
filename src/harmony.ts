import type { Patch, PatchNode, Harmony } from './patchTypes.ts'
import { scales, names } from './events-theory.ts'

export const modes = Object.keys(scales) as [keyof typeof scales, ...(keyof typeof scales)[]]
// Retain existing numeric menu values for v0.1 projects.
export const vocalModes = [
  'Chromatic',
  'Major',
  'Minor',
  'Major pentatonic',
  'Minor pentatonic',
  ...modes.filter(
    (m) => !['Chromatic', 'Major', 'Minor', 'Major pentatonic', 'Minor pentatonic'].includes(m),
  ),
]
export const progressionModes = [
  'Major',
  'Minor',
  'Dorian',
  'Mixolydian',
  ...modes.filter((m) => !['Major', 'Minor', 'Dorian', 'Mixolydian'].includes(m)),
]
export function degrees(name: string) {
  return Object.hasOwn(scales, name) ? scales[name as keyof typeof scales] : scales.Chromatic
}
export function harmonyLabel(h?: Harmony) {
  return h ? names[h.root] + ' ' + h.mode : 'Local scales'
}
// Seven-note modes use consecutive letter names, including E# or Cb when needed.
export function scaleNames(h: Harmony) {
  const pcs = degrees(h.mode)
  const start = 'CDEFGAB'.indexOf(names[h.root][0])
  return pcs.map((pc, i) => {
    const pitch = (pc + h.root) % 12
    if (pcs.length !== 7) return names[pitch]
    const k = (start + i) % 7
    const offset = ((pitch - [0, 2, 4, 5, 7, 9, 11][k] + 18) % 12) - 6
    return 'CDEFGAB'[k] + (offset > 0 ? '#' : 'b').repeat(Math.abs(offset))
  })
}
export function followsHarmony(kind: string) {
  return [
    'scale',
    'scaleDegree',
    'whiteKeys',
    'diatonicChord',
    'gridKeyboard',
    'noteSinger',
    'chaosEngine',
    'autoTalent',
  ].includes(kind)
}
export function overridden(kind: string, param: string) {
  return (
    param === 'root' || param === 'scale' || (kind === 'autoTalent' && /^(?:tone\d+|tuning)$/.test(param))
  )
}

// Resolve for playback only. A local scale survives changes in the global key.
// Keep identity stable for the live keyboard's latch state.
const cache = new WeakMap<PatchNode, { signature: string; node: PatchNode }>()
export function harmonicNode(n: PatchNode, patch: Patch): PatchNode {
  const h = patch.harmony
  if (!h || !followsHarmony(n.kind) || n.localScale) return n
  const signature = [h.root, h.mode, patch.tuning].join('/')
  const previous = cache.get(n)
  if (n.kind === 'gridKeyboard' && previous?.signature === signature) return previous.node
  const params = { ...n.params, root: h.root, scale: modes.findIndex((m) => m === h.mode) }
  if (n.kind === 'gridKeyboard' || n.kind === 'chaosEngine') {
    params.root += Math.floor(n.params.root / 12) * 12
    const ceiling = n.kind === 'gridKeyboard' ? 127 : 84
    if (params.root > ceiling) params.root -= 12
  }
  if (n.kind === 'noteSinger') params.scale = vocalModes.indexOf(h.mode)
  if (n.kind === 'chaosEngine') params.scale = progressionModes.indexOf(h.mode)
  if (n.kind === 'autoTalent') {
    params.scale = 5
    const steps = degrees(h.mode)
    const p: Record<string, number> = params
    p.tuning = patch.tuning ?? 440
    for (let i = 0; i < 12; i++) p['tone' + i] = Number(steps.includes((i - h.root + 12) % 12))
  }
  const node = { ...n, params }
  if (n.kind === 'gridKeyboard') cache.set(n, { signature, node })
  return node
}

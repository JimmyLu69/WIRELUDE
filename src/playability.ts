import type { Project } from './types.ts'
import { sourceNotes, voices } from './production.ts'
import { phrased } from './players.ts'
import { describePack } from './packs.ts'
export function playability(p: Project) {
  let checked = 0,
    requested = 0,
    connected = 0,
    breaths = 0,
    bows = 0,
    skipped = 0,
    total = 0
  const warnings: {
    lane: string
    clip: string
    step: number
    pitch: number
    issue: string
    alternative?: unknown
  }[] = []
  const cache = new Map<string, ReturnType<typeof describePack>>()
  for (const lane of p.production?.timeline?.lanes ?? []) {
    if (lane.source === 'group') continue
    if (lane.frozen || lane.bank || !voices.some((v) => v === lane.source)) {
      skipped++
      continue
    }
    for (const clip of lane.clips) {
      if (!clip.gain || clip.samples.length || clip.reverse) {
        skipped++
        continue
      }
      const notes = sourceNotes(p, lane, clip).filter(
        (n) => n.step >= clip.offset && n.step < clip.offset + clip.length / clip.stretch,
      )
      if (checked + notes.length > 65536) {
        skipped++
        continue
      }
      const plan = phrased(notes, { ...lane, human: 0 }, 15 / p.bpm)
      for (const [i, h] of plan.entries()) {
        const warn = (issue: string, alternative?: unknown) => {
          total++
          if (warnings.length < 128)
            warnings.push({
              lane: lane.id,
              clip: clip.id,
              step: clip.at + ((h.t * p.bpm) / 15 - clip.offset) * clip.stretch,
              pitch: h.pitch,
              issue,
              alternative,
            })
        }
        checked++
        if (lane.pack) {
          const key = lane.pack + '/' + h.pitch + '/' + h.style
          if (!cache.has(key)) cache.set(key, describePack(lane.pack, lane, h.pitch, h.style, h.v))
          const m = cache.get(key)!
          if (['extreme', 'unmapped', 'substitute'].includes(m.risk) || m.method === 'fallback')
            warn(m.reason ?? m.risk, m.alternative)
        }
        if (['guitar', 'archtop', 'electricBass', 'pickedbass'].includes(lane.source)) {
          if (!h.position) warn('Outside the fretboard')
          else if (h.position.collision) warn('String is already sounding')
          else if (h.position.travel > 10 && i && h.t - plan[i - 1].t < 0.13) warn('Fast position change')
        }
        if (['winds', 'pipe', 'clarinet', 'trumpet', 'dizi', 'shakuhachi'].includes(lane.source)) {
          if (h.inhale) breaths++
          if (h.length > (lane.breathSeconds ?? 6)) warn('Long wind note needs a breath')
          if (i && h.t === plan[i - 1].t) warn('Simultaneous notes on a solo wind')
        }
        if (['strings', 'violin', 'cello', 'erhu'].includes(lane.source) && !h.connected) bows++
        if (i && ['legato', 'slide', 'hammer', 'pull'].includes(h.style)) {
          requested++
          if (h.connected) connected++
          else if (['slide', 'hammer', 'pull'].includes(h.style)) warn('No connected predecessor')
        }
      }
    }
  }
  return {
    checked,
    skipped,
    warnings,
    total,
    breaths,
    bows,
    transitions: { requested, modeled: connected, recorded: 0 },
    scope:
      'Forward timeline performance clips. Opaque banks, rendered audio and pattern instruments are outside this check.',
  }
}

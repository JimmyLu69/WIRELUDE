import type { Project } from './types.ts'
import { zoneSelector } from './zone-select.ts'
import { conductor } from './conductor.ts'
import { analyticalClips, sourceNotes, voices } from './production.ts'
import { phrased } from './players.ts'
import { describePack } from './packs.ts'
export function playability(p: Project) {
  let checked = 0,
    requested = 0,
    connected = 0,
    recorded = 0,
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
  const clock = conductor(p.production?.timeline ?? { bars: 8 }, p.bpm)
  const cache = new Map<string, ReturnType<typeof describePack>>()
  for (const lane of p.production?.timeline?.lanes ?? []) {
    if (lane.source === 'group') continue
    if (lane.frozen || (!lane.bank && !voices.some((v) => v === lane.source))) {
      skipped++
      continue
    }
    for (const clip of analyticalClips(lane)) {
      if (!clip.gain || clip.samples.length || clip.reverse) {
        skipped++
        continue
      }
      const notes = sourceNotes(p, lane, clip).flatMap((n) => {
        const onset = clip.at + (n.step - clip.offset) * clip.stretch
        const end = Math.min(clip.at + clip.length, onset + n.length * clip.stretch)
        const start = Math.max(clip.at, onset)
        if (end <= start) return []
        return [{ ...n, step: clock.at(start), length: clock.at(end) - clock.at(start) }]
      })
      if (checked + notes.length > 65536) {
        skipped++
        continue
      }
      const plan = phrased(notes, { ...lane, human: 0 }, 1)
      const choose = lane.bank && zoneSelector(lane.bank.zones)
      for (const [i, h] of plan.entries()) {
        const warn = (issue: string, alternative?: unknown) => {
          total++
          if (warnings.length < 128)
            warnings.push({
              lane: lane.id,
              clip: clip.id,
              step: clock.step(h.t),
              pitch: h.pitch,
              issue,
              alternative,
            })
        }
        checked++
        if (choose) {
          const prev = plan[i - 1]
          const link = prev && h.t > prev.t + 0.001 && h.t <= prev.t + prev.length + 0.00001
          const match = choose(h.pitch, Math.max(1, Math.round(h.v * 127)), link ? prev.pitch : undefined)
          if (!match.sustain.length) warn('No matching attack in sample bank')
          if (link || (prev && h.style === 'legato')) {
            requested++
            if (match.recorded) recorded++
            else if (!link) warn('No connected predecessor')
          }
          continue
        }
        if (lane.pack) {
          const key = lane.pack + '/' + h.pitch + '/' + h.style
          if (!cache.has(key)) cache.set(key, describePack(lane.pack, lane, h.pitch, h.style, h.v))
          const m = cache.get(key)!
          if (['extreme', 'unmapped', 'substitute'].includes(m.risk) || m.method === 'fallback')
            warn(m.reason ?? m.risk, m.alternative)
        }
        if (['guitar', 'archtop', 'electricBass', 'pickedbass'].includes(lane.source)) {
          if (i && h.style === 'hammer' && h.pitch <= plan[i - 1].pitch)
            warn('Hammer-on should rise', { style: 'pull' })
          if (i && h.style === 'pull' && h.pitch >= plan[i - 1].pitch)
            warn('Pull-off should fall', { style: 'hammer' })
          if (!h.position) warn('Outside the fretboard')
          else if (h.position.collision) warn('String is already sounding')
          else if (h.position.travel > 10 && i && h.t - plan[i - 1].t < 0.13) warn('Fast position change')
        }
        if (['winds', 'pipe', 'clarinet', 'trumpet', 'dizi', 'shakuhachi'].includes(lane.source)) {
          if (h.inhale) breaths++
          if (h.breathSplit) warn('Long wind note needs a breath', { inserted: true, restMs: 75 })
          else if (!plan[i + 1]?.breathSplit && h.length > (lane.breathSeconds ?? 6) * 1.16)
            warn('Long wind note needs a breath')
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
    transitions: { requested, modeled: connected, recorded },
    scope:
      'Forward timeline performance clips. Rendered audio and pattern instruments are outside this check.',
  }
}

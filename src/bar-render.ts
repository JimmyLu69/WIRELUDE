import { renderSong, PatternCache } from './song-render.ts'
import { joinLoop } from './audio.ts'
import type { Project } from './types.ts'
import { changes, noteView, selectedEdits } from './cherry.ts'
import { conductor } from './conductor.ts'
export function recentBars(original: Project, version: Project, end: number, count: number) {
  const clock = conductor(original.production?.timeline ?? { bars: original.patch?.bars ?? 8 }, original.bpm)
  const n = clock.markers.length
  const rows = noteView(original, changes(original, version)).filter((r) => {
    if (r.pitch == null) return false
    const bar = r.step == null ? r.bar : clock.barAt(r.step)
    return bar != null && (end - bar + n) % n < count
  })
  if (!rows.length) throw Error('No changes in the played bars')
  return selectedEdits(original, rows)
}
// Reuse the untouched part of the loop. Time-varying or unbounded FX require a full pass.
export async function barRender(
  p: Project,
  base: AudioBuffer,
  at: number,
  end: number,
  patternCache: PatternCache,
) {
  const song = p.production?.timeline
  const fx = [...(p.production?.master ?? []), ...(song?.lanes.flatMap((l) => l.chain) ?? [])].filter(
    (f) => !f.bypass,
  )
  if (
    !song ||
    fx.some(
      (f) =>
        f.ir ||
        f.space ||
        f.motion?.length ||
        f.at ||
        f.end ||
        [
          'freeze',
          'master',
          'matchEq',
          'truePeak',
          'tapDelay',
          'fdn',
          'grainDelay',
          'reverb',
          'hall',
          'plate',
          'spring',
          'chamber',
          'shimmer',
        ].includes(f.kind),
    )
  )
    return joinLoop(await renderSong(p, { patternCache }))
  const sr = base.sampleRate
  const first = Math.round(at * sr),
    last = Math.min(base.length, Math.round((end + 0.6) * sr))
  const start = Math.max(0, first - Math.floor(sr * (fx.length ? 2 : 0.04)))
  const slice = await renderSong(p, {
    rate: sr,
    window: { start, frames: last - start, mix: true },
    patternCache,
  })
  const out = new AudioBuffer({ length: base.length, sampleRate: sr, numberOfChannels: 2 })
  const fade = Math.max(1, Math.floor(0.015 * sr))
  for (let c = 0; c < 2; c++) {
    const data = out.getChannelData(c),
      source = slice.getChannelData(c)
    data.set(base.getChannelData(c))
    for (let i = first; i < last; i++) {
      const w = Math.min(1, (i - first + 1) / fade, (last - i) / fade)
      data[i] += (source[i - start] - data[i]) * w
    }
  }
  return joinLoop(out)
}

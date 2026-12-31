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
  // Long pedal tails and time-varying kernels need their original clock.
  // Leave the fast path for local gain, short-memory filtering and dynamics.
  if (
    fx.some(
      (f) =>
        ![
          'trim',
          'dynamicEq',
          'equalizer',
          'vca',
          'opto',
          'compressor',
          'fet',
          'deEss',
          'nyBus',
          'saturation',
          'stereoBands',
          'multiband',
        ].includes(f.kind) || (f.release ?? 0) > 500,
    ) ||
    song.lanes.some(
      (l) =>
        l.pack ||
        l.bank ||
        l.frozen ||
        l.pedalCurve?.length ||
        l.releaseSample ||
        l.clips.some((c) => c.reverse || c.stretch !== 1),
    )
  )
    return joinLoop(await renderSong(p, { patternCache }))
  const tail = Math.max(
    fx.length ? 4 : 0.6,
    ...song.lanes.map((l) =>
      ['piano', 'feltkeys'].includes(l.source)
        ? 1.6 + 2.4 * l.pedal ** 1.6
        : l.source === 'rustykit'
          ? 4.5
          : l.room && !['mix', 'lead', 'bass', 'drums', 'pad'].includes(l.source)
            ? 3
            : 1.6,
    ),
  )
  const sr = base.sampleRate
  const first = Math.round(at * sr),
    last = Math.min(base.length, Math.round((end + tail) * sr))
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
      const w = Math.min(
        1,
        first === 0 ? 1 : (i - first + 1) / fade,
        last === base.length ? 1 : (last - i) / fade,
      )
      data[i] += (source[i - start] - data[i]) * w
    }
  }
  return joinLoop(out)
}

import { renderSong } from './song-render.ts'
import { sampleSession, type SampleProgress } from './sample-stream.ts'
import type { Lane } from './production.ts'
import type { Project } from './types.ts'
import { conductor } from './conductor.ts'

// Listening proxies use the instrument models already in the browser.
// Swap only recorded voices, keeping the score, mix, clock and expression.
// The source project and its full-resolution render cache remain untouched.
const models: Partial<Record<Lane['source'], Lane['source']>> = {
  rustykit: 'drumRoom',
  pickedbass: 'electricBass',
  doubleBass: 'electricBass',
  archtop: 'guitar',
  piano: 'modalKeys',
  feltkeys: 'modalKeys',
  strings: 'erhu',
  violin: 'erhu',
  cello: 'erhu',
  winds: 'dizi',
  clarinet: 'pipe',
  trumpet: 'shakuhachi',
  harp: 'guqin',
}
export function previewScore(project: Project) {
  const production = project.production!,
    timeline = production.timeline!
  const lanes = timeline.lanes.map((l) => {
    const source = models[l.source]
    if (!source || l.bank || l.pack || l.frozen) return l
    return { ...l, source, softPedal: l.source === 'feltkeys' ? 0.76 : l.softPedal }
  })
  return { ...project, production: { ...production, timeline: { ...timeline, lanes } } }
}
// Render a short opening, then stay ahead in progressively larger windows.
// The overlap is in addition to the preroll used to establish effect state.
export const seam = 0.024
export function previewWindows(project: Project, rate = 48000, openingBars = 2) {
  const tl = project.production!.timeline!
  const clock = conductor(tl, project.bpm)
  const at = (bar: number) => Math.round(clock.at(clock.markers[bar]?.start ?? clock.span) * rate)
  let bar = 0
  const windows = []
  while (bar < tl.bars) {
    const first = bar === 0
    const end = Math.min(tl.bars, bar + (first ? openingBars : bar === openingBars ? 4 : 8))
    const start = at(bar) - (first ? 0 : Math.round(seam * rate))
    const frames = at(end) - start
    const warm = Math.min(start, Math.round(2.5 * rate))
    windows.push({ start, frames, warm })
    bar = end
  }
  return windows
}
export type Continuation = {
  abort: () => void
  next: () => Promise<AudioBuffer | undefined>
  overlap: number
}
export async function streamPreview(
  project: Project,
  controller: AbortController,
  notify: (p: SampleProgress) => void,
  cache: AudioBuffer[],
  mode: 'quick' | 'full' | 'local' = 'local',
) {
  const signal = controller.signal,
    rate = mode === 'quick' ? 24000 : 48000
  if (mode === 'quick') project = previewScore(project)
  const samples = sampleSession(signal, notify)
  // Start the network-free render with one bar. For explicit studio sound
  // reserve at least seven seconds for the next fetch on the hosted player.
  const windows = previewWindows(project, rate, mode === 'quick' ? 1 : 2)
  if (mode === 'full') {
    while (windows.length > 1 && windows[0].frames < rate * 7) {
      const following = windows.splice(1, 1)[0]
      windows[0].frames = following.start + following.frames
    }
  }
  let cursor = 0
  async function next() {
    signal.throwIfAborted()
    const i = cursor++,
      spec = windows[i]
    if (!spec) return
    if (cache[i]) return cache[i]
    const { start, frames, warm } = spec
    const window = await renderSong(project, {
      rate,
      window: { start: start - warm, frames: frames + warm, mix: true },
      samples,
      signal,
    })
    signal.throwIfAborted()
    let out = window
    if (warm) {
      out = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: rate })
      for (let c = 0; c < 2; c++) out.copyToChannel(window.getChannelData(c).subarray(warm), c)
    }
    // Retain the two opening windows on long songs and all of a short
    // one. A single slow-tempo arrangement otherwise pins hundreds of MB.
    if (i < 2 || project.production!.timeline!.bars <= 8) cache[i] = out
    return out
  }
  const opening = (await next())!
  samples.notify = undefined
  return {
    opening,
    continuation: { abort: () => controller.abort(), next, overlap: seam } satisfies Continuation,
  }
}

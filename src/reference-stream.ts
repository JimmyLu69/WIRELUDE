import { renderSong } from './song-render.ts'
import { sampleSession, type SampleProgress } from './sample-stream.ts'
import type { Project } from './types.ts'
import { conductor } from './conductor.ts'

// Render a short opening, then stay ahead in progressively larger windows.
// The overlap is in addition to the preroll used to establish effect state.
export const seam = 0.024
export function previewWindows(project: Project, rate = 48000) {
  const tl = project.production!.timeline!
  const clock = conductor(tl, project.bpm)
  const at = (bar: number) => Math.round(clock.at(clock.markers[bar]?.start ?? clock.span) * rate)
  let bar = 0
  const windows = []
  while (bar < tl.bars) {
    const first = bar === 0
    const end = Math.min(tl.bars, bar + (first ? 2 : bar === 2 ? 4 : 8))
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
) {
  const signal = controller.signal,
    rate = 48000
  const samples = sampleSession(signal, notify)
  const windows = previewWindows(project, rate)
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

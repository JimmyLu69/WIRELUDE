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
  strings: 'strings',
  violin: 'violin',
  cello: 'cello',
  winds: 'winds',
  clarinet: 'clarinet',
  trumpet: 'trumpet',
  harp: 'harp',
}
export function previewScore(project: Project) {
  const production = project.production!,
    timeline = production.timeline!
  const lanes = timeline.lanes.map((l) => {
    const source = models[l.source]
    if (!source || l.bank || l.pack || l.frozen) return l
    return {
      ...l,
      source,
      previewModel: source === l.source,
      softPedal: l.source === 'feltkeys' ? 0.76 : l.softPedal,
    }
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
  // Stage the first second from packet-aligned original attacks. Subsequent
  // windows retain the same score, render rate, preroll and release tails.
  const windows = previewWindows(project, rate, mode === 'quick' ? 1 : 2)
  if (mode === 'full') {
    const end = Math.round(rate * 0.78)
    const start = end - Math.round(rate * seam)
    const next = windows[0]
    const split = Math.min(Math.round(2.22 * rate), next.frames - Math.round(rate * 0.15))
    const rest = split - Math.round(rate * seam)
    windows.splice(
      0,
      1,
      { start: 0, warm: 0, frames: end },
      { start, warm: start, frames: split - start },
      { start: rest, warm: rest, frames: next.frames - rest },
    )
    samples.attacks = true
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
    if (i < (mode === 'full' ? 3 : 2) || project.production!.timeline!.bars <= 8) cache[i] = out
    return out
  }
  const opening = (await next())!
  // Use observed network time to increase runway on a congested link.
  // Only rendered original-instrument audio counts towards this reserve.
  const primed: AudioBuffer[] = []
  if (mode === 'full') {
    // Estimate the next deadline from actual transfer time and the
    // volume of newly requested zones. Do not reduce reserve on a retry.
    // Give late arrivals their own deadline on every play, including replay. Limit
    // this to the first 30 seconds and keep the same preroll and overlap.
    for (let i = 3; i < windows.length; i++) {
      const w = windows[i]
      if (w.start >= rate * 30 || w.frames < rate * 5) continue
      const enter = w.start + Math.round(rate * 3.1)
      windows.splice(
        i,
        1,
        { ...w, frames: enter - w.start + Math.round(rate * seam) },
        { start: enter, warm: Math.min(enter, Math.round(rate * 2.5)), frames: w.start + w.frames - enter },
      )
    }
    let peakLoad = 0
    const reserve = () => {
      const { loadEnd, retries, bytes } = samples.progress
      const transfer = loadEnd / 1000
      if (!retries && (transfer < 0.6 || !bytes)) return 0
      // Measure new recording bytes per playable second, including all
      // velocity layers. Reserve the longest observed download burst if
      // the connection cannot keep up with that score in real time.
      const perByte = transfer / Math.max(bytes, 1)
      peakLoad = Math.max(peakLoad, Math.min(transfer, (transfer / Math.max(1, ahead)) * 4))
      const dense = transfer > ahead * 1.5 && transfer > 4
      return Math.max(
        retries ? 6.5 : 0,
        Math.min(18, dense ? peakLoad + 1 : Math.min(5.5, Math.max(1.65, perByte * 125000 + 0.38))),
      )
    }
    let ahead = opening.duration
    while (ahead < reserve()) {
      const chunk = await next()
      if (!chunk) break
      primed.push(chunk)
      ahead += chunk.duration - seam
    }
  }
  samples.notify = undefined
  // While the audio thread drains the scheduled clips, fetch the next
  // window in parallel. Only one extra window is retained and speculative
  // work begins after the listener actually requests the continuation.
  let queued: ReturnType<typeof next> | undefined
  const advance = async () => {
    signal.throwIfAborted()
    if (mode !== 'full') return next()
    let chunk = primed.shift()
    if (!chunk) {
      const pending = queued
      queued = undefined
      chunk = await (pending ?? next())
    }
    if (chunk && !queued && cursor < windows.length) {
      queued = next()
      void queued.catch(() => {})
    }
    return chunk
  }
  return {
    opening,
    continuation: {
      abort: () => controller.abort(),
      next: advance,
      overlap: seam,
    } satisfies Continuation,
  }
}

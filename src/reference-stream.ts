import { acousticTrace } from './players.ts'
import { sourceNotes } from './production.ts'
import { renderSong, conductorPhrase } from './song-render.ts'
import { sampleSession, scheduleTakes, type SampleProgress, type Onset } from './sample-stream.ts'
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
// Resolve each attack on the actual performance clock. Limit speculative
// work to the opening passage, keeping all velocity layers and alternates.
export function openingTakes(project: Project) {
  const song = project.production!.timeline!,
    dt = 15 / project.bpm
  const clock = song.changes?.length ? conductor(song, project.bpm) : undefined
  const events: Onset[] = []
  for (const l of song.lanes) {
    if (l.mute || l.bank || l.pack || l.frozen || !l.volume || (!l.solo && song.lanes.some((x) => x.solo)))
      continue
    for (const clip of l.clips) {
      if (clip.reverse || (clock?.at(clip.at) ?? dt * clip.at) > 30) continue
      const { lane, notes, c } = conductorPhrase(l, clip, sourceNotes(project, l, clip), dt, clock)
      for (const hit of acousticTrace(notes, lane, dt)) {
        const at = (c.at - c.offset) * dt + hit.at
        if (at > 30 || at >= (c.at + c.length) * dt || at < 0) continue
        for (const z of hit.attack) events.push({ at, id: z.id, slot: z.slot, seconds: z.seconds })
      }
    }
  }
  return events
}
// Worst cumulative transfer debt before an upcoming attack, estimated
// from this audition's uncached transfers. Rendering time is excluded.
export function startupDebt(due: Onset[], progress: SampleProgress) {
  const { networkMs = 0, networkBytes = 0 } = progress
  if (networkMs < 420 || !networkBytes) return 0
  let bytes = 0,
    debt = 0
  for (const e of due) {
    bytes += Math.max(0.78, Math.min(4.5, e.seconds) + 0.1) * 15800
    debt = Math.max(debt, (bytes * networkMs) / networkBytes / 1000 - e.at)
  }
  return Math.max(0, debt - networkMs / 1000)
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
    const end = Math.min(Math.round(rate * 2.12), Math.floor(windows[0].frames * 0.68))
    const start = end - Math.round(rate * seam)
    const next = windows[0]
    windows.splice(
      0,
      1,
      { start: 0, warm: 0, frames: end },
      { start, warm: start, frames: next.frames - start },
    )
    // The overlap belongs to the next bar. End the previous render just
    // before its downbeat so it cannot block on that bar's first chord.
    const shift = Math.round(0.05 * rate)
    if (windows[2] && windows[1].frames > shift * 2) {
      windows[1].frames -= shift
      windows[2].start -= shift
      windows[2].frames += shift
      windows[2].warm = Math.min(windows[2].warm, windows[2].start)
    }
    samples.attacks = true
  }
  const plan = mode === 'full' ? scheduleTakes(samples, openingTakes(project)) : undefined
  let cursor = 0
  async function next() {
    signal.throwIfAborted()
    const i = cursor++,
      spec = windows[i]
    if (!spec) return
    if (cache[i]?.length === spec.frames && cache[i].sampleRate === rate) return cache[i]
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
    if (i < 2 || (mode !== 'full' && project.production!.timeline!.bars <= 8)) cache[i] = out
    return out
  }
  const opening = (await next())!
  // Use observed network time to increase runway on a congested link.
  // Only rendered original-instrument audio counts towards this reserve.
  const primed: AudioBuffer[] = []
  const queued: ReturnType<typeof next>[] = []
  let depth = 1
  function fill() {
    while (queued.length < depth && cursor < windows.length) {
      const task = next()
      void task.catch(() => {})
      queued.push(task)
    }
  }
  if (mode === 'full') {
    // Estimate the next deadline from actual transfer time and the
    // volume of newly requested zones. Do not reduce reserve on a retry.
    // Give late arrivals their own deadline on every play, including replay. Limit
    // this to the first 30 seconds and keep the same preroll and overlap.
    for (let i = 2; i < windows.length; i++) {
      const w = windows[i]
      const narrow = w.start < rate * 11 && (samples.progress.networkMs ?? 0) > 900
      if (w.start >= rate * 30 || w.frames < rate * (narrow ? 2 : 4.7)) continue
      const enter = w.start + Math.round(rate * (narrow ? 1.54 : 3.1))
      windows.splice(
        i,
        1,
        { ...w, frames: enter - w.start + Math.round(rate * seam) },
        { start: enter, warm: Math.min(enter, Math.round(rate * 2.5)), frames: w.start + w.frames - enter },
      )
    }
    const debt = startupDebt(plan?.due ?? [], samples.progress)
    const retry = !!samples.progress.retries
    const delay = retry
      ? 6.5
      : debt > 0
        ? Math.min(debt + 2, Math.max(0, 9.1 - (performance.now() - samples.progress.started) / 1000))
        : 0
    if (!retry && (delay > 0 || (samples.progress.networkMs ?? 0) > 1000)) plan?.start()
    let ahead = opening.duration
    const until = performance.now() + delay * 1000
    while (ahead < (retry ? 6.5 : 0)) {
      const chunk = await next()
      if (!chunk) break
      primed.push(chunk)
      ahead += chunk.duration - seam
    }
    if (!retry && (delay > 0 || (samples.progress.networkMs ?? 0) > 1000)) {
      fill()
      depth = 2
      while (samples.progress.done < samples.progress.total && performance.now() < until) {
        signal.throwIfAborted()
        await new Promise((r) => setTimeout(r, 40))
      }
    }
  }
  samples.notify = undefined
  // Keep speculative PCM bounded. A second job on a congested link lets
  // the audio thread prepare a window while another waits for a new bank.
  const advance = async () => {
    signal.throwIfAborted()
    if (mode !== 'full') return next()
    if ((windows[cursor]?.start ?? Infinity) > rate * 18) depth = 1
    fill()
    const chunk = primed.shift() ?? (await queued.shift())
    signal.throwIfAborted()
    if (chunk) fill()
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

import { acousticTrace } from './players.ts'
import { sourceNotes } from './production.ts'
import { renderSong, conductorPhrase } from './song-render.ts'
import { sampleSession, scheduleTakes, type SampleProgress, type Onset } from './sample-stream.ts'
import type { Lane } from './production.ts'
import type { Project } from './types.ts'
import { conductor } from './conductor.ts'
import { ProcessorPool } from './async-dsp.ts'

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
    bytes += e.bytes ?? Math.max(0.78, Math.min(4.5, e.seconds) + 0.1) * 15800
    debt = Math.max(debt, (bytes * networkMs) / networkBytes / 1000 - (e.deadline ?? e.at))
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
  // New workers for every overlapping preview strip compete with the
  // audio clock. Reuse compiled DSP, never filter state, for one listen.
  const previewPool = mode === 'full' ? new ProcessorPool() : undefined
  const closePool = () => previewPool?.close()
  if (previewPool) signal.addEventListener('abort', closePool, { once: true })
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
  let plan: ReturnType<typeof scheduleTakes>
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
      previewPool,
      signal,
    }).catch((e) => {
      closePool()
      throw e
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
    const { networkMs = 0, networkBytes = 0 } = samples.progress
    const slow = networkMs > 900
    // Keep adjacent attacks together but end before a dense downbeat.
    // Two beats leaves the next chord's samples nearly a half bar longer.
    const halfBar = Math.min(1.8, Math.max(0.94, 120 / project.bpm))
    for (let i = 2; i < windows.length; i++) {
      const w = windows[i]
      const narrow = slow && w.start < rate * 12
      const hop = narrow ? halfBar : 3.1
      if (w.start >= rate * 30 || w.frames < rate * (hop + (narrow ? 0.68 : 1.6))) continue
      const enter = w.start + Math.round(rate * hop)
      windows.splice(
        i,
        1,
        { ...w, frames: enter - w.start + Math.round(rate * seam) },
        { start: enter, warm: Math.min(enter, Math.round(rate * 2.5)), frames: w.start + w.frames - enter },
      )
    }
    if (slow || samples.progress.retries || networkMs > 420) {
      plan = scheduleTakes(
        samples,
        openingTakes(project),
        windows.map((w) => ({ start: w.start / rate, end: (w.start + w.frames) / rate })),
      )
      const debt = startupDebt(plan?.due ?? [], samples.progress)
      const render = Math.max(0, performance.now() - samples.progress.started - networkMs) / 1000
      const retry = !!samples.progress.retries
      // An elapsed time limit cannot guarantee a playable reserve. Wait for
      // complete PCM windows, allowing for work after the final packet.
      const reserve = retry ? 6.5 : debt + Math.min(2.5, 0.38 + render * 1.6)
      if (slow || retry || debt > 0) {
        depth = 1
        let through = opening.duration - seam
        while (cursor < windows.length) {
          const nextStart = windows[cursor].start / rate
          const forecast =
            plan?.due.reduce((s, e) => s + ((e.deadline ?? e.at) <= nextStart ? (e.bytes ?? 0) : 0), 0) ?? 0
          const inBudget = forecast > 0 && forecast <= 282000 && through < 4.5 && networkBytes > 0
          const waiting = retry ? through < reserve : through < reserve && nextStart < 6.5
          if (!inBudget && !waiting) break
          const chunk = await next()
          if (!chunk) break
          primed.push(chunk)
          through += chunk.duration - seam
        }
        if (slow && !retry && networkBytes && performance.now() - samples.progress.started < 8400)
          await plan?.prime(
            (windows[cursor]?.start ?? Infinity) / rate,
            // Leave room for the on-demand DSP worker on a cold page.
            280000 - (samples.progress.networkBytes ?? 0),
          )
        // A cache read or worker can stall after the throughput sample.
        // If that happened, extend the reserve before starting the clock.
        const elapsed = performance.now() - samples.progress.started
        if (slow && elapsed > 9000 && elapsed - (samples.progress.networkMs ?? 0) > 1800) {
          while (cursor < windows.length && through < 6.5) {
            const chunk = await next()
            if (!chunk) break
            primed.push(chunk)
            through += chunk.duration - seam
          }
        }
      }
    }
  }
  samples.notify = undefined
  // Keep speculative PCM bounded. At the transition back to long windows
  // a single blocked chord must not also block the following render.
  const advance = async () => {
    signal.throwIfAborted()
    if (mode !== 'full') return next()
    if (plan) {
      plan.start((windows[cursor]?.start ?? Infinity) / rate)
      plan = undefined
    }
    const ahead = (windows[cursor]?.start ?? Infinity) / rate
    if ((samples.progress.networkMs ?? 0) > 900 && ahead > 4 && ahead < 30)
      depth = ahead > 8 && ahead < 18 ? 3 : 2
    else depth = 1
    fill()
    const chunk = primed.shift() ?? (await queued.shift())
    signal.throwIfAborted()
    if (chunk) fill()
    if (!queued.length && !primed.length) {
      closePool()
      signal.removeEventListener('abort', closePool)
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

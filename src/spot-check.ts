import { LiveSong, maxGraphLead, seekHistorySeconds } from './live-song.ts'
import { renderSong } from './song-render.ts'
import { conductor } from './conductor.ts'
import { sourceNotes, type Lane } from './production.ts'
import { acousticTrace } from './players.ts'
import { sampleTrace } from './sample-layers.ts'
import type { Project } from './types.ts'

function origin(p: Project, l: Lane, at: number) {
  const dt = 15 / p.bpm
  return l.clips.flatMap((c) => {
    if (c.at > at || c.at + c.length <= at) return []
    if (c.samples.length) return [{ clip: c.id, sample: c.samples[c.take], at: c.at }]
    const notes = sourceNotes(p, l, c)
    const position = c.offset + (c.reverse ? c.at + c.length - at : at - c.at) / c.stretch
    const trace = l.bank
      ? sampleTrace(l.bank, notes, l, dt).map((h) => ({
          at: h.at,
          key: h.key,
          ids: h.attack.map((z) => z.sample + ' #' + z.order),
        }))
      : acousticTrace(notes, l, dt).map((h) => ({
          at: h.at,
          key: h.key,
          ids: h.attack.map((z) => z.id + ' #' + (z.slot + 1)),
        }))
    const hit = trace.findLast((h) => h.at <= position * dt + 0.001) ?? trace[0]
    return [
      {
        clip: c.id,
        sample: hit?.ids.join(' + ') || l.pack || l.source,
        at: hit ? hit.at / dt : position,
        pitch: hit?.key,
      },
    ]
  })
}
// Isolate the input of a strip so a downstream compressor, key or send cannot
// conceal a source mismatch. Use real scheduled windows with a deterministic clock.
export async function checkBar(
  p: Project,
  id: string,
  bar: number,
  stage: 'source' | 'strip' | 'sum' | 'master' = 'source',
) {
  const t = p.production?.timeline
  const lane = t?.lanes.find((l) => l.id === id)
  if (!t || !lane || lane.source === 'group' || lane.frozen) throw Error('Choose an unfrozen source')
  const clock = conductor(t, p.bpm),
    marker = clock.markers[bar - 1]
  if (!marker) throw Error('Choose a bar inside the timeline')
  const rate = 48000
  const lo = Math.round(clock.at(marker.start) * rate),
    hi = Math.round(clock.at(marker.end) * rate)
  const start = Math.max(0, lo - 2400),
    samples = hi - start
  const dry = {
    ...lane,
    chain: [],
    solo: false,
    mute: false,
    send: undefined,
    parent: undefined,
    vca: undefined,
    volume: 1,
    pan: 0,
    automation: [],
    panAutomation: [],
    moves: lane.moves?.filter((m) => m.kind !== 'insert'),
  }
  if (stage === 'strip' && (lane.chain.some((f) => f.key) || lane.vca))
    throw Error('Use the master comparison for linked inserts or VCA control')
  const channel =
    stage === 'source' ? dry : { ...lane, parent: undefined, send: undefined, solo: false, mute: false }
  const q =
    stage === 'master'
      ? p
      : stage === 'sum'
        ? { ...p, production: { timeline: t, master: [] } }
        : { ...p, production: { timeline: { ...t, lanes: [channel] }, master: [] } }
  if (stage !== 'source' && q.production!.timeline!.lanes.length > 64)
    throw Error('Use a smaller submix for a processed comparison')
  // A wide streaming graph can reserve up to half a second before frame one.
  const padding = Math.ceil(rate * maxGraphLead) + 128
  const ctx = new OfflineAudioContext(2, samples + padding, rate)
  const live = new LiveSong(ctx as unknown as AudioContext, ctx.destination)
  try {
    const setup = await live.sync(
      q,
      () => clock.step(start / rate),
      () => true,
      // Schedule the final seam even if a wide graph starts after 90 ms.
      ctx.length / rate,
    )
    if (!setup) throw Error('Playback setup failed')
    const played = await ctx.startRendering()
    const zero = Math.round(setup.start * rate)
    if (zero + samples > played.length) throw Error('Inconclusive comparison · incomplete playback window')
    const full = clock.duration <= (stage === 'source' ? 240 : 60)
    const history =
      stage === 'source'
        ? 12
        : Math.max(12, seekHistorySeconds(q.production!.master, q.production!.timeline!.lanes))
    const refStart = full ? 0 : Math.max(0, lo - Math.ceil(history * rate))
    const ref = await renderSong(q, {
      ...(stage === 'source' ? { lane: id, rawLane: true } : {}),
      window: full ? undefined : { start: refStart, frames: hi - refStart, mix: stage !== 'source' },
    })
    let error = 0,
      energy = 0,
      peak = 0,
      worst = lo,
      first: number | undefined
    for (let c = 0; c < 2; c++) {
      const a = played.getChannelData(c),
        b = ref.getChannelData(c)
      for (
        let j = Math.max(lo, 960);
        j < Math.min(hi, refStart + ref.length - (hi >= clock.duration * rate - 1 ? 960 : 0));
        j++
      ) {
        const x = a[j - start + zero],
          y = b[j - refStart],
          d = Math.abs(x - y)
        energy += y * y
        error += d * d
        if (d > peak) {
          peak = d
          worst = j
        }
        if (d > 0.0001 && (first == null || first > j)) first = j
      }
    }
    if (!Number.isFinite(energy + error)) throw Error('Inconclusive comparison · non-finite audio')
    if (energy < 1e-8) throw Error('Inconclusive comparison · silent reference')
    const residual = 10 * Math.log10(Math.max(1e-12, error / energy))
    return {
      bar,
      lane: id,
      stage,
      full,
      rate,
      residual,
      peak,
      first: first == null ? null : first / rate,
      worst: worst / rate,
      origin: origin(p, lane, clock.step((first ?? lo) / rate)),
      pass: residual < -55 && !live.stats.errors && peak < 0.002,
      stats: { ...live.stats },
    }
  } finally {
    live.stop(ctx.currentTime)
  }
}

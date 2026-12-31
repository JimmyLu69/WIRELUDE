import { grid, levels } from './deck.ts'
import { LiveSong, directSong, streamSong } from './live-song.ts'
import { renderSong } from './song-render.ts'
import { alignment, latencyFrames } from './latency.ts'
import { validateProject } from './core.ts'
import type { Project, Edit } from './types.ts'
import type { Processor } from './production.ts'
const db = (power: number) => 10 * Math.log10(Math.max(1e-12, power))
function level(b: AudioBuffer) {
  let energy = 0,
    peak = 0
  for (let k = 0; k < 2; k++) {
    const x = b.getChannelData(k)
    for (let i = 0; i < x.length; i++) {
      energy += x[i] * x[i]
      peak = Math.max(peak, Math.abs(x[i]))
    }
  }
  return { rms: db(energy / 2 / b.length), peak: db(peak * peak) }
}
export function ducking(p: Project) {
  const production = structuredClone(p.production)
  const lanes = production?.timeline?.lanes
  if (!lanes || !production) throw Error('Choose separate source and target tracks')
  const routes: string[] = []
  for (const [target, key] of [
    ['bass', 'drums'],
    ['pad', 'lead'],
  ]) {
    const role = (l: (typeof lanes)[number]) => l.from ?? l.source
    const source = lanes.find((l) => role(l) === key && !l.mute && l.volume > 0)
    if (!source) continue
    for (const l of lanes) {
      if (
        l.frozen ||
        l.locked ||
        l.mute ||
        role(l) !== target ||
        l.chain.length >= 24 ||
        l.chain.some((f) => f.kind === 'carve' && f.key === source.id && !f.bypass)
      )
        continue
      const low = target === 'bass'
      l.chain.push({
        kind: 'carve',
        amount: 0.85,
        depth: low ? 0.66 : 0.54,
        attack: low ? 2 : 9,
        release: low ? 125 : 210,
        key: source.id,
        threshold: -40,
        bands: low ? [12, 12, 10, 3, 0, 0, 0, 0] : [0, 0, 3, 7, 12, 12, 8, 3],
      })
      routes.push(source.name + ' → ' + l.name)
    }
  }
  if (!routes.length)
    throw Error('Use separate drums and bass, or lead and pad lanes without an existing carve route.')
  validateProject({ ...p, production })
  return { routes, edits: [{ op: 'production', value: production }] as Edit[] }
}
export function insertList(p: Project) {
  const lanes = p.production?.timeline?.lanes ?? []
  return [
    ...lanes.filter((l) => !l.frozen).map((l) => ({ id: l.id, name: l.name, fx: l.chain })),
    { id: 'master', name: 'Master', fx: p.production?.master ?? [] },
  ].flatMap((t) =>
    t.fx.flatMap((fx, i) =>
      fx.bypass
        ? []
        : [{ id: t.id, name: t.name, i, fx, detector: lanes.find((l) => l.id === fx.key)?.name }],
    ),
  )
}
function clone(b: AudioBuffer) {
  const x = new AudioBuffer({ sampleRate: b.sampleRate, numberOfChannels: 2, length: b.length })
  for (let i = 0; i < 2; i++) x.copyToChannel(b.getChannelData(i), i)
  return x
}
export async function inspectInserts(p: Project, focus?: { id: string; i: number }) {
  const meta = insertList(p)
  const data = new Map<string, { input: ReturnType<typeof level>; output: ReturnType<typeof level> }>()
  let dry: AudioBuffer | undefined, wet: AudioBuffer | undefined, key: AudioBuffer | undefined
  await renderSong(p, {
    onInsert: (id, i, b, k, done) => {
      const slot = id + '/' + i
      const x = level(b)
      if (!done) data.set(slot, { input: x, output: x })
      else data.get(slot)!.output = x
      if (focus?.id === id && focus.i === i) {
        if (done) wet = clone(b)
        else {
          dry = clone(b)
          key = k ? clone(k) : dry
        }
      }
    },
  })
  const list = meta.flatMap((t) => {
    const row = data.get(t.id + '/' + t.i)
    if (!row) return []
    return [{ ...t, ...row, delta: row.output.rms - row.input.rms, frames: latencyFrames(t.fx) }]
  })
  return { list, preview: dry && wet && key ? matched(dry, wet, key) : undefined }
}
// Estimate band energy on the same pre/post insert samples. Keep unnormalised
// measurements separate from loudness matching for the listening copies.
const edges = [90, 220, 500, 1100, 2400, 5200, 10000]
export function spectrum(b: AudioBuffer) {
  const energy = new Float64Array(edges.length + 1)
  const alpha = edges.map((f) => 1 - Math.exp((-2 * Math.PI * f) / b.sampleRate))
  for (let c = 0; c < b.numberOfChannels; c++) {
    const x = b.getChannelData(c),
      lp = new Float64Array(edges.length)
    for (let i = 0; i < x.length; i++) {
      let prev = 0
      for (let j = 0; j < alpha.length; j++) {
        lp[j] += alpha[j] * (x[i] - lp[j])
        energy[j] += (lp[j] - prev) ** 2
        prev = lp[j]
      }
      energy[edges.length] += (x[i] - prev) ** 2
    }
  }
  return Array.from(energy, (n) => db(n / (b.length * b.numberOfChannels)))
}
function matched(a: AudioBuffer, b: AudioBuffer, k: AudioBuffer) {
  const input = spectrum(a),
    output = spectrum(b),
    key = k === a ? input : spectrum(k)
  const bands = input.map((v, i) => ({
    lo: edges[i - 1] ?? 0,
    hi: edges[i] ?? a.sampleRate / 2,
    input: v,
    output: output[i],
    key: key[i],
    delta: output[i] - v,
  }))
  const pair = [a, b]
  const gains = levels(pair)
  for (const [j, x] of pair.entries())
    for (let c = 0; c < 2; c++) {
      const y = x.getChannelData(c)
      for (let i = 0; i < y.length; i++) y[i] *= gains[j]
    }
  if (k !== a) {
    const gain = 10 ** (-Math.max(0, level(k).peak + 3) / 20)
    for (let c = 0; c < 2; c++) {
      const y = k.getChannelData(c)
      for (let i = 0; i < y.length; i++) y[i] *= gain
    }
  }
  return { bands, dry: a, wet: b, key: k, gainDb: 20 * Math.log10(gains[1] / gains[0]) }
}
export function differenceSignal(pair: { dry: AudioBuffer; wet: AudioBuffer; gainDb: number }) {
  const b = clone(pair.wet)
  const scale = 10 ** (pair.gainDb / 20)
  let peak = 0
  for (let c = 0; c < b.numberOfChannels; c++) {
    const y = b.getChannelData(c),
      dry = pair.dry.getChannelData(c)
    for (let i = 0; i < y.length; i++) {
      y[i] -= dry[i] * scale
      peak = Math.max(peak, Math.abs(y[i]))
    }
  }
  const gain = Math.min(1, 0.7 / Math.max(1e-8, peak))
  for (let c = 0; c < b.numberOfChannels; c++) {
    const x = b.getChannelData(c)
    for (let i = 0; i < x.length; i++) x[i] *= gain
  }
  return b
}
export async function soloMove(p: Project, lane: string, index: number) {
  const l = p.production?.timeline?.lanes.find((l) => l.id === lane)
  if (!l?.moves?.[index]) throw Error('Choose an automation segment')
  let signal: AudioBuffer | undefined
  await renderSong(p, {
    onMove: (e, b, from, to) => {
      if (e.lane !== lane || e.move !== l.moves![index]) return
      signal = new AudioBuffer({ numberOfChannels: 2, sampleRate: b.sampleRate, length: to - from })
      for (let c = 0; c < 2; c++) signal.copyToChannel(b.getChannelData(c).subarray(from, to), c)
    },
  })
  if (!signal) throw Error('No audible segment')
  return signal
}
export function compensate(p: Project, id: string, i: number, delta: number): Edit[] {
  const production = structuredClone(p.production)!
  const lane = production.timeline?.lanes.find((l) => l.id === id)
  const chain = lane?.chain ?? (id === 'master' ? production.master : undefined)
  if (
    !chain?.[i] ||
    lane?.locked ||
    lane?.frozen ||
    chain.length >= 24 ||
    !Number.isFinite(delta) ||
    Math.abs(delta) > 18
  )
    throw Error('Choose an editable insert within ±18 dB')
  const trim: Processor = { kind: 'trim', gain: +delta.toFixed(2), amount: 1 }
  chain.splice(i + 1, 0, trim)
  return [{ op: 'production', value: production }]
}
export async function printCheck(p: Project, reference?: AudioBuffer) {
  const song = p.production?.timeline
  if (!song || streamSong(p) || !directSong(p))
    throw Error('Use a directly playable, non-streaming timeline to compare both graphs')
  const seconds = grid(p).duration,
    rate = reference?.sampleRate ?? 48000
  const latency = alignment(song.lanes, p.production!.master).master.output
  const length = Math.round(seconds * rate)
  const ctx = new OfflineAudioContext(2, length + latency + Math.round(0.1 * rate), rate)
  const live = new LiveSong(ctx as unknown as AudioContext, ctx.destination)
  try {
    const setup = await live.sync(
      p,
      () => 0,
      () => true,
    )
    if (!setup) throw Error('Cannot prepare playback')
    const first = Math.round(setup.start * rate) + latency
    const actual = await ctx.startRendering()
    const expected = reference ?? (await renderSong(p, { rate }))
    let a = 0,
      b = 0,
      error = 0,
      max = 0,
      worstAt = 0,
      peakA = 0,
      peakB = 0
    const skip = Math.min(Math.round(0.04 * rate), Math.floor(length * 0.08))
    for (let c = 0; c < 2; c++) {
      const x = actual.getChannelData(c),
        y = expected.getChannelData(c)
      for (let i = skip; i < length - skip; i++) {
        const u = x[first + i],
          v = y[i],
          d = Math.abs(u - v)
        a += u * u
        b += v * v
        error += d * d
        peakA = Math.max(peakA, Math.abs(u))
        peakB = Math.max(peakB, Math.abs(v))
        if (d > max) {
          max = d
          worstAt = i / rate
        }
      }
    }
    if (!Number.isFinite(a + b) || Math.min(a, b) < 1e-8) throw Error('Inconclusive mix comparison')
    const delta = db(a / b),
      peak = 20 * Math.log10(peakA / peakB),
      residual = db(error / b)
    return {
      delta,
      peak,
      residual,
      worstAt,
      latency,
      rate,
      seconds,
      pass: Math.abs(delta) < 0.1 && Math.abs(peak) < 0.5 && residual < -28,
    }
  } finally {
    live.stop(ctx.currentTime)
  }
}

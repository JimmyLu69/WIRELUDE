import { sameSettings } from './slot-parameters.ts'
import { melodyChoice, resolvePart } from './melodic-role.ts'
import type { Edit, Project, TrackId } from './types.ts'
import { type Lane, type MixMove, sourceNotes, clipTrackNotes } from './production.ts'
import { conductor } from './conductor.ts'
import type { Passage } from './passage.ts'
import { processEffect, stereo } from './production-fx.ts'

export function needsEnvelope(p: Project, o: Passage, protectedTime: boolean) {
  if (o.direction !== 'trim' || o.parts?.length !== 1 || !p.production?.timeline) return false
  if (o.targetLane || protectedTime || o.guards?.length) return true
  const role = o.parts[0]
  const choice = melodyChoice(p.production.timeline.lanes, p)
  // Retain selectable MIDI trims for ordinary phrases, but never trim an
  // entire sustain when the requested range cuts through it.
  return p.production.timeline.lanes.some((l) => {
    if (l.source !== 'mix' && resolvePart(l, choice) !== role) return false
    const track = p.tracks.find((t) => t.id === role)
    return l.clips.some((c) => {
      const notes =
        track && (l.source === 'mix' || l.source === track.id)
          ? clipTrackNotes(track, c)
          : sourceNotes(p, l, c)
      return notes.some((n) => {
        const a = c.at + (n.step - c.offset) * c.stretch,
          b = a + n.length * c.stretch
        return [o.from, o.to].some((t) => t != null && t > c.at && t < c.at + c.length && a < t && b > t)
      })
    })
  })
}

export function automate(p: Project, o: Passage): Edit[] {
  const production = structuredClone(p.production),
    timeline = production?.timeline
  if (!timeline || !production) throw Error('Use current mix or choose a timeline lane for this request')
  const part = o.parts![0] as TrackId
  const track = p.tracks.find((t) => t.id === part)!
  if (track.locked || o.exclude?.includes(part)) throw Error('Protected source')
  const choice = melodyChoice(timeline.lanes, p)
  const matches = timeline.lanes.filter(
    (l) =>
      l.source !== 'group' &&
      (o.targetLane ? l.id === o.targetLane : l.source === 'mix' || resolvePart(l, choice) === part),
  )
  if (matches.length !== 1) throw Error('Choose a single matching lane for this action')
  const l = matches[0]
  if (
    o.heldLanes?.includes(l.id) ||
    l.frozen ||
    l.mute ||
    l.locked ||
    (l.source === 'mix' && p.patch) ||
    (l.clips.some((c) => c.samples.length) && (l.source === 'mix' || o.drumKeys?.length))
  )
    throw Error('Use an editable source or isolate the requested part on an effects lane')
  if (
    (l.source === 'mix' || l.source === part) &&
    (track.muted || (p.tracks.some((t) => t.solo) && !track.solo))
  )
    throw Error('The requested part is not audible')
  const m: MixMove = {
    ...o.mixer!,
    from: o.from ?? 0,
    to: o.to ?? conductor(timeline, p.bpm).span,
    part,
    ...(o.drumKeys?.length ? { keys: o.drumKeys } : {}),
  }
  if (m.kind === 'insert') {
    const fx = l.chain[m.slot!]
    if (l.source === 'mix' || !fx || fx.bypass || m.keys?.length)
      throw Error('Choose one active insert on a dedicated instrument lane')
    if (m.settings) {
      if (!fx.amount) throw Error('Set the insert wet amount above zero first')
      o.mixer!.amount = m.amount = fx.amount
    }
    m.processor = fx.kind
  }
  if (
    m.keys?.length &&
    !l.clips.some((c) =>
      (l.source === 'mix' || l.source === 'drums' ? clipTrackNotes(track, c) : sourceNotes(p, l, c)).some(
        (n) =>
          m.keys!.includes(n.pitch) &&
          c.at + (n.step - c.offset) * c.stretch >= m.from &&
          c.at + (n.step - c.offset) * c.stretch < m.to,
      ),
    )
  )
    throw Error('No selected drum hit in this passage')
  // Setting an absolute control replaces its value on this exact span and source.
  const moves = (l.moves ??= [])
  const index = moves.findLastIndex(
    (a) =>
      a.kind === m.kind &&
      a.slot === m.slot &&
      a.part === part &&
      a.from === m.from &&
      a.to === m.to &&
      JSON.stringify(a.keys ?? []) === JSON.stringify(m.keys ?? []),
  )
  if (
    index >= 0 &&
    (m.frequency != null ||
      m.kind === 'width' ||
      m.kind === 'insert' ||
      m.kind === 'pan' ||
      m.kind === 'mute')
  ) {
    const old = moves[index]
    if (m.kind === 'insert') {
      if (m.settings) o.mixer!.amount = m.amount = old.amount
      if (old.settings) o.mixer!.settings = m.settings = { ...old.settings, ...m.settings }
    }
    if (
      old.frequency === m.frequency &&
      old.startHz === m.startHz &&
      old.amount === m.amount &&
      sameSettings(old.settings, m.settings)
    )
      throw Error('Already set on this passage. No changes made.')
    moves[index] = m
  } else {
    if (
      m.kind === 'insert' &&
      !m.settings &&
      l.chain[m.slot!]?.amount === m.amount &&
      !moves.some((a) => a.kind === 'insert' && a.slot === m.slot && a.from < m.to && a.to > m.from)
    )
      throw Error('Already set on this passage. No changes made.')
    moves.push(m)
  }
  return [{ op: 'production', value: production }]
}

export type MoveReading = {
  lane: string
  move: MixMove
  before: number
  after: number
  balance: number
  delta: number
  passed: boolean
}
export type MoveMonitor = (e: MoveReading, signal: AudioBuffer, start: number, end: number) => void
const db = (v: number) => Math.round(1000 * Math.log10(Math.max(1e-12, v))) / 100
export function blendInsert(
  b: AudioBuffer,
  alt: AudioBuffer,
  move: MixMove,
  lane: string,
  first: number,
  last: number,
  monitor?: MoveMonitor,
) {
  const rate = b.sampleRate
  let dry = 0,
    wet = 0,
    diff = 0,
    n = 0
  const start = Math.max(0, first),
    end = Math.min(last, b.length)
  if (end <= start) return
  for (let c = 0; c < 2; c++) {
    const x = b.getChannelData(c),
      y = alt.getChannelData(c)
    for (let i = start; i < end; i++) {
      const w = Math.min(1, (i - first) / (0.004 * rate), (last - 1 - i) / (0.004 * rate))
      const old = x[i]
      x[i] += w * (y[i] - old)
      dry += old * old
      wet += x[i] ** 2
      diff += (old - x[i]) ** 2
      n++
    }
  }
  const delta = db(diff / n)
  monitor?.(
    { move, lane, before: db(dry / n), after: db(wet / n), balance: 0, delta, passed: delta > -96 },
    b,
    start,
    end,
  )
}
type Extract = (part: TrackId, keys?: number[]) => Promise<AudioBuffer>
export async function mixPassages(
  b: AudioBuffer,
  l: Lane,
  frame: number,
  at: (step: number) => number,
  extract: Extract,
  monitor?: MoveMonitor,
) {
  const rate = b.sampleRate
  const parts = new Map<TrackId, MixMove[]>()
  for (const m of l.moves ?? []) {
    if (m.kind === 'insert' || at(m.to) * rate <= frame || at(m.from) * rate >= frame + b.length) continue
    const group = parts.get(m.part) ?? []
    group.push(m)
    parts.set(m.part, group)
  }
  function copy(src: AudioBuffer) {
    const t = stereo(b.length, rate)
    for (let c = 0; c < 2; c++) t.copyToChannel(src.getChannelData(c), c)
    return t
  }
  function addDelta(out: AudioBuffer, dry: AudioBuffer, wet: AudioBuffer) {
    for (let c = 0; c < 2; c++) {
      const x = dry.getChannelData(c),
        y = wet.getChannelData(c),
        dest = out.getChannelData(c)
      for (let i = 0; i < b.length; i++) dest[i] += y[i] - x[i]
    }
  }
  // Route each drum key through its applicable operations exactly once.
  // Apply whole-part automation to the recombined bus, including its children.
  for (const [part, moves] of parts) {
    const broad = moves.filter((m) => !m.keys?.length)
    const keys = new Set(moves.flatMap((m) => m.keys ?? []))
    const dry = broad.length && l.source === 'mix' ? await extract(part) : b
    const target = dry === b ? b : copy(dry)
    const sets = new Map<string, { keys: number[]; moves: MixMove[] }>()
    for (const key of keys) {
      const ids = moves.flatMap((m, i) => (m.keys?.includes(key) ? [i] : []))
      const k = ids.join('/')
      const match = sets.get(k) ?? { keys: [], moves: ids.map((i) => moves[i]) }
      match.keys.push(key)
      sets.set(k, match)
    }
    for (const group of sets.values()) {
      const src = await extract(part, group.keys)
      const wet = copy(src)
      process(wet, group.moves)
      addDelta(target, src, wet)
    }
    process(target, broad)
    if (target !== b) addDelta(b, dry, target)
  }
  function process(tmp: AudioBuffer, moves: MixMove[]) {
    for (const move of moves) {
      const { kind, amount } = move
      const lo = Math.round(at(move.from) * rate) - frame,
        hi = Math.round(at(move.to) * rate) - frame
      const first = Math.max(0, lo),
        last = Math.min(b.length, hi)
      if (last <= first) continue
      const wet =
        kind === 'room' || kind === 'saturation' || kind === 'delay' || kind === 'filter'
          ? stereo(last - first, rate)
          : null
      if (wet) {
        for (let c = 0; c < 2; c++) wet.copyToChannel(tmp.getChannelData(c).subarray(first, last), c)
        if (kind === 'filter') {
          // Match the requested -3 dB point of a one-pole digital low-pass.
          const v0 = 1 - Math.cos(2 * Math.PI * Math.min(0.5, (move.frequency ?? 0) / rate))
          const alpha = move.frequency
            ? Math.sqrt(v0 * v0 + 2 * v0) - v0
            : 1 - Math.exp((-2 * Math.PI * 16000 * 2 ** (-5 * amount)) / rate)
          for (let c = 0; c < 2; c++) {
            const x = wet.getChannelData(c)
            let v = 0
            for (let i = 0; i < x.length; i++) {
              let a = alpha
              if (move.startHz && move.frequency) {
                const f = move.startHz * (move.frequency / move.startHz) ** ((i + first - lo) / (hi - lo))
                const w = 1 - Math.cos(2 * Math.PI * Math.min(0.5, f / rate))
                a = Math.sqrt(w * w + 2 * w) - w
              }
              x[i] = v += a * (x[i] - v)
            }
          }
        } else
          processEffect(
            wet,
            kind === 'saturation'
              ? { kind: 'valve', amount, gain: 10, crosstalk: 0 }
              : kind === 'delay'
                ? { kind: 'tapDelay', amount, at: 0.19 }
                : { kind: 'fdn', amount, decay: 1.25 },
          )
      }
      const L = tmp.getChannelData(0),
        R = tmp.getChannelData(1)
      const wl = wet?.getChannelData(0),
        wr = wet?.getChannelData(1)
      const trim = 10 ** (amount / 20)
      let sideBefore = 0,
        sideAfter = 0
      let al = 0,
        ar = 0,
        bl = 0,
        br = 0,
        err = 0,
        samples = 0
      for (let i = first; i < last; i++) {
        const a = L[i],
          d = R[i],
          fade = Math.min(1, (i - lo) / (0.004 * rate), (hi - 1 - i) / (0.004 * rate))
        const side = (a - d) * 0.5 * amount
        const x = wl
          ? wl[i - first]
          : kind === 'mute'
            ? 0
            : kind === 'gain'
              ? a * trim
              : kind === 'width'
                ? a + side
                : a * Math.sqrt(1 - amount)
        const y = wr
          ? wr[i - first]
          : kind === 'mute'
            ? 0
            : kind === 'gain'
              ? d * trim
              : kind === 'width'
                ? d - side
                : d * Math.sqrt(1 + amount)
        L[i] = a + fade * (x - a)
        R[i] = d + fade * (y - d)
        if (monitor && fade === 1) {
          sideBefore += (a - d) ** 2
          sideAfter += (L[i] - R[i]) ** 2
          al += a * a
          ar += d * d
          bl += L[i] * L[i]
          br += R[i] * R[i]
          err += (L[i] - a) ** 2 + (R[i] - d) ** 2
          samples++
        }
      }
      if (monitor) {
        const norm = 2 * Math.max(1, samples)
        const before = db((al + ar) / norm),
          after = db((bl + br) / norm),
          delta = db(err / norm)
        const balance = db(br) - db(bl) - db(ar) + db(al)
        const passed =
          before > -96 &&
          delta > -96 &&
          (kind === 'mute'
            ? after <= -96
            : kind === 'gain'
              ? Math.abs(after - before - amount) < 0.05
              : kind === 'pan'
                ? Math.sign(balance) === Math.sign(amount)
                : kind === 'width'
                  ? sideBefore > 1e-12 && Math.abs(Math.sqrt(sideAfter / sideBefore) - (1 + amount)) < 1e-4
                  : true)
        monitor(
          { lane: l.id, move, before, after, balance: +balance.toFixed(2), delta, passed },
          tmp,
          first,
          last,
        )
      }
    }
  }
}

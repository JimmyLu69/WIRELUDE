import { gestureCurve, sustainOffset, takeOrdinal } from './types.ts'
import { renderPack } from './packs.ts'
import { recordedPlayer } from './recorded.ts'
import {
  createAcoustic,
  prepareSelected,
  prepareAcoustic,
  supportsBow,
  acousticRoot,
  acousticTakes,
  strokeDuration,
} from './voices-acoustic.ts'
import { createInstrumentBank } from './voices-regions.ts'
import { makeNode } from './patch.ts'
import { decodeSample } from './samples.ts'
import type { Lane, PerformanceNote } from './production.ts'
import { processEffect } from './production-fx.ts'

const recorded: Partial<Record<Lane['source'], number>> = {
  piano: 0,
  strings: 6,
  violin: 2,
  cello: 3,
  winds: 4,
  harp: 5,
  trumpet: 9,
  doubleBass: 1,
  clarinet: 8,
}
const tau = Math.PI * 2
const hz = (p: number) => 440 * 2 ** ((p - 69) / 12)
// Damper state in clip-source steps. A quick re-pedal can catch a decaying note.
export function dampers(l: Lane, at: number, dt: number) {
  const points = l.pedalCurve?.toSorted((a, b) => a.step - b.step) ?? []
  let pedal = l.pedal,
    hold = 0,
    cursor = at
  for (const point of points) {
    if (point.step <= at) {
      pedal = point.value
      continue
    }
    const gap = (point.step - cursor) * dt
    if (gap > 0.085 + 2.4 * pedal ** 1.6) break
    hold += gap
    cursor = point.step
    pedal = point.value
  }
  return Math.min(6, hold + 2.4 * pedal ** 1.6)
}
export function fingering(notes: PerformanceNote[], bass: boolean, hand?: number) {
  const open = bass ? [28, 33, 38, 43] : [40, 45, 50, 55, 59, 64]
  // Keep several possible hand positions, so a later chord tone can displace a greedy assignment.
  type Position = { string: number; fret: number; travel: number; collision: boolean }
  type Path = { cost: number; hand: number; last: number; busy: number[]; pick: Position | null; prev?: Path }
  let paths: Path[] = [{ cost: 0, hand: 3, last: -1, busy: open.map(() => -1), pick: null }]
  for (const [i, n] of notes.entries()) {
    const choices = open
      .map((o, string) => ({ string, fret: n.pitch - o }))
      .filter((x) => x.fret >= 0 && x.fret <= 24 && (!n.stringNo || x.string === n.stringNo - 1))
    if (!choices.length) {
      paths = paths.map((p) => ({ ...p, pick: null, prev: p }))
      continue
    }
    const same = notes[i - 1]?.step === n.step
    const slur = ['slide', 'pull', 'hammer', 'legato'].includes(n.style ?? '') && !same
    paths = paths
      .flatMap((p) =>
        choices.map(({ string, fret }) => {
          const busy = p.busy.slice(),
            travel = Math.abs(p.hand - fret)
          const collision = busy[string] > n.step && !(slur && string === p.last)
          busy[string] = n.step + n.length
          const cost =
            p.cost +
            (collision ? 100 : 0) +
            (hand == null ? 0 : Math.abs(fret - hand) * 2.5) +
            (slur && p.last >= 0 && string !== p.last ? 14 : 0) +
            (same && string <= p.last ? 16 : 0) +
            (fret ? travel : 0.45) +
            Math.max(0, fret - 12) * 0.2
          return {
            cost,
            hand: fret || p.hand,
            last: string,
            busy,
            prev: p,
            pick: { fret, string, travel, collision },
          }
        }),
      )
      .sort((a, b) => a.cost - b.cost)
      .slice(0, 10)
  }
  const answer: (Position | null)[] = []
  for (let p: Path | undefined = paths[0]; p?.prev; p = p.prev) answer.push(p.pick)
  return answer.reverse()
}
// Prefer a free slot. On overflow, release the quietest, oldest sounding voice.
export function allocate<T extends { t: number; length: number; v: number; pitch: number }>(
  hits: T[],
  limit: number,
  mode: Lane['voiceMode'] = 'quietest',
  offsets?: number[],
) {
  const active: T[] = [],
    all: T[] = []
  const slots = new Map<T, number>()
  const originalPitch = new Map<T, number>()
  let number = 0
  if (mode === 'mono') limit = 1
  for (const h of hits) {
    for (let i = active.length - 1; i >= 0; i--)
      if (active[i].t + active[i].length <= h.t) active.splice(i, 1)
    const pos = (h as T & { position?: { string: number } }).position
    const chosen = mode === 'rotate' ? number++ % limit : mode === 'strings' && pos ? pos.string % limit : -1
    const forced = active.findIndex((old) =>
      mode === 'reuse' ? originalPitch.get(old) === h.pitch : slots.get(old) === chosen,
    )
    if (forced >= 0) {
      const old = active.splice(forced, 1)[0]
      old.length = Math.max(0, h.t - old.t)
    }
    if (active.length >= limit) {
      active.sort((a, b) => a.v - b.v || a.t - b.t)
      const old = active[0]
      if (old.t === h.t && old.v >= h.v) continue
      old.length = Math.max(0, h.t - old.t)
      active.shift()
    }
    const note = { ...h }
    let slot = chosen
    if (slot < 0) {
      slot = 0
      while (active.some((a) => slots.get(a) === slot)) slot++
    }
    slots.set(note, slot)
    originalPitch.set(note, h.pitch)
    if (offsets?.length) note.pitch = Math.min(108, Math.max(21, note.pitch + offsets[slot % offsets.length]))
    active.push(note)
    all.push(note)
  }
  return all.filter((h) => h.length > 0)
}
function curveFrom(points: PerformanceNote['expression'], offset: number) {
  if (!points?.length || offset <= 0) return points
  const next = points.findIndex((p) => p.at > offset)
  if (next < 0) return [{ ...points.at(-1)!, at: 0 }]
  const a = points[Math.max(0, next - 1)],
    b = points[next]
  const u = Math.max(0, (offset - a.at) / Math.max(1e-6, b.at - a.at))
  return [
    {
      at: 0,
      bend: a.bend + (b.bend - a.bend) * u,
      pressure: a.pressure + (b.pressure - a.pressure) * u,
      tone: a.tone + (b.tone - a.tone) * u,
    },
    ...points.slice(next).map((p) => ({ ...p, at: p.at - offset })),
  ]
}
export function recordingIndex(source: Lane['source'], style: string) {
  if (style === 'pizzicato') {
    if (source === 'violin') return 11
    if (source === 'strings') return 12
    if (source === 'cello') return 7
  }
  if (style === 'staccato' || style === 'spiccato') {
    if (source === 'violin') return 10
    if (source === 'strings') return 13
    if (source === 'cello') return 14
    if (source === 'winds') return 16
  }
  if (style === 'tremolo' && source === 'cello') return 15
  return recorded[source]
}
// Count strokes before cropping to the playback window. Ensemble voices use consecutive takes.
function planTake(lane: Lane, h: ReturnType<typeof phrased>[number], turns: Map<number, number>) {
  const { pitch, style, pressure: bowPressure, bowDown, v } = h
  const index = lane.bank || lane.pack ? undefined : recordingIndex(lane.source, style)
  const bowed = ['strings', 'violin', 'cello'].includes(lane.source) && style !== 'pizzicato'
  const pressure = bowed ? Math.round(bowPressure * 8) / 8 : 0
  const count = bowed ? (lane.ensemble ?? 1) : 1
  const n =
    style === 'tremolo'
      ? index === 15
        ? Math.max(
            1,
            Math.ceil(
              h.length /
                strokeDuration(index, pitch, 0.35 + Math.max(0, ...(h.expression ?? []).map((e) => e.bend))),
            ),
          )
        : Math.max(1, Math.min(128, Math.round(h.length * 10)))
      : 1
  const key = index == null ? -1 : index * 128 + acousticRoot(index, pitch)
  const turn = turns.get(key) ?? 0
  turns.set(key, turn + count * n)
  if (n * count > 16384) throw Error('Split the repeated strokes into shorter clips')
  const strength = v * (bowed ? (0.82 + 0.3 * pressure) * (bowDown ? 1 : 0.93) : 1)
  return {
    index,
    turn,
    n,
    count,
    bowed,
    down: bowed && bowDown,
    pressure,
    amplitude: (k: number) => strength * (n === 1 || index === 15 ? 1 : k % 2 ? 0.68 : 0.83),
  }
}
// Playback and lookahead must agree about the selected sample extent. Cover
// bends, connected attacks, pedal, and the whole release, including strokes.
function takeDuration(lane: Lane, h: ReturnType<typeof phrased>[number], cents: number, available: number) {
  const bend = h.expression?.reduce((a, b) => Math.max(a, Math.abs(b.bend)), 0) ?? 0
  const index = recordingIndex(lane.source, h.style)
  const bowed = index != null && supportsBow(index)
  const short = bowed && (h.style === 'spiccato' || h.style === 'staccato')
  const gate = short
    ? Math.min(0.14, h.length) + 0.085
    : bowed && h.style === 'bow'
      ? h.length * 0.8 + 0.15
      : h.length + (lane.source === 'piano' ? (h.damper ?? 0) : 0) + 0.25 + 0.55 * lane.pedal
  const linked = h.connected || h.style === 'legato'
  // A single, unbent attack has no pitch ramp. Reserve the resampler
  // guard and the real note-off, not an extra 65 cents of pitch travel.
  // Joined notes, section detune and expressive gestures retain headroom.
  if (
    !linked &&
    !bend &&
    !lane.bendCents &&
    (lane.ensemble ?? 1) === 1 &&
    h.style !== 'vibrato' &&
    h.style !== 'breath'
  ) {
    // Bowed players add up to 0.11 semitones of touch vibrato.
    const vibrato = bowed ? 11 * (lane.touch ?? 0) : 0
    return (short ? 0.018 : 0.008) + Math.min(gate, available) * 2 ** ((cents + vibrato) / 1200)
  }
  const guard = linked ? 0.1 : 0.024
  return guard + Math.min(gate, available) * 2 ** ((cents + 100 * bend + (linked ? 110 : 65)) / 1200)
}
export function acousticTrace(notes: PerformanceNote[], lane: Lane, dt: number, selection = notes) {
  if (lane.pack || lane.bank || recorded[lane.source] == null) return []
  const hits = phrased(notes, lane, dt),
    chosen = new Set(selection)
  const order = notes.toSorted((a, b) => a.step - b.step || a.pitch - b.pitch)
  const seq =
    lane.polyphony || lane.voiceMode || lane.voiceOffsets
      ? allocate(hits, lane.polyphony ?? 32, lane.voiceMode, lane.voiceOffsets)
      : hits
  const turns = new Map<number, number>()
  return seq.flatMap((h) => {
    const { index, turn, n, count, amplitude } = planTake(lane, h, turns)
    if (index == null || !chosen.has(order[h.sourceIndex!])) return []
    return Array.from({ length: n * count }, (_, i) => {
      const stroke = Math.floor(i / count)
      return {
        at: h.t + (stroke * h.length) / n + (i % count) * 0.0025,
        key: h.pitch,
        style: h.style,
        linked: h.connected,
        attack: acousticTakes(index, h.pitch, amplitude(stroke), turn + i).map((z) => ({
          ...z,
          seconds: takeDuration(lane, h, z.cents, Infinity),
        })),
      }
    })
  })
}
// Static sustained bows can be sought by advancing sample phase. Dynamic
// bends and overlaps keep the complete envelope instead.
// One-shot samples keep their original sample offset and key-up time on seek.
export function seekTake(l: Lane, n: Pick<PerformanceNote, 'style' | 'expression'>) {
  return (
    ['violin', 'strings', 'cello', 'piano', 'archtop'].includes(l.source) &&
    !l.bendCents &&
    !l.bank &&
    !l.pack &&
    !l.releaseSample &&
    !l.voiceMode &&
    !l.voiceOffsets &&
    !l.polyphony &&
    !l.touch &&
    !l.glideMs &&
    !n.expression?.length &&
    (l.ensemble ?? 1) === 1 &&
    ['natural', 'sustain'].includes(n.style ?? l.style)
  )
}
// For the unmodulated guitar model each period multiplies the feedback
// by at most 0.994. After 3600 periods the string is below -180 dB.
// Harmonics, bends, alternate tunings and custom samples take the full path.
export function spentPluck(l: Lane, n: PerformanceNote, age: number) {
  return (
    l.source === 'guitar' &&
    !l.bendCents &&
    !l.glideMs &&
    !l.voiceOffsets?.length &&
    !n.expression?.length &&
    ['natural', 'sustain'].includes(n.style ?? l.style) &&
    age > 2 + 3600 / hz(n.pitch)
  )
}
export const breathGap = 0.18
export function phrased(notes: PerformanceNote[], lane: Lane, dt: number) {
  let seed = 3457,
    slot = 0,
    previous = -1
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648
  let sorted = notes.toSorted((a, b) => a.step - b.step || a.pitch - b.pitch)
  const strings = ['guitar', 'electricBass', 'archtop', 'pickedbass'].includes(lane.source)
  const wind = ['pipe', 'winds', 'clarinet', 'trumpet', 'shakuhachi', 'dizi'].includes(lane.source)
  const automaticBreaths = new Set<PerformanceNote>()
  if (wind) {
    const max = (lane.breathSeconds ?? 6) / dt
    let start = -Infinity,
      last = -Infinity,
      events = 0
    sorted = sorted.flatMap((note) => {
      if ((note.step - last) * dt > breathGap || note.step >= start + max - 1e-6) start = note.step
      const end = note.step + note.length
      last = end
      if (end <= start + max + 1e-6) return [note]
      const parts: PerformanceNote[] = []
      for (let at = note.step; at < end - 1e-6;) {
        if (++events > 16384) throw Error('Split long wind phrases into separate clips')
        if (at >= start + max - 1e-6) start = at
        const to = Math.min(end, start + max)
        const expression = curveFrom(note.expression, at - note.step)?.filter((x) => x.at <= to - at)
        // Split a continuous ramp at the breath. Without its terminal value
        // the first segment would hold a constant pitch until the next attack.
        if (
          expression &&
          to < end &&
          note.expression?.some((e) => e.at > to - note.step) &&
          (!expression.length || expression.at(-1)!.at < to - at - 1e-8)
        ) {
          const boundary = curveFrom(note.expression, to - note.step)?.[0]
          if (boundary) expression.push({ ...boundary, at: to - at })
        }
        parts.push({
          ...note,
          step: at,
          length: to - at,
          ...(expression ? { expression } : {}),
        })
        if (at > note.step) automaticBreaths.add(parts.at(-1)!)
        at = to
      }
      return parts
    })
  }
  const positions = strings
    ? fingering(
        sorted.map((n) => ({ ...n, style: n.style ?? lane.style })),
        ['electricBass', 'pickedbass'].includes(lane.source),
        lane.fretHand,
      )
    : []
  const touch = lane.touch ?? 0
  const kit = ['rustykit', 'drumRoom', 'membrane'].includes(lane.source)
  const bowing = ['strings', 'violin', 'cello', 'erhu'].includes(lane.source)
  let strumIndex = -1
  const groupSizes = new Map<number, number>()
  for (const n of sorted) groupSizes.set(n.step, (groupSizes.get(n.step) ?? 0) + 1)
  let hand = 0,
    lastStroke = -Infinity
  let breathStart = 0,
    bow = 0
  const hits = sorted.map((n, i) => {
    const requested = n.style ?? lane.style
    const style = requested === 'palmMute' ? 'mute' : requested
    slot = previous === n.step ? slot + 1 : 0
    previous = n.step
    if (!slot) strumIndex++
    const strum =
      lane.stroke === 'up' || (lane.stroke === 'alternate' && strumIndex % 2)
        ? groupSizes.get(n.step)! - 1 - slot
        : slot
    const limb = kit && [36, 35, 44].includes(n.pitch) ? 0 : kit || strings ? (++hand % 2 ? 1 : -1) : 0
    const stroke = (n.step - lastStroke) * dt
    if (limb) lastStroke = n.step
    const t = Math.max(
      0,
      touch * limb * 0.003 +
        n.step * dt +
        rand() * 0.018 * lane.human +
        (style === 'strum' ? strum * (lane.strumMs ?? 17) * 0.001 : 0),
    )
    let length =
      n.length *
      dt *
      (style === 'ghost'
        ? 0.19
        : style === 'spiccato'
          ? 0.32
          : style === 'sustain'
            ? 1.34
            : style === 'staccato'
              ? 0.39
              : style === 'mute'
                ? 0.26
                : style === 'legato'
                  ? 1.15
                  : 0.98)
    let v = Math.min(
      1,
      n.velocity *
        (style === 'ghost'
          ? 0.32
          : style === 'finger'
            ? 0.88
            : style === 'pop'
              ? 1.1
              : style === 'soft'
                ? 0.65
                : 1) *
        (1 + lane.human * (rand() * 0.12 + (i % 4 === 0 ? 0.045 : -0.02))),
    )
    const last = sorted[i - 1]
    const gap = last ? (n.step - last.step - last.length) * dt : Infinity
    const inhale = wind && (gap > breathGap || n.step * dt - breathStart >= (lane.breathSeconds ?? 6) - 1e-6)
    if (inhale) breathStart = n.step * dt
    const piano = lane.source === 'piano' || lane.source === 'feltkeys'
    if (piano || lane.source === 'modalKeys') v *= 1 - 0.36 * (lane.softPedal ?? 0)
    if (strings) {
      length *= 1 - 0.68 * (lane.palm ?? 0)
      v *= 1 - 0.12 * (lane.palm ?? 0)
    }
    if (wind) {
      v = Math.min(1, v * (0.6 + 0.8 * (n.expression?.[0]?.pressure ?? lane.breathPressure ?? 0.5)))
      if (lane.doubleTongue && length < 0.12) {
        length *= 0.72
        v *= i % 2 ? 0.83 : 1
      }
    }
    if (bowing) {
      v = Math.min(1, v * (0.7 + 0.6 * (lane.bowSpeed ?? 0.5)))
    }
    const slur =
      !!last &&
      last.step < n.step &&
      gap < 0.14 &&
      !inhale &&
      (['legato', 'hammer', 'pull', 'slide'].includes(style) || (strings && !!lane.glideMs)) &&
      (!strings || (!!positions[i] && positions[i]?.string === positions[i - 1]?.string))
    if (!slur && slot === 0) bow++
    const fatigue = wind ? Math.min(1, (t - breathStart) / (lane.breathSeconds ?? 6)) : 0
    const travel = positions[i]?.travel ?? 0
    const repeat = last && n.pitch === last.pitch && stroke < 0.32
    if (touch) {
      // Contact and effort vary by hand, register and distance. Keep timing deterministic.
      if (piano && last && n.pitch === last.pitch && gap < 0.11) v *= 1 - 0.08 * touch
      if (strings && positions[i])
        v *= 1 - touch * (0.05 * Math.min(1, travel / 7) + 0.02 * (positions[i]!.string % 2))
      if (kit && repeat) v *= 1 - touch * (0.05 + 0.09 * Math.max(0, 1 - stroke / 0.2))
      if (bowing && style === 'pizzicato') v *= 1 - touch * (repeat ? 0.07 : 0.015) * (1 + limb * 0.35)
      if (wind && !inhale) v *= 1 - touch * 0.06 * fatigue * fatigue
    }
    const ghost = kit && n.pitch === 38 && v < 0.45 && stroke < 0.3
    if (touch)
      v = Math.min(
        1,
        v *
          (1 +
            touch *
              (limb * 0.072 -
                (ghost ? 0.26 : 0) -
                fatigue * 0.18 +
                (bowing ? (bow % 2 ? 0.055 : -0.055) : 0))),
      )
    const pedal =
      lane.pedalCurve?.filter((x) => x.step <= n.step).sort((a, b) => b.step - a.step)[0]?.value ?? lane.pedal
    return {
      ...(n.trimDb != null ? { trimDb: n.trimDb } : {}),
      ...(touch ? { limb, travel, pedal, fatigue, ghost } : {}),
      ...({ sourceIndex: i } as { sourceIndex?: number }),
      ...(automaticBreaths.has(n) ? { breathSplit: true } : {}),
      connected: slur,
      inhale,
      bowDown: n.bowDown ?? bow % 2 === 1,
      pressure: n.expression?.[0]?.pressure ?? lane.bowPressure ?? 0.28 + 0.39 * v,
      style,
      ...(positions[i] ? { position: positions[i] } : {}),
      ...(['piano', 'feltkeys'].includes(lane.source)
        ? { pedal, damper: dampers(lane, n.step + length / dt, dt) }
        : {}),
      t,
      length,
      v,
      pitch: n.pitch,
      expression: n.expression?.map((e) => ({ ...e, at: e.at * dt })).sort((a, b) => a.at - b.at),
    }
  })
  if (touch && ['piano', 'feltkeys'].includes(lane.source)) {
    // A restrike catches the same string. Release the old damper tail without
    // cutting simultaneous attacks or changing the written key duration.
    const next = new Map<number, number>()
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i],
        at = next.get(h.pitch)
      if (at != null && at > h.t && h.damper != null)
        h.damper = Math.min(h.damper, Math.max(0, at - h.t - h.length + 0.025))
      next.set(h.pitch, h.t)
    }
  }
  for (let i = 1; i < hits.length; i++) {
    const n = hits[i],
      prev = hits[i - 1],
      span = n.t - prev.t
    if (span <= 0) continue
    if (n.connected) {
      const interval = Math.abs(n.pitch - prev.pitch)
      const overlap = touch && bowing ? 0.012 + touch * 0.03 * Math.max(0, 1 - interval / 12) : 0.012
      prev.length = Math.min(prev.length + 0.14, span + overlap)
      if (touch && strings && ['hammer', 'pull'].includes(n.style))
        n.v *= 1 - touch * (n.style === 'hammer' ? 0.12 : 0.2)
    }
    if (n.inhale) prev.length = Math.max(0.015, Math.min(prev.length, span - 0.075))
  }
  // Expand articulations in source time, before allocating voices and slicing
  // rendering windows. The take number and the bow direction remain deterministic.
  let events = 0
  return hits
    .flatMap((h) => {
      const tongue = wind && lane.doubleTongue && h.length >= 0.12
      const roll = h.style === 'tremolo' && (lane.bank || !bowing || lane.source === 'erhu')
      if (!tongue && !roll) return [h]
      const count = roll
        ? Math.max(1, Math.min(96, Math.round(h.length * (lane.source === 'pipa' ? 14 : 10))))
        : 2
      if ((events += count) > 16384) throw Error('Split the repeated strokes into shorter clips')
      const interval = h.length / count
      return Array.from({ length: count }, (_, i) => ({
        ...h,
        style: roll ? ('natural' as const) : h.style,
        t: h.t + i * interval,
        expression: curveFrom(h.expression, i * interval),
        length: interval * (tongue ? (i === 0 ? 0.75 : 0.89) : 0.82),
        v: h.v * (tongue ? (i === 0 ? 1 : 0.81) : [0.91, 0.68, 0.8, 0.73][i % 4]),
        inhale: !i && h.inhale,
        connected: !i && h.connected,
        bowDown: i % 2 ? !h.bowDown : h.bowDown,
      }))
    })
    .sort((a, b) => a.t - b.t)
}

// Fractional delay string with a damped travelling wave, or a bank of
// inharmonic modes for a struck membrane. The pluck depends on string position.
function model(
  ctx: OfflineAudioContext,
  lane: Lane,
  hit: ReturnType<typeof phrased>[number],
  last: number,
  seed: number,
) {
  const { pitch, length, style, v } = hit,
    rate = ctx.sampleRate
  const drum = lane.source === 'membrane' || lane.source === 'drumRoom'
  const pipe = lane.source === 'pipe'
  const bass = lane.source === 'electricBass'
  const f0 = drum && lane.source === 'drumRoom' ? (pitch === 36 ? 58 : pitch === 38 ? 184 : 580) : hz(pitch)
  const end = Math.min(ctx.length / rate - hit.t, length + (drum ? 0.48 : 0.24))
  const slur = (style === 'hammer' || style === 'pull') && last
  const opening = pitch === 46 ? (lane.openness ?? 0.6) : 0
  const b = ctx.createBuffer(1, Math.max(1, Math.ceil(end * rate)), rate),
    out = b.getChannelData(0)
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648
  const open = bass ? [28, 33, 38, 43] : [40, 45, 50, 55, 59, 64]
  const fret = hit.position?.fret ?? Math.max(0, pitch - (open.findLast((s) => s <= pitch) ?? open[0]))
  const ring = new Float32Array(Math.ceil(rate / 20) + 4)
  const tap = (delay: number, i: number) => {
    const pos = (i + ring.length - (delay % ring.length)) % ring.length,
      k = Math.floor(pos)
    return ring[k] + (ring[(k + 1) % ring.length] - ring[k]) * (pos - k)
  }
  const pick =
    (hit.limb ?? 0) * (lane.touch ?? 0) * 0.022 +
    0.05 +
    (lane.pickPoint ?? lane.position) * 0.43 +
    (hit.position?.string ?? 0) * 0.012
  const cutoff =
    style === 'finger'
      ? 0.49
      : style === 'pop'
        ? 0.025
        : style === 'mute'
          ? 0.62
          : style === 'pick' || style === 'slap'
            ? 0.05
            : 0.28
  const damping = (style === 'mute' ? 0.93 : bass ? 0.997 : 0.994) - 0.055 * (lane.palm ?? 0)
  const metallic = pitch >= 42 && lane.source === 'drumRoom'
  let expr = 0
  let low = 0,
    body = 0,
    prev = 0,
    prevBore = 0,
    phase = 0
  const vowel = style === 'ee' ? 0 : style === 'ah' ? 1 : style === 'oh' ? 0.4 : lane.position
  const f1 = style === 'oh' ? 470 : 330 + 450 * vowel,
    f2 = style === 'oh' ? 860 : 2250 - 950 * vowel
  const modeRatios = [1, 2.008, 3.02, 4.19, 5.54, 7.7]
  const harmonics =
    lane.source === 'choir'
      ? Float64Array.from({ length: Math.min(23, Math.floor(rate / (2 * f0))) }, (_, j) => {
          const f = (j + 1) * f0
          return (
            0.23 / (j + 1) +
            0.32 * Math.exp(-(((f - f1) / 170) ** 2)) +
            0.21 * Math.exp(-(((f - f2) / 265) ** 2))
          )
        })
      : null
  for (let i = 0; i < out.length; i++) {
    while (hit.expression?.[expr + 1] && hit.expression[expr + 1].at <= i / rate) expr++
    const expression = hit.expression?.[expr],
      follow = hit.expression?.[expr + 1]
    const u =
      expression && follow
        ? Math.max(0, Math.min(1, (i / rate - expression.at) / Math.max(0.00001, follow.at - expression.at)))
        : 0
    const bend =
      (expression?.bend ?? 0) +
      u * ((follow?.bend ?? 0) - (expression?.bend ?? 0)) +
      (style === 'vibrato' ? 0.19 * Math.min(1, (i / rate) * 6) * Math.sin((tau * 5.6 * i) / rate) : 0)
    const t = i / rate,
      n = random(),
      freq =
        (style === 'slide' || slur || !!lane.glideMs) && last
          ? hz(
              last +
                (pitch - last) *
                  Math.min(1, t / Math.max(0.001, (lane.glideMs ?? (style === 'slide' ? 120 : 12)) / 1000)),
            )
          : f0 *
            2 **
              ((bend +
                (lane.bendCents ?? 0) *
                  0.01 *
                  Math.min(t / 0.09, 1) *
                  Math.min(1, Math.max(0, length - t) * 11)) /
                12)
    const delay = Math.max(2, rate / freq - cutoff)
    const y = tap(delay, i)
    const wave = ((1 - cutoff) * y + cutoff * prev) * damping
    prev = y
    const excitation =
      i < delay ? Math.sin((Math.PI * i) / delay) + (slur ? (style === 'hammer' ? 0.12 : 0.44) : 0.8) * n : 0
    ring[i % ring.length] = wave + excitation
    phase += (tau * freq) / rate
    const raw = wave - tap(delay * pick, i)
    low += 0.16 * (raw - low)
    body += 0.025 * (low - body)
    const buzz =
      n *
      lane.noise *
      (Math.exp(-t * 50) * (0.25 + fret / 48) +
        Math.min(1, (hit.position?.travel ?? 0) / 8) * Math.sin(t * 9200) * 0.32 * Math.exp(-t * 22))
    let s = (bass ? low * 1.25 + body * 0.55 : raw * 0.64 + low * 0.32) + buzz
    if (slur) s *= style === 'hammer' ? 0.72 : 0.86
    if (style === 'pop') s += 0.48 * n * Math.exp(-t * 240) + 0.27 * Math.sin(phase * 3) * Math.exp(-t * 28)
    if (style === 'ghost') s = (0.35 * s + 0.4 * n) * Math.exp(-t * 65)
    if (style === 'harmonic') s = 0.45 * Math.sin(phase * 2) + 0.14 * Math.sin(phase * 4)
    if (style === 'slap') s += 0.48 * n * Math.exp(-t * 110)
    if (pipe) {
      // A closed bore inverts the pressure wave after half a period.
      // A saturating reed limits energy as the breath pressure rises.
      const ramp = Math.min(1, t / 0.035)
      const pressure =
        ramp *
        (0.78 + v * 0.22) *
        (1 + (lane.touch ?? 0) * (0.025 * Math.sin(31 * t) - 0.15 * (hit.fatigue ?? 0)))
      const returning = tap(Math.max(2, rate / (freq * 2) - 0.35), i)
      const reflection = 0.65 * returning + 0.35 * prevBore
      prevBore = returning
      const jet = pressure * (Math.sin(phase) * 0.18 + n * lane.noise * 0.28)
      const air = Math.tanh(jet - (0.91 + lane.position * 0.13) * reflection)
      ring[i % ring.length] = air
      s = 0.84 * air + 0.18 * pressure * Math.sin(phase)
    }
    if (drum) {
      const angle = phase * (0.87 + 0.26 * (lane.shell ?? 0.5)) + (1.1 + 1.1 * v) * (1 - Math.exp(-45 * t))
      const membrane =
        Math.sin(angle) +
        (0.27 + 0.31 * v) * Math.sin(1.594 * angle) +
        0.23 * Math.sin(2.136 * angle) +
        0.16 * Math.sin(2.296 * angle)
      s =
        (metallic ? 0.05 : 1) * membrane * Math.exp(-t * (pitch === 36 ? 10 : 16)) +
        n *
          (0.68 + 0.52 * v) *
          (metallic ? 1 : pitch === 38 ? 0.65 : 0.1) *
          Math.exp(-t * (22 - opening * 19))
    }
    // Detuned modes of the bridge, pitch pressure, bamboo air and a vowel tract.
    if (lane.source === 'trumpet') {
      const rise = Math.min(1, t * (20 + 26 * v))
      const lip = phase + 0.12 * Math.sin(t * 31) * Math.min(1, t * 4) - 0.34 * Math.exp(-t * 38)
      const buzz = Math.tanh((1.1 + v * 1.3) * Math.sin(lip))
      s =
        rise *
        (0.7 * buzz +
          0.36 * Math.sin(2 * lip) +
          0.2 * v * Math.sin(3 * lip) +
          0.1 * v * Math.sin(4 * lip) +
          0.028 * n * Math.exp(-t * 16))
    } else if (lane.source === 'strings' || lane.source === 'cello' || lane.source === 'violin') {
      const section = lane.source === 'strings'
      const main = phase + 0.29 * Math.sin(33 * t) * Math.min(1, t * 3)
      const bridge = (p: number) =>
        Math.sin(p) + 0.46 * Math.sin(2 * p) + 0.26 * Math.sin(3 * p) + 0.12 * Math.sin(4 * p)
      const bow = section
        ? (bridge(main) + bridge(main * 1.004 + 0.35) + bridge(main * 0.997 - 0.35)) / 3
        : bridge(main)
      s =
        (0.78 * bow + (lane.source === 'cello' ? 0.18 : 0.04) * Math.sin(main) + 0.04 * n * lane.noise) *
        Math.min(1, t * (section ? 9 : 19))
    } else if (lane.source === 'winds' || lane.source === 'clarinet') {
      const bore = phase + Math.sin(t * 32) * Math.min(t * 3, 1) * 0.15
      s =
        (Math.sin(bore) +
          (lane.source === 'clarinet' ? 0.35 : 0.07) * Math.sin(3 * bore) +
          0.08 * Math.sin(2 * bore) +
          n * (0.035 + 0.04 * Math.exp(-t * 18))) *
        Math.min(1, t * 38) *
        0.82
    } else if (lane.source === 'harp') {
      s =
        (Math.sin(phase) +
          0.46 * Math.sin(2.001 * phase) * Math.exp(-t * 3) +
          0.25 * Math.sin(3.004 * phase) * Math.exp(-t * 6) +
          0.09 * n * Math.exp(-t * 37)) *
        Math.exp(-1.55 * t)
    } else if (lane.source === 'modalKeys') {
      s = 0
      for (let j = 0; j < modeRatios.length; j++) {
        const ratio = modeRatios[j]
        if (f0 * ratio > rate * 0.46) break
        const strike = Math.sin(Math.PI * (0.12 + lane.position * 0.36) * (j + 1))
        s +=
          (strike *
            Math.sin(ratio * phase) *
            Math.exp(-t * (1.15 + ratio * 0.83) * (style === 'mute' ? 5 : 1))) /
          ratio
      }
      s += lane.noise * n * Math.exp(-t * 210)
    } else if (lane.source === 'erhu') {
      const bow = phase + Math.sin(tau * 5.6 * t) * Math.min(1, t * 3) * 0.46
      s =
        (Math.tanh(2.7 * Math.sin(bow)) +
          0.3 * Math.sin(2 * bow) +
          0.12 * Math.sin(5 * bow) +
          n * 0.12 * lane.noise) *
        Math.min(1, 25 * t)
    } else if (lane.source === 'dizi' || lane.source === 'shakuhachi') {
      const flute = lane.source === 'dizi'
      const reed = phase + (flute ? 0.16 : 0.55) * Math.sin(32 * t) + (!flute ? 1.4 * Math.exp(-17 * t) : 0)
      s =
        (Math.sin(reed) +
          (flute ? 0.32 : 0.12) * Math.sin(2 * reed) +
          0.13 * Math.sin(3 * reed) +
          n * (0.035 + lane.noise * 0.46)) *
        Math.min(1, t * (flute ? 44 : 12))
      if (flute) s += 0.08 * Math.tanh(7 * Math.sin(5 * reed))
    } else if (harmonics) {
      s = 0
      const phase0 = phase + 0.075 * Math.sin(30 * t)
      for (let k = 0; k < 3; k++) {
        const angle = phase0 * (k === 0 ? 1 : k === 1 ? 1.003 : 0.996),
          twice = 2 * Math.cos(angle)
        let a = 0,
          b = Math.sin(angle)
        for (let j = 0; j < harmonics.length; j++) {
          s += harmonics[j] * b
          const next = twice * b - a
          a = b
          b = next
        }
      }
      s *= 0.6 * Math.min(1, t * 7)
    } else if (['guzheng', 'guqin', 'pipa'].includes(lane.source)) {
      const lute = lane.source === 'pipa',
        silk = lane.source === 'guqin'
      const angle = phase + (silk ? 0.46 : 0.23) * Math.sin(t * 31) * Math.min(1, t * 3)
      const bridge =
        Math.sin(angle) +
        0.45 * Math.sin(angle * 2.001) +
        0.27 * Math.sin(angle * 3.012) +
        0.16 * Math.sin(angle * 5.037)
      s =
        ((silk ? low : raw) * (lute ? 0.75 : 0.42) +
          bridge * (silk ? 0.46 : 0.62) +
          n * 0.16 * Math.exp(-120 * t)) *
        Math.exp(-t * (lute ? 5.4 : silk ? 2.5 : 1.55))
    }
    if (expression) {
      const tone = expression.tone + u * ((follow?.tone ?? 0) - expression.tone)
      const pressure = expression.pressure + u * ((follow?.pressure ?? 0) - expression.pressure)
      s = (s * (0.7 + 0.6 * tone) + 0.1 * low) * (1 + 0.18 * pressure)
    }
    out[i] = 0.34 * v * s * Math.min(1, t * 600) * Math.exp(-Math.max(0, t - length) * 32)
  }
  return b
}

export async function renderPlayer(
  lane: Lane,
  notes: PerformanceNote[],
  dt: number,
  frames: number,
  rate: number,
  origin = 0,
  onlyKeys?: number[],
  session?: import('./sample-stream.ts').SampleSession,
) {
  const hits = phrased(notes, lane, dt)
  const notesWithTime =
    lane.polyphony || lane.voiceMode || lane.voiceOffsets
      ? allocate(hits, lane.polyphony ?? 32, lane.voiceMode, lane.voiceOffsets)
      : hits
  // Plan the entire performance before trimming the viewport so event identities stay stable.
  for (const hit of notesWithTime) {
    hit.t = (Math.round(hit.t * rate) - origin) / rate
    // Muting a component must not renumber other strikes or discard hat chokes.
    if (onlyKeys?.length && !onlyKeys.includes(hit.pitch)) hit.trimDb = -Infinity
  }
  if (lane.pack && !lane.bank) {
    const rendered = await renderPack(lane, notesWithTime, frames, rate)
    if (lane.pack !== 'virtuosity' && lane.room)
      processEffect(rendered, { kind: 'reverb', amount: lane.room })
    return rendered
  }
  const ctx = new OfflineAudioContext(2, frames, rate)
  const air = ctx.createGain()
  air.connect(ctx.destination)
  const patches = new Map<string, ReturnType<typeof createAcoustic>>()
  const release = lane.releaseSample ? await decodeSample(ctx, lane.releaseSample) : undefined
  if (lane.bank) {
    const buffers = new Map<string, AudioBuffer>()
    for (const zone of lane.bank.zones)
      if (!buffers.has(zone.sample)) buffers.set(zone.sample, await decodeSample(ctx, zone.sample))
    const node = makeNode('instrumentBank', 'bank', 0, 0)
    node.bank = lane.bank
    if (lane.style === 'legato' || notesWithTime.some((n) => n.style === 'legato')) node.params.legato = 1
    const player = createInstrumentBank(ctx, node, buffers, undefined, origin ? notesWithTime : undefined)
    player.output!.connect(air)
    patches.set('bank', player)
  }
  // Only present on ephemeral preview lanes. Keep the source for articulation,
  // and keep modelled buffers distinct from recordings in the dry voice cache.
  const modelled = (lane as Lane & { previewModel?: boolean }).previewModel
  const live = modelled ? undefined : await recordedPlayer(ctx, lane, air, session, notesWithTime)
  if (session && !modelled && !lane.bank && !live) {
    const selected = new Map<number, Map<number, number>>()
    const extent = new Map<number, Map<number, number>>()
    const ordinal = new Map<number, number>()
    for (const h of notesWithTime) {
      const { index, turn, n, count, amplitude } = planTake(lane, h, ordinal)
      if (index == null || h.t >= frames / rate || h.t + h.length + (h.damper ?? 0) <= 0) continue
      const slots = selected.get(index) ?? new Map<number, number>()
      for (let k = 0; k < n; k++)
        for (let i = 0; i < count; i++)
          for (const z of acousticTakes(index, h.pitch, amplitude(k), turn + k * count + i)) {
            if (!slots.has(z.slot)) slots.set(z.slot, h.t)
            if (session.attacks) {
              const times = extent.get(index) ?? new Map<number, number>()
              const seconds = takeDuration(lane, h, z.cents, frames / rate - h.t)
              times.set(z.slot, Math.max(times.get(z.slot) ?? 0, seconds))
              extent.set(index, times)
            }
          }
      selected.set(index, slots)
    }
    await Promise.all(
      [...selected].map(([index, slots]) => prepareSelected(ctx, index, slots, session, extent.get(index))),
    )
  }
  let previous = 0,
    allocated = 0
  let trim = 1
  function play(b: AudioBuffer, t: number, v: number, pan: number, speed = 1, gate?: number) {
    const src = ctx.createBufferSource(),
      a = ctx.createGain(),
      p = ctx.createStereoPanner()
    src.buffer = b
    src.playbackRate.value = speed
    p.pan.value = pan
    a.gain.value = v * trim
    src.connect(a).connect(p).connect(air)
    src.start(t)
    if (gate) {
      a.gain.setTargetAtTime(0, t + gate, 0.025)
      src.stop(t + gate + 0.18)
    }
  }
  // Schedule a bounded number of future real-sample voices. An offline
  // context otherwise scans every idle gain/filter at every render quantum.
  let rendering: Promise<AudioBuffer> | undefined
  let boundary = 4
  const batch =
    (live ||
      (!lane.bank &&
        !lane.pack &&
        ['strings', 'cello', 'violin', 'winds', 'clarinet', 'trumpet', 'harp', 'doubleBass'].includes(
          lane.source,
        ))) &&
    frames > rate * 10 &&
    notesWithTime.length > 24 &&
    lane.source !== 'feltkeys' &&
    typeof ctx.suspend === 'function'
  const turns = new Map<number, number>()
  const chokes = new Map<number, number>()
  if (lane.source === 'drumRoom') {
    let next: number | undefined
    for (let i = notesWithTime.length - 1; i >= 0; i--) {
      const h = notesWithTime[i]
      if (h.pitch === 42) next = h.t
      if (h.pitch === 46 && next != null) chokes.set(i, next)
    }
  }
  try {
    // The first batch can start rendering inside the loop. Connect pedal
    // resonances before it so later notes cannot change the earlier audio.
    if (
      !lane.pack &&
      (lane.source === 'piano' || lane.source === 'feltkeys') &&
      lane.resonance !== 0 &&
      (lane.pedal || lane.pedalCurve?.length)
    ) {
      // Choose the active resonances from pitches heard so far. Looking
      // ahead let a later key add a sympathetic tone to an earlier chord.
      const played = new Set<number>()
      const excitations = new Map<number, typeof notesWithTime>()
      let keys: number[] = []
      for (const h of notesWithTime) {
        if (h.t >= frames / rate) continue
        if (played.size < 24 && !played.has(h.pitch)) {
          played.add(h.pitch)
          const harmonics = [...played].flatMap((p) => [p + 12, p + 19, p + 24]).filter((p) => p < 109)
          keys = [...new Set([...played, ...harmonics])].slice(0, 24)
        }
        if (h.t + h.length + (h.damper ?? 0) <= 0) continue
        for (const key of keys) {
          if (h.pitch !== key && !((h.pedal ?? 0) > 0.1 && [7, 12, 19, 24].includes(Math.abs(key - h.pitch))))
            continue
          if (!excitations.has(key)) excitations.set(key, [])
          excitations.get(key)!.push(h)
        }
      }
      // Keep the resonators advancing through silent gaps. Some browsers
      // suspend the IIR tail when a sample ends, then reuse stale state on
      // the next attack. A looping zero buffer supplies frames, not sound.
      const silence = ctx.createBufferSource()
      silence.buffer = ctx.createBuffer(1, 128, rate)
      silence.loop = true
      silence.connect(air)
      silence.start(0)
      for (const [key, strikes] of excitations) {
        const f = hz(key)
        const mode = ctx.createBiquadFilter(),
          level = ctx.createGain()
        mode.type = 'bandpass'
        mode.frequency.value = f
        mode.Q.value = 32 + lane.pedal * 52
        if (lane.touch)
          for (const point of lane.pedalCurve ?? []) {
            const t = point.step * dt - origin / rate
            if (t <= 0) mode.Q.value = 32 + point.value * 52
            else mode.Q.setTargetAtTime(32 + point.value * 52, t, 0.025)
          }
        level.gain.value = 0
        for (const h of strikes) {
          level.gain.setTargetAtTime(
            (lane.resonance ?? 0.18) *
              (h.pitch === key ? 1 : 0.33 * (h.pedal ?? 0)) *
              Math.min(1, 0.14 + (h.damper ?? 0)),
            Math.max(0, h.t),
            0.012,
          )
          level.gain.setTargetAtTime(
            0,
            h.t + h.length + (h.damper ?? 0),
            0.042 + (lane.touch ?? 0) * 0.09 * (h.pedal ?? 0) ** 2,
          )
        }
        air.connect(mode).connect(level).connect(ctx.destination)
      }
    }
    for (const [i, h] of notesWithTime.entries()) {
      const { index, turn, n, count, bowed, down, pressure, amplitude } = planTake(lane, h, turns)
      let { t } = h
      const { pitch, v, style } = h
      const elapsed = t < 0 && t + h.length + (h.damper ?? 0) > 0 && seekTake(lane, h) ? -t : 0
      if (elapsed) t = 0
      trim = 10 ** ((h.trimDb ?? 0) / 20)
      const resumeStroke = t < 0 && bowed && style === 'tremolo' && t + h.length > 0 && n > 1
      if (t < 0 && !resumeStroke) {
        previous = pitch
        live?.(h, previous)
        continue
      }
      if (t >= frames / rate) continue
      if (batch && t >= boundary) {
        const paused = ctx.suspend(boundary - 0.08)
        if (!rendering) rendering = ctx.startRendering()
        else await ctx.resume()
        await paused
        boundary = t + 4
      }
      if (trim === 0 && !lane.bank) {
        live?.(h, h.connected ? previous : 0)
        previous = pitch
        continue
      }
      const touch = lane.touch ?? 0
      if (!elapsed && lane.hammer && ['piano', 'feltkeys', 'modalKeys'].includes(lane.source)) {
        const boot = ctx.createBuffer(1, Math.ceil(0.036 * rate), rate),
          data = boot.getChannelData(0)
        let seed = 3719 + i * 97,
          y = 0
        for (let j = 0; j < data.length; j++) {
          const u = j / rate,
            x = (seed = (Math.imul(seed, 16807) + 11) | 0) / 2147483648
          y += (x - y) * (0.14 + 0.52 * v)
          data[j] =
            (0.76 * y + 0.24 * Math.sin(tau * (115 + pitch) * u)) * Math.exp(-160 * u) * Math.min(1, 2200 * u)
        }
        play(boot, t, lane.hammer * 0.2 * v * (1 - 0.65 * (lane.softPedal ?? 0)), (pitch - 64) / 128)
      }
      if (
        lane.bank &&
        touch &&
        (h.inhale || (['violin', 'strings', 'cello', 'erhu'].includes(lane.source) && !h.connected))
      ) {
        // Independent of sampled attacks, deterministic across seek windows.
        // Keep these modelled gestures silent with touch/noise at zero.
        const dur = h.inhale ? 0.17 : 0.072,
          grit = ctx.createBuffer(1, Math.ceil(rate * dur), rate)
        let state = i + 139,
          low = 0,
          slow = 0
        const data = grit.getChannelData(0)
        for (let j = 0; j < data.length; j++) {
          const u = j / data.length
          state = (Math.imul(state, 1664525) + 1013904223) | 0
          low += (state / 2147483648 - low) * (h.inhale ? 0.46 : 0.7)
          slow += (low - slow) * 0.16
          data[j] = (low - slow) * Math.sin(Math.PI * u) ** 2
        }
        play(
          grit,
          Math.max(0, t - (h.inhale ? 0.14 : 0.009)),
          touch * lane.noise * v * (h.inhale ? 0.36 : 0.25),
          h.bowDown ? -0.12 : 0.12,
        )
      }
      if (touch && !lane.bank && !resumeStroke) {
        // Mechanical sounds follow the performance plan, with stable seeds across windows.
        const piano = ['piano', 'feltkeys', 'modalKeys'].includes(lane.source)
        const pluck = [
          'guitar',
          'archtop',
          'electricBass',
          'pickedbass',
          'harp',
          'doubleBass',
          'guqin',
          'guzheng',
          'pipa',
        ].includes(lane.source)
        const bowed = ['violin', 'cello', 'strings', 'erhu'].includes(lane.source)
        const brass = ['pipe', 'winds', 'clarinet', 'trumpet', 'shakuhachi', 'dizi'].includes(lane.source)
        const kit = ['rustykit', 'membrane', 'drumRoom'].includes(lane.source)
        if (piano || pluck || bowed || brass || kit) {
          const slide = pluck ? Math.min(1, (h.travel ?? 0) / 5) : 0
          const len = piano ? 0.09 : kit ? 0.44 : brass ? 0.22 : 0.08 + slide * 0.075
          const when = piano ? t + h.length + (h.damper ?? 0) : pluck ? Math.max(0, t - slide * 0.032) : t
          const level =
            touch *
            v *
            (piano
              ? 0.026 * (1 - 0.7 * (h.pedal ?? 0))
              : kit
                ? pitch === 36
                  ? 0.004
                  : 0.017
                : brass
                  ? h.inhale
                    ? 0.042
                    : 0.012
                  : bowed
                    ? h.connected
                      ? 0.006
                      : 0.023
                    : 0.015 + 0.033 * slide)
          if (when < frames / rate) {
            const b = ctx.createBuffer(1, Math.ceil(rate * len), rate)
            const data = b.getChannelData(0)
            let seed = 9127 + i,
              lp = 0,
              phase = 0
            for (let j = 0; j < data.length; j++) {
              const s = j / rate,
                noise = (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648
              lp += (noise - lp) * (piano ? 0.078 : brass ? 0.24 : 0.37)
              phase +=
                (tau *
                  (pluck
                    ? 730 + 11000 * s + 310 * slide
                    : kit
                      ? 1917 + (h.limb ?? 0) * 9
                      : bowed
                        ? hz(pitch) * 2
                        : 121)) /
                rate
              const texture = kit
                ? Math.sin(phase) + 0.41 * Math.sin(phase * 1.53) + 0.36 * Math.sin(phase * 2.72)
                : piano
                  ? lp * 2 + Math.sin(phase) * 0.31
                  : pluck
                    ? (noise - lp) * (0.6 + 0.4 * Math.cos(phase))
                    : brass
                      ? lp
                      : noise - lp
              data[j] = texture * Math.min(1, s * 800) * Math.exp((-s * 5) / len)
            }
            play(b, when, level, (h.limb ?? 0) * 0.19)
          }
        }
      }
      const duration = h.length - elapsed + (lane.source === 'piano' ? (h.damper ?? 0) : 0)
      const bank = patches.get('bank')
      const curveAt = (offset: number) => curveFrom(h.expression, offset)
      if (bank) {
        bank.trigger!(t, duration, pitch, v, {
          pitch,
          step: t / dt,
          length: duration / dt,
          velocity: v,
          [gestureCurve]: h.expression,
          vibrato: style === 'vibrato' ? 0.17 : 0,
          vibratoRate: lane.source === 'dizi' ? 5.9 : 5.1,
          bend: h.expression?.[0]?.bend,
          pressure: h.expression?.[0]?.pressure,
          trimDb: h.trimDb,
        })
      } else if (live) {
        live(h, h.connected ? previous : 0, elapsed)
      } else if (!modelled && index !== undefined) {
        const key =
          style === 'legato'
            ? 'legato-' + index
            : index + style + (down ? 'down' : 'up') + pressure + String(h.connected)
        if (!patches.has(key)) {
          await prepareAcoustic(ctx, index, session)
          const p = makeNode('acoustic', 'player', 0, 0, {
            instrument: index < 10 ? index : 0,
            legato: +(style === 'legato' || h.connected),
            glide: style === 'legato' && !h.expression?.length ? 0.04 : 0,
            bow: style === 'bow' ? 1 : style === 'spiccato' || style === 'staccato' ? 2 : 0,
            friction: Math.min(1, lane.position * 0.6 + pressure * 0.4 + (down ? 0.07 : 0)),
            releaseSound: release ? 0 : lane.noise,
            release: 0.25 + 0.55 * lane.pedal,
            tone: bowed ? ((lane.bowSpeed ?? 0.5) - 0.5) * 5 : 0,
          }).params
          const player = createAcoustic(ctx, { ...p, instrument: index })
          player.output!.connect(air)
          patches.set(key, player)
        }
        const firstStroke = resumeStroke ? Math.max(0, Math.ceil((-t * n) / duration)) : 0
        for (let k = firstStroke; k < n; k++) {
          const at = t + (k * duration) / n,
            amp = amplitude(k)
          if (at >= frames / rate) break
          const gate = (duration / n) * (style === 'spiccato' ? 0.58 : n === 1 || index === 15 ? 1 : 0.76)
          for (let player = 0; player < count; player++) {
            const spread = count <= 1 ? 0 : player / (count - 1) - 0.5
            const start = at + player * 0.0025
            const curve = curveAt(at - t)
            patches.get(key)!.trigger!(start, gate, pitch, amp, {
              [takeOrdinal]: turn + k * count + player,
              [sustainOffset]: elapsed,
              pitch,
              step: start / dt,
              velocity: amp,
              [gestureCurve]: curve,
              bend: spread * 0.19 + (curve?.[0]?.bend ?? 0),
              pressure:
                curve?.[0]?.pressure ?? (touch && bowed ? Math.min(1, h.pressure * touch) : undefined),
              ...(bowed && h.connected && previous && style !== 'legato'
                ? {
                    bendStart: Math.max(-2, Math.min(2, previous - pitch)),
                    bendTime: Math.min(120, gate * 300),
                  }
                : {}),
              // Choose samples at performance velocity. Compensate the section
              // level after the acoustic player's 0.83 velocity exponent.
              trimDb: (h.trimDb ?? 0) - 20 * 0.75 * 0.83 * Math.log10(count),
              ...(touch && bowed ? { vibratoRate: h.bowDown ? 5.2 : 5.8 } : {}),
              length: gate / dt,
              vibrato: style === 'vibrato' ? 0.24 : style === 'breath' ? 0.12 : bowed ? 0.11 * touch : 0,
            })
          }
        }
        if (style === 'breath' || h.inhale) {
          const b = ctx.createBuffer(1, Math.round(rate * 0.16), rate)
          let rand = 895 + i
          const samples = b.getChannelData(0)
          for (let k = 0; k < samples.length; k++)
            samples[k] =
              ((rand = (Math.imul(rand, 1664525) + 1013904223) | 0) / 2147483648) * Math.exp((-k / rate) * 42)
          play(b, t, v * lane.noise * 0.2, 0)
        }
      } else if (lane.source !== 'sample') {
        allocated += Math.min(frames / rate - t, h.length + 0.48) * rate
        if (allocated > 48e6) throw Error('Split this dense performance into shorter clips')
        const b = model(ctx, lane, h, h.connected ? previous : 0, 2314 + i * 197)
        const close = chokes.get(i)
        const choke = close == null ? undefined : Math.max(0.001, close - t)
        play(b, t, lane.source === 'drumRoom' ? (lane.closeMic ?? 1) : 1, 0, 1, choke)
        if (lane.source === 'drumRoom') {
          const side = pitch > 40 ? 0.5 : -0.38
          play(b, t + 0.0015 * (1 - (lane.micAlign ?? 0)), (lane.bleed ?? 0.12) * 0.3, -side, 1, choke)
          play(
            b,
            t + 0.003 * (1 - (lane.micAlign ?? 0)),
            (lane.phaseFlip ? -0.42 : 0.42) * (lane.overhead ?? 0.45),
            side,
            1,
            choke,
          )
          play(b, t + 0.014, lane.room * 0.28, -0.68, 1, choke)
          play(b, t + 0.021, lane.room * 0.25, 0.7, 1, choke)
        }
      }
      if (release) play(release, t + duration, lane.noise * v, 0)
      previous = pitch
    }
    if (rendering) await ctx.resume()
    const out = await (rendering ?? ctx.startRendering())
    if (lane.room > 0) processEffect(out, { kind: 'reverb', amount: lane.room })
    return out
  } finally {
    for (const player of patches.values()) player.dispose?.()
  }
}

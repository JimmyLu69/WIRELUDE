import { renderPack } from './packs.ts'
import { recordedPlayer } from './recorded.ts'
import { createAcoustic, prepareAcoustic } from './voices-acoustic.ts'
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
export function fingering(notes: PerformanceNote[], bass: boolean) {
  const open = bass ? [28, 33, 38, 43] : [40, 45, 50, 55, 59, 64]
  const busy = open.map(() => -1)
  let hand = 3,
    last = -1
  return notes.map((n) => {
    const choices = open
      .map((o, i) => ({ string: i, fret: n.pitch - o }))
      .filter((x) => x.fret >= 0 && x.fret <= 24)
    const cost = (x: (typeof choices)[number]) =>
      Math.abs(x.fret - hand) +
      (busy[x.string] > n.step ? 40 : 0) +
      (x.string !== last && ['slide', 'pull', 'hammer'].includes(n.style ?? '') ? 12 : 0)
    const pick = choices.sort((a, b) => cost(a) - cost(b))[0]
    if (!pick) return null
    const travel = Math.abs(pick.fret - hand)
    hand = pick.fret
    last = pick.string
    busy[last] = n.step + n.length
    return { ...pick, travel }
  })
}
// Prefer a free slot. On overflow, release the quietest, oldest sounding voice.
export function allocate<T extends { t: number; length: number; v: number; pitch: number }>(
  hits: T[],
  limit: number,
) {
  const active: T[] = [],
    all: T[] = []
  for (const h of hits) {
    for (let i = active.length - 1; i >= 0; i--)
      if (active[i].t + active[i].length <= h.t) active.splice(i, 1)
    if (active.length >= limit) {
      active.sort((a, b) => a.v - b.v || a.t - b.t)
      const old = active[0]
      if (old.t === h.t && old.v >= h.v) continue
      old.length = Math.max(0, h.t - old.t)
      active.shift()
    }
    const note = { ...h }
    active.push(note)
    all.push(note)
  }
  return all.filter((h) => h.length > 0)
}
export function phrased(notes: PerformanceNote[], lane: Lane, dt: number) {
  let seed = 3457,
    slot = 0,
    previous = -1
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648
  const sorted = notes.toSorted((a, b) => a.step - b.step || a.pitch - b.pitch)
  const positions = ['guitar', 'electricBass'].includes(lane.source)
    ? fingering(sorted, lane.source === 'electricBass')
    : []
  return sorted.map((n, i) => {
    const requested = n.style ?? lane.style
    const style = requested === 'palmMute' ? 'mute' : requested
    slot = previous === n.step ? slot + 1 : 0
    previous = n.step
    const t = Math.max(0, n.step * dt + rand() * 0.018 * lane.human + (style === 'strum' ? slot * 0.017 : 0))
    const length =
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
    const v = Math.min(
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
    return {
      style,
      ...(positions[i] ? { position: positions[i] } : {}),
      ...(lane.source === 'piano' ? { damper: dampers(lane, n.step + length / dt, dt) } : {}),
      t,
      length,
      v,
      pitch: n.pitch,
      expression: n.expression?.map((e) => ({ ...e, at: e.at * dt })),
    }
  })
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
  const pick = 0.05 + lane.position * 0.43 + (hit.position?.string ?? 0) * 0.012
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
  const damping = style === 'mute' ? 0.93 : bass ? 0.997 : 0.994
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
    const expression = hit.expression?.[expr]
    const t = i / rate,
      n = random(),
      freq =
        (style === 'slide' || slur) && last
          ? hz(last + (pitch - last) * Math.min(1, t / (slur ? 0.012 : 0.12)))
          : f0 * 2 ** ((expression?.bend ?? 0) / 12)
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
      const pressure = ramp * (0.78 + v * 0.22)
      const returning = tap(Math.max(2, rate / (freq * 2) - 0.35), i)
      const reflection = 0.65 * returning + 0.35 * prevBore
      prevBore = returning
      const jet = pressure * (Math.sin(phase) * 0.18 + n * lane.noise * 0.28)
      const air = Math.tanh(jet - (0.91 + lane.position * 0.13) * reflection)
      ring[i % ring.length] = air
      s = 0.84 * air + 0.18 * pressure * Math.sin(phase)
    }
    if (drum) {
      const angle = phase + 1.75 * (1 - Math.exp(-45 * t))
      const membrane =
        Math.sin(angle) +
        0.45 * Math.sin(1.594 * angle) +
        0.23 * Math.sin(2.136 * angle) +
        0.16 * Math.sin(2.296 * angle)
      s =
        (metallic ? 0.05 : 1) * membrane * Math.exp(-t * (pitch === 36 ? 10 : 16)) +
        n * (metallic ? 1 : pitch === 38 ? 0.65 : 0.1) * Math.exp(-t * (22 - opening * 19))
    }
    // Detuned modes of the bridge, pitch pressure, bamboo air and a vowel tract.
    if (lane.source === 'modalKeys') {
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
    if (expression) s = (s * (0.7 + 0.6 * expression.tone) + 0.1 * low) * (1 + 0.18 * expression.pressure)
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
) {
  const hits = phrased(notes, lane, dt)
  const notesWithTime = lane.polyphony ? allocate(hits, lane.polyphony) : hits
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
    const player = createInstrumentBank(ctx, node, buffers)
    player.output!.connect(air)
    patches.set('bank', player)
  }
  const live = await recordedPlayer(ctx, lane, air)
  let previous = 0,
    allocated = 0
  function play(b: AudioBuffer, t: number, v: number, pan: number, speed = 1, gate?: number) {
    const src = ctx.createBufferSource(),
      a = ctx.createGain(),
      p = ctx.createStereoPanner()
    src.buffer = b
    src.playbackRate.value = speed
    p.pan.value = pan
    a.gain.value = v
    src.connect(a).connect(p).connect(air)
    src.start(t)
    if (gate) {
      a.gain.setTargetAtTime(0, t + gate, 0.025)
      src.stop(t + gate + 0.18)
    }
  }
  try {
    for (const [i, h] of notesWithTime.entries()) {
      const { pitch, t, v, style } = h
      if (t >= frames / rate) continue
      const duration = h.length + (lane.source === 'piano' ? (h.damper ?? 0) : 0)
      const bank = patches.get('bank')
      const index =
        style === 'pizzicato' && ['strings', 'violin', 'cello'].includes(lane.source)
          ? 7
          : recorded[lane.source]
      if (bank) {
        bank.trigger!(t, duration, pitch, v, { pitch, step: t / dt, length: duration / dt, velocity: v })
      } else if (live) {
        live(h, previous)
      } else if (index !== undefined) {
        const bowed = ['strings', 'violin', 'cello'].includes(lane.source) && style !== 'pizzicato'
        const down = bowed && i % 2 === 0
        const key = index + style + (down ? 'down' : 'up')
        if (!patches.has(key)) {
          await prepareAcoustic(ctx, index)
          const p = makeNode('acoustic', 'player', 0, 0, {
            instrument: index,
            legato: +(style === 'legato'),
            glide: style === 'legato' ? 0.04 : 0,
            bow: style === 'bow' ? 1 : style === 'spiccato' || style === 'staccato' ? 2 : 0,
            friction: Math.min(1, lane.position + (down ? 0.07 : 0)),
            releaseSound: release ? 0 : lane.noise,
            release: 0.25 + 0.55 * lane.pedal,
          }).params
          const player = createAcoustic(ctx, p)
          player.output!.connect(air)
          patches.set(key, player)
        }
        const n = style === 'tremolo' ? Math.max(1, Math.min(128, Math.round(duration * 10))) : 1
        for (let k = 0; k < n; k++) {
          const at = t + (k * duration) / n,
            amp = v * (bowed && !down ? 0.93 : 1) * (n === 1 ? 1 : k % 2 ? 0.68 : 0.83)
          const gate = (duration / n) * (style === 'spiccato' ? 0.58 : n === 1 ? 1 : 0.76)
          patches.get(key)!.trigger!(at, gate, pitch, amp, {
            pitch,
            step: at / dt,
            velocity: amp,
            length: gate / dt,
            vibrato: style === 'vibrato' ? 0.24 : style === 'breath' ? 0.12 : 0,
          })
        }
        if (style === 'breath' || lane.source === 'winds') {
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
        const b = model(ctx, lane, h, previous, 2314 + i * 197)
        const close =
          lane.source === 'drumRoom' && pitch === 46
            ? notesWithTime.slice(i + 1).find((n) => n.pitch === 42 && n.t >= t)
            : undefined
        const choke = close ? Math.max(0.001, close.t - t) : undefined
        play(b, t, 1, 0, 1, choke)
        if (lane.source === 'drumRoom') {
          const side = pitch > 40 ? 0.5 : -0.38
          play(b, t + 0.0015, (lane.bleed ?? 0.12) * 0.3, -side, 1, choke)
          play(b, t + 0.003, 0.42 * (lane.overhead ?? 0.45), side, 1, choke)
          play(b, t + 0.014, lane.room * 0.28, -0.68, 1, choke)
          play(b, t + 0.021, lane.room * 0.25, 0.7, 1, choke)
        }
      }
      if (release) play(release, t + duration, lane.noise * v, 0)
      previous = pitch
    }
    if (!lane.pack && (lane.source === 'piano' || lane.source === 'feltkeys') && lane.pedal) {
      for (const f of [110, 164.81, 220, 293.66, 440, 659.25, 880, 1318.5]) {
        const mode = ctx.createBiquadFilter(),
          level = ctx.createGain()
        mode.type = 'bandpass'
        mode.frequency.value = f
        mode.Q.value = 32 + lane.pedal * 52
        level.gain.value = lane.pedal * 0.28
        air.connect(mode).connect(level).connect(ctx.destination)
      }
    }
    const out = await ctx.startRendering()
    if (lane.room > 0) processEffect(out, { kind: 'reverb', amount: lane.room })
    return out
  } finally {
    for (const player of patches.values()) player.dispose?.()
  }
}

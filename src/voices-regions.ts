import { zoneSelector } from './zone-select.ts'
import { z } from 'zod'
import type { PatchNode, ModuleSpec, Unit } from './patchTypes.ts'
import type { Note } from './types.ts'
import { bank, gain, gate, choice, control, detune, clip, level, shape } from './voices-tools.ts'

const key = z.number().int().min(0).max(127)
const time = z.number().finite().min(0).max(3600)
export const zoneSchema = z
  .object({
    sample: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    lo: key,
    hi: key,
    root: key,
    velLo: key,
    velHi: key,
    cents: z.number().finite().min(-12000).max(12000),
    db: z.number().finite().min(-144).max(24),
    pan: z.number().finite().min(-1).max(1),
    attack: time.max(20),
    release: time.max(20),
    offset: time,
    end: time,
    loopStart: time,
    loopEnd: time,
    cycle: z.number().int().min(1).max(64),
    order: z.number().int().min(1).max(64),
    off: z.boolean(),
    legato: z.boolean().optional(),
    previous: key.optional(),
  })
  .strict()
  .refine(
    (v) =>
      !(v.off && v.legato) &&
      v.lo <= v.hi &&
      v.velLo <= v.velHi &&
      v.velHi >= 1 &&
      v.order <= v.cycle &&
      (!v.end || v.end > v.offset) &&
      (!v.loopEnd || (v.loopStart >= v.offset && v.loopEnd > v.loopStart && (!v.end || v.loopEnd <= v.end))),
    'Invalid sample range',
  )
export const instrumentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(96)
      .regex(/^[^\x00-\x1f\x7f]+$/),
    zones: z.array(zoneSchema).min(1).max(512),
  })
  .strict()
  .refine((m) => new Set(m.zones.map((z) => z.sample)).size <= 256)
export type InstrumentBank = z.infer<typeof instrumentSchema>
export type Region = InstrumentBank['zones'][number]
export const region = (sample: string) =>
  zoneSchema.parse({
    sample,
    lo: 0,
    hi: 127,
    root: 60,
    velLo: 1,
    velHi: 127,
    cents: 0,
    db: 0,
    pan: 0,
    attack: 0.002,
    release: 0.15,
    offset: 0,
    end: 0,
    loopStart: 0,
    loopEnd: 0,
    cycle: 1,
    order: 1,
    off: false,
  })
export const pedalSchema = z
  .array(
    z
      .object({
        down: z.number().finite().min(0).max(6144),
        up: z.number().finite().min(0).max(6144),
      })
      .strict(),
  )
  .max(128)
  .refine((rows) => rows.every((r, i) => r.up > r.down && (!i || rows[i - 1].up <= r.down)))

// Work in steps before the tempo map converts note ends to seconds.
export function holdPedals(input: Note[], pedals: NonNullable<PatchNode['pedals']>, span: number) {
  const next = new Map<string, number>()
  return [...input]
    .reverse()
    .map((n) => {
      const key = n.pitch + '|' + (n.voice ?? -1)
      const end = n.step + n.length
      const window = pedals.find((p) => p.down <= end && p.up > end)
      const release = Math.min(next.get(key) ?? span, window?.up ?? end)
      next.set(key, n.step)
      return release > end ? { ...n, length: release - n.step } : n
    })
    .reverse()
}

export const phrasing = {
  legato: choice('Legato', ['Off', 'On']),
  glide: control('Glide', 0, 0, 1, 0.001, 's'),
}
// Each transition has a separate gate from the release envelope. Pedal holds
// and future note-offs cannot reopen a voice that has already handed over.
export function phrase(ctx: BaseAudioContext, p: Record<string, number>) {
  let last: { time: number; end: number; pitch: number; fader: GainNode } | undefined
  return (t: number, duration: number, pitch: number) => {
    const fader = gain(ctx)
    const before = last
    const connected = !!before && t > before.time + 0.001 && t < before.end + 0.00001
    const join = connected && !!p.legato
    const glide = connected ? p.glide || 0 : 0
    if (join) {
      before!.fader.gain.setValueAtTime(1, t)
      before!.fader.gain.linearRampToValueAtTime(0, t + 0.025)
      fader.gain.setValueAtTime(0, t)
      fader.gain.linearRampToValueAtTime(1, t + 0.025)
    }
    const record = (last = { time: t, end: t + duration, pitch, fader })
    return {
      fader,
      join,
      release(at: number) {
        record.end = Math.min(record.end, at)
      },
      tune(src: AudioBufferSourceNode) {
        if (glide > 0) {
          src.detune.setValueAtTime(100 * (before!.pitch - pitch), t)
          src.detune.linearRampToValueAtTime(0, t + glide)
        }
      },
    }
  }
}

export const instrumentBankSpec: ModuleSpec = {
  name: 'Instrument bank',
  group: 'Synths',
  inputs: ['events'],
  description: 'Map local recordings by pitch and velocity. Import SFZ, SF2 or WAV.',
  params: {
    level,
    detune,
    ...phrasing,
    loop: choice('Sustain loop', ['Off', 'On'], 1),
    curve: control('Velocity curve', 1, 0.3, 2.5, 0.01),
  },
  modulatable: ['level', 'detune'],
}

export function createInstrumentBank(
  ctx: BaseAudioContext,
  node: PatchNode,
  byId?: Map<string, AudioBuffer>,
  single?: AudioBuffer,
): Unit {
  const p = node.params
  const voices = bank(ctx, p.level),
    fine = voices.dc(p.detune, 'detune')
  const zones = node.bank?.zones ?? (single ? [region('single')] : [])
  const select = zoneSelector(zones)
  let prior: { key: number; time: number; end: number } | undefined
  const sampled = zones.some((z) => z.legato)
  const transition = phrase(ctx, sampled ? { ...p, legato: 1 } : p)
  const unit = voices.unit((time, length, pitch, velocity, note) => {
    const key = Math.round(pitch)
    const strength = velocity ** p.curve
    const v = Math.max(1, Math.round(127 * strength))
    const priorKey = prior && time > prior.time + 0.001 && time <= prior.end + 0.00001 ? prior.key : undefined
    const { sustain, released, levels, recorded } = select(key, v, priorKey)
    if (!sustain.length && !released.length) return
    const current = { key, time, end: time + length }
    prior = current
    const tail = Math.max(0.01, ...sustain.map((z) => z.release))
    const link = transition(time, length, pitch)
    const control = voices.gesture(time, length + tail, voices.output, note)
    link.fader.connect(control.input)
    const amplitudes: { amp: GainNode; release: number }[] = []
    function layer(z: Region, t: number) {
      const b = node.bank ? byId?.get(z.sample) : single
      if (!b || z.offset >= b.duration) return
      const src = ctx.createBufferSource()
      src.buffer = b
      src.playbackRate.value = 2 ** ((pitch - z.root + z.cents / 100) / 12)
      const loop = !z.off && !!p.loop && z.loopEnd > z.loopStart && z.loopEnd <= b.duration + 0.0001
      if (loop) {
        src.loop = true
        src.loopStart = z.loopStart
        src.loopEnd = Math.min(z.loopEnd, b.duration)
      }
      const life = (Math.min(b.duration, z.end || b.duration) - z.offset) / src.playbackRate.value
      const release = Math.max(0.004, z.release)
      const gateLength = z.off ? Math.min(5, life) : length
      const amp = gate(
        ctx,
        t,
        gateLength,
        (levels.get(z) ?? 1) * strength * 10 ** ((z.db + (note?.trimDb ?? 0)) / 20),
        Math.max(0.0002, z.attack),
        release,
      )
      if (!z.off) {
        if (!recorded) link.tune(src)
        control.cents.connect(src.detune)
        amplitudes.push({ amp, release })
      }
      fine.connect(src.detune)
      const pan = ctx.createStereoPanner()
      pan.pan.value = clip(z.pan)
      src
        .connect(pan)
        .connect(amp)
        .connect(z.off ? voices.output : link.fader)
      voices.play(src, t, t + Math.min(gateLength + release, loop ? Infinity : life), z.offset, () =>
        fine.disconnect(src.detune),
      )
    }
    for (const z of sustain) layer(z, time)
    const off = (at: number) => {
      for (const z of released) layer(z, at)
    }
    const live = voices.onRelease((at) => {
      current.end = Math.min(current.end, at)
      link.release(at)
      for (const { amp, release } of amplitudes) {
        amp.gain.cancelAndHoldAtTime(at)
        amp.gain.setTargetAtTime(0, at, release / 6)
        amp.gain.setValueAtTime(0, at + release)
      }
      off(at)
      return tail
    })
    if (!live) off(time + length)
  })
  const limit = shape(ctx, (x) => 0.97 * Math.tanh((4 * x) / 0.97), 4097)
  voices.output.connect(gain(ctx, 0.25)).connect(limit)
  return {
    ...unit,
    output: limit,
    dispose() {
      unit.dispose?.()
      limit.disconnect()
    },
  }
}

import type { ParamSpec, PatchNode, Unit } from './patchTypes.ts'
import type { Note } from './types.ts'
import { bank, choice, clip, control, gain, gate, hz, oscillator, shape, tau } from './voices-tools.ts'

function envControls(id: string, label: string, sustain: number) {
  return {
    [id + 'Attack']: control(label + ' attack', 0.008, 0.001, 2, 0.001, 's'),
    ...(id === 'b'
      ? { fall: control('B decay', 0.32, 0.01, 3, 0.01, 's') }
      : { [id + 'Decay']: control(label + ' decay', 0.24, 0.001, 3, 0.001, 's') }),
    [id + 'Sustain']: control(label + ' sustain', sustain),
    [id + 'Release']: control(label + ' release', 0.21, 0.005, 4, 0.005, 's'),
  }
}
export const fmParams: Record<string, ParamSpec> = {
  algorithm: choice('Routing', [
    'Classic B → A',
    'B → A',
    'C → B → A',
    'B + C → A',
    'C → A and B',
    'Linked C → B → A',
  ]),
  phaseA: control('A phase', 0, 0, 360, 1, '°'),
  ratio: control('B ratio', 2, 0.0625, 32, 0.0001),
  ratioFine: control('B ratio trim', 1, 0.5, 2, 0.0001),
  index: control('B index', 2.5, 0, 20, 0.05),
  velocityIndex: control('Velocity to index', 0, -1, 1),
  phaseB: control('B phase', 0, 0, 360, 1, '°'),
  ...envControls('b', 'B', 0.25),
  ratio2: control('C ratio', 3, 0.0625, 32, 0.0001),
  ratio2Fine: control('C ratio trim', 1, 0.5, 2, 0.0001),
  index2: control('C index', 1.65, 0, 20, 0.05),
  phaseC: control('C phase', 0, 0, 360, 1, '°'),
  ...envControls('c', 'C', 0.38),
  bSweep: control('B pitch depth', 0, -2400, 2400, 1, 'ct'),
  ...envControls('bPitch', 'B pitch', 0),
  cSweep: control('C pitch depth', 0, -2400, 2400, 1, 'ct'),
  ...envControls('cPitch', 'C pitch', 0),
}
const defaults = Object.fromEntries(Object.entries(fmParams).map(([name, s]) => [name, s.initial]))
export const fmTargets = ['index', 'ratio', 'index2', 'ratio2', 'bSweep', 'cSweep']
type Bank = Pick<ReturnType<typeof bank>, 'dc' | 'play' | 'gesture' | 'unit'>

export function createFm(
  ctx: BaseAudioContext,
  params: PatchNode['params'],
  bus: AudioNode,
  fine: ConstantSourceNode,
  { dc, play, gesture, unit }: Bank,
): Unit {
  const p = { ...defaults, ...params }
  const linked = p.algorithm === 5,
    classic = p.algorithm === 0,
    dual = p.algorithm === 4
  const signals = Object.fromEntries(fmTargets.map((k) => [k, dc(p[k], k)]))
  const waves = [p.phaseA, p.phaseB, p.phaseC].map((angle) => {
    if (!angle) return undefined
    const phase = (tau * angle) / 360
    return ctx.createPeriodicWave(
      new Float32Array([0, Math.sin(phase)]),
      new Float32Array([0, Math.cos(phase)]),
      { disableNormalization: true },
    )
  })
  let disposed = false
  function sound(time: number, length: number | undefined, pitch: number, velocity: number, note?: Note) {
    const f = hz(pitch)
    const articulation = 1 - p.velocityIndex * (1 - velocity)
    const tail = dual ? Math.max(p.release, p.bRelease) : p.release
    const stop = length === undefined ? undefined : time + length + tail
    // Retain the bank's shared MPE routing. For a held note, schedule the actual
    // stop of its cents and vibrato sources together with the oscillators on key-up.
    const voice = gesture(
      time,
      (length ?? 31536000) + tail,
      bus,
      note?.vibrato ? { ...note, vibrato: 0 } : note,
    )
    const sources: AudioScheduledSourceNode[] = [voice.cents]
    const releases: ((when: number) => void)[] = []
    const links: (() => void)[] = []
    function patch(source: AudioNode, destination: AudioParam) {
      source.connect(destination)
      links.push(() => source.disconnect(destination))
    }
    function scaled(signal: AudioNode, multiplier: number) {
      const g = gain(ctx, multiplier)
      signal.connect(g)
      links.push(() => signal.disconnect(g))
      return g
    }
    if (note?.vibrato) {
      const vib = oscillator(ctx, note.vibratoRate ?? 5.5)
      vib.connect(gain(ctx, note.vibrato * 100)).connect(voice.cents.offset)
      play(vib, time, stop)
      sources.push(vib)
    }
    function envelope(id: string, peak = 1) {
      const a = id ? p[id + 'Attack'] : p.attack
      const d = id === 'b' ? p.fall : id ? p[id + 'Decay'] : p.decay
      const s = id ? p[id + 'Sustain'] : p.sustain
      const r = id ? p[id + 'Release'] : p.release
      if (length !== undefined) return gate(ctx, time, length, peak, a, r, d, s)
      const amp = gain(ctx, 0)
      amp.gain.setValueAtTime(0, time)
      amp.gain.linearRampToValueAtTime(peak, time + a)
      amp.gain.linearRampToValueAtTime(peak * s, time + a + d)
      releases.push((when) => {
        const elapsed = when - time
        const held = peak * (elapsed < a ? elapsed / a : 1 - (1 - s) * Math.min(1, (elapsed - a) / d))
        amp.gain.cancelAndHoldAtTime(when)
        amp.gain.linearRampToValueAtTime(held * 0.12, when + r * 0.55)
        amp.gain.linearRampToValueAtTime(0, when + r)
      })
      return amp
    }
    let sharedSweep: GainNode | undefined
    function operator(i: number, base?: AudioNode) {
      const src = oscillator(ctx, base ? 0 : f)
      const wave = waves[i]
      if (wave) src.setPeriodicWave(wave)
      if (base) base.connect(src.frequency)
      patch(fine, src.detune)
      voice.cents.connect(src.detune)
      if (i && !classic) {
        const key = i === 1 ? 'b' : 'c'
        const env = envelope(key + 'Pitch')
        const sweep = signals[key + 'Sweep']
        sweep.connect(env).connect(src.detune)
        if (linked && i === 1) sharedSweep = env
        if (linked && i === 2) sharedSweep?.connect(src.detune)
        links.push(() => sweep.disconnect(env))
      }
      sources.push(src)
      play(
        src,
        time,
        stop,
        undefined,
        i === 0
          ? () => {
              for (const disconnect of links) disconnect()
            }
          : undefined,
      )
      return src
    }
    function modulate(
      src: AudioNode,
      base: AudioNode,
      index: ConstantSourceNode,
      env: GainNode,
      dest: OscillatorNode,
    ) {
      const depth = gain(ctx, 0),
        deviation = gain(ctx, 0)
      patch(index, depth.gain)
      base.connect(deviation.gain)
      const amount = src.connect(depth).connect(env).connect(deviation)
      if (articulation === 1) amount.connect(dest.frequency)
      else amount.connect(gain(ctx, articulation)).connect(dest.frequency)
    }
    const a = operator(0)
    a.connect(gain(ctx, dual ? 0.52 : 0.88))
      .connect(envelope('', velocity))
      .connect(voice.input)
    // In the linked cascade each pitch envelope scales a frequency ratio,
    // including the corresponding deviation in Hz. Older routings retain the
    // original independent ratios and cents-only pitch envelopes.
    const ratioB = scaled(signals.ratio, f * p.ratioFine)
    const baseB = linked ? ratioB.connect(envelope('bPitch')) : ratioB
    const b = operator(1, baseB)
    if (classic) {
      const decay = gain(ctx, 1)
      decay.gain.setTargetAtTime(0, time, p.fall / 3)
      modulate(b, baseB, signals.index, decay, a)
    } else if (dual) {
      b.connect(gain(ctx, 0.45)).connect(envelope('b', velocity)).connect(voice.input)
    } else {
      modulate(b, baseB, signals.index, envelope('b'), a)
    }
    if (p.algorithm >= 2) {
      let baseC: AudioNode
      if (linked) {
        const relative = scaled(signals.ratio2, p.ratio2Fine)
        const product = gain(ctx, 0)
        relative.connect(product.gain)
        baseC = baseB.connect(product).connect(envelope('cPitch'))
      } else baseC = scaled(signals.ratio2, f * p.ratio2Fine)
      const c = operator(2, baseC)
      modulate(c, baseC, signals.index2, envelope('c'), p.algorithm === 2 || linked ? b : a)
      if (dual) modulate(c, baseC, signals.index, envelope('c'), b)
    }
    let released = false
    return () => {
      if (disposed || released || length !== undefined) return
      released = true
      const now = ctx.currentTime
      for (const off of releases) off(now)
      for (const source of sources) source.stop(now + tail)
    }
  }
  const controls = unit((time, duration, pitch, velocity, note) =>
    sound(time, duration, pitch, velocity, note),
  )
  let output = controls.output
  if (linked && output)
    output = output
      .connect(gain(ctx, 0.25))
      .connect(shape(ctx, (x) => 0.97 * Math.tanh((x * 4) / 0.97), 4097))
  return {
    ...controls,
    output,
    trigger(time, duration, pitch, velocity, note) {
      if (disposed || velocity <= 0 || ![time, duration, pitch, velocity].every(Number.isFinite)) return
      sound(
        Math.max(time, ctx.currentTime),
        Math.max(0.002, duration),
        clip(pitch, 0, 127),
        clip(velocity, 0, 1),
        note,
      )
    },
    perform(note) {
      if (disposed || !Number.isFinite(note.pitch) || !(note.velocity > 0)) return () => {}
      return sound(ctx.currentTime, undefined, clip(note.pitch, 0, 127), clip(note.velocity, 0, 1), note)
    },
    dispose() {
      if (!disposed) {
        disposed = true
        controls.dispose?.()
        if (linked) output?.disconnect()
      }
    },
  }
}

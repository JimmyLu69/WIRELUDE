import { buildGraph, prepareGraph, type Graph } from './patchAudio.ts'
import { prepareAcoustic, createAcoustic, acousticPresets } from './voices-acoustic.ts'
import { specs, stepsFor, makeNode } from './patch.ts'
import { songClock, type SongClock } from './songClock.ts'
import { MonitorClick, clickMeter, type ClickMeter, type ClickSettings } from './metronome.ts'
import type { Note, Project, Track, Wave } from './types.ts'
import { drumChoke, drumIndex, trackDrum } from './voices-drums.ts'
import { protectMonitor, protectRender, type OutputStats, type OutputMeter } from './output-safety.ts'
import { latencyPlan } from './effects-latency.ts'
import { decodeSample, sampleIds } from './samples.ts'
export type { OutputStats } from './output-safety.ts'
import { renderSong } from './song-render.ts'
import { conductor } from './conductor.ts'
import { bufferMode, hint, measureLoopback } from './latency-probe.ts'
import { directSong, LiveSong } from './live-song.ts'
import { stereo } from './production-fx.ts'

const STEPS = 128
const TAU = 2 * Math.PI
const stepTime = (bpm: number) => 15 / bpm
const wrap = (step: number, span = STEPS) => ((step % span) + span) % span
const clamp = (x: number) => Math.max(0, Math.min(1, x))
const gain = (ctx: BaseAudioContext, value = 1) => {
  const node = ctx.createGain()
  node.gain.value = value
  return node
}

// An explicit anchor matters when the last event is a completed linear ramp.
// A second ramp alone would begin at that old endpoint, jumping at Stop.
function glide(param: AudioParam, value: number, now: number, duration: number) {
  const held = param.value
  param.cancelScheduledValues(now)
  param.setValueAtTime(held, now)
  param.linearRampToValueAtTime(value, now + duration)
}

function drumWave(wave: Wave, phase: number) {
  const cycle = phase % 1
  if (wave === 'square') return cycle < 0.5 ? 1 : -1
  if (wave === 'sawtooth') return 2 * cycle - 1
  if (wave === 'triangle') return 1 - 4 * Math.abs(cycle - 0.5)
  return Math.sin(TAU * phase)
}

// One deterministic, synthesized hit per pad, reused within this render.
// The hat's metal resonances and snare wires are both excited by seeded noise.
function percussion(ctx: BaseAudioContext, track: Track, pitch: number) {
  const kick = pitch === 36
  const snare = pitch === 38
  const open = pitch === 46
  const attack = track.attack
  const decay = track.release * (kick ? 0.49 : snare ? 0.31 : open ? 0.48 : 0.12)
  const hit = ctx.createBuffer(1, Math.ceil((attack + decay * 7) * ctx.sampleRate), ctx.sampleRate)
  const samples = hit.getChannelData(0)
  let seed = 314159 + pitch
  let lo = 0,
    hi = 0
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const noise = seed / 2147483648 - 1
    lo += 0.16 * (noise - lo)
    hi += 0.61 * (noise - hi)
    const env = Math.min(1, t / attack) * Math.exp(-Math.max(0, t - attack) / decay)
    if (kick) {
      const phase = 46.25 * t + 2.6 * (1 - Math.exp(-t / 0.016))
      const body = drumWave(track.wave, phase)
      samples[i] = env * (0.97 * Math.tanh(body * 1.55) + 0.17 * noise * Math.exp(-t * 280))
    } else if (snare) {
      const body = drumWave(track.wave, 181 * t + 0.72 * (1 - Math.exp(-t / 0.009)))
      const clap = 1 + (t < 0.029 ? 0.48 * Math.cos(t * 671) : 0)
      samples[i] = env * (0.35 * body * Math.exp(-t * 17) + 0.59 * (noise - lo) * clap)
    } else {
      const metal = Math.sin(5091 * TAU * t) + Math.sin(6783 * TAU * t) + Math.sin(9571 * TAU * t)
      samples[i] = env * (0.5 * (noise - hi) + 0.028 * metal)
    }
  }
  return hit
}

function pitched(ctx: BaseAudioContext, track: Track, note: Note, dt: number, out: AudioNode) {
  const bass = track.id === 'bass'
  const pad = track.id === 'pad'
  const hz = 440 * 2 ** ((note.pitch - 69) / 12)
  const start = note.step * dt
  const gate = note.length * dt
  const peak = start + Math.min(track.attack, gate)
  const end = start + gate + track.release
  const volume = 10 ** ((note.trimDb ?? 0) / 20) * note.velocity * (bass ? 0.385 : pad ? 0.132 : 0.324)
  const amp = gain(ctx, 0)
  amp.connect(out)
  amp.gain.setValueAtTime(0, start)
  amp.gain.linearRampToValueAtTime(volume * Math.min(1, gate / track.attack), peak)
  if (peak < start + gate) {
    amp.gain.setTargetAtTime(volume * (bass ? 0.69 : pad ? 0.79 : 0.31), peak, bass ? 0.085 : 0.12)
  }
  amp.gain.setTargetAtTime(0, start + gate, track.release / 5)
  amp.gain.setValueAtTime(0, end)

  function voice(wave: Wave, ratio: number, level: number, pan: number) {
    const osc = ctx.createOscillator()
    osc.type = wave
    osc.frequency.value = hz * ratio
    const balance = ctx.createStereoPanner()
    balance.pan.value = pan
    osc.connect(gain(ctx, level)).connect(balance).connect(amp)
    osc.start(start)
    osc.stop(end)
  }

  if (bass) {
    // A steady fundamental under the brighter, articulated edge.
    voice(track.wave, 1, 0.71, 0)
    voice('sine', 1, 0.71, 0)
    voice(track.wave, 2.002, 0.16, 0)
  } else if (pad) {
    voice(track.wave, 0.995, 0.53, -0.82)
    voice(track.wave, 1.005, 0.53, 0.82)
    voice('sine', 1, 0.41, 0)
  } else {
    voice(track.wave, 1, 0.85, -0.18)
    voice(track.wave, 1.003, 0.43, 0.28)
    voice('sine', 2.001, 0.18, 0)
  }
}

// Bake the dry instrument into one loop. Native looping keeps the beat when
// the page's timers are throttled. Knobs and modulation stay downstream.
export async function instrument(track: Track, bpm: number, rate: number, clock?: SongClock) {
  const dt = stepTime(bpm)
  const frames = Math.round((clock?.duration ?? dt * STEPS) * rate)
  if (clock && frames > rate * 1200)
    throw Error('Track input exceeds twenty minutes. Shorten the song region or increase playback speed.')
  const ctx = new OfflineAudioContext(2, frames, rate)
  const out = gain(ctx)
  const hits = new Map<number, AudioBuffer>()
  const choke = drumChoke()
  out.connect(ctx.destination)
  out.gain.setValueAtTime(1, frames / rate - 0.012)
  out.gain.linearRampToValueAtTime(0, frames / rate)

  // Render the attacks and releases at their musical positions. Resampling a
  // fixed-tempo backing track on each change would also shift its pitch.
  const notes = clock
    ? track.notes.flatMap((note) => {
        const events: Note[] = []
        for (let step = note.step; step < clock.span; step += STEPS) {
          const start = clock.at(step)
          events.push({ ...note, step: start / dt, length: (clock.at(step + note.length) - start) / dt })
        }
        return events
      })
    : track.notes
  const selected = (track.acoustic ?? 0) - 1
  let acoustic
  if (selected >= 0 && notes.length) {
    await prepareAcoustic(ctx, selected)
    const initial = Object.values(acousticPresets).find((s) => s.instrument === selected)!
    const params = makeNode('acoustic', 'instrument', 0, 0, {
      ...initial,
      attack: track.attack,
      release: track.release,
    }).params
    if (track.id === 'pad') params.level *= 0.66
    acoustic = createAcoustic(ctx, params)
    acoustic.output!.connect(out)
  }
  for (const note of notes) {
    if (acoustic) {
      acoustic.trigger!(note.step * dt, note.length * dt, note.pitch, note.velocity, note)
      continue
    }
    if (track.id !== 'drums') {
      pitched(ctx, track, note, dt, out)
      continue
    }
    const strength = Math.max(1, Math.round(note.velocity * 127))
    const key = track.drumKit ? note.pitch * 128 + strength : note.pitch
    if (!hits.has(key))
      hits.set(
        key,
        track.drumKit
          ? trackDrum(ctx, track, note.pitch, strength / 127)
          : percussion(ctx, track, note.pitch),
      )
    const hit = ctx.createBufferSource()
    hit.buffer = hits.get(key)!
    const pan = ctx.createStereoPanner()
    pan.pan.value = note.pitch === 42 ? 0.26 : note.pitch === 46 ? -0.26 : 0
    const level = gain(
      ctx,
      10 ** ((note.trimDb ?? 0) / 20) *
        note.velocity *
        (track.drumKit ? 127 / strength : 1) *
        Math.min(1, Math.sqrt(0.32 / track.release)),
    )
    level.gain.setTargetAtTime(0, (note.step + note.length) * dt, Math.min(0.05, track.release / 5))
    if (track.drumKit) {
      const tail = gain(ctx)
      choke(drumIndex(note.pitch), note.step * dt, tail.gain)
      hit.connect(tail).connect(level)
    } else hit.connect(level)
    level.connect(pan).connect(out)
    hit.start(note.step * dt)
  }
  try {
    return await ctx.startRendering()
  } finally {
    acoustic?.dispose?.()
  }
}

function masterBus(ctx: BaseAudioContext, volume: number) {
  const input = gain(ctx)
  const master = gain(ctx, clamp(volume))
  const sum = gain(ctx)
  input.connect(master).connect(sum)
  return { input, master, sum }
}

// Keep the native source's exact period. At a cut, splice a few milliseconds
// of the material immediately preceding loopStart into the tail. No shortened
// bar, no second transient at the downbeat, and no changes to the cached stem.
const joins = new WeakMap<AudioBuffer, { start: number; end: number; buffer: AudioBuffer }>()
export function joinLoop(buffer: AudioBuffer, range?: [number, number]) {
  const start = range ? Math.round((buffer.length * range[0]) / STEPS) : 0
  const end = range ? Math.round((buffer.length * range[1]) / STEPS) : buffer.length
  const n = Math.min(Math.round(buffer.sampleRate * 0.005), Math.floor((end - start) / 4))
  if (n < 2) return buffer
  const prior = joins.get(buffer)
  if (prior?.start === start && prior.end === end) return prior.buffer
  let discontinuity = false
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    if (Math.abs(data[end - 1] - data[start]) > 0.0001) discontinuity = true
  }
  if (!discontinuity) return buffer
  const copy = new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels,
    length: buffer.length,
    sampleRate: buffer.sampleRate,
  })
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    const out = copy.getChannelData(ch)
    out.set(data)
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1)
      const w = t * t * (3 - 2 * t)
      const j = end - n + i
      out[j] += w * (data[Math.max(0, start - n + i)] - data[j])
    }
  }
  joins.set(buffer, { start, end, buffer: copy })
  return copy
}

// This exact graph also runs in the offline WAV renderer.
export function channel(
  ctx: BaseAudioContext,
  out: AudioNode,
  buffer: AudioBuffer,
  start: number,
  step: number,
  range?: [number, number],
  clock?: SongClock,
  singlePass: boolean | number = false,
) {
  const source = ctx.createBufferSource()
  source.buffer = singlePass === true ? buffer : joinLoop(buffer, range)
  source.loop = singlePass !== true
  if (range) {
    source.loopStart = Math.round((buffer.length * range[0]) / STEPS) / buffer.sampleRate
    source.loopEnd = Math.round((buffer.length * range[1]) / STEPS) / buffer.sampleRate
  }
  const filter = ctx.createBiquadFilter()
  filter.type = 'lowpass'
  const tremolo = gain(ctx)
  const send = gain(ctx)
  const volume = gain(ctx)
  const pan = ctx.createStereoPanner()
  const fade = gain(ctx, 0)
  source.connect(filter).connect(tremolo).connect(volume).connect(pan).connect(fade).connect(out)

  const lfo = ctx.createOscillator()
  const pitchDepth = gain(ctx)
  const levelDepth = gain(ctx)
  lfo.connect(pitchDepth).connect(filter.detune)
  lfo.connect(levelDepth).connect(tremolo.gain)

  // A band-limited, alternating dotted-eighth echo with a finite tail.
  const damp = ctx.createBiquadFilter()
  damp.frequency.value = 3900
  tremolo.connect(damp)
  for (let tap = 1; tap <= 3; tap++) {
    const time = ctx.createDelay(3)
    time.delayTime.value = Math.min(3, (tap * 3 * buffer.duration) / (clock?.span ?? STEPS))
    const balance = ctx.createStereoPanner()
    balance.pan.value = tap % 2 ? -0.64 : 0.64
    damp
      .connect(time)
      .connect(balance)
      .connect(gain(ctx, 0.91 * 0.47 ** (tap - 1)))
      .connect(send)
  }
  send.connect(volume)
  const offset = clock ? clock.at(step) : (step / STEPS) * buffer.duration
  if (clock) source.playbackRate.value = buffer.duration / clock.duration
  source.start(start, offset)
  if (typeof singlePass === 'number') source.stop(start + singlePass)
  lfo.start(start)
  fade.gain.setValueAtTime(0, start)
  fade.gain.linearRampToValueAtTime(1, start + (step ? 0.016 : 0.002))
  let initial = true

  return {
    buffer,
    set(track: Track, anySolo: boolean) {
      const now = ctx.currentTime
      function ramp(param: AudioParam, value: number) {
        if (initial) param.value = value
        else {
          param.cancelAndHoldAtTime(now)
          param.setTargetAtTime(value, now, 0.01)
        }
      }
      const depth = track.lfoTarget === 'volume' ? 0.5 * track.lfoDepth : 0
      ramp(filter.frequency, track.cutoff)
      // The UI shows linear Q. Web Audio low-pass filters take it in dB.
      ramp(filter.Q, 20 * Math.log10(track.resonance))
      ramp(lfo.frequency, track.lfoRate)
      ramp(pitchDepth.gain, track.lfoTarget === 'cutoff' ? track.lfoDepth * 2100 : 0)
      ramp(tremolo.gain, 1 - depth)
      ramp(levelDepth.gain, depth)
      ramp(pan.pan, track.pan)
      ramp(send.gain, track.delay)
      const audible = !track.muted && (!anySolo || track.solo)
      ramp(volume.gain, audible ? track.volume / Math.hypot(1, track.delay) : 0)
      initial = false
    },
    stop(when: number) {
      glide(fade.gain, 0, when, 0.016)
      source.stop(when + 0.02)
      lfo.stop(when + 0.02)
      source.onended = () => fade.disconnect()
    },
  }
}

type Channel = ReturnType<typeof channel>

function fitTrack(buffer: AudioBuffer, span: number, range: [number, number] | undefined, step: number) {
  const [a, b] = range ?? [0, span]
  const from = wrap(a),
    length = b - a
  if (length % STEPS === 0) return { buffer, step: wrap(step), range: undefined }
  if (from + length <= STEPS)
    return { buffer, step: wrap(step), range: [from, from + length] as [number, number] }
  // A region can cross the end of the eight-bar arrangement. Materialize
  // only that region, within the same duration limit as tempo-mapped input.
  const frames = Math.round((buffer.length * length) / STEPS)
  if (frames > buffer.sampleRate * 300) return { buffer, step: wrap(step), range: undefined }
  const cut = new AudioBuffer({
    length: frames,
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate,
  })
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    const out = cut.getChannelData(ch)
    let start = Math.round((buffer.length * from) / STEPS)
    for (let i = 0; i < frames;) {
      const n = Math.min(data.length - start, frames - i)
      out.set(data.subarray(start, start + n), i)
      i += n
      start = 0
    }
  }
  return { buffer: cut, step: ((step - a) * STEPS) / length, range: undefined }
}
type Run = {
  live?: LiveSong
  print?: { source: AudioBufferSourceNode; level: GainNode; key: string }
  project: Project
  start: number
  step: number
  duration: number
  channels: Channel[]
  pending: boolean
  graph?: Graph
  topology?: string
  span: number
  range?: [number, number]
  meter?: ClickMeter
  clock?: SongClock
  pausedSong?: { selection: string; step: number }
}

function position(run: Run, time: number) {
  const elapsed = Math.max(0, time - run.start)
  const pos = run.clock
    ? run.clock.step(run.clock.at(run.step) + elapsed)
    : run.step + (elapsed * run.span) / run.duration
  if (!run.range) return wrap(pos, run.span)
  const [from, to] = run.range
  return from + wrap(pos - from, to - from)
}

export class Engine {
  private ctx?: AudioContext
  private mix?: ReturnType<typeof masterBus>
  private guard?: ReturnType<typeof protectMonitor>
  private warmTimer?: number
  private meter?: AnalyserNode
  private spectrum = new Uint8Array(1024)
  private volume = 0.8
  private click?: MonitorClick
  private clickSettings: ClickSettings = { enabled: false, level: 0.38, accent: true }
  private clickEnd?: number
  private run?: Run
  private arrangementLoop?: [number, number]
  private cache: { key: string; buffer: Promise<AudioBuffer> }[] = []

  private preview?: { cancel: () => void }
  async measureLoopback() {
    if (this.run) throw Error('Stop playback first')
    return measureLoopback(this.audioContext())
  }
  private audioContext(lanes = 0) {
    // A long timeline needs more device headroom than a keyboard audition.
    // Web Audio fixes the output buffer at context construction time.
    this.preferLive = bufferMode() === 'live'
    const ctx = (this.ctx ??= new AudioContext({ latencyHint: hint(lanes) }))
    if (!this.mix) {
      this.meter = ctx.createAnalyser()
      this.meter.fftSize = 2048
      this.meter.smoothingTimeConstant = 0.72
      this.meter.maxDecibels = -14
      this.meter.minDecibels = -84
      this.meter.connect(ctx.destination)
      this.mix = masterBus(ctx, this.volume)
      this.guard = protectMonitor(ctx, this.mix.sum, this.meter)
    }
    return ctx
  }

  captureMonitor(action: 'arm' | 'save' | 'disarm', next?: (b: AudioBuffer, step: number) => void) {
    if (!this.guard) throw Error('Start playback first')
    this.guard.capture(
      action,
      next ? (buffer, end) => next(buffer, this.run ? position(this.run, end) : 0) : undefined,
    )
  }
  async performanceAction(action: 'freeze' | 'restore' | 'pin', lane: string) {
    const r = this.run
    if (!r?.live || r.pending) return false
    if (action === 'pin') return r.live.pin(lane)
    const p = r.project,
      valid = () => r === this.run && r.project === p && !r.pending
    const cursor = (t: number) => position(r, t)
    return action === 'freeze'
      ? !!(await r.live.relieve(p, cursor, valid, lane))
      : r.live.restore(p, lane, cursor, valid)
  }
  private lastFaults = 0
  private reliefUntil = 0
  private incidents: {
    lane?: string
    stage?: string
    step?: number
    at: number
    gaps: number
    underruns?: number
    clock?: number
  }[] = []
  private preferLive = false
  performanceLog() {
    return {
      racks: this.run?.live?.diagnostics() ?? [],
      economy: this.run?.live?.reduced || this.preferLive || performance.now() < this.reliefUntil,
      incidents: this.incidents.slice(),
    }
  }
  getOutputStatus(): OutputMeter {
    const reading = this.guard?.read()
    if (reading && this.run?.live) {
      const faults = reading.gaps + (reading.underruns ?? 0)
      const now = performance.now()
      if (faults > this.lastFaults || (this.guard?.slowClock && now >= this.reliefUntil)) {
        const top = this.run.live.diagnostics()[0]
        this.incidents.push({
          lane: top?.id,
          stage: top?.stage,
          step: this.getStep(),
          at: this.ctx!.currentTime,
          gaps: reading.gaps,
          underruns: reading.underruns,
          clock: reading.clock,
        })
        if (this.incidents.length > 64) this.incidents.shift()
        this.reliefUntil = now + 12000
        const active = this.run,
          project = active.project
        if (!active.pending && this.incidents.length >= 2)
          void active.live?.relieve(
            project,
            (t) => position(active, t),
            () => this.run === active && active.project === project && !active.pending,
          )
      }
      this.lastFaults = faults
      this.run.live.quality(this.preferLive || now < this.reliefUntil)
    }
    return (
      reading ?? {
        mode: 'idle',
        truePeak: 0,
        reductionDb: 0,
        warning: false,
        gaps: 0,
        clockResyncs: 0,
        frameDiscontinuities: 0,
        rate: 0,
        latency: 0,
      }
    )
  }

  // Decode only the selected local sources. Do not initialize MIDI, plugins,
  // live inputs or a device output as a side effect of opening a document.
  prewarm(project: Project) {
    window.clearTimeout(this.warmTimer)
    if (this.run) return
    this.warmTimer = window.setTimeout(() => {
      if (this.run) return
      const rate = this.ctx?.sampleRate ?? 48000
      const clock = songClock(project.patch)
      const work: Promise<unknown>[] = []
      const ctx = new OfflineAudioContext(2, 1, rate)
      const nodes = project.patch?.nodes.filter((n) => !n.bypass) ?? []
      const banks = new Set(nodes.filter((n) => n.kind === 'acoustic').map((n) => n.params.instrument))
      for (const id of [...banks].slice(0, 3)) work.push(prepareAcoustic(ctx, id))
      for (const id of [...new Set(nodes.flatMap(sampleIds))].slice(0, 4)) work.push(decodeSample(ctx, id))
      if (
        (!project.patch || nodes.some((n) => n.kind === 'trackIn')) &&
        (clock?.duration ?? stepTime(project.bpm) * STEPS) <= 32
      )
        work.push(...this.dryTracks(project, rate, clock))
      void Promise.allSettled(work)
    }, 300)
  }

  private dryTracks(project: Project, rate: number, clock?: SongClock) {
    const { bpm, tracks, patch } = project
    if (patch && !patch.nodes.some((n) => n.kind === 'trackIn')) return []
    return tracks.map((track, i) => {
      const { id, wave, attack, release, notes } = track
      const key = JSON.stringify([
        rate,
        bpm,
        id,
        wave,
        attack,
        release,
        track.drumKit,
        track.acoustic,
        notes,
        clock?.signature,
      ])
      if (this.cache[i]?.key !== key) {
        const buffer = instrument(track, bpm, rate, clock)
        this.cache[i] = { key, buffer }
        void buffer.catch(() => {
          if (this.cache[i]?.buffer === buffer) delete this.cache[i]
        })
      }
      return this.cache[i].buffer
    })
  }

  // Group audition sources under the main fader and limiter. One Stop also
  // invalidates pending offline renders and scheduled, not-yet-started loops.
  openDeck(onStop: () => void) {
    this.stop()
    const ctx = this.audioContext(),
      out = ctx.createGain()
    out.connect(this.mix!.input)
    const bus = {
      ctx,
      out,
      sources: new Set<AudioBufferSourceNode>(),
      ready: Promise.all([ctx.resume(), this.guard!.ready]),
      closed: false,
      cancel: () => {
        if (bus.closed) return
        bus.closed = true
        if (this.preview === bus) this.preview = undefined
        glide(out.gain, 0, ctx.currentTime + 0.001, 0.008)
        for (const node of bus.sources) node.stop(ctx.currentTime + 0.012)
        bus.sources.clear()
        setTimeout(() => out.disconnect(), 50)
        onStop()
      },
    }
    this.preview = bus
    return bus
  }

  // Monitor through the same mute, gain and safety stage as the session.
  // A pending offline render must never start after Stop, F8 or a new audition.
  audition(
    render: () => Promise<AudioBuffer>,
    done: (error?: unknown) => void,
    completed?: () => void,
    tail?: import('./reference-stream.ts').Continuation,
  ) {
    this.preview?.cancel()
    const ctx = this.audioContext()
    const live = new Map<AudioBufferSourceNode, GainNode>()
    let ended = false
    const finish = (error?: unknown) => {
      if (this.preview !== request) return
      this.preview = undefined
      if (error) tail?.abort()
      done(error)
    }
    function fadeOut() {
      const now = ctx.currentTime + 0.003
      for (const [player, level] of live) {
        glide(level.gain, 0, now, 0.006)
        player.stop(now + 0.007)
      }
    }
    const request = {
      cancel: () => {
        if (this.preview !== request) return
        tail?.abort()
        fadeOut()
        finish()
      },
    }
    const complete = () => {
      if (ended && !live.size && this.preview === request) {
        completed?.()
        finish()
      }
    }
    this.preview = request
    void Promise.all([ctx.resume(), render(), this.guard!.ready])
      .then(async ([, opening]) => {
        let next: AudioBuffer | undefined = opening,
          at = 0
        while (next && this.preview === request) {
          const player = ctx.createBufferSource()
          const buffer = next
          player.buffer = buffer
          const start = Math.max(at, ctx.currentTime + Math.min(0.003, 128 / ctx.sampleRate))
          const edge = Math.min(tail?.overlap ?? 0.004, buffer.duration / 3)
          const envelope = gain(ctx, 0)
          live.set(player, envelope)
          envelope.gain.setValueAtTime(0, start)
          envelope.gain.linearRampToValueAtTime(1, start + edge)
          envelope.gain.setValueAtTime(1, start + buffer.duration - edge)
          envelope.gain.linearRampToValueAtTime(0, start + buffer.duration)
          player.connect(envelope).connect(this.mix!.input)
          player.onended = () => {
            live.delete(player)
            player.disconnect()
            envelope.disconnect()
            complete()
          }
          player.start(start)
          at = start + buffer.duration - edge
          // Bound the scheduled PCM even for a very fast renderer.
          while (live.size >= 3 && at - ctx.currentTime > 5 && this.preview === request)
            await new Promise((r) => setTimeout(r, 100))
          if (this.preview !== request) return
          next = await tail?.next()
        }
        ended = true
        complete()
      })
      .catch((e) => {
        if (this.preview === request) {
          fadeOut()
          finish(e)
        }
      })
    return request.cancel
  }

  async play(project: Project, step = 0): Promise<void> {
    this.stop()
    const ctx = this.audioContext(project.production?.timeline?.lanes.length)
    const run: Run = {
      project,
      step: wrap(
        step,
        project.production?.timeline
          ? conductor(project.production.timeline, project.bpm).span
          : stepsFor(project.patch),
      ),
      span: project.production?.timeline
        ? conductor(project.production.timeline, project.bpm).span
        : stepsFor(project.patch),
      start: Infinity,
      duration: stepsFor(project.patch) * stepTime(project.bpm),
      channels: [],
      pending: false,
    }
    this.run = run
    await Promise.all([ctx.resume(), this.refresh(run)])
  }

  private async refresh(run: Run) {
    if (run.pending) return
    run.pending = true
    const ctx = this.ctx!
    try {
      // Coalesce changes while a voice is rendering. Discard stale versions
      // and commit all changed tracks against the same audio-clock instant.
      while (this.run === run) {
        const p = run.project
        const { tracks, bpm, patch } = p
        if (ctx.audioWorklet && directSong(p)) {
          await this.guard!.ready
          if (this.run !== run) return
          const first = !run.live
          const live = (run.live ??= new LiveSong(ctx, this.mix!.input))
          const timing = await live.sync(
            p,
            (t) => position(run, t),
            () => this.run === run && run.project === p,
          )
          if (!timing) continue
          if (
            first ||
            run.clock?.signature !== timing.clock.signature ||
            timing.duration !== run.duration ||
            run.span !== timing.span ||
            !Number.isFinite(run.start)
          ) {
            this.stopPrint(run, timing.start)
            run.graph?.stop(timing.start)
            run.graph = undefined
            run.topology = undefined
            run.channels.forEach((row) => row.stop(timing.start))
            run.channels = []
            Object.assign(run, timing, { range: undefined })
            run.meter = clickMeter(bpm, undefined)
            this.syncClick(timing.start)
          }
          break
        }
        if (run.live) {
          run.live.stop(ctx.currentTime)
          run.live = undefined
        }
        if (p.production?.timeline || p.production?.master.some((f) => !f.bypass)) {
          const key = JSON.stringify(p)
          if (run.print?.key === key) break
          const [audio] = await Promise.all([renderSong(p), this.guard!.ready])
          if (this.run !== run) return
          if (p !== run.project) continue
          const start = ctx.currentTime + 0.025,
            clock = p.production.timeline?.changes?.length
              ? conductor(p.production.timeline, bpm)
              : undefined,
            span = p.production.timeline
              ? (clock?.span ?? p.production.timeline.bars * 16)
              : stepsFor(p.patch)
          const step = wrap(position(run, start), span)
          const source = ctx.createBufferSource(),
            level = gain(ctx, 0)
          source.buffer = joinLoop(audio)
          source.loop = true
          source.connect(level).connect(this.mix!.input)
          level.gain.setValueAtTime(0, start)
          level.gain.linearRampToValueAtTime(1, start + 0.005)
          source.start(start, clock ? clock.at(step) : (step / span) * audio.duration)
          this.stopPrint(run, start)
          run.graph?.stop(start)
          run.graph = undefined
          run.topology = undefined
          run.channels.forEach((row) => row.stop(start))
          run.channels = []
          Object.assign(run, {
            start,
            step,
            span,
            range: undefined,
            clock,
            duration: audio.duration,
            print: { source, level, key },
          })
          run.meter = clickMeter(bpm, p.production.timeline ? undefined : p.patch)
          this.syncClick(start)
          break
        }
        this.stopPrint(run, ctx.currentTime)
        const span = stepsFor(patch)
        const clock = songClock(patch)
        const duration = clock?.duration ?? span * stepTime(bpm)
        const topology = patch
          ? JSON.stringify([
              bpm,
              patch.nodes.some((n) => n.kind === 'trackNotes') ? tracks.map((t) => t.notes) : null,
              {
                ...patch,
                nodes: patch.nodes.map(({ name: _, x: _x, y: _y, cc: _cc, cc14: _cc14, ...n }) => ({
                  ...n,
                  params: Object.fromEntries(
                    Object.entries(n.params).filter(
                      ([k]) => !specs[n.kind].modulatable?.includes(k) || !!n.automation?.[k]?.length,
                    ),
                  ),
                })),
              },
            ])
          : undefined
        const range =
          !clock && this.arrangementLoop && this.arrangementLoop[1] <= span ? this.arrangementLoop : undefined
        const changed = run.range !== range
        const rebuild = run.topology !== topology || (!!patch && changed)
        const [samples, buffers] = await Promise.all([
          prepareGraph(ctx, p),
          Promise.all(this.dryTracks(p, ctx.sampleRate, clock)),
          this.guard!.ready,
        ])
        if (this.run !== run) return
        if (tracks !== run.project.tracks || bpm !== run.project.bpm || patch !== run.project.patch) continue
        // Give a cold modular graph time to allocate its nodes and compile
        // the first event stream before the audio thread reaches the downbeat.
        // Do not add this startup margin to live edits or MIDI triggers.
        const coldGraph = patch?.nodes.length && !Number.isFinite(run.start)
        const start = ctx.currentTime + (coldGraph ? 0.06 : 0.018)
        if (
          range !==
          (!clock && this.arrangementLoop && this.arrangementLoop[1] <= span
            ? this.arrangementLoop
            : undefined)
        )
          continue
        let step = wrap(position(run, start), span)
        const newSong = clock && Number.isFinite(run.start) && clock.selection !== run.clock?.selection
        if (
          !clock &&
          run.clock &&
          patch?.nodes.some(
            (n) =>
              n.id === run.clock?.id && !n.bypass && n.params.clock && (!n.params.play || !n.params.speed),
          )
        )
          run.pausedSong = { selection: run.clock.selection, step: position(run, start) }
        if (newSong)
          step = run.pausedSong?.selection === clock.selection ? wrap(run.pausedSong.step, span) : 0
        if (clock || !patch) run.pausedSong = undefined
        if (range && (step < range[0] || step >= range[1])) step = range[0]
        if (rebuild) {
          const next = patch
            ? buildGraph(ctx, p, this.mix!.input, samples, start, step, false, range)
            : undefined
          this.guard!.configure()
          run.graph?.stop(start)
          run.graph = next
          run.topology = topology
        } else if (patch) run.graph?.refresh(patch)
        const anySolo = tracks.some((t) => t.solo)
        if (!buffers.length) {
          run.channels.forEach((row) => row.stop(start))
          run.channels = []
        }
        buffers.forEach((buffer, i) => {
          if (!rebuild && !changed && run.channels[i]?.buffer === buffer) return
          run.channels[i]?.stop(start)
          const source =
            !clock && patch
              ? fitTrack(buffer, span, range, step)
              : { buffer, step: clock ? step : wrap(step), range }
          const row = channel(
            ctx,
            run.graph?.tracks[i] ?? this.mix!.input,
            source.buffer,
            start,
            source.step,
            source.range,
            clock,
          )
          row.buffer = buffer
          row.set(tracks[i], anySolo)
          run.channels[i] = row
        })
        if (changed) {
          run.range = range
          this.click?.stop()
        }
        if (
          changed ||
          !Number.isFinite(run.start) ||
          run.span !== span ||
          run.duration !== duration ||
          run.clock?.signature !== clock?.signature ||
          newSong
        ) {
          run.span = span
          run.start = start
          run.step = step
          run.duration = duration
          run.clock = clock
          if (newSong) this.click?.stop()
        }
        run.meter = clickMeter(bpm, patch)
        this.syncClick(start)
        break
      }
    } catch (error) {
      this.cache = []
      if (this.run === run) this.stop()
      throw error
    } finally {
      run.pending = false
    }
  }

  private stopPrint(run: Run, time: number) {
    const print = run.print
    if (!print) return
    run.print = undefined
    glide(print.level.gain, 0, time, 0.006)
    print.source.onended = () => print.level.disconnect()
    print.source.stop(time + 0.008)
  }
  stop() {
    this.preview?.cancel()
    if (this.run?.live) this.run.live.stop(this.ctx!.currentTime)
    if (this.run) this.stopPrint(this.run, this.ctx!.currentTime)
    const run = this.run
    this.run = undefined
    this.click?.stop()
    run?.graph?.stop(this.ctx!.currentTime)
    if (run) run.channels.forEach((row) => row.stop(this.ctx!.currentTime))
  }

  getRenderStatus() {
    return {
      mode: this.run?.live ? 'stems' : this.run?.print ? 'print' : this.run ? 'graph' : 'idle',
      stream: this.run?.live?.streaming ? { ...this.run.live.stats } : undefined,
      renders: this.run?.live?.renders ?? 0,
      changes: this.run?.live?.changes ?? 0,
    }
  }
  getBpm() {
    return this.run?.clock?.bpm(this.getStep()) ?? this.run?.project.bpm
  }
  getMetronome(): ClickSettings {
    return { ...this.clickSettings }
  }
  setMetronome(change: Partial<ClickSettings>) {
    const before = this.clickSettings
    const level = change.level ?? before.level
    this.clickSettings = {
      enabled: change.enabled ?? before.enabled,
      accent: change.accent ?? before.accent,
      level: Number.isFinite(level) ? clamp(level) : before.level,
    }
    if (!this.clickSettings.enabled) this.click?.stop()
    else {
      this.syncClick()
      if (before.level !== this.clickSettings.level) this.click?.level(this.volume * this.clickSettings.level)
    }
  }
  setArrangementLoop(range?: [number, number], patch?: Project['patch']) {
    const span = stepsFor(patch)
    const bar = span / (patch?.bars ?? 8)
    if (
      range &&
      (range[0] < 0 || range[1] > span || range[0] >= range[1] || range.some((v) => v % bar !== 0))
    )
      throw Error('Select complete bars within the arrangement.')
    if (this.arrangementLoop?.[0] === range?.[0] && this.arrangementLoop?.[1] === range?.[1]) return
    this.arrangementLoop = range
    const run = this.run
    if (run) void this.refresh(run).catch((error) => console.error('Loop update failed', error))
  }
  setClickEnd(step?: number) {
    if (this.clickEnd === step) return
    this.clickEnd = step
    this.syncClick()
  }
  private syncClick(at?: number) {
    const { run, ctx, clickSettings } = this
    if (!run?.meter || !ctx || !clickSettings.enabled) return
    const time = at ?? Math.max(run.start, ctx.currentTime + 0.003)
    // Monitor only. The click shares the final safety ceiling, downstream
    // of master volume. It never enters track effects, recordings or exports.
    this.click ??= new MonitorClick(this.mix!.sum)
    this.click.sync(
      run.meter,
      time,
      position(run, time),
      clickSettings.accent,
      clickSettings.level * this.volume,
      this.clickEnd,
    )
  }
  expression(pressure?: number, wheel?: number, bend?: number) {
    this.run?.graph?.expression(pressure, wheel, bend)
  }
  trigger(id: string, note: Note) {
    return this.run?.graph?.keys(id, note)
  }
  setParam(id: string, key: string, value: number) {
    this.run?.graph?.set(id, key, value)
  }
  update(project: Project) {
    const run = this.run
    if (!run) return
    run.project = project
    const anySolo = project.tracks.some((t) => t.solo)
    run.channels.forEach((row, i) => row.set(project.tracks[i], anySolo))
    void this.refresh(run).catch((error) => console.error('Audio update failed', error))
  }

  getStep() {
    return this.run ? position(this.run, this.ctx!.currentTime) : 0
  }

  setMaster(value: number) {
    if (!Number.isFinite(value)) return
    this.volume = clamp(value)
    this.click?.level(this.volume * this.clickSettings.level)
    if (this.mix) {
      const now = this.ctx!.currentTime
      const param = this.mix.master.gain
      glide(param, this.volume, now + 0.003, 0.009)
    }
  }

  getLevels(): number[] {
    if (!this.meter || !this.run) return Array(24).fill(0)
    this.meter.getByteFrequencyData(this.spectrum)
    const bin = this.ctx!.sampleRate / this.meter.fftSize
    return Array.from({ length: 24 }, (_, i) => {
      const start = Math.floor((36 * 2 ** (i * 0.37)) / bin)
      const end = Math.ceil((36 * 2 ** ((i + 1) * 0.37)) / bin)
      let max = 0
      for (let k = start; k < end; k++) max = Math.max(max, this.spectrum[k] ?? 0)
      return max / 255
    })
  }
}

export async function exportWav(
  project: Project,
  master = 0.8,
  onStats?: (stats: OutputStats) => void,
): Promise<Blob> {
  return encodeWav(await renderMaster(project, master, onStats))
}
export async function renderMaster(
  project: Project,
  master = 0.8,
  onStats?: (stats: OutputStats) => void,
  rate = 48000,
  progress?: (done: number, total: number) => void,
) {
  const printed = !!project.production?.timeline || !!project.production?.master.some((f) => !f.bypass)
  const output = printed
    ? await renderSong(project, { rate, progress })
    : await renderPattern(project, master, rate)
  if (printed)
    for (let c = 0; c < 2; c++) {
      const x = output.getChannelData(c)
      for (let i = 0; i < x.length; i++)
        x[i] *= clamp(master) * Math.min(1, (x.length - 1 - i) / (rate * 0.008))
    }
  const stats = await protectRender(output)
  onStats?.(stats)
  return output
}
export async function renderPattern(project: Project, master: number, rate = 48000) {
  const clock = songClock(project.patch)
  const frames = Math.round(rate * (clock?.duration ?? stepsFor(project.patch) * stepTime(project.bpm)))
  if (frames > rate * 1200)
    throw Error('WAV export limit is twenty minutes. Shorten the patch or increase the tempo.')
  const lead = latencyPlan(project.patch, rate).total
  const ctx = new OfflineAudioContext(2, frames + lead, rate)
  const mix = masterBus(ctx, master)
  mix.sum.connect(ctx.destination)
  const solo = project.tracks.some((t) => t.solo)
  const tracks = project.patch
    ? project.patch.nodes.some((n) => n.kind === 'trackIn')
      ? project.tracks
      : []
    : project.tracks.filter((t) => !t.muted && t.volume > 0 && (!solo || t.solo))
  const buffers = await Promise.all(tracks.map((track) => instrument(track, project.bpm, rate, clock)))
  const graph = project.patch
    ? buildGraph(ctx, project, mix.input, await prepareGraph(ctx, project), 0, 0, true)
    : undefined
  // Sum in stable track order, regardless of which voice rendered first.
  tracks.forEach((track, i) =>
    channel(ctx, graph?.tracks[i] ?? mix.input, buffers[i], 0, 0, undefined, clock).set(track, solo),
  )
  mix.master.gain.setValueAtTime(clamp(master), ctx.length / rate - 0.008)
  mix.master.gain.linearRampToValueAtTime(0, ctx.length / rate)
  const result = await ctx.startRendering().finally(() => graph?.stop(0))
  if (!lead) return result
  const output = stereo(frames, rate)
  for (let ch = 0; ch < 2; ch++) output.getChannelData(ch).set(result.getChannelData(ch).subarray(lead))
  return output
}
// Raw single-take capture is upstream of the master. Preserve hot values as
// floating point rather than normalizing or silently clipping the performance.
export function encodeTake(result: AudioBuffer) {
  for (let c = 0; c < result.numberOfChannels; c++) {
    const data = result.getChannelData(c)
    for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 1) return encodeWav(result, 0, true)
  }
  return encodeWav(result)
}
export function encodeWav(result: AudioBuffer, skip = 0, floating = false) {
  const rate = result.sampleRate
  const frames = result.length - skip
  const stride = floating ? 8 : 4
  const file = new ArrayBuffer(44 + frames * stride)
  const header = new DataView(file)
  function tag(at: number, name: string) {
    for (let i = 0; i < name.length; i++) header.setUint8(at + i, name.charCodeAt(i))
  }
  tag(0, 'RIFF')
  header.setUint32(4, file.byteLength - 8, true)
  tag(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, floating ? 3 : 1, true)
  header.setUint16(22, 2, true)
  header.setUint32(24, rate, true)
  header.setUint32(28, rate * stride, true)
  header.setUint16(32, stride, true)
  header.setUint16(34, stride * 4, true)
  tag(36, 'data')
  header.setUint32(40, frames * stride, true)
  for (let ch = 0; ch < 2; ch++) {
    const audio = result.getChannelData(Math.min(ch, result.numberOfChannels - 1))
    for (let i = 0; i < frames; i++) {
      const sample = audio[i + skip]
      if (floating) header.setFloat32(44 + i * 8 + ch * 4, Number.isFinite(sample) ? sample : 0, true)
      else header.setInt16(44 + i * 4 + ch * 2, Math.round(32767 * Math.max(-1, Math.min(1, sample))), true)
    }
  }
  return new Blob([file], { type: 'audio/wav' })
}

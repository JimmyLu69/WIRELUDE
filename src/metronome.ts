import type { Patch } from './patchTypes.ts'
import { songClock, type SongClock } from './songClock.ts'

export type ClickSettings = { enabled: boolean; level: number; accent: boolean }
export type ClickMeter = { bpm: number; beats: number; unit: number; clock?: SongClock }

export function clickMeter(bpm: number, patch?: Patch): ClickMeter {
  const clock = songClock(patch)
  return { bpm, beats: patch?.beats ?? 4, unit: patch?.beatUnit ?? 4, ...(clock && { clock }) }
}

// A single bar on a native looping source does not depend on UI timers. Correct
// the rounded sample count with playbackRate so fractional tempos stay in sync.
export function clickTiming(meter: ClickMeter, rate: number, step: number, until?: number) {
  const { clock } = meter
  if (clock) {
    const frames = Math.round(clock.duration * rate)
    const speed = frames / rate / clock.duration
    const phase = ((step % clock.span) + clock.span) % clock.span
    return {
      frames,
      speed,
      offset: clock.at(phase) * speed,
      duration: until === undefined ? Infinity : Math.max(0, clock.at(until) - clock.at(step)),
    }
  }
  const bar = meter.beats * (16 / meter.unit)
  const seconds = (bar * 15) / meter.bpm
  const frames = Math.round(seconds * rate)
  const phase = (((step % bar) + bar) % bar) / bar
  return {
    frames,
    speed: frames / rate / seconds,
    offset: (phase * frames) / rate,
    duration: until === undefined ? Infinity : Math.max(0, ((until - step) * 15) / meter.bpm),
  }
}

export function clickSamples(
  samples: Float32Array,
  rate: number,
  beats: number,
  accent: boolean,
  meter?: ClickMeter,
) {
  if (meter?.clock) {
    const clock = meter.clock,
      stride = 16 / meter.unit
    for (let s = 0; s < clock.span; s += stride) {
      const from = Math.round((clock.at(s) * samples.length) / clock.duration)
      const to = Math.round((clock.at(s + stride) * samples.length) / clock.duration)
      clickSamples(samples.subarray(from, to), rate, 1, accent && s % (stride * beats) === 0)
    }
    return
  }
  const size = Math.min(Math.round(rate * 0.033), Math.floor(samples.length / beats))
  for (let beat = 0; beat < beats; beat++) {
    const first = accent && beat === 0
    const start = Math.round((samples.length * beat) / beats)
    const omega = 2 * Math.PI * (first ? 1710 : 1140)
    for (let j = 0; j < size; j++) {
      const t = j / rate
      const envelope = Math.min(1, t * 2200) * Math.exp(-t * 180) * Math.min(1, (size - j - 1) / 32)
      const tone = Math.sin(omega * t) + 0.26 * Math.sin(omega * 1.55 * t)
      samples[start + j] = (first ? 0.58 : 0.41) * tone * envelope
    }
  }
}

type Voice = {
  source: AudioBufferSourceNode
  gain: GainNode
  start: number
  end: number
}

export class MonitorClick {
  private voices = new Set<Voice>()
  private active?: Voice
  private signature = ''
  private buffer?: AudioBuffer
  private pattern = ''
  private longClick?: { stop: () => void; level: AudioParam }

  constructor(private readonly destination: AudioNode) {}

  level(value: number) {
    const now = this.destination.context.currentTime
    this.longClick?.level.setTargetAtTime(value, now, 0.004)
    this.active?.gain.gain.setTargetAtTime(value, now, 0.004)
  }

  private retire(voice: Voice, time: number) {
    // The audio thread may have advanced since the stop request. Never lose
    // the stop if its short fade would now lie entirely in the past.
    const at = Math.max(time, this.destination.context.currentTime)
    if (voice.end <= at) return
    const gain = voice.gain.gain
    gain.cancelAndHoldAtTime(at)
    // For a cancelled future click, silence it before its first frame and
    // give the source a non-empty lifetime so it reliably dispatches ended.
    if (at <= voice.start) gain.setValueAtTime(0, at)
    else gain.setTargetAtTime(0, at, 0.00032)
    const end = Math.min(voice.end, Math.max(voice.start, at) + 0.002)
    voice.source.stop(end)
    voice.end = end
  }

  stop() {
    this.longClick?.stop()
    this.longClick = undefined
    const now = this.destination.context.currentTime
    for (const voice of this.voices) this.retire(voice, now)
    this.active = undefined
    this.signature = ''
  }

  sync(meter: ClickMeter, time: number, step: number, accent: boolean, level: number, until?: number) {
    const ctx = this.destination.context
    const pattern = [meter.bpm, meter.beats, meter.unit, accent, meter.clock?.signature].join('/')
    const signature = pattern + '/' + until
    if (this.signature === signature) return
    this.longClick?.stop()
    this.longClick = undefined
    if (this.active) this.retire(this.active, time)
    this.active = undefined
    this.signature = signature
    const timing = clickTiming(meter, ctx.sampleRate, step, until)
    if (timing.duration === 0) return
    if (meter.clock && timing.frames > 300 * ctx.sampleRate) {
      // Very slow songs can span hours. Keep only two short clicks and a
      // bounded lookahead instead of allocating a buffer for the entire song.
      const clock = meter.clock,
        stride = 16 / meter.unit,
        gain = ctx.createGain()
      gain.gain.value = level
      gain.connect(this.destination)
      const sounds = [false, accent].map((strong) => {
        const pulse = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.04), ctx.sampleRate)
        clickSamples(pulse.getChannelData(0), ctx.sampleRate, 1, strong)
        return pulse
      })
      let beat = Math.ceil(step / stride)
      const schedule = () => {
        const now = ctx.currentTime
        beat = Math.max(beat, Math.ceil(clock.step(clock.at(step) + now - time - 0.02) / stride))
        while (until === undefined || beat * stride < until) {
          const on = time + clock.at(beat * stride) - clock.at(step)
          if (on > now + 1) break
          const voice = ctx.createBufferSource()
          voice.buffer = sounds[Number(beat % meter.beats === 0)]
          voice.connect(gain)
          voice.start(Math.max(0, on))
          beat++
        }
      }
      schedule()
      const timer = window.setInterval(schedule, 250)
      this.longClick = {
        level: gain.gain,
        stop: () => {
          window.clearInterval(timer)
          gain.disconnect()
        },
      }
      return
    }
    if (!this.buffer || this.pattern !== pattern) {
      this.buffer = ctx.createBuffer(1, timing.frames, ctx.sampleRate)
      clickSamples(this.buffer.getChannelData(0), ctx.sampleRate, meter.beats, accent, meter)
      this.pattern = pattern
    }
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = this.buffer
    source.loop = true
    source.playbackRate.value = timing.speed
    source.connect(gain).connect(this.destination)
    gain.gain.value = level
    const voice = { source, gain, start: time, end: time + timing.duration }
    this.voices.add(voice)
    this.active = voice
    source.onended = () => {
      source.disconnect()
      gain.disconnect()
      this.voices.delete(voice)
      if (this.active === voice) this.active = undefined
    }
    source.start(time, timing.offset)
    if (Number.isFinite(voice.end)) source.stop(voice.end)
  }
}

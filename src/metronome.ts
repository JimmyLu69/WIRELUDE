import type { Patch } from './patchTypes.ts'

export type ClickSettings = { enabled: boolean; level: number; accent: boolean }
export type ClickMeter = { bpm: number; beats: number; unit: number }

export function clickMeter(bpm: number, patch?: Patch): ClickMeter {
  return { bpm, beats: patch?.beats ?? 4, unit: patch?.beatUnit ?? 4 }
}

// A single bar on a native looping source does not depend on UI timers. Correct
// the rounded sample count with playbackRate so fractional tempos stay in sync.
export function clickTiming(meter: ClickMeter, rate: number, step: number, until?: number) {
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

export function clickSamples(samples: Float32Array, rate: number, beats: number, accent: boolean) {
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
  end: number
}

export class MonitorClick {
  private voices = new Set<Voice>()
  private active?: Voice
  private signature = ''
  private buffer?: AudioBuffer
  private pattern = ''

  constructor(private readonly destination: AudioNode) {}

  level(value: number) {
    const now = this.destination.context.currentTime
    this.active?.gain.gain.setTargetAtTime(value, now, 0.004)
  }

  private retire(voice: Voice, time: number) {
    if (voice.end <= time) return
    const end = Math.min(voice.end, time + 0.002)
    if (end <= this.destination.context.currentTime) return
    const gain = voice.gain.gain
    gain.cancelAndHoldAtTime(time)
    gain.setTargetAtTime(0, time, 0.00032)
    voice.source.stop(end)
    voice.end = end
  }

  stop() {
    const now = this.destination.context.currentTime
    for (const voice of this.voices) this.retire(voice, now)
    this.active = undefined
    this.signature = ''
  }

  sync(meter: ClickMeter, time: number, step: number, accent: boolean, level: number, until?: number) {
    const ctx = this.destination.context
    const pattern = [meter.bpm, meter.beats, meter.unit, accent].join('/')
    const signature = pattern + '/' + until
    if (this.signature === signature) return
    if (this.active) this.retire(this.active, time)
    this.active = undefined
    this.signature = signature
    const timing = clickTiming(meter, ctx.sampleRate, step, until)
    if (timing.duration === 0) return
    if (!this.buffer || this.pattern !== pattern) {
      this.buffer = ctx.createBuffer(1, timing.frames, ctx.sampleRate)
      clickSamples(this.buffer.getChannelData(0), ctx.sampleRate, meter.beats, accent)
      this.pattern = pattern
    }
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = this.buffer
    source.loop = true
    source.playbackRate.value = timing.speed
    source.connect(gain).connect(this.destination)
    gain.gain.value = level
    const voice = { source, gain, end: time + timing.duration }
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

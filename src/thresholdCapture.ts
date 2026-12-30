import { encodeTake } from './audio.ts'
import { performanceIO } from './patchAudio.ts'
import { msg } from './util.ts'

export type ThresholdOptions = {
  threshold: number
  preRoll: number
  tail: number
  limit: number
  repeat: boolean
}

export const thresholdDefaults: ThresholdOptions = {
  threshold: -24,
  preRoll: 150,
  tail: 350,
  limit: 10,
  repeat: false,
}

export type Phase = 'waiting' | 'recording' | 'quiet'
type Callbacks = {
  status: (phase: Phase, peak: number, seconds: number) => void
  take: (wav: Blob, seconds: number) => void
  end: (reason?: string) => void
}

// The detector and pre-roll run on the audio clock. No PCM leaves the worklet
// while waiting. The output remains silent even when the source is a microphone.
export const thresholdProcessor = `
class ThresholdCapture extends AudioWorkletProcessor {
  constructor(opts) {
    super()
    const p = opts.processorOptions
    this.threshold = 10 ** (p.threshold / 20)
    this.pre = Math.round(sampleRate * p.preRoll / 1000)
    this.tail = Math.round(sampleRate * p.tail / 1000)
    this.limit = Math.min(3000000, Math.round(sampleRate * p.limit))
    this.remaining = Math.min(6000000, sampleRate * 90)
    this.takes = p.repeat ? 16 : 1
    this.ring = new Float32Array(this.pre * 2)
    this.index = this.have = this.quiet = this.frames = this.peak = this.tick = this.used = 0
    this.state = 'waiting'
    this.block = new Float32Array(8192)
    this.port.onmessage = ({data}) => {
      if (data === 'cancel') this.state = 'done'
      if (data === 'finish' && this.state !== 'done') {
        if (this.state === 'recording') this.finish(true)
        else {
          // The tail may have completed between painting the button and this command.
          this.state = 'done'
          this.port.postMessage({type:'end'})
        }
      }
    }
  }
  status() {
    this.port.postMessage({type:'status',state:this.state,peak:this.peak,frames:this.frames})
    this.peak = this.tick = 0
  }
  start() {
    this.state = 'recording'
    this.frames = this.have
    this.quiet = 0
    this.status()
    if (this.have) {
      const first = this.have === this.pre ? this.index : 0
      const pcm = new Float32Array(2*this.have)
      pcm.set(this.ring.subarray(2*first,2*this.have))
      if (first) pcm.set(this.ring.subarray(0,2*first),2*(this.have-first))
      this.port.postMessage({type:'audio',pcm},[pcm.buffer])
    }
    this.have = this.index = 0
  }
  flush() {
    if (!this.used) return
    const pcm = this.used === this.block.length ? this.block : this.block.slice(0,this.used)
    this.port.postMessage({type:'audio',pcm},[pcm.buffer])
    this.block = new Float32Array(8192)
    this.used = 0
  }
  finish(manual) {
    this.flush()
    this.remaining -= this.frames
    this.takes--
    const done = manual || !this.takes || this.remaining < this.limit
    this.port.postMessage({type:'take',frames:this.frames,done})
    this.state = done ? 'done' : this.quiet >= this.tail ? 'waiting' : 'quiet'
    this.frames = 0
    if (!done) this.status()
  }
  process(inputs,outputs) {
    if (this.state === 'done') return false
    const [left,right=left] = inputs[0]
    const count = outputs[0][0].length
    for (let i=0;i<count;i++) {
      const l = left && Number.isFinite(left[i]) ? left[i] : 0
      const r = right && Number.isFinite(right[i]) ? right[i] : 0
      const peak = Math.max(Math.abs(l),Math.abs(r))
      this.peak = Math.max(this.peak,peak)
      const low = peak < this.threshold * .5
      if (this.state === 'waiting' && peak >= this.threshold) this.start()
      if (this.state !== 'waiting') this.quiet = low ? this.quiet+1 : 0
      // Keep only the quiet part of the preceding take for a quick second attack.
      if (this.pre && (this.state === 'waiting' || low)) {
        this.ring[2*this.index] = l
        this.ring[2*this.index+1] = r
        this.index = (this.index+1) % this.pre
        this.have = Math.min(this.pre,this.have+1)
      } else this.have = this.index = 0
      if (this.state === 'quiet' && this.quiet >= this.tail) this.state = 'waiting'
      if (this.state === 'recording') {
        this.block[this.used++] = l
        this.block[this.used++] = r
        if (this.used === this.block.length) this.flush()
        this.frames++
        if (this.quiet >= this.tail || this.frames >= this.limit) this.finish(false)
        if (this.state === 'done') return false
      }
      if (++this.tick >= sampleRate / 12) this.status()
    }
    return true
  }
}
registerProcessor('wirelude-threshold',ThresholdCapture)
`

const installed = new WeakMap<AudioContext, Promise<void>>()
function install(ctx: AudioContext) {
  if (!ctx.audioWorklet) throw Error('Threshold capture needs localhost or HTTPS with AudioWorklet support.')
  if (!installed.has(ctx)) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(thresholdProcessor)
        : URL.createObjectURL(new Blob([thresholdProcessor], { type: 'text/javascript' }))
    installed.set(
      ctx,
      ctx.audioWorklet
        .addModule(url)
        .catch((e) => {
          installed.delete(ctx)
          throw e
        })
        .finally(() => URL.revokeObjectURL(url)),
    )
  }
  return installed.get(ctx)!
}

export function armThreshold(id: string, options: ThresholdOptions, callbacks: Callbacks) {
  if (!(
    options.threshold >= -72 &&
    options.threshold <= -3 &&
    options.preRoll >= 0 &&
    options.preRoll <= 1000 &&
    options.tail >= 100 &&
    options.tail <= 2000 &&
    options.limit >= 2 &&
    options.limit <= 30
  ))
    throw Error('Invalid capture settings.')
  const source = performanceIO.outputs.get(id)
  if (!source || source.context.state !== 'running') throw Error('Press Play before arming this output.')
  const ctx = source.context as AudioContext
  const rate = ctx.sampleRate
  let sink: AudioWorkletNode | undefined,
    closed = false
  let watchdog: number | undefined
  let chunks: Float32Array[] = []
  function close(reason?: string) {
    if (closed) return
    closed = true
    window.clearInterval(watchdog)
    chunks = []
    if (sink) {
      sink.port.onmessage = null
      sink.onprocessorerror = null
      sink.port.postMessage('cancel')
      sink.port.close()
      try {
        source?.disconnect(sink)
      } catch {
        /* Graph removed. */
      }
      sink.disconnect()
    }
    callbacks.end(reason)
  }
  const valid = () => ctx.state === 'running' && performanceIO.outputs.get(id) === source
  function handle({ data }: MessageEvent) {
    if (closed) return
    if (!valid()) {
      close('Signal changed. Arm this output again.')
      return
    }
    if (data.type === 'end') return close()
    if (data.type === 'audio') chunks.push(data.pcm)
    if (data.type === 'status') callbacks.status(data.state, data.peak, data.frames / rate)
    if (data.type === 'take') {
      try {
        const buf = ctx.createBuffer(2, data.frames, rate)
        const l = buf.getChannelData(0),
          r = buf.getChannelData(1)
        let at = 0
        for (const chunk of chunks)
          for (let i = 0; i < chunk.length; i += 2) {
            l[at] = chunk[i]
            r[at++] = chunk[i + 1]
          }
        chunks = []
        if (at !== data.frames) throw Error('Incomplete capture. Arm the recorder again.')
        callbacks.take(encodeTake(buf), at / rate)
        if (data.done) close()
      } catch (e) {
        close(msg(e))
      }
    }
  }
  void install(ctx)
    .then(() => {
      if (closed) return
      if (!valid()) {
        close('Signal changed. Arm this output again.')
        return
      }
      sink = new AudioWorkletNode(ctx, 'wirelude-threshold', {
        channelCount: 2,
        channelCountMode: 'explicit',
        outputChannelCount: [1],
        processorOptions: options,
      })
      sink.onprocessorerror = () => close('Threshold recorder stopped unexpectedly.')
      sink.port.onmessage = handle
      source.connect(sink)
      sink.connect(ctx.destination)
      watchdog = window.setInterval(() => {
        if (!valid()) close('Signal stopped. Arm this output again.')
      }, 100)
      callbacks.status('waiting', 0, 0)
    })
    .catch((e) => close(msg(e)))
  return { cancel: () => close(), finish: () => sink?.port.postMessage('finish') }
}

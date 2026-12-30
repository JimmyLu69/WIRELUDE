// One stereo-linked kernel, used by the render thread and by the WAV encoder.
// It is shipped as a function to a worklet, so keep dependencies inside it.
export type OutputStats = {
  samplePeak: number
  truePeak: number
  peakFrame: number
  overloads: number
  reductionDb: number
  frames: number
  sampleRate: number
  hotspots: { frame: number; peak: number }[]
}

export function createGuard(rate: number, length = Infinity) {
  const ceiling = 10 ** (-1.1 / 20)
  const half = 10
  const ramp = Math.round(rate * 0.003)
  const delay = half + ramp
  const size = 2 ** Math.ceil(Math.log2(delay + 4 * half + 4))
  const mask = size - 1
  const release = 1 - Math.exp(-1 / (rate * 0.09))
  const left = new Float32Array(size)
  const right = new Float32Array(size)
  const power = new Float64Array(size)
  const indexes = new Float64Array(size)
  const gains = new Float64Array(ramp).fill(1)
  const fir = new Float64Array(half * 2 * 3)
  // Three fractional phases in addition to the input samples. The window
  // tapers both ends of each normalized sinc, including the fractional offset.
  for (let phase = 1; phase < 4; phase++) {
    let sum = 0
    for (let i = 0; i < half * 2; i++) {
      const x = (i - half + 1 - phase / 4) * Math.PI
      const y = (Math.sin(x) / x) * (0.42 + 0.5 * Math.cos(x / half) + 0.08 * Math.cos((2 * x) / half))
      fir[i * 3 + phase - 1] = y
      sum += y
    }
    for (let i = 0; i < half * 2; i++) fir[i * 3 + phase - 1] /= sum
  }
  let index = 0,
    head = 0,
    tail = 0,
    smooth = 1,
    target = 1
  let samplePeak = 0,
    truePeak = 0,
    peakFrame = 0,
    overloads = 0,
    reduction = 1
  let previous = -rate,
    segment = -1
  const hotspots: OutputStats['hotspots'] = []
  function inspect(frames: number, reset = false): OutputStats {
    const stats = {
      sampleRate: rate,
      frames,
      truePeak,
      samplePeak,
      peakFrame,
      overloads,
      reductionDb: Math.max(0, -20 * Math.log10(reduction)),
      hotspots: hotspots.slice(),
    }
    if (reset) {
      samplePeak = truePeak = peakFrame = overloads = 0
      reduction = 1
      previous = -rate
      segment = -1
      hotspots.length = 0
    }
    return stats
  }
  function block(
    inL: Float32Array | undefined,
    inR: Float32Array | undefined,
    outL: Float32Array,
    outR: Float32Array,
    count: number,
    offset = 0,
    outputOffset = 0,
  ) {
    for (let i = 0; i < count; i++, index++) {
      const l = inL?.[i + offset] ?? 0
      const r = inR?.[i + offset] ?? 0
      left[index & mask] = Number.isFinite(l) ? l : 0
      right[index & mask] = Number.isFinite(r) ? r : 0
      const frame = index - half
      let peak = Math.max(Math.abs(left[frame & mask]), Math.abs(right[frame & mask]))
      let a = 0,
        b = 0,
        c = 0,
        d = 0,
        e = 0,
        f = 0
      for (let j = 0, k = frame - half + 1; j < fir.length; j += 3, k++) {
        const x = left[k & mask],
          y = right[k & mask]
        a += x * fir[j]
        b += x * fir[j + 1]
        c += x * fir[j + 2]
        d += y * fir[j]
        e += y * fir[j + 1]
        f += y * fir[j + 2]
      }
      samplePeak = Math.max(samplePeak, peak)
      peak = Math.max(peak, Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d), Math.abs(e), Math.abs(f))
      if (frame >= 0 && frame < length) {
        if (peak > truePeak) {
          truePeak = peak
          peakFrame = frame
        }
        if (peak > 1) {
          overloads++
          if (frame - previous > rate * 0.05) {
            segment++
            if (segment < 32) hotspots.push({ frame, peak })
          } else if (segment < 32 && peak > hotspots[segment].peak) {
            hotspots[segment].peak = peak
            hotspots[segment].frame = frame
          }
          previous = frame
        }
      }
      // The maximum over a forward window drives both channels. The attack
      // boxcar is entirely upstream of the peak when its sample reaches output.
      while (head < tail && indexes[head & mask] < frame - ramp - half) head++
      while (tail > head && power[(tail - 1) & mask] <= peak) tail--
      indexes[tail & mask] = frame
      power[tail++ & mask] = peak
      const highest = power[head & mask]
      const need = highest > ceiling ? ceiling / highest : 1
      target = Math.min(need, target + release * (1 - target))
      if (target > 0.9999999) target = 1
      const n = index % ramp
      smooth += (target - gains[n]) / ramp
      gains[n] = target
      const attenuation = Math.min(1, Math.max(0, smooth))
      reduction = Math.min(reduction, attenuation)
      if (i + outputOffset >= 0) {
        outL[i + outputOffset] = left[(index - delay) & mask] * attenuation
        outR[i + outputOffset] = right[(index - delay) & mask] * attenuation
      }
    }
  }
  return { delay, block, inspect }
}

// In-place, with explicit leading latency compensation and a zero-padded tail.
// Process short batches so even long exports allow painting and UI interaction.
export async function protectRender(buffer: AudioBuffer, start = 0) {
  const length = buffer.length - start
  const { delay, block, inspect } = createGuard(buffer.sampleRate, length)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const chunk = 65536
  let mark = performance.now()
  for (let i = 0; i < length + delay; i += chunk) {
    block(left, right, left, right, Math.min(chunk, length + delay - i), start + i, start + i - delay)
    if (performance.now() - mark > 28) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      mark = performance.now()
    }
  }
  return inspect(length)
}

const guardProgram = () => `
const __name = (f) => f
const createGuard = (${createGuard.toString()})
class Guard extends AudioWorkletProcessor {
  constructor(){
    super()
    this.pairs = [createGuard(sampleRate)]
    this.count = 0
    this.gaps = 0
    this.expected = -1
    this.port.onmessage=()=>{this.closed=true}
  }
  process(inputs,outputs){
    if(this.closed)return false
    const out = outputs[0], n = out[0].length
    if(this.expected >= 0 && currentFrame !== this.expected) this.gaps++
    this.expected = currentFrame + n
    for(let c=0;c<out.length;c+=2){
      const guard = this.pairs[c/2] ??= createGuard(sampleRate)
      guard.block(inputs[0][c], inputs[0][c+1] || inputs[0][c], out[c], out[c+1] || out[c], n)
    }
    this.pairs.length=Math.ceil(out.length/2)
    this.count += n
    if(this.count >= sampleRate / 12){
      const state=this.pairs[0].inspect(this.count,true)
      for(let i=1;i<this.pairs.length;i++){
        const p=this.pairs[i].inspect(this.count,true)
        state.truePeak=Math.max(p.truePeak,state.truePeak)
        state.reductionDb=Math.max(p.reductionDb,state.reductionDb)
        state.overloads+=p.overloads
      }
      this.port.postMessage({truePeak:state.truePeak,reductionDb:state.reductionDb,overloads:state.overloads,gaps:this.gaps})
      this.count = 0
    }
    return true
  }
}
registerProcessor('wirelude-protection', Guard)
`

export type OutputMeter = {
  mode: 'idle' | 'guard' | 'basic'
  truePeak: number
  reductionDb: number
  warning: boolean
  gaps: number
  underruns?: number
  rate: number
  latency: number
  clock?: number
}
const worklets = new WeakMap<AudioContext, Promise<void>>()
function prepare(ctx: AudioContext) {
  let promise = worklets.get(ctx)
  if (!promise) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(guardProgram())
        : URL.createObjectURL(new Blob([guardProgram()], { type: 'text/javascript' }))
    promise = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    worklets.set(ctx, promise)
  }
  return promise
}

export function protectMonitor(ctx: AudioContext, source: AudioNode, destination: AudioNode) {
  const status: OutputMeter = {
    mode: 'idle',
    truePeak: 0,
    reductionDb: 0,
    warning: false,
    gaps: 0,
    rate: ctx.sampleRate,
    latency: 0,
  }
  let warningUntil = 0,
    lastTime = 0,
    lastFrame = 0
  let attached: AudioWorkletNode | undefined
  function detach() {
    if (!attached) return
    source.disconnect(attached)
    attached.disconnect()
    attached.port.postMessage('dispose')
    attached.port.close()
    attached = undefined
  }
  // A basic hard ceiling keeps playback available in insecure browser contexts
  // lacking AudioWorklet. Never claim intersample protection on this path.
  function fallback() {
    detach()
    const guard = ctx.createWaveShaper()
    guard.curve = Float32Array.from({ length: 4097 }, (_, i) => Math.max(-0.89, Math.min(0.89, i / 2048 - 1)))
    source.connect(guard).connect(destination)
    status.mode = 'basic'
    status.latency = 0
  }
  function configure() {
    const count = ctx.destination.channelCount
    if (status.mode === 'basic' || attached?.channelCount === count) return
    try {
      // Retain the full channel layout even during the final delayed samples,
      // after the source disconnects. Each hardware stereo pair is independent.
      const node = new AudioWorkletNode(ctx, 'wirelude-protection', {
        channelCount: count,
        channelCountMode: 'explicit',
        outputChannelCount: [count],
      })
      node.port.onmessage = ({ data }) => {
        const now = performance.now()
        if (data.overloads > 0) warningUntil = now + 2000
        status.truePeak = data.truePeak
        status.reductionDb = data.reductionDb
        status.gaps = data.gaps
      }
      node.onprocessorerror = () => {
        if (attached === node) fallback()
      }
      detach()
      source.connect(node).connect(destination)
      attached = node
      status.mode = 'guard'
      status.latency = (1000 * createGuard(ctx.sampleRate).delay) / ctx.sampleRate
    } catch (error) {
      console.warn('Output protection unavailable', error)
      fallback()
    }
  }
  const ready = ctx.audioWorklet ? prepare(ctx).then(configure).catch(fallback) : Promise.resolve(fallback())
  return {
    ready,
    configure,
    read() {
      const now = performance.now()
      const stats = (ctx as AudioContext & { playbackStats?: { underrunEvents?: number } }).playbackStats
      status.underruns = stats?.underrunEvents
      status.warning = now < warningUntil
      const elapsed = now - lastTime
      if (elapsed > 750) {
        status.clock =
          ctx.state === 'running' && elapsed < 2000 && lastTime
            ? Math.min(1, ((ctx.currentTime - lastFrame) * 1000) / elapsed)
            : undefined
        lastFrame = ctx.currentTime
        lastTime = now
      }
      return { ...status }
    },
  }
}

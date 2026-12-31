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

// currentFrame can repeat while process() still receives successive blocks.
// Wait for the next distinct stamp. Only an exact catch-up over every block
// processed in the meantime counts as a clock resync. Keep raw deltas for
// diagnostics and report a stuck clock within one meter interval.
export function createFrameTracker(rate: number, createdAtFrame = 0) {
  const counts = { gaps: 0, clockResyncs: 0, frameDiscontinuities: 0, skippedFrames: 0, repeatedFrames: 0 }
  const limit = rate / 12
  let previous = -1
  let expected = -1
  let held = 0
  let startupLag = 0
  function observe(frame: number, length: number) {
    const delta = expected < 0 ? 0 : frame - expected
    if (delta !== 0) {
      counts.frameDiscontinuities++
      if (delta > 0) counts.skippedFrames += delta
      else counts.repeatedFrames -= delta
    }
    if (previous < 0) {
      // A newly loaded worklet can still report the frame from before node
      // construction. Keep the raw stamp and check both clocks on recovery.
      startupLag = Math.max(0, createdAtFrame - frame)
    } else if (frame === previous) {
      const before = held
      held += expected - frame
      if (before < limit && held >= limit) counts.gaps++
    } else {
      if (held < limit) {
        if (delta !== held && delta !== held + startupLag) counts.gaps++
        else if (delta > 0) counts.clockResyncs++
      }
      startupLag = held = 0
    }
    previous = frame
    expected = frame + length
    // Each delivered block consumes samples even when the browser repeats
    // its timestamp. A new distinct stamp immediately reanchors the DSP.
    return frame + held + startupLag
  }
  return { counts, observe }
}

// Standalone worklet modules need the same clock even in the portable HTML.
// esbuild can insert __name inside a serialized function in development.
export const frameTrackerSource = `
const __name = (f) => f
const frameTracker = (${createFrameTracker.toString()})
`

// Flag isolated, large, immediately reversing excursions. This is a digital
// diagnostic, not proof of a speaker fault. Keep only two samples per channel.
export function transientCounter() {
  const last = new Float32Array(2),
    older = new Float32Array(2)
  let total = 0
  return (x: Float32Array | undefined, ch: number) => {
    if (!x) {
      last[ch] = older[ch] = 0
      return total
    }
    let a = older[ch],
      b = last[ch]
    for (let i = 0; i < x.length; i++) {
      const c = x[i]
      if (Math.abs(b - a) > 0.6 && Math.abs(c - b) > 0.6 && Math.abs(c - a) < 0.1) total++
      a = b
      b = c
    }
    older[ch] = a
    last[ch] = b
    return total
  }
}
const guardProgram = () => `
${frameTrackerSource}
const createGuard = (${createGuard.toString()})
class Guard extends AudioWorkletProcessor {
  constructor(options){
    super()
    this.pairs = [createGuard(sampleRate)]
    this.count = 0
    this.detect=(${transientCounter.toString()})()
    this.clock = frameTracker(sampleRate, options.processorOptions.createdAtFrame)
    this.port.onmessage=({data})=>{
      if(data==='arm'){
       this.capture=[new Float32Array(sampleRate*2),new Float32Array(sampleRate*2)]
       this.head=0;this.until=-1
      }else if(data==='disarm')this.capture=null
      else if(data==='save'&&this.capture)this.until=0
      else if(data==='dispose')this.closed=true
    }
  }
  process(inputs,outputs){
    if(this.closed)return false
    const out = outputs[0], n = out[0].length
    const gaps=this.clock.counts.gaps
    const frame = this.clock.observe(currentFrame, n)
    this.detect(inputs[0][0],0)
    const spikes=this.detect(inputs[0][1],1)
    if(this.capture){
     const [l,r]=this.capture,size=l.length
     for(let i=0;i<n;i++){
      const x=inputs[0][0]?.[i]??0,y=inputs[0][1]?.[i]??x
      l[this.head]=Number.isFinite(x)?x:0;r[this.head]=Number.isFinite(y)?y:0
      this.head=(this.head+1)%size
      if(this.until<0&&(!Number.isFinite(x+y)||Math.max(Math.abs(x),Math.abs(y))>=1||gaps!==this.clock.counts.gaps))this.until=sampleRate
      if(this.until===0){
       this.port.postMessage({capture:this.capture,head:this.head,frame:frame+i+1},[l.buffer,r.buffer])
       this.capture=null;break
      }
      if(this.until>0)this.until--
     }
    }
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
      this.port.postMessage({spikes,truePeak:state.truePeak,reductionDb:state.reductionDb,overloads:state.overloads,...this.clock.counts})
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
  clockResyncs: number
  frameDiscontinuities: number
  spikes?: number
  underruns?: number
  underrunMs?: number
  baseMs?: number
  deviceMs?: number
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
    clockResyncs: 0,
    frameDiscontinuities: 0,
    rate: ctx.sampleRate,
    latency: 0,
  }
  let warningUntil = 0,
    lastTime = -Infinity,
    lastFrame = 0
  let behind = false
  let slowClock = false
  let attached: AudioWorkletNode | undefined
  let receive: ((b: AudioBuffer, end: number) => void) | undefined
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
        processorOptions: { createdAtFrame: Math.round(ctx.currentTime * ctx.sampleRate) },
      })
      node.port.onmessage = ({ data }) => {
        if (data.capture) {
          const buffer = ctx.createBuffer(2, data.capture[0].length, ctx.sampleRate)
          data.capture.forEach((x: Float32Array, i: number) => {
            const out = buffer.getChannelData(i)
            out.set(x.subarray(data.head))
            out.set(x.subarray(0, data.head), x.length - data.head)
          })
          receive?.(buffer, data.frame / ctx.sampleRate)
          receive = undefined
          return
        }
        const now = performance.now()
        if (data.overloads > 0) warningUntil = now + 2000
        status.truePeak = data.truePeak
        status.reductionDb = data.reductionDb
        status.gaps = data.gaps
        status.clockResyncs = data.clockResyncs
        status.frameDiscontinuities = data.frameDiscontinuities
        status.spikes = data.spikes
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
    get slowClock() {
      return slowClock
    },
    capture(action: 'arm' | 'save' | 'disarm', cb?: typeof receive) {
      if (!attached) throw Error('Start playback with output protection first')
      if (action !== 'save') receive = cb
      attached.port.postMessage(action)
    },
    read() {
      const now = performance.now()
      status.warning = now < warningUntil
      const elapsed = now - lastTime
      if (elapsed > 750) {
        // Reading playbackStats takes the audio graph lock in Chromium. Poll
        // this cumulative counter at clock speed, independent of UI refresh.
        const stats = (
          ctx as AudioContext & { playbackStats?: { underrunEvents?: number; underrunDuration?: number } }
        ).playbackStats
        status.underruns = stats?.underrunEvents
        status.underrunMs = stats?.underrunDuration === undefined ? undefined : stats.underrunDuration * 1000
        status.baseMs = ctx.baseLatency === undefined ? undefined : ctx.baseLatency * 1000
        status.deviceMs = ctx.outputLatency === undefined ? undefined : ctx.outputLatency * 1000
        const current = ctx.currentTime
        status.clock =
          ctx.state === 'running' && elapsed < 2000
            ? Math.min(1, ((current - lastFrame) * 1000) / elapsed)
            : undefined
        // currentTime steps in device buffers. Preserve the raw ratio, but
        // confirm sub-buffer drift on the next poll before freezing a strip.
        // Actual gaps and device underruns always bypass this check.
        const slow = status.clock !== undefined && status.clock < 0.94
        slowClock = slow && (behind || elapsed - (current - lastFrame) * 1000 > (status.baseMs ?? 0))
        behind = slow
        lastFrame = current
        lastTime = now
      }
      return { ...status }
    },
  }
}

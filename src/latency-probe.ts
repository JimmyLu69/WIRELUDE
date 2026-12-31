import { frameTrackerSource } from './output-safety.ts'

export const modeKey = 'wirelude.buffer.mode.22'
export function bufferMode() {
  try {
    return localStorage.getItem(modeKey) ?? 'auto'
  } catch {
    return 'auto'
  }
}
export function hint(lanes: number, mode = bufferMode()) {
  if (mode === 'live') return 'interactive'
  if (mode === 'auto' && lanes >= 96) return 0.08
  return mode === 'studio' || lanes >= 16 ? 0.04 : 'interactive'
}
export function probeSignal(rate: number) {
  let seed = 197
  return Float32Array.from({ length: Math.round(rate * 0.012) }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    return (seed / 2147483648) * 0.022 * Math.sin((Math.PI * i) / (rate * 0.012)) ** 2
  })
}
export function delayEstimate(ref: Float32Array, received: Float32Array, sr: number) {
  let norm = 0,
    peak = 0,
    next = 0,
    at = -1
  for (const x of ref) norm += x * x
  const scores = new Float32Array(Math.max(0, received.length - ref.length + 1))
  for (let k = 0; k < scores.length; k++) {
    let dot = 0,
      power = 0
    for (let j = 0; j < ref.length; j++) {
      const v = received[k + j]
      dot += v * ref[j]
      power += v * v
    }
    const s = power > 1e-10 ? Math.abs(dot) / Math.sqrt(norm * power) : 0
    scores[k] = s
    if (s > peak) {
      peak = s
      at = k
    }
  }
  for (let i = 0; i < scores.length; i++) if (Math.abs(at - i) > sr * 0.002) next = Math.max(next, scores[i])
  return peak > 0.38 && peak > next * 1.3
    ? { frames: at, ms: Math.round((at / sr) * 1e5) / 100, correlation: +peak.toFixed(3) }
    : null
}
// Explicit user gesture only. No microphone monitoring, file writes or remote data.
export async function measureLoopback(ctx: AudioContext) {
  await ctx.resume()
  const sr = ctx.sampleRate
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false },
  })
  const name = 'probe-' + crypto.randomUUID()
  const url = URL.createObjectURL(
    new Blob(
      [
        frameTrackerSource,
        `class Capture extends AudioWorkletProcessor{
 constructor(o){super();this.clock=frameTracker(sampleRate,o.processorOptions.createdAtFrame)
 this.at=o.processorOptions.at;this.x=new Float32Array(Math.ceil(sampleRate*.65))}
 process(inputs,outputs){const b=inputs[0][0], frame=this.clock.observe(currentFrame,outputs[0][0].length)
 if(b)for(let j=0;j<b.length;j++){const i=frame+j-this.at;if(i>=0&&i<this.x.length)this.x[i]=b[j]}
 if(frame>=this.at+this.x.length){this.port.postMessage(this.x,[this.x.buffer]);return false}
 return true
 }}registerProcessor('probe-${name.slice(6)}',Capture)`,
      ],
      { type: 'text/javascript' },
    ),
  )
  let input: MediaStreamAudioSourceNode | undefined,
    cap: AudioWorkletNode | undefined,
    src: AudioBufferSourceNode | undefined
  try {
    await ctx.audioWorklet.addModule(url)
    const at = Math.round((ctx.currentTime + 0.18) * sr)
    input = ctx.createMediaStreamSource(stream)
    cap = new AudioWorkletNode(ctx, name, {
      processorOptions: { at, createdAtFrame: Math.round(ctx.currentTime * sr) },
    })
    input.connect(cap).connect(ctx.destination)
    const ref = probeSignal(sr)
    src = ctx.createBufferSource()
    src.buffer = ctx.createBuffer(1, ref.length, sr)
    src.buffer.getChannelData(0).set(ref)
    const audio = new Promise<Float32Array>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Timeout')), 2500)
      cap!.port.onmessage = (e) => {
        clearTimeout(timeout)
        resolve(e.data)
      }
    })
    src.connect(ctx.destination)
    src.start(at / sr)
    return delayEstimate(ref, await audio, sr)
  } finally {
    stream.getTracks().forEach((t) => t.stop())
    cap?.disconnect()
    input?.disconnect()
    src?.disconnect()
    URL.revokeObjectURL(url)
  }
}

import { processEffect } from './production-fx.ts'
import type { Processor } from './production.ts'
let factory: (() => Worker) | undefined
export function registerOfflineDSP(make: () => Worker) {
  factory = make
}
// Reuse compiled kernels for the lifetime of one offline layer export.
// Each message starts with fresh filter, feedback and compressor state.
export class ProcessorPool {
  private idle: Worker[] = []
  private closed = false
  next() {
    return this.idle.pop() ?? factory!()
  }
  release(w: Worker) {
    w.onmessage = null
    w.onerror = null
    if (this.closed || this.idle.length >= 6) w.terminate()
    else this.idle.push(w)
  }
  close() {
    this.closed = true
    for (const w of this.idle) w.terminate()
    this.idle.length = 0
  }
}
// A long synchronous FFT or drive pass must not block input or the transport.
// Keep the original PCM until the worker returns so a cancelled pass is atomic.
export async function applyProcessor(
  b: AudioBuffer,
  fx: Processor,
  key?: AudioBuffer,
  signal?: AbortSignal,
  pool?: ProcessorPool,
) {
  signal?.throwIfAborted()
  if (!factory || b.duration < 1.5 || fx.kind === 'trim') return processEffect(b, fx, key)
  const worker = pool?.next() ?? factory()
  let reusable = false
  let abort: () => void = () => {}
  try {
    const copy = (buffer: AudioBuffer) => [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()]
    const rows = copy(b),
      side = key ? copy(key) : undefined
    const result = await new Promise<Float32Array[]>((resolve, reject) => {
      abort = () => reject(signal?.reason ?? Error('Cancelled'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.rows))
      worker.onerror = (e) => reject(Error(e.message || 'Audio worker failed'))
      worker.postMessage(
        { rows, key: side, rate: b.sampleRate, fx },
        [...rows, ...(side ?? [])].map((x) => x.buffer),
      )
    })
    signal?.throwIfAborted()
    for (let ch = 0; ch < 2; ch++) b.getChannelData(ch).set(result[ch])
    reusable = true
  } finally {
    signal?.removeEventListener('abort', abort)
    if (reusable && pool) pool.release(worker)
    else worker.terminate()
  }
}

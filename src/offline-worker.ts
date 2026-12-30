import { processEffect } from './production-fx.ts'
import type { Processor } from './production.ts'
type Stereo = Float32Array[]
self.onmessage = ({ data }: { data: { rows: Stereo; key?: Stereo; rate: number; fx: Processor } }) => {
  const { rows, key, rate, fx } = data
  const view = (x: Stereo) =>
    ({
      sampleRate: rate,
      length: x[0].length,
      numberOfChannels: 2,
      duration: x[0].length / rate,
      getChannelData: (ch: number) => x[ch],
    }) as AudioBuffer
  try {
    processEffect(view(rows), fx, key ? view(key) : undefined)
    self.postMessage({ rows }, { transfer: rows.map((x) => x.buffer) })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}

import { measureMaster } from './space-meter.ts'

// Round-trip locally. Do not extrapolate the uncompressed meter or change the master.
export async function codecCheck(source: AudioBuffer) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined')
    throw Error('WebCodecs audio unavailable')
  const sampleRate = 48000,
    frame = 960
  if (source.sampleRate !== sampleRate || source.numberOfChannels !== 2) throw Error('48 kHz stereo required')
  const config = { codec: 'opus', sampleRate, numberOfChannels: 2, bitrate: 128000 }
  if (!(await AudioEncoder.isConfigSupported(config)).supported) throw Error('Opus encoding unavailable')
  const n = Math.min(source.length, sampleRate * 90)
  const decoded = new AudioBuffer({ sampleRate, length: n + frame * 3, numberOfChannels: 2 })
  let position = 0,
    failure: DOMException | undefined
  const error = (e: DOMException) => {
    failure = e
  }
  const decoder = new AudioDecoder({
    error,
    output: (data) => {
      try {
        if (data.sampleRate !== sampleRate || data.numberOfChannels !== 2)
          throw Error('Unexpected decoder output')
        for (let i = 0; i < 2; i++)
          data.copyTo(decoded.getChannelData(i).subarray(position, position + data.numberOfFrames), {
            planeIndex: i,
            format: 'f32-planar',
          })
        position += data.numberOfFrames
      } catch (e) {
        error(new DOMException(String(e)))
      } finally {
        data.close()
      }
    },
  })
  const encoder = new AudioEncoder({
    error,
    output: (chunk, meta) => {
      try {
        if (decoder.state === 'unconfigured') decoder.configure(meta?.decoderConfig ?? config)
        decoder.decode(chunk)
      } catch (e) {
        error(new DOMException(String(e)))
      }
    },
  })
  try {
    encoder.configure(config)
    for (let i = 0; i < n; i += frame) {
      if (failure) throw failure
      const samples = new Float32Array(frame * 2)
      for (let c = 0; c < 2; c++)
        samples.set(source.getChannelData(c).subarray(i, Math.min(n, i + frame)), c * frame)
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: frame,
        numberOfChannels: 2,
        timestamp: Math.round((i * 1e6) / sampleRate),
        data: samples,
      })
      try {
        encoder.encode(data)
      } finally {
        data.close()
      }
      while (encoder.state === 'configured' && encoder.encodeQueueSize >= 48 && !failure)
        await new Promise<void>((resolve) => setTimeout(resolve, 2))
    }
    await encoder.flush()
    if (failure) throw failure
    await decoder.flush()
    if (failure) throw failure
    if (!position || position < n - frame) throw Error('Incomplete Opus decoding')
    const crop = (b: AudioBuffer, length: number) => {
      if (length === b.length) return b
      const out = new AudioBuffer({ sampleRate, length, numberOfChannels: 2 })
      for (let i = 0; i < 2; i++) out.getChannelData(i).set(b.getChannelData(i).subarray(0, length))
      return out
    }
    return {
      before: measureMaster(crop(source, n)),
      after: measureMaster(crop(decoded, position)),
      seconds: n / sampleRate,
    }
  } finally {
    if (encoder.state !== 'closed') encoder.close()
    if (decoder.state !== 'closed') decoder.close()
  }
}
export function levelText(m: ReturnType<typeof measureMaster>) {
  return m.integrated.toFixed(1) + ' LUFS · ' + m.truePeak.toFixed(2) + ' dBTP'
}

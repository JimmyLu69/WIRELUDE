import { measureMaster } from './space-meter.ts'

import { Mp3Encoder } from '@breezystack/lamejs'
export type Codec = 'Opus' | 'AAC' | 'MP3'
function crop(b: AudioBuffer, length: number) {
  if (length === b.length) return b
  const out = new AudioBuffer({ sampleRate: b.sampleRate, length, numberOfChannels: 2 })
  for (let c = 0; c < 2; c++) out.getChannelData(c).set(b.getChannelData(c).subarray(0, length))
  return out
}
async function mp3(b: AudioBuffer, n: number) {
  const encoder = new Mp3Encoder(2, 48000, 192),
    pieces: ArrayBuffer[] = []
  const pcm = (c: number, i: number) =>
    Int16Array.from(b.getChannelData(c).subarray(i, Math.min(n, i + 1152)), (v) =>
      Math.max(-32768, Math.min(32767, Math.round(v * 32768))),
    )
  for (let i = 0; i < n; i += 1152) {
    const data = encoder.encodeBuffer(pcm(0, i), pcm(1, i))
    if (data.length) pieces.push(new Uint8Array(data).buffer)
    if (i % (1152 * 24) === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  pieces.push(new Uint8Array(encoder.flush()).buffer)
  const ctx = new OfflineAudioContext(2, 1, 48000)
  const decoded = await ctx.decodeAudioData(await new Blob(pieces, { type: 'audio/mpeg' }).arrayBuffer())
  if (decoded.length < n - 1152) throw Error('Incomplete MP3 decoding')
  return {
    codec: 'MP3',
    kbps: 192,
    before: measureMaster(crop(b, n)),
    after: measureMaster(decoded),
    seconds: n / 48000,
  }
}
// Round-trip locally. Do not extrapolate the uncompressed meter or change the master.
export async function codecCheck(source: AudioBuffer, codec: Codec = 'Opus') {
  if (source.sampleRate !== 48000 || source.numberOfChannels !== 2) throw Error('48 kHz stereo required')
  const n = Math.min(source.length, 48000 * 90)
  if (codec === 'MP3') return mp3(source, n)
  if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined')
    throw Error('WebCodecs audio unavailable')
  const sampleRate = 48000,
    frame = codec === 'AAC' ? 1024 : 960
  const config = {
    codec: codec === 'AAC' ? 'mp4a.40.2' : 'opus',
    sampleRate,
    numberOfChannels: 2,
    bitrate: 128000,
  }
  if (!(await AudioEncoder.isConfigSupported(config)).supported) throw Error(codec + ' encoding unavailable')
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
    if (!position || position < n - frame) throw Error('Incomplete codec decoding')
    return {
      codec,
      kbps: 128,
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

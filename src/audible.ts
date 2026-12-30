// Compare complete stereo renders after removing one common gain factor.
// Report the active interval for short, level-matched listening passes.
type PCM = Pick<AudioBuffer, 'length' | 'sampleRate' | 'duration' | 'numberOfChannels' | 'getChannelData'>
export function audibleDifference(a: PCM, b: PCM) {
  if (a.length !== b.length || a.sampleRate !== b.sampleRate)
    return { changed: true, relativeDb: 0, from: 0, to: Math.max(a.duration, b.duration) }
  let aa = 0,
    ab = 0,
    bb = 0
  for (let c = 0; c < 2; c++) {
    const x = a.getChannelData(Math.min(c, a.numberOfChannels - 1)),
      y = b.getChannelData(Math.min(c, b.numberOfChannels - 1))
    for (let i = 0; i < x.length; i++) {
      aa += x[i] * x[i]
      ab += x[i] * y[i]
      bb += y[i] * y[i]
    }
  }
  const gain = ab > 0 ? Math.min(16, Math.max(1 / 16, ab / Math.max(1e-24, bb))) : 1
  let power = 0,
    start = a.length,
    end = 0,
    peak = 0
  for (let c = 0; c < 2; c++) {
    const x = a.getChannelData(Math.min(c, a.numberOfChannels - 1)),
      y = b.getChannelData(Math.min(c, b.numberOfChannels - 1))
    for (let i = 0; i < x.length; i++) {
      const d = Math.abs(x[i] - y[i] * gain)
      if (d > peak) peak = d
      power += d * d
      if (d >= 0.0001) {
        if (i < start) start = i
        if (i >= end) end = i + 1
      }
    }
  }
  const relativeDb = Math.max(
    -160,
    Math.round(100 * Math.log10(Math.max(1e-16, power / Math.max(aa, bb * gain * gain, 1e-16)))) / 10,
  )
  const changed = peak >= 0.0001 && relativeDb >= -65
  return {
    changed,
    relativeDb,
    from: changed ? Math.max(0, start / a.sampleRate - 0.25) : 0,
    to: changed ? Math.min(a.duration, end / a.sampleRate + 0.4) : 0,
  }
}
export function excerpt(buffer: AudioBuffer, from: number, to: number) {
  const rate = buffer.sampleRate,
    start = Math.max(0, Math.floor(from * rate)),
    frames = Math.min(buffer.length, Math.ceil(to * rate)) - start
  if (frames <= 0) return buffer
  const result = new AudioBuffer({
    length: frames,
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: rate,
  })
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = buffer.getChannelData(c),
      y = result.getChannelData(c)
    for (let i = 0; i < frames; i++)
      y[i] = x[i + start] * Math.min(1, i / (rate * 0.006), (frames - i - 1) / (rate * 0.006))
  }
  return result
}

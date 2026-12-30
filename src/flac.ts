// Fixed-block, stereo FLAC. Constant or first-difference Rice subframes,
// falling back to verbatim when prediction costs more than 24 bits.
const block = 4096
function crc(row: Uint8Array, bits: number, poly: number) {
  let v = 0
  for (const byte of row) {
    v ^= byte << (bits - 8)
    for (let i = 0; i < 8; i++) v = (v << 1) ^ ((v >> (bits - 1)) & 1 ? poly : 0)
  }
  return v & ((1 << bits) - 1)
}
function counter(n: number) {
  if (n < 128) return [n]
  const count = n < 2048 ? 2 : n < 65536 ? 3 : 4
  const out = [(256 - (1 << (8 - count))) | (n >>> (6 * (count - 1)))]
  for (let j = count - 2; j >= 0; j--) out.push(128 | ((n >>> (j * 6)) & 63))
  return out
}
export function flac24(b: AudioBuffer) {
  if (b.numberOfChannels !== 2 || b.length > 0xffffffff) throw Error('Expected a stereo master')
  const head = new Uint8Array(42),
    info = new DataView(head.buffer)
  head.set([102, 76, 97, 67, 128, 0, 0, 34])
  info.setUint16(8, block)
  info.setUint16(10, block)
  info.setUint32(18, (b.sampleRate << 12) | (1 << 9) | (23 << 4))
  info.setUint32(22, b.length)
  const parts: BlobPart[] = [head.buffer]
  const pcm = new Int32Array(block),
    delta = new Uint32Array(block)
  let peak = 0,
    clipped = 0
  for (let i = 0; i < b.length; i += block) {
    const n = Math.min(block, b.length - i)
    const frame = new Uint8Array(n * 6 + 64)
    const bytes = [255, 248, 112, 28, ...counter(i / block), (n - 1) >> 8, (n - 1) & 255]
    frame.set(bytes)
    frame[bytes.length] = crc(frame.subarray(0, bytes.length), 8, 7)
    let bit = 8 * (bytes.length + 1)
    const write = (v: number, length: number) => {
      for (let left = length; left > 0;) {
        const k = Math.min(left, 8 - (bit & 7))
        left -= k
        frame[bit >>> 3] |= ((v >>> left) & ((1 << k) - 1)) << (8 - k - (bit & 7))
        bit += k
      }
    }
    for (let ch = 0; ch < 2; ch++) {
      const x = b.getChannelData(ch)
      let total = 0
      for (let j = 0; j < n; j++) {
        const sample = x[i + j]
        if (!Number.isFinite(sample)) throw Error('Non-finite output')
        peak = Math.max(peak, Math.abs(sample))
        if (Math.abs(sample) > 1) clipped++
        pcm[j] = Math.max(-8388608, Math.min(8388607, Math.round(sample * 8388608)))
        if (j) {
          const diff = pcm[j] - pcm[j - 1]
          delta[j] = (diff << 1) ^ (diff >> 31)
          total += delta[j]
        }
      }
      if (!total) {
        write(0, 8)
        write(pcm[0], 24)
        continue
      }
      const k = Math.min(30, Math.max(0, Math.floor(Math.log2(total / (n - 1)))))
      let cost = 35 + (n - 1) * (k + 1)
      for (let j = 1; j < n; j++) cost += delta[j] >>> k
      if (cost >= 24 * n) {
        write(2, 8)
        for (let j = 0; j < n; j++) write(pcm[j], 24)
      } else {
        write(18, 8)
        write(pcm[0], 24)
        write(1, 2)
        write(0, 4)
        write(k, 5)
        for (let j = 1; j < n; j++) {
          bit += delta[j] >>> k
          write(1, 1)
          write(delta[j], k)
        }
      }
    }
    const len = Math.ceil(bit / 8),
      check = crc(frame.subarray(0, len), 16, 0x8005)
    frame[len] = check >>> 8
    frame[len + 1] = check
    parts.push(frame.buffer.slice(0, len + 2))
  }
  return { file: new Blob(parts, { type: 'audio/flac' }), clipped, peak }
}

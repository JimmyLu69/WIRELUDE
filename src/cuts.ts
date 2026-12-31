import type { SceneMark } from './scenes.ts'
import type { CuePack } from './game-score.ts'

// Compare adjacent pictures in RGB and histogram space. Keep proposals local until confirmed.
export function cutScore(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  const d = new Int32Array(48)
  let motion = 0
  for (let i = 0; i < a.length; i += 4)
    for (let c = 0; c < 3; c++) {
      motion += Math.abs(a[i + c] - b[i + c])
      d[(c << 4) + (a[i + c] >> 4)]++
      d[(c << 4) + (b[i + c] >> 4)]--
    }
  const length = a.length * 0.75
  return { motion: motion / (255 * length), distance: d.reduce((n, x) => n + Math.abs(x), 0) / (length * 2) }
}
export async function videoCuts(url: string, stop: () => boolean) {
  const video = document.createElement('video'),
    canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 36
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  video.muted = true
  video.preload = 'auto'
  const wait = (event: string) =>
    new Promise<void>((resolve, reject) => {
      const abort = new AbortController(),
        end = (ok: boolean) => {
          abort.abort()
          clearTimeout(id)
          if (ok) resolve()
          else reject(Error('Video decode failed'))
        }
      const id = setTimeout(() => end(false), 6500)
      video.addEventListener(event, () => end(true), { once: true, signal: abort.signal })
      video.addEventListener('error', () => end(false), { once: true, signal: abort.signal })
    })
  try {
    const ready = wait('loadeddata')
    video.src = url
    await ready
    if (!Number.isFinite(video.duration)) throw Error('Choose a local video with a duration')
    const results: SceneMark[] = [{ time: 0, state: 0 }]
    let previous: Uint8ClampedArray | undefined,
      avg = 0.04
    for (let t = 0; t < video.duration; t += Math.max(0.25, video.duration / 480)) {
      if (stop()) return []
      if (t > 0) {
        const done = wait('seeked')
        video.currentTime = t
        await done
      }
      ctx.drawImage(video, 0, 0, 64, 36)
      const data = ctx.getImageData(0, 0, 64, 36).data
      if (previous) {
        const { motion, distance } = cutScore(previous, data)
        if (
          motion > 0.09 &&
          (distance > 0.46 || motion > Math.max(0.24, avg * 3.5)) &&
          t - results.at(-1)!.time > 0.5
        )
          results.push({
            time: +t.toFixed(3),
            state: motion > 0.6 ? 3 : motion > 0.32 ? 2 : motion > 0.17 ? 1 : 0,
          })
        avg = avg * 0.8 + motion * 0.2
      }
      previous = data
    }
    return results
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}
// Compare the waveform, its slope and local energy across candidate downbeats on both channels.
export function loopRange(pack: CuePack, gains: number[], first: number, last: number) {
  const { bars, duration } = pack.plan,
    sr = pack.buffers[0].sampleRate
  const count = last - first + 1
  let best = { first, last, error: Infinity }
  const windows = new Map<number, number[]>()
  const windowAt = (sec: number) => {
    const pos = Math.round(sec * sr)
    if (!windows.has(pos)) {
      const arr: number[] = []
      for (let c = 0; c < 2; c++) {
        const channels = pack.buffers.map((b) => b.getChannelData(c))
        for (let j = -96; j < 96; j++)
          arr.push(channels.reduce((s, a, i) => s + gains[i] * (a[(pos + j + a.length) % a.length] ?? 0), 0))
      }
      windows.set(pos, arr)
    }
    return windows.get(pos)!
  }
  for (let a = Math.max(0, first - 5); a < Math.min(first + 4, bars.length); a++)
    for (let b = Math.max(a + 1, a + count - 1); b <= Math.min(bars.length, a + count + 1); b++) {
      const x = windowAt(bars[a]),
        y = windowAt(bars[b] ?? duration)
      let e = 0,
        power = 0
      for (let j = 1; j < x.length; j++) {
        e += (x[j] - y[j]) ** 2 + (x[j] - x[j - 1] - (y[j] - y[j - 1])) ** 2
        power += x[j] ** 2 + y[j] ** 2
      }
      if (power < 1e-7) continue
      const error = e / power + 0.06 * Math.abs(b - a - count) + 0.025 * Math.abs(first - 1 - a)
      if (error < best.error) best = { first: a + 1, last: b, error }
    }
  if (!Number.isFinite(best.error)) throw Error('No active loop boundary')
  return best
}

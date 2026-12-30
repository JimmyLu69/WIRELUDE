import type { Processor } from './production.ts'
import type { Conductor } from './conductor.ts'
export type Clocked = Processor & {
  periods?: number[]
  duration?: number
  movement?: { time: number; value: number }[]
}
export function clockStage(f: Processor, clock?: Conductor, bpm = 120): Clocked {
  if (f.kind !== 'grainDelay' && f.kind !== 'djFilter') return f
  const seconds = clock?.duration
  const movement = f.motion
    ?.map((p) => ({ time: clock ? clock.at(p.step) : (p.step * 15) / bpm, value: p.value }))
    .sort((a, b) => a.time - b.time)
  if (!f.syncBeats || f.kind !== 'grainDelay') return { ...f, duration: seconds, movement }
  // Integrate actual tempo over the preceding beat interval, including ramps.
  const beats = f.syncBeats * 4
  const periods = clock
    ? Array.from({ length: Math.min(8193, Math.ceil(clock.duration * 32) + 1) }, (_, i) => {
        const t = (i * clock.duration) / Math.min(8192, Math.ceil(clock.duration * 32)),
          step = clock.step(t)
        return Math.max(0, t - clock.at(step - beats))
      })
    : undefined
  return { ...f, at: (f.syncBeats * 60) / (clock?.bpm(0) ?? bpm), periods, duration: seconds, movement }
}

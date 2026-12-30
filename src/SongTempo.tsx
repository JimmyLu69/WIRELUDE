import { useEffect, useState } from 'react'
import type { SongClock } from './songClock.ts'

export function SongTempo({
  clock,
  engine,
  playing,
  step,
}: {
  clock: SongClock
  engine: { getStep(): number }
  playing: boolean
  step: number
}) {
  const [bpm, setBpm] = useState(() => clock.bpm(step))
  useEffect(() => {
    const update = () => setBpm(Math.round(clock.bpm(playing ? engine.getStep() : step) * 10) / 10)
    update()
    if (!playing) return
    const timer = window.setInterval(update, 60)
    return () => window.clearInterval(timer)
  }, [clock, engine, playing, step])
  return (
    <output
      aria-label="Song tempo"
      title="Tempo follows Stem leader"
      style={{ color: 'var(--blue)', font: '500 13px var(--mono)' }}
    >
      {bpm}
    </output>
  )
}

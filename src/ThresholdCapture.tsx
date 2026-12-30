import { useEffect, useRef, useState } from 'react'
import { storeSample } from './samples.ts'
import { armThreshold, thresholdDefaults, type Phase } from './thresholdCapture.ts'
import { download, msg } from './util.ts'

type Props = {
  id: string
  enabled: boolean
  playing: boolean
  active: (on: boolean) => void
  notify: (message: string) => void
}
type Take = { file: Blob; name: string; seconds: number; state: 'Saving' | 'Saved' | 'Download only' }
const settings = [
  ['threshold', 'Threshold', -72, -3, 1, 'dBFS'],
  ['preRoll', 'Pre-roll', 0, 1000, 25, 'ms'],
  ['tail', 'Quiet time', 100, 2000, 50, 'ms'],
  ['limit', 'Max take', 2, 30, 1, 's'],
] as const

export function ThresholdCapture({ id, enabled, playing, active, notify }: Props) {
  const [config, configure] = useState(thresholdDefaults)
  const [phase, update] = useState<Phase | 'starting'>()
  const [peak, level] = useState(0)
  const [seconds, time] = useState(0)
  const [takes, list] = useState<Take[]>([])
  const [index, pick] = useState(0)
  const job = useRef<ReturnType<typeof armThreshold> | undefined>(undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      job.current?.cancel()
    }
  }, [id])
  useEffect(() => {
    if (!playing || !enabled) job.current?.cancel()
  }, [playing, enabled])
  function arm() {
    if (job.current) return
    try {
      const run = armThreshold(id, config, {
        status(state, v, elapsed) {
          update(state)
          level(v)
          time(elapsed)
        },
        take(file, seconds) {
          const name =
            'Capture ' + new Date().toISOString().replaceAll(':', '-').replace('T', ' ').slice(0, 23) + '.wav'
          const take: Take = { name, file, seconds, state: 'Saving' }
          list((old) => [take, ...old].slice(0, 16))
          pick(0)
          const mark = (state: Take['state']) => {
            if (mounted.current) list((old) => old.map((t) => (t === take ? { ...t, state } : t)))
          }
          void storeSample(name, file)
            .then(() => mark('Saved'))
            .catch((e) => {
              mark('Download only')
              if (job.current === run) run.cancel()
              notify('Could not store capture. Download the WAV here. ' + msg(e))
            })
        },
        end(reason) {
          job.current = undefined
          if (!mounted.current) return
          active(false)
          update(undefined)
          if (reason) notify(reason)
        },
      })
      job.current = run
      active(true)
      update('starting')
      level(0)
    } catch (e) {
      notify(msg(e))
    }
  }
  const take = takes[index]
  const db = peak > 0 ? 20 * Math.log10(peak) : -100
  const label =
    phase === 'recording'
      ? 'Recording · ' + seconds.toFixed(1) + ' s'
      : phase === 'quiet'
        ? 'Waiting for quiet'
        : phase === 'waiting'
          ? 'Waiting for signal'
          : 'Arming…'
  return (
    <div className="pt-box">
      <b>Threshold capture</b>
      {!phase ? (
        <>
          {settings.map(([key, label, min, max, step, unit]) => (
            <div key={key}>
              <div className="pt-row">
                {label}
                <span>
                  {config[key]} {unit}
                </span>
              </div>
              <input
                aria-label={label}
                type="range"
                {...{ min, max, step }}
                value={config[key]}
                onChange={(e) => configure({ ...config, [key]: +e.target.value })}
              />
            </div>
          ))}
          <label>
            <input
              type="checkbox"
              checked={config.repeat}
              onChange={(e) => configure({ ...config, repeat: e.target.checked })}
            />{' '}
            Re-arm after each take
          </label>
          <small>
            Ends after {config.tail} ms below {config.threshold - 6} dBFS or at the take limit.
            {config.repeat ? ' Up to 16 takes or 90 s per run.' : ''}
          </small>
          <button disabled={!enabled || !playing} onClick={arm}>
            Arm threshold
          </button>
          {!playing && <small>Press Play to arm.</small>}
        </>
      ) : (
        <>
          <div role="status">{label}</div>
          <meter aria-label="Input peak" min={-72} max={0} value={db} style={{ width: '100%' }} />
          <small>
            {db <= -100 ? '−∞' : db.toFixed(1)} dBFS · trigger {config.threshold} dBFS · {config.preRoll} ms
            pre-roll
          </small>
          {phase === 'recording' && (
            <button className="is-red" onClick={() => job.current?.finish()}>
              Finish and disarm
            </button>
          )}
          <button onClick={() => job.current?.cancel()}>
            {phase === 'recording' ? 'Discard current take' : 'Cancel waiting'}
          </button>
          <small>Stay on this module. Leaving or stopping playback discards unfinished audio.</small>
        </>
      )}
      {take && (
        <>
          <select aria-label="Captured WAVs" value={index} onChange={(e) => pick(+e.target.value)}>
            {takes.map((t, i) => (
              <option key={t.name} value={i}>
                {t.state} · {t.seconds.toFixed(2)} s · {t.name.slice(19)}
              </option>
            ))}
          </select>
          <button onClick={() => download(take.file, take.name)}>Download captured WAV</button>
        </>
      )}
    </div>
  )
}

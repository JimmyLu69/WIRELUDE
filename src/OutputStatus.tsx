import { useEffect, useId, useState } from 'react'
import { ShieldCheck, TriangleAlert, Shield } from 'lucide-react'
import type { Engine } from './audio.ts'
import { modeKey, bufferMode } from './latency-probe.ts'
import { translate as tr } from './i18n.ts'
import './output-status.css'

export function OutputStatus({ engine }: { engine: Engine }) {
  const [value, setValue] = useState(() => engine.getOutputStatus())
  const [blocked, setBlocked] = useState<number>()
  const id = useId()
  const [history, append] = useState<{ time: number; budget: number; hot: string; gap: boolean }[]>([])
  const [measured, record] = useState<number>()
  const [lat, setLat] = useState(''),
    [busy, wait] = useState(false)

  const streamed = engine.getRenderStatus().stream
  useEffect(() => {
    const intervals: PerformanceEntry[] = []
    let last = 0,
      frame = 0
    const observer =
      typeof PerformanceObserver !== 'undefined' &&
      PerformanceObserver.supportedEntryTypes?.includes('longtask')
        ? new PerformanceObserver((list) => intervals.push(...list.getEntries()))
        : undefined
    observer?.observe({ type: 'longtask' })
    const timer = window.setInterval(() => {
      const t = performance.now() - 2000
      while (intervals.length && intervals[0].startTime + intervals[0].duration < t) intervals.shift()
      if (document.hidden) return
      if (observer) {
        const ms = intervals.reduce((total, row) => total + row.duration + Math.min(0, row.startTime - t), 0)
        setBlocked(Math.round(ms / 20))
      }
      const next = engine.getOutputStatus()
      if (++frame % 3 === 0 && next.mode !== 'idle') {
        const log = engine.performanceLog(),
          top = log.racks.filter((x) => !x.frozen).sort((a, b) => b.budgetPct - a.budgetPct)[0]
        const fault = next.gaps + (next.underruns ?? 0)
        const item = {
          time: performance.now() / 1000,
          budget: top?.budgetPct ?? 0,
          hot: top ? [top.id, top.stage].filter(Boolean).join(' · ') : '—',
          gap: fault > last,
        }
        last = fault
        if (top || item.gap) append((h) => [...h.slice(-99), item])
      }
      setValue((prev) => (prev.mode === 'idle' && next.mode === 'idle' ? prev : next))
    }, 100)
    return () => {
      window.clearInterval(timer)
      observer?.disconnect()
    }
  }, [engine])
  const { mode, truePeak, warning, reductionDb, latency, rate, clock, underruns, gaps } = value
  const protectedMode = mode === 'guard'
  const hot = reductionDb > 0.05
  const label = tr('Output protection')
  const peak = truePeak < 1e-6 ? '−∞' : (20 * Math.log10(truePeak)).toFixed(1)
  const alert = tr('Lower the master level')
  const basic = tr('Basic protection')
  const highLoad = (blocked ?? 0) > 25 && mode !== 'idle'
  const Icon = warning || highLoad ? TriangleAlert : protectedMode ? ShieldCheck : Shield
  return (
    <>
      <button
        type="button"
        className="output-guard"
        popoverTarget={id}
        aria-label={label}
        data-state={warning ? 'hot' : hot || highLoad ? 'limiting' : mode}
        title={warning ? alert : mode === 'basic' ? basic : label}
      >
        <Icon size={16} aria-hidden="true" />
      </button>
      <section popover="auto" id={id} className="output-readout" aria-label={label}>
        <header>
          <Icon size={16} aria-hidden="true" />
          {label}
        </header>
        <div className="output-bar" aria-hidden="true">
          <div style={{ width: Math.max(0, Math.min(100, 100 + 40 * Math.log10(truePeak))) + '%' }} />
        </div>
        <dl>
          <dt>{tr('Before limiting')}</dt>
          <dd>{protectedMode ? peak + ' dBTP' : '—'}</dd>
          <dt>{tr('Gain reduction')}</dt>
          <dd>{protectedMode ? reductionDb.toFixed(1) + ' dB' : '—'}</dd>
          <dt>{tr('Latency')}</dt>
          <dd>{protectedMode ? latency.toFixed(2) + ' ms' : '—'}</dd>
          <dt>{tr('Sample rate')}</dt>
          <dd>{rate ? rate + ' Hz' : '—'}</dd>
          <dt>{tr('Audio clock')}</dt>
          <dd>{clock === undefined ? '—' : (clock * 100).toFixed(0) + '%'}</dd>
          <dt>{tr('Main thread blocking')}</dt>
          <dd>{blocked === undefined ? '—' : blocked + '%'}</dd>
          <dt>{tr('Buffer underruns')}</dt>
          <dd>
            {underruns ?? '—'}
            {value.underrunMs ? ' · ' + value.underrunMs.toFixed(1) + ' ms' : ''}
          </dd>
          {value.baseMs != null && (
            <>
              <dt>{tr('Buffer')}</dt>
              <dd>{value.baseMs.toFixed(1)} ms</dd>
            </>
          )}
          {value.deviceMs != null && (
            <>
              <dt>{tr('Output latency')}</dt>
              <dd>{value.deviceMs.toFixed(1)} ms</dd>
            </>
          )}
          <dt>{tr('Callback gaps')}</dt>
          <dd>{protectedMode ? gaps : '—'}</dd>
          <dt>Δ PCM</dt>
          <dd>{protectedMode ? (value.spikes ?? 0) : '—'}</dd>
          <dt>{tr('Clock resyncs')}</dt>
          <dd>{protectedMode ? value.clockResyncs : '—'}</dd>
        </dl>
        {history.length > 0 && (
          <div>
            <small>
              AudioWorklet · {history.at(-1)?.hot} · {history.at(-1)?.budget}%
            </small>
            <svg viewBox="0 0 300 54" style={{ width: '100%', display: 'block' }} aria-label="AudioWorklet">
              <path d="M0 12h300" stroke="currentColor" strokeOpacity=".3" strokeDasharray="2 2" />
              {history.map(({ time, budget, hot, gap }, i) => (
                <rect
                  key={time}
                  x={3 * i}
                  width="2"
                  y={gap ? 1 : 51 - Math.min(50, 0.4 * budget)}
                  height={gap ? 51 : 1 + Math.min(50, 0.4 * budget)}
                  fill={gap || budget >= 100 ? '#e57641' : 'var(--blue)'}
                >
                  <title>
                    {(time - history[0].time).toFixed(1) +
                      's · ' +
                      hot +
                      ' · ' +
                      budget +
                      '%' +
                      (gap ? ' ⚠' : '')}
                  </title>
                </rect>
              ))}
            </svg>
          </div>
        )}
        {engine.performanceLog().incidents.length > 0 && (
          <details>
            <summary>
              {tr('Audio clock')} · {engine.performanceLog().incidents.length}{' '}
              {engine.performanceLog().economy ? '1×' : '4×'}
            </summary>
            {engine
              .performanceLog()
              .incidents.slice(-5)
              .map((item, i) => (
                <small key={i}>
                  {item.at.toFixed(2)} s · {item.lane} {item.stage} · {tr('Callback gaps')} {item.gaps} ·{' '}
                  {tr('Buffer underruns')} {item.underruns ?? '—'}
                  <br />
                </small>
              ))}
          </details>
        )}
        {engine.performanceLog().racks.length > 0 && (
          <details>
            <summary>AudioWorklet · ms</summary>
            {engine.performanceLog().racks.map((row) => (
              <div key={row.id}>
                <small>
                  {row.warning && <strong role="status">⚠ {row.warning.toUpperCase()} </strong>}
                  {row.name} · {row.budgetPct}% · {row.mean.toFixed(2)} ms · FX {row.latency} · ↶{' '}
                  {row.preRoll.toFixed(1)} s · {row.frozen ? '❄ ' : ''}
                  {row.id !== 'Master' && !row.frozen && (
                    <button
                      aria-pressed={row.pinned}
                      onClick={() => void engine.performanceAction('pin', row.id)}
                    >
                      {row.pinned ? '●' : '○'} Live
                    </button>
                  )}
                  {row.window && (
                    <span>
                      {' '}
                      · PCM p95 {row.window.p95.toFixed(1)} / p99 {row.window.p99.toFixed(1)} ms · Δ{' '}
                      {row.window.margin?.toFixed(0) ?? '—'} ms · +{row.window.prepare} · ⚠{' '}
                      {row.window.errors} ↻ {row.window.recovered} · +{row.window.aheadMs} /{' '}
                      {row.window.targetMs} ms · {(row.window.bytes / 1048576).toFixed(1)}
                      {' MiB · PCM ≤ '}
                      {row.window.maxSourceSeconds.toFixed(2)} s /{' '}
                      {(row.window.maxSourceBytes / 1048576).toFixed(1)} MiB{' '}
                    </span>
                  )}
                  {row.reason && row.id !== 'Master' && <span> ❄ {row.reason} </span>}
                  {row.errorDb != null ? ' Δ ' + row.errorDb.toFixed(1) + ' dB ' : ''}
                  {row.id !== 'Master' && !row.pinned && (
                    <button
                      onClick={() =>
                        void engine
                          .performanceAction(row.frozen ? 'restore' : 'freeze', row.id)
                          .then((ok) => setLat(ok ? '✓' : 'Unavailable'))
                          .catch((e) => setLat(String(e)))
                      }
                    >
                      {row.frozen ? tr('Restore') : tr('Freeze')}
                    </button>
                  )}
                  {row.stage || '—'} · μ {row.mean.toFixed(3)} · p95 {row.p95.toFixed(3)} / p99{' '}
                  {row.p99.toFixed(3)} · max {row.peak.toFixed(2)} ·{' '}
                  {row.invalid ? '⚠ ' + row.invalid : row.blocks}
                </small>
              </div>
            ))}
          </details>
        )}
        {streamed && (
          <small>
            {tr('Windows / late / errors')} · {streamed.windows} / {streamed.late} / {streamed.errors}
          </small>
        )}
        <details>
          <summary>{tr('Buffer & loopback')}</summary>
          <label>
            {tr('After reload')}{' '}
            <select
              defaultValue={bufferMode()}
              onChange={(e) => localStorage.setItem(modeKey, e.target.value)}
            >
              <option value="auto">{tr('Auto')}</option>
              <option value="live">{tr('Interactive')}</option>
              <option value="studio">{tr('Studio · 40 ms')}</option>
            </select>
          </label>
          <p>
            {tr(
              'Stop and connect a loopback cable. Sends a quiet pulse and reads the default input without saving audio.',
            )}
          </p>
          <button
            disabled={busy}
            onClick={async () => {
              wait(true)
              record(undefined)
              setLat('…')
              try {
                const m = await engine.measureLoopback()
                record(m?.ms)
                setLat(m ? m.ms + ' ms · ' + m.frames + ' frames' : tr('No reliable return'))
              } catch (err) {
                setLat(String(err))
              } finally {
                wait(false)
              }
            }}
          >
            {tr('Measure round trip')}
          </button>
          <output>{lat}</output>
          {measured != null && measured <= 500 && (
            <button
              onClick={() => {
                localStorage.setItem('wirelude.input.ms', String(Math.round(measured)))
                window.dispatchEvent(new Event('wirelude-input-offset'))
                record(undefined)
              }}
            >
              {tr('Input offset (ms)')} ← {Math.round(measured)}
            </button>
          )}
        </details>
        {warning && <strong role="status">{alert}</strong>}
        {mode === 'basic' && <strong>{basic}</strong>}
      </section>
    </>
  )
}

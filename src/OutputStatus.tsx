import { useEffect, useId, useState } from 'react'
import { ShieldCheck, TriangleAlert, Shield } from 'lucide-react'
import type { Engine } from './audio.ts'
import { translate as tr } from './i18n.ts'
import './output-status.css'

export function OutputStatus({ engine }: { engine: Engine }) {
  const [value, setValue] = useState(() => engine.getOutputStatus())
  const [blocked, setBlocked] = useState<number>()
  const id = useId()
  useEffect(() => {
    const intervals: PerformanceEntry[] = []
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
          <dd>{underruns ?? '—'}</dd>
          <dt>{tr('Callback gaps')}</dt>
          <dd>{protectedMode ? gaps : '—'}</dd>
          <dt>{tr('Clock resyncs')}</dt>
          <dd>{protectedMode ? value.clockResyncs : '—'}</dd>
        </dl>
        {warning && <strong role="status">{alert}</strong>}
        {mode === 'basic' && <strong>{basic}</strong>}
      </section>
    </>
  )
}

import { useEffect, useState } from 'react'
import { insertList, inspectInserts, ducking, compensate, printCheck } from './fx-review.ts'
import { word as w, title } from './StudioTools.tsx'
import type { DeskProps } from './Director.tsx'
export function InsertDesk({ p, run, stage, listen }: DeskProps) {
  const all = insertList(p)
  const [idx, select] = useState(0)
  const [info, show] = useState<Awaited<ReturnType<typeof inspectInserts>>>()
  const [print, report] = useState<Awaited<ReturnType<typeof printCheck>>>()
  useEffect(() => {
    show(undefined)
    report(undefined)
    select(0)
  }, [p])
  const fx = all[idx],
    pair = info?.preview
  return (
    <details className="wl-reading">
      <summary>
        {w('Insert comparison', '效果器对比')} · {w('Export check', '导出检查')}
      </summary>
      <div className="wl-row">
        <button
          onClick={() =>
            run(async () => {
              const q = ducking(p)
              await stage(q.edits, q.routes.join(' · ').slice(0, 78))
            })
          }
        >
          {w('Make room for drums & lead', '为鼓和主旋律动态避让')}
        </button>
        <button
          onClick={() =>
            run(async () => {
              report(undefined)
              report(await printCheck(p))
            })
          }
        >
          {w('Compare playback & export', '比较播放与导出')}
        </button>
      </div>
      {print && (
        <small>
          {print.pass ? '✓' : '⚠'} Δ RMS {print.delta.toFixed(2)} dB · Δ Peak {print.peak.toFixed(2)} dB ·{' '}
          {w('Residual', '残差')} {print.residual.toFixed(1)} dB · {print.worstAt.toFixed(3)}s ·{' '}
          {print.latency} samples · {print.rate} Hz
        </small>
      )}
      {fx && (
        <>
          <div className="wl-row">
            <select
              aria-label="Insert comparison"
              value={idx}
              onChange={(e) => {
                show(undefined)
                select(+e.target.value)
              }}
            >
              {all.map((f, j) => (
                <option key={j} value={j}>
                  {f.name} · {f.i + 1} · {title(f.fx.kind)}
                </option>
              ))}
            </select>
            <button onClick={() => run(async () => show(await inspectInserts(p, fx)))}>
              {w('Measure chain', '测量效果链')}
            </button>
          </div>
          {pair && (
            <div className="wl-row">
              <button onClick={() => listen(pair.dry)}>A · {w('Dry', '干声')}</button>
              <button onClick={() => listen(pair.wet)}>B · {w('Matched', '等响')}</button>
              <button onClick={() => listen(pair.key)}>
                {w('Detector', '检测源')} · {fx.detector ?? w('Self', '自身')}
              </button>
              <button
                disabled={Math.abs(pair.gainDb) > 18}
                onClick={() => run(() => stage(compensate(p, fx.id, fx.i, pair.gainDb), 'LUFS · ' + fx.name))}
              >
                {w('Compensate', '补偿')} {pair.gainDb.toFixed(2)} dB
              </button>
            </div>
          )}
          {info?.list.map((f) => (
            <small key={f.id + '/' + f.i}>
              {f.name} · {f.i + 1} {title(f.fx.kind)} · {f.detector ?? w('Self', '自身')} · RMS{' '}
              {f.input.rms.toFixed(1)} → {f.output.rms.toFixed(1)} dB · Δ {f.delta.toFixed(1)} dB · Peak{' '}
              {f.output.peak.toFixed(1)} dB · {f.frames} samples
            </small>
          ))}
        </>
      )}
    </details>
  )
}

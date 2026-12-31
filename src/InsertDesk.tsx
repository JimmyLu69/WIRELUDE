import { useEffect, useState } from 'react'
import { checkBar } from './spot-check.ts'
import { parametersText } from './slot-parameters.ts'
import {
  differenceSignal,
  insertList,
  soloMove,
  inspectInserts,
  maskingEQ,
  pairedExcerpt,
  ducking,
  compensate,
  printCheck,
} from './fx-review.ts'
import { word as w, title, Numeric } from './StudioTools.tsx'
import type { DeskProps } from './Director.tsx'
export function InsertDesk({ p, run, stage, listen }: DeskProps) {
  const all = insertList(p)
  const tracks = p.production?.timeline?.lanes.filter((l) => l.source !== 'group' && !l.frozen) ?? []
  const [id, setID] = useState('')
  const [bar, setBar] = useState(1)
  const [spot, setSpot] = useState<Awaited<ReturnType<typeof checkBar>>>()
  const chosen = tracks.find((l) => l.id === id) ?? tracks[0]
  const [idx, select] = useState(0)
  const [info, show] = useState<Awaited<ReturnType<typeof inspectInserts>>>()
  const [print, report] = useState<Awaited<ReturnType<typeof printCheck>>>()
  useEffect(() => {
    setSpot(undefined)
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
              const m = await maskingEQ(p)
              await stage(
                m.edits,
                (
                  'Dynamic EQ · ' +
                  m.detector +
                  ' → ' +
                  m.target +
                  ' · ' +
                  m.fx.frequency +
                  ' Hz @ ' +
                  m.hit.seconds.toFixed(2) +
                  ' s'
                ).slice(0, 78),
              )
            })
          }
        >
          {w('Locate masking & preview EQ', '定位遮蔽并试听动态 EQ')}
        </button>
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
      {chosen && (
        <div className="wl-row">
          <select
            aria-label="Source"
            value={chosen.id}
            onChange={(e) => {
              setSpot(undefined)
              setID(e.target.value)
            }}
          >
            {tracks.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} · {l.source}
              </option>
            ))}
          </select>
          <input
            aria-label="Bar"
            type="number"
            min={1}
            max={p.production?.timeline?.bars}
            value={bar}
            onChange={(e) => {
              setSpot(undefined)
              setBar(+e.target.value)
            }}
            style={{ width: '5em' }}
          />
          <button
            onClick={() =>
              run(async () => {
                setSpot(undefined)
                setSpot(await checkBar(p, chosen.id, bar))
              })
            }
          >
            {w('Dry', '干声')} · {w('Export check', '导出检查')}
          </button>
          {(['strip', 'sum', 'master'] as const).map((s) => (
            <button
              key={s}
              onClick={() =>
                run(async () => {
                  setSpot(undefined)
                  setSpot(await checkBar(p, chosen.id, bar, s))
                })
              }
            >
              {s === 'strip' ? w('Insert', '插入') : s === 'sum' ? 'Σ' : w('Master', '主输出')} ·{' '}
              {w('Export check', '导出检查')}
            </button>
          ))}
        </div>
      )}
      {spot && (
        <small>
          {spot.stage} · {spot.pass ? '✓' : '⚠'} {spot.full ? 'PCM' : '± PCM'} · {w('Residual', '残差')}{' '}
          {spot.residual.toFixed(1)} dB · Δ {spot.peak.toFixed(5)} ·{' '}
          {spot.first != null ? '⚠ ' + spot.first.toFixed(4) + 's' : '✓'} ·{' '}
          {spot.origin.map((h) => h.sample).join(' / ')}
        </small>
      )}
      {tracks.flatMap((l) =>
        (l.moves ?? []).map((m, i) => (
          <div className="wl-row" key={l.id + '-' + i}>
            <small>
              {l.name} · {m.part} {m.keys?.join('/')} · {m.from}–{m.to} · {m.kind}{' '}
              {m.slot != null ? '#' + (m.slot + 1) + ' ' + m.processor : ''}{' '}
              {m.settings
                ? parametersText(m.settings)
                : m.frequency
                  ? (m.startHz ? m.startHz + ' → ' : '') + m.frequency + ' Hz'
                  : '× ' + m.amount}
            </small>
            <button onClick={() => run(async () => listen(await soloMove(p, l.id, i)))}>{w('Listen')}</button>
            {m.frequency != null && (
              <Numeric
                name="Hz"
                value={m.frequency}
                min={20}
                max={20000}
                save={(frequency) => {
                  const value = structuredClone(p.production!)
                  value.timeline!.lanes.find((x) => x.id === l.id)!.moves![i].frequency = frequency
                  run(() => stage([{ op: 'production', value }], l.name + ' · Hz'))
                }}
              />
            )}
            {m.kind !== 'mute' && !m.frequency && (
              <Numeric
                name={m.kind}
                value={m.amount}
                min={m.kind === 'gain' ? -48 : m.kind === 'pan' || m.kind === 'width' ? -1 : 0}
                max={m.kind === 'gain' ? 18 : 1}
                save={(amount) => {
                  const value = structuredClone(p.production!)
                  value.timeline!.lanes.find((x) => x.id === l.id)!.moves![i].amount = amount
                  run(() => stage([{ op: 'production', value }], l.name + ' · ' + m.kind))
                }}
              />
            )}
            <button
              aria-label={'Remove ' + m.kind}
              onClick={() =>
                run(() => {
                  const value = structuredClone(p.production!)
                  value.timeline!.lanes.find((x) => x.id === l.id)!.moves!.splice(i, 1)
                  return stage([{ op: 'production', value }], l.name + ' · − ' + m.kind)
                })
              }
            >
              ×
            </button>
          </div>
        )),
      )}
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
              <button onClick={() => listen(pairedExcerpt(pair))}>{w('Play A then B', '连续听 A/B')}</button>
              <button onClick={() => listen(pair.dry)}>A · {w('Dry', '干声')}</button>
              <button onClick={() => listen(pair.wet)}>B · {w('Matched', '等响')}</button>
              <button onClick={() => listen(differenceSignal(pair))}>Δ · B − A</button>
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
          {pair && (
            <svg viewBox="0 0 360 90" width="100%" role="img" aria-label="Band energy change, dB">
              <path d="M0 39 H360" stroke="currentColor" opacity=".25" />
              {pair.bands.map(({ lo, hi, delta, key }, i) => {
                const h = Math.min(22, Math.abs(delta) * 3),
                  x = i * 45 + 22
                return (
                  <g key={lo}>
                    <title>
                      {lo}–{hi} Hz · Δ {delta.toFixed(2)} dB · {w('Detector', '检测源')} {key.toFixed(1)} dB
                    </title>
                    <rect
                      x={x - 14}
                      y={delta > 0 ? 39 - h : 39}
                      width={28}
                      height={Math.max(0.6, h)}
                      rx="2"
                      fill={delta > 0 ? '#d97c36' : 'var(--blue)'}
                    />
                    <text x={x} y={10} textAnchor="middle" fill="currentColor" fontSize="10">
                      {delta.toFixed(1)}
                    </text>
                    <text x={x} y={80} textAnchor="middle" fill="currentColor" fontSize="10">
                      {lo >= 1000 ? lo / 1000 + 'k' : lo}
                    </text>
                  </g>
                )
              })}
            </svg>
          )}
          {pair && (
            <div>
              <small>
                {w('Net gain reduction', '净增益衰减')} · {pair.reduction.max.toFixed(2)} {'dB @'}{' '}
                {pair.reduction.at.toFixed(2)} {'s · 25 ms RMS'}
              </small>
              <svg viewBox="0 0 360 50" width="100%" role="img" aria-label="Net gain reduction">
                <path d="M0 3H360M0 25H360M0 47H360" stroke="currentColor" opacity=".18" />
                <polyline
                  fill="none"
                  stroke="var(--blue)"
                  strokeWidth="1.8"
                  points={pair.reduction.values
                    .map(
                      (v, i, a) =>
                        (i * 360) / Math.max(1, a.length - 1) +
                        ',' +
                        (3 + (44 * v) / Math.max(6, pair.reduction.max)),
                    )
                    .join(' ')}
                />
              </svg>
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

import { useRef, useState, useEffect } from 'react'
import { Activity, ArrowRight, Download, Play, Square, TriangleAlert, Check } from 'lucide-react'
import { type Engine, encodeWav } from './audio'
import { translate as tr } from './i18n'
import { listenMix } from './mix-feedback'
import { download, msg } from './util'
import type { Edit, Project, TrackId } from './types'
import './mix-check.css'

type Result = Awaited<ReturnType<typeof listenMix>>
const fmt = (v: number | null) => (v == null ? '−∞' : v.toFixed(1))
const bands = ['0–60', '60–180', '180–500', '500–2k', '2–7k', '7–24k']
export function MixCheck({
  engine,
  project,
  comparison,
  disabled,
  master,
  propose,
}: {
  engine: Engine
  project: Project
  comparison?: Project
  disabled: boolean
  master: number
  propose: (edits: Edit[]) => Promise<void>
}) {
  const [target, setTarget] = useState(-16),
    [ceiling, setCeiling] = useState(-1.5)
  const [focus, setFocus] = useState<TrackId | ''>('')
  const [pass, setPass] = useState<number>(),
    [error, setError] = useState('')
  const [playing, setPlaying] = useState(''),
    [result, setResult] = useState<Result>()
  const cancel = useRef<() => void>(undefined),
    run = useRef<AbortController>(undefined)
  useEffect(
    () => () => {
      run.current?.abort()
      cancel.current?.()
    },
    [],
  )
  function reset() {
    cancel.current?.()
    setResult(undefined)
    setError('')
  }
  async function analyze() {
    reset()
    const ctrl = new AbortController()
    run.current = ctrl
    try {
      const r = await listenMix(
        project,
        {
          master,
          targetLufs: target,
          ceilingDb: ceiling,
          focus: focus || undefined,
          compareWith: comparison,
        },
        setPass,
        ctrl.signal,
      )
      if (!ctrl.signal.aborted) setResult(r)
    } catch (e) {
      if (!ctrl.signal.aborted) setError(msg(e))
    } finally {
      if (!ctrl.signal.aborted) setPass(undefined)
    }
  }
  function audition(ref: string, buf: AudioBuffer) {
    cancel.current?.()
    if (playing === ref) return
    setPlaying(ref)
    cancel.current = engine.audition(
      async () => buf,
      (err) => {
        setPlaying('')
        if (err) setError(msg(err))
      },
    )
  }
  const r = result?.report,
    busy = pass !== undefined
  const name = (id: string) =>
    (project.patch ? project.patch.nodes : project.tracks).find((n) => n.id === id)?.name ?? id
  return (
    <div className="mix-check">
      <fieldset disabled={busy}>
        {comparison ? (
          <strong>
            {tr('A · Original')} / {tr('B · Draft')}
          </strong>
        ) : (
          <>
            <label>
              {tr('Target')}
              <select
                value={target}
                onChange={(e) => {
                  reset()
                  setTarget(+e.target.value)
                }}
              >
                {[-23, -18, -16, -14, -12].map((v) => (
                  <option value={v} key={v}>
                    {v} LUFS
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr('Ceiling')}
              <select
                value={ceiling}
                onChange={(e) => {
                  reset()
                  setCeiling(+e.target.value)
                }}
              >
                {[-1.2, -1.5, -2, -3, -6].map((v) => (
                  <option value={v} key={v}>
                    {v} dBTP
                  </option>
                ))}
              </select>
            </label>
            {!project.patch && (
              <label>
                {tr('Focus')}
                <select
                  value={focus}
                  onChange={(e) => {
                    reset()
                    setFocus(e.target.value as TrackId | '')
                  }}
                >
                  <option value="">{tr('Off')}</option>
                  {project.tracks.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        <button type="button" disabled={!master} className={r ? '' : 'primary'} onClick={analyze}>
          <Activity size={15} />
          {tr('Analyze audio')}
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <div className="mix-standby" role="status">
          <progress />
          {tr('Rendering')} · {(pass ?? 0) + 1}
        </div>
      ) : !r || !result ? (
        <div className="mix-standby">
          <Activity size={28} />
          {!master
            ? tr('Master mute')
            : comparison
              ? tr('Match level')
              : tr('Render, adjust and measure again. No changes are saved.')}
        </div>
      ) : (
        <>
          <div className="mix-line">
            <b>
              {comparison ? (
                r.pair ? (
                  tr('Match level')
                ) : (
                  tr('No measurable signal')
                )
              ) : r.pair ? (
                <>
                  <Check size={16} />
                  {tr('Verified draft')}
                </>
              ) : r.outcome === 'silent' ? (
                tr('No measurable signal')
              ) : (
                tr('No changes in this version.')
              )}
            </b>
            <small dir="ltr">
              {r.before.seconds} s · 48 kHz · {Math.round(100 * master)}%
            </small>
          </div>
          {r.warnings.includes('output-hard-clip-enabled') && (
            <div className="mix-hot">
              <TriangleAlert size={15} />
              {tr('Output clipping is enabled. Automatic gain is off.')}
            </div>
          )}
          {r.warnings.includes('overload-before-limiter') && (
            <div className="mix-hot">
              <TriangleAlert size={15} />
              {tr('Lower the master level')}
            </div>
          )}
          <div className="mix-data">
            {(
              [
                ['LUFS', 'integratedLufs', 'LUFS'],
                [tr('True peak'), 'truePeakDbtp', 'dBTP'],
                [tr('Input peak'), 'inputPeakDbtp', 'dBTP'],
                [tr('Gain reduction'), 'limiterReductionDb', 'dB'],
                [tr('Crest factor'), 'crestDb', 'dB'],
                [tr('Overload frames'), 'overloadFrames', ''],
              ] as const
            ).map(([label, k, unit]) => (
              <div key={k}>
                <small>
                  {label} {unit && unit !== label ? ' · ' + unit : ''}
                </small>
                <div dir="ltr">
                  <span className={k === 'overloadFrames' && r.before[k] ? 'mix-hot' : ''}>
                    {k === 'overloadFrames' ? r.before[k] : fmt(r.before[k])}
                  </span>
                  {(comparison || r.pair) && (
                    <>
                      <ArrowRight size={13} />
                      <strong>{k === 'overloadFrames' ? r.after[k] : fmt(r.after[k])}</strong>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
          {(r.before.overloadFrames > 0 || r.before.flatTopRuns > 0) && (
            <div className="mix-hot">
              <TriangleAlert size={15} /> {tr('Input peak')} · {r.before.peakSeconds} s · {tr('Flat tops')} ×{' '}
              {r.before.flatTopRuns}
            </div>
          )}
          <div className="mix-line">
            <b>{tr('Spectrum · Hz')}</b>
            <small>
              {tr('Original')} {r.pair ? ' / ' + tr('Draft') : ''} · %
            </small>
          </div>
          <div className="mix-freq" dir="ltr">
            {r.before.bands.map((band, i) => (
              <div key={band.low}>
                <div>
                  <i style={{ height: Math.sqrt(band.percent) * 10 + '%' }} />
                  {r.pair && <i style={{ height: Math.sqrt(r.after.bands[i].percent) * 10 + '%' }} />}
                </div>
                <small>{bands[i]}</small>
                <span>
                  {band.percent.toFixed(1)}
                  {r.pair ? ' / ' + r.after.bands[i].percent.toFixed(1) : ''}
                </span>
              </div>
            ))}
          </div>
          {r.conflicts.length > 0 && (
            <details open>
              <summary>
                {tr('Possible masking')} · {r.conflicts.length}
              </summary>
              {r.conflicts.map((c) => (
                <div key={JSON.stringify([c.a, c.b])} className="mix-line">
                  <span>
                    {name(c.a)} × {name(c.b)}
                  </span>
                  <small dir="ltr">
                    {c.hz} Hz · {c.seconds} s · {c.overlapPct}%
                    {r.pair &&
                      ' → ' +
                        (r.afterConflicts.find((n) => n.a === c.a && n.b === c.b)?.overlapPct ?? '—') +
                        '%'}
                  </small>
                </div>
              ))}
            </details>
          )}
          {r.edits.length > 0 && (
            <div className="mix-edits">
              {r.edits.map((e) =>
                e.op === 'track' ? (
                  <span key={e.track}>
                    {name(e.track)} · {Math.round(e.set.volume! * 1000) / 10}%
                  </span>
                ) : e.op === 'module' ? (
                  <span key={e.id}>
                    {name(e.id)} · ×{e.set.gain.toFixed(3)}
                  </span>
                ) : null,
              )}
            </div>
          )}
          <div className="mix-actions">
            {(
              [
                ['A', result.a],
                ['B', result.b],
              ] as const
            ).map(
              ([ref, buf]) =>
                buf && (
                  <div key={ref}>
                    <button aria-pressed={playing === ref} onClick={() => audition(ref, buf)}>
                      {playing === ref ? <Square size={13} /> : <Play size={13} />}
                      {ref}
                    </button>
                    <button
                      title={tr('Export') + ' ' + ref}
                      onClick={() => download(encodeWav(buf), 'WIRELUDE-' + ref + '.wav')}
                    >
                      <Download size={14} />
                    </button>
                  </div>
                ),
            )}
            {r.pair && <small>{r.pair.matchedLufs} LUFS</small>}
            <button
              title={tr('Export') + ' JSON'}
              onClick={() =>
                download(
                  new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }),
                  'WIRELUDE-mix.json',
                )
              }
            >
              <Download size={14} />
              JSON
            </button>
            {r.pair && !comparison && (
              <button className="primary" disabled={disabled} onClick={() => void propose(r.edits)}>
                {tr('Stage draft')}
                <ArrowRight size={15} />
              </button>
            )}
          </div>
          {r.pair && !comparison && disabled && <small>{tr('Review the current draft first.')}</small>}
        </>
      )}
    </div>
  )
}

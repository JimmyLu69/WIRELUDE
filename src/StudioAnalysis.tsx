import { ReferenceTrial } from './ReferenceTrial.tsx'
import { InsertDesk } from './InsertDesk.tsx'
import { useState, useEffect, useRef } from 'react'
import { Play, Check, Download, AudioLines } from 'lucide-react'
import { type Engine, encodeTake, encodeWav, exportWav } from './audio.ts'
import type { Project, Edit } from './types.ts'
import { download } from './util.ts'
import { word as w, Numeric } from './StudioTools.tsx'
import {
  mixLab,
  diagnoseProject,
  referenceProfile,
  labReport,
  type MixStyle,
  type LabResult,
} from './mix-lab.ts'
import { alignPhase } from './production-fx.ts'
import { designSound } from './design.ts'
import { applyEdits } from './core.ts'
import { renderSong } from './song-render.ts'
type Props = {
  p: Project
  master: number
  engine: Engine
  run: (job: () => Promise<void>) => void
  stage: (edits: Edit[], name: string) => Promise<void>
  listen: (buf: AudioBuffer) => void
}
const prefKey = 'wirelude.mix.v1'
type Rating = Partial<Record<MixStyle, number>>
function preferences(): Rating {
  try {
    return JSON.parse(localStorage.getItem(prefKey) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
const audio = async (file: Blob) =>
  new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer())
const labels = { clear: '清晰', warm: '温暖', punch: '冲击力' }
export function StudioMix({ p, master, run, stage, listen }: Props) {
  const [reference, source] = useState<AudioBuffer>()
  const [ref, refSet] = useState<ReturnType<typeof referenceProfile>>()
  const [pref, rate] = useState<Rating>(preferences)
  const [result, show] = useState<LabResult>()
  const [target, goal] = useState(-16),
    [ceiling, set] = useState(-2)
  const [text, type] = useState(''),
    [track, select] = useState<'lead' | 'pad' | 'bass'>('lead'),
    [status, report] = useState('')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const preferred = Object.entries(pref).sort((a, b) => b[1] - a[1])[0]?.[0] as MixStyle | undefined
  const name = (s: MixStyle) => w(s[0].toUpperCase() + s.slice(1), labels[s])
  function remember(next: Rating) {
    rate(next)
    try {
      localStorage.setItem(prefKey, JSON.stringify(next))
    } catch {}
  }
  return (
    <div className="wl-page">
      <section>
        <h3>{w('Mix lab', '自动混音')}</h3>
        <InsertDesk {...{ p, run, stage, listen }} />
        {reference && <ReferenceTrial {...{ p, listen, run, source: reference }} />}
        <div className="wl-row">
          <Numeric
            name="LUFS"
            min={-30}
            max={-10}
            value={target}
            save={(v) => {
              goal(v)
              show(undefined)
            }}
          />
          <Numeric
            name="dBTP"
            min={-9}
            max={-1.2}
            value={ceiling}
            save={(v) => {
              set(v)
              show(undefined)
            }}
          />
          <label className="wl-file">
            {w('Reference audio', '参考音频')}
            <input
              hidden
              type="file"
              accept="audio/*"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file)
                  run(async () => {
                    const a = await audio(file)
                    if (a.duration > 300) throw Error('Use a reference up to five minutes')
                    const r = referenceProfile(a)
                    source(a)
                    refSet(r)
                    goal(Math.min(-10, Math.max(-30, +r.lufs.toFixed(1))))
                    show(undefined)
                  })
                e.target.value = ''
              }}
            />
          </label>
          <button
            className="primary"
            onClick={() =>
              run(async () => {
                abort.current = new AbortController()
                try {
                  show(
                    await mixLab(
                      p,
                      { reference: ref, preferred, master, target, ceiling },
                      report,
                      abort.current.signal,
                    ),
                  )
                } finally {
                  report('')
                }
              })
            }
          >
            <AudioLines size={15} />
            {w('Compare three mixes', '比较三种混音')}
          </button>
          {status && (
            <button onClick={() => abort.current?.abort()}>
              {w('Cancel')} · {status}
            </button>
          )}
        </div>
        {ref && (
          <p>
            {w('Reference')} · {ref.lufs.toFixed(2)} LUFS · {ref.peak.toFixed(2)} dBTP ·{' '}
            {ref.bands.join(' / ')} %{' '}
            <button
              onClick={() => download(new Blob([JSON.stringify(ref, null, 2)]), 'reference-profile.json')}
            >
              JSON
            </button>
            <button
              onClick={() => {
                source(undefined)
                refSet(undefined)
                show(undefined)
              }}
            >
              {w('Remove')}
            </button>
          </p>
        )}
        {preferred && (
          <p>
            {w('Local preference', '本地偏好')} · {name(preferred)}{' '}
            <button onClick={() => remember({})}>{w('Reset')}</button>
          </p>
        )}
        {result ? (
          <>
            <div className="wl-row">
              <button onClick={() => listen(result.original)}>
                <Play size={13} />
                {w('Original')}
              </button>
              <small>
                {w('Matched loudness', '等响试听')} · {result.matched.toFixed(1)} LUFS
              </small>
              <button
                onClick={() =>
                  download(new Blob([JSON.stringify(labReport(result), null, 2)]), 'mix-report.json')
                }
              >
                JSON
              </button>
            </div>
            <div className="wl-mixes">
              {result.variants.map((v) => (
                <article key={v.style}>
                  <h4>{name(v.style)}</h4>
                  <strong>{v.metrics.integratedLufs} LUFS</strong>
                  <p>
                    {v.metrics.inputPeakDbtp} dBTP · {v.passes} ×
                  </p>
                  <div className="wl-bands">
                    {v.metrics.bands.map((b, i) => (
                      <div key={b.low} title={b.low + ' Hz · ' + b.percent + '%'}>
                        <i style={{ height: Math.sqrt(b.percent) * 9 + '%' }} />
                        <b
                          style={{
                            bottom: Math.sqrt(ref?.bands[i] ?? result.before.bands[i].percent) * 9 + '%',
                          }}
                        />
                      </div>
                    ))}
                  </div>
                  <p>{v.verified ? w('Within limits', '通过峰值检查') : w('Above target', '超出目标范围')}</p>
                  <div className="wl-row">
                    <button onClick={() => listen(v.audio)}>
                      <Play size={13} />
                      {w('Listen')}
                    </button>
                    <button
                      title={w('Download')}
                      onClick={() => download(encodeWav(v.audio), v.style + '.wav')}
                    >
                      <Download size={14} />
                    </button>
                    <button onClick={() => remember({ ...pref, [v.style]: (pref[v.style] ?? 0) + 1 })}>
                      {'♡ ' + (pref[v.style] ?? 0)}
                    </button>
                    <button
                      disabled={!v.verified}
                      onClick={() =>
                        run(async () => {
                          await stage(v.edits, name(v.style))
                          remember({ ...pref, [v.style]: (pref[v.style] ?? 0) + 1 })
                        })
                      }
                    >
                      <Check size={14} />
                      {w('Propose', '放入草稿')}
                    </button>
                  </div>
                </article>
              ))}
            </div>
            {result.sources.conflicts.map((c) => (
              <p key={c.a + c.b}>
                {c.a} × {c.b} · {c.hz} Hz · {c.overlapPct}% · {c.seconds} s
              </p>
            ))}
          </>
        ) : (
          <p>
            {w(
              'Check the original, compare three matching levels and keep the take you prefer.',
              '测量当前工程，等响试听三个候选。星标偏好只保存在本机。',
            )}
          </p>
        )}
      </section>
      <section>
        <h3>{w('Sound design', '音色设计')}</h3>
        <div className="wl-row">
          <select value={track} onChange={(e) => select(e.target.value as typeof track)}>
            {p.tracks.slice(1).map((t) => (
              <option value={t.id} key={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <input
            value={text}
            placeholder={w('Warm, wide pad', '温暖、宽阔的氛围铺底')}
            onChange={(e) => type(e.target.value)}
          />
          <button
            onClick={() =>
              run(async () => {
                const q = applyEdits(p, designSound(p, track, text || 'warm wide pad'))
                listen(await renderSong(q))
              })
            }
          >
            {w('Listen')}
          </button>
          <button
            onClick={() =>
              run(() => stage(designSound(p, track, text || 'warm wide pad'), text || 'Sound design'))
            }
          >
            {w('Propose', '放入草稿')}
          </button>
        </div>
      </section>
    </div>
  )
}
export function StudioDiagnostics({ p, engine, master, run, stage, listen }: Props) {
  const [report, set] = useState<Awaited<ReturnType<typeof diagnoseProject>>>()
  const [meter, sample] = useState(engine.getOutputStatus())
  const [armed, arm] = useState(false),
    [clip, capture] = useState<{ audio: AudioBuffer; step: number }>()
  const [compare, diff] = useState('')
  const [series, history] = useState<number[]>([])
  useEffect(() => {
    const t = setInterval(() => {
      const reading = engine.getOutputStatus()
      sample(reading)
      history((current) => [...current.slice(-119), reading.truePeak])
    }, 125)
    return () => {
      clearInterval(t)
      try {
        engine.captureMonitor('disarm')
      } catch {}
    }
  }, [engine])
  return (
    <div className="wl-page">
      <section>
        <h3>{w('Live monitor', '实时监听')}</h3>
        <div className="wl-trace" aria-label={w('Before limiting')}>
          <svg viewBox="0 0 720 112" preserveAspectRatio="none" aria-hidden="true">
            {[0, -12, -24, -36, -48].map((db) => (
              <path
                key={db}
                d={'M0 ' + (8 - db * 2) + 'h720'}
                stroke={db === 0 ? 'var(--warning)' : 'currentColor'}
                opacity={db === 0 ? 0.6 : 0.14}
                strokeDasharray="2 4"
              />
            ))}
            {series.map((peak, i) => {
              const db = 20 * Math.log10(Math.max(0.00398, peak))
              const y = Math.max(0, Math.min(104, 8 - 2 * db))
              return (
                <rect
                  key={i}
                  x={(i + 120 - series.length) * 6}
                  y={y}
                  width={4}
                  height={105 - y}
                  rx={1.6}
                  fill={db >= 0 ? 'var(--warning)' : db >= -2 ? '#e89419' : 'var(--blue)'}
                />
              )
            })}
          </svg>
          <div>
            {[0, -12, -24, -36, -48].map((db) => (
              <small key={db}>{db}</small>
            ))}
          </div>
        </div>
        <div className="wl-kpi">
          {[
            [
              w('Before limiting'),
              meter.truePeak ? (20 * Math.log10(meter.truePeak)).toFixed(2) + ' dBTP' : '—',
            ],
            [w('Gain reduction'), meter.reductionDb.toFixed(1) + ' dB'],
            [w('Buffer underruns'), meter.underruns ?? '—'],
            [w('Callback gaps'), meter.gaps],
            [w('Clock resyncs'), meter.clockResyncs],
          ].map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        <p>
          {w(
            'Start playback, then arm to keep one second before and after a monitor incident. Only the internal mix is captured.',
            '先播放再开启。出现异常时截取前后各一秒的内部混音。',
          )}
        </p>
        <div className="wl-row">
          <button
            className={armed ? 'selected' : ''}
            onClick={() =>
              run(async () => {
                engine.captureMonitor(armed ? 'disarm' : 'arm', (audio, step) => {
                  capture({ audio, step })
                  arm(false)
                })
                arm(!armed)
              })
            }
          >
            {armed ? w('Disarm', '关闭捕获') : w('Capture faults', '捕获异常')}
          </button>
          <button disabled={!armed} onClick={() => engine.captureMonitor('save')}>
            {w('Save last 2 s', '截取最近两秒')}
          </button>
          {clip && (
            <>
              <button onClick={() => listen(clip.audio)}>{w('Listen')}</button>
              <button onClick={() => download(encodeTake(clip.audio), 'monitor.wav')}>WAV</button>
              <button
                onClick={() =>
                  run(async () => {
                    const ref = await audio(await exportWav(p, master)),
                      a = clip.audio.getChannelData(0),
                      b = ref.getChannelData(0),
                      x = new Float32Array(a.length)
                    const end = Math.round(((clip.step * 15) / p.bpm) * ref.sampleRate)
                    for (let i = 0; i < a.length; i++)
                      x[i] =
                        b[
                          (((end + Math.round(((i - a.length) * ref.sampleRate) / clip.audio.sampleRate)) %
                            b.length) +
                            b.length) %
                            b.length
                        ]
                    const check = alignPhase(x, a, clip.audio.sampleRate)
                    diff(
                      w('Correlation', '相关度') +
                        ' ' +
                        check.correlation.toFixed(3) +
                        ' · ' +
                        check.delay.toFixed(2) +
                        ' ms',
                    )
                  })
                }
              >
                {w('Compare render', '对比离线渲染')}
              </button>
            </>
          )}
          <label className="wl-file">
            {w('Load loopback', '载入回环录音')}
            <input
              hidden
              type="file"
              accept="audio/*"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file)
                  run(async () => {
                    const r = await audio(file),
                      ref = await audio(await exportWav(p, master)),
                      a = alignPhase(ref.getChannelData(0), r.getChannelData(0), 48000)
                    diff(
                      w('Correlation', '相关度') +
                        ' ' +
                        a.correlation.toFixed(3) +
                        ' · ' +
                        a.delay.toFixed(2) +
                        ' ms · ' +
                        (r.duration - ref.duration).toFixed(3) +
                        ' s',
                    )
                  })
              }}
            />
          </label>
        </div>
        {compare && <p>{compare}</p>}
      </section>
      <section>
        <div className="wl-row">
          <h3>{w('Signal chain', '信号链诊断')}</h3>
          <button className="primary" onClick={() => run(async () => set(await diagnoseProject(p)))}>
            {w('Scan outputs', '扫描所有输出')}
          </button>
          <button onClick={() => run(async () => set(await diagnoseProject(p, true)))}>
            {w('Profile signal paths', '分析各路径耗时')}
          </button>
          {report && (
            <button onClick={() => download(new Blob([JSON.stringify(report, null, 2)]), 'diagnostics.json')}>
              JSON
            </button>
          )}
          {report?.fixes.length ? (
            <button onClick={() => run(() => stage(report.fixes, 'Output repair'))}>
              {w('Propose', '放入草稿')}
            </button>
          ) : null}
        </div>
        {report && (
          <>
            <p>
              {report.first
                ? w('First overload', '首次过载') + ' · ' + report.first
                : w('No overload found', '未发现过载')}{' '}
              · {report.ms} ms
            </p>
            <div className="wl-table">
              <table>
                <thead>
                  <tr>
                    {['Source', 'Peak', 'Clipped', 'Invalid', 'Time', 'Render ms'].map((k) => (
                      <th key={k}>{w(k)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r, i) => (
                    <tr key={i} className={r.invalid || r.clipped ? 'danger' : ''}>
                      <td>{r.id}</td>
                      <td>{r.peak ? (20 * Math.log10(r.peak)).toFixed(2) : '—'}</td>
                      <td>{r.clipped}</td>
                      <td>{r.invalid}</td>
                      <td>{r.firstSeconds?.toFixed(3) ?? '—'}</td>
                      <td>{r.renderMs || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!!report.profiles.length && (
              <details open>
                <summary>{w('Offline path timing', '离线路径耗时')}</summary>
                <p>
                  {w(
                    'Includes all upstream modules. Percentage of playback time.',
                    '包含全部上游模块，百分比为渲染时间占播放时长的比例。',
                  )}
                </p>
                {report.profiles.map((row) => (
                  <p key={row.id}>
                    {row.id} · {row.wallMs}
                    {' ms / '}
                    {row.seconds.toFixed(2)}
                    {' s · '}
                    {row.realtimePct}%
                  </p>
                ))}
              </details>
            )}
            {!!report.unavailable.length && (
              <p>
                {w('Unavailable')} · {report.unavailable.join(' · ')}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  )
}

import { useState, useEffect, useRef } from 'react'
import { audioOpinion, auditionPlan, checkRepair, type Listening } from './ear.ts'
import { actionLabel, briefHelp } from './plain-brief.ts'
import { getLanguage } from './i18n.ts'
import { word as w } from './StudioTools.tsx'
import { renderSong } from './song-render.ts'
import { applyEdits } from './core.ts'
import { grid, levels } from './deck.ts'
import { previewPlan } from './arrange.ts'
import { download } from './util.ts'
import type { Edit, Project } from './types.ts'
export type DeskProps = {
  p: Project
  stage: (e: Edit[], label: string) => Promise<void>
  listen: (b: AudioBuffer) => void
  run: (fn: () => Promise<void>) => void
}
function Readout({ r }: { r: Listening }) {
  return (
    <div className="wl-reading">
      <b>
        {r.lufs} LUFS · {r.peak} dBTP
      </b>
      <small>
        {w('Stereo', '立体声')} {r.sidePct}% · ρ {r.correlation} · {w('Late energy', '后段能量')}{' '}
        {r.latePct ?? '—'}% · {w('Kick + bass', '底鼓和贝斯')} {r.kickBassPct ?? '—'}% ·{' '}
        {w('Chorus lift', '副歌提升')} {r.chorusLift ?? '—'} dB
      </small>
      <small>
        {w('Band energy', '频段能量')} · {r.bands.join(' / ')} % ·{' '}
        {r.sections.map((x) => x.name + ' ' + x.db + ' dB').join(' · ')}
      </small>
      {r.playability
        ?.filter((v) => v.recording)
        .map((v) => (
          <small key={v.id}>
            {v.source}
            {' · Δ MIDI '}
            {v.maxShift ?? '—'} · {w('Velocity layers', '力度层')} ×{v.recording!.layers} {'· RR '}
            {v.recording!.alternate ? '✓' : '—'}
          </small>
        ))}
      {r.playability
        ?.filter((v) => v.range + v.hands + v.breath + v.technique > 0)
        .map((v) => (
          <small key={v.id}>
            ⚠ {v.source} · {w('Range', '音域')} {v.range} · {w('Fingering', '指法')} {v.hands} ·{' '}
            {w('Breath', '换气')} {v.breath} · {w('Articulation', '演奏法')} {v.technique}
          </small>
        ))}
      <small>
        {w('Measured stems', '已分析分轨')} · {r.coverage.measured.join(' / ') || '—'}
      </small>
      {!!r.coverage.omitted.length && (
        <small>
          {w('Not measured', '未测量')} · {r.coverage.omitted.join(' / ')}
        </small>
      )}
      {!!r.coverage.silent.length && (
        <small>
          {w('Silent', '静音')} · {r.coverage.silent.join(' / ')}
        </small>
      )}
      {r.mask && (
        <small>
          {w('Masking risk', '遮蔽风险')} · {r.mask.a} × {r.mask.b} · {r.mask.hz} Hz · {r.mask.seconds}s ·{' '}
          {r.mask.overlapPct}%
        </small>
      )}
      <div className="wl-energy" dir="ltr">
        {r.bars.slice(0, 128).map((v, i) => (
          <i
            key={i}
            title={i + 1 + ' · ' + v + ' dB'}
            style={{ height: Math.max(2, Math.min(100, ((v + 54) * 100) / 54)) + '%' }}
          />
        ))}
      </div>
    </div>
  )
}
import { parametersText } from './slot-parameters.ts'
export function Director({ p, idea: input, stage, run, listen }: DeskProps & { idea: string }) {
  const [target, choose] = useState('')
  useEffect(() => choose(''), [input, p])
  const idea = target ? '@[' + target + '] ' + input : input
  const [trials, put] = useState<Awaited<ReturnType<typeof auditionPlan>>>([])
  const [check, set] = useState<Awaited<ReturnType<typeof checkRepair>>>()
  const [model, selectModel] = useState('')
  const [style, enable] = useState(false),
    [url, endpoint] = useState(''),
    [key, password] = useState(''),
    [advice, comment] = useState('')
  const generation = useRef(0)
  useEffect(() => {
    generation.current++
    put([])
    pair(undefined)
    set(undefined)
  }, [idea, style, p])
  function describe() {
    try {
      return previewPlan(p, idea)
        .map((o) =>
          [
            o.request,
            o.firstBar + '–' + o.lastBar,
            o.targetLane ? p.production?.timeline?.lanes.find((l) => l.id === o.targetLane)?.name : '',
            o.protectedBars?.length ? '🔒 ' + o.protectedBars.join(', ') : '',
            o.parts?.join(' + '),
            o.mixer
              ? o.mixer.kind +
                ' ' +
                (o.mixer.settings
                  ? parametersText(o.mixer.settings)
                  : o.mixer.frequency
                    ? (o.mixer.startHz ? o.mixer.startHz + ' → ' : '') + o.mixer.frequency + ' Hz'
                    : o.mixer.amount)
              : actionLabel(o, getLanguage() === 'zh-Hans'),
            o.gainDb != null ? o.gainDb + ' dB' : '',
            o.exclude?.length ? '🔒 ' + o.exclude.join(', ') : '',
            o.protectedKeys?.length ? '🔒 MIDI ' + o.protectedKeys.join(', ') : '',
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .join(' → ')
    } catch (e) {
      return briefHelp((e as Error).message, getLanguage() === 'zh-Hans')
    }
  }
  const [matched, pair] = useState<{ project: Project; buffers: AudioBuffer[] }>()
  async function compare(q: Project, index: number, focus?: number, end?: number) {
    let buffers = matched?.project === q ? matched.buffers : undefined
    if (!buffers) {
      buffers = [await renderSong(p), await renderSong(q)]
      const gain = levels(buffers)
      buffers.forEach((b, i) => {
        for (let c = 0; c < 2; c++) {
          const x = b.getChannelData(c)
          for (let j = 0; j < x.length; j++) x[j] *= gain[i]
        }
      })
      pair({ project: q, buffers })
    }
    const b = buffers[index]
    if (focus != null) {
      const start = Math.max(0, Math.floor((end != null ? focus : focus - 0.35) * b.sampleRate))
      const n = Math.min(b.length - start, Math.floor(b.sampleRate * (end != null ? end - focus : 5)))
      const excerpt = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: b.sampleRate })
      for (let c = 0; c < 2; c++) {
        const x = excerpt.getChannelData(c)
        x.set(b.getChannelData(c).subarray(start, start + n))
        for (let i = 0; i < Math.min(240, n); i++) {
          x[i] *= i / 240
          x[n - 1 - i] *= i / 240
        }
      }
      return listen(excerpt)
    }
    listen(b)
  }
  return (
    <details className="wl-duet wl-deck">
      <summary>
        {w('Music director', '音乐总监')} · {w('Listen & repair', '听评与修复')}
      </summary>
      <p>
        {w(
          'Use the brief above. Each take is rendered and measured before review.',
          '使用上方指令，先渲染与测量每个候选，再送审。',
        )}
      </p>
      {target && idea.trim() && <small>{describe()}</small>}
      {input.trim() &&
        !/[,，。;；\n]/.test(input) &&
        p.production?.timeline?.lanes.some((l) => !['mix', 'group'].includes(l.source)) && (
          <label>
            {w('Sources', '声部')}{' '}
            <select value={target} onChange={(e) => choose(e.target.value)}>
              <option value="">—</option>
              {p.production.timeline.lanes
                .filter((l) => !['mix', 'group'].includes(l.source))
                .map((l) => (
                  <option key={l.id} value={l.id} disabled={l.locked || !!l.frozen}>
                    {l.name} · {l.source}
                  </option>
                ))}
            </select>
          </label>
        )}
      <div className="wl-row">
        <button
          className="primary"
          disabled={!idea.trim() && !!target}
          onClick={() =>
            run(async () => {
              put([])
              const request = generation.current
              const next = await auditionPlan(p, idea.trim() || 'auto', style).catch((e) => {
                throw Error(briefHelp((e as Error).message, getLanguage() === 'zh-Hans'))
              })
              if (request === generation.current) put(next)
            })
          }
        >
          {idea.trim() ? w('Measure arrangements', '测量编曲方案') : w('Auto arrange', '自动创作')}
        </button>
        <label>
          <input type="checkbox" checked={style} onChange={(e) => enable(e.target.checked)} />
          {w('Whole song only · tone, FX and automation', '仅全曲指令 · 音色、效果与自动化')}
        </label>
        <button
          onClick={() =>
            run(async () => {
              set(undefined)
              const request = generation.current
              const next = await checkRepair(p)
              if (request === generation.current) set(next)
            })
          }
        >
          {w('Check & remeasure', '检查并复测')}
        </button>
      </div>
      {trials.map((t, i) => (
        <article key={i}>
          <div className="wl-row">
            <strong>
              {'ABC'[i]} · Δ {t.difference} LU
            </strong>
            <button onClick={() => run(async () => listen(await renderSong(t.project)))}>
              {w('Listen')}
            </button>
            <button onClick={() => run(() => stage(t.edits, idea.slice(0, 78)))}>
              {w('Review', '审阅')}
            </button>
          </div>
          <div className="wl-row">
            {[0, 1].map((k) => (
              <button key={k} onClick={() => run(() => compare(t.project, k))}>
                {k ? 'B' : 'A'} · LUFS
              </button>
            ))}
            <small>
              {i === 0 ? '★ ' : ''}
              {w('Sources', '声部')} {t.report.sources} · Δ {t.scoreChange}{' '}
              {t.preference ? ' · ♡ ' + t.preference : ''} · ✓ {t.verified.clauses} · 🔒{' '}
              {t.verified.protectedChanges}
            </small>
          </div>
          {t.rounds.map((step, j) => (
            <small key={j}>
              {j + 1} · {step.label} · Δ {step.scoreChange} · {step.report.peak} dBTP{' '}
              {step.improved ? '✓' : '×'}
            </small>
          ))}
          <div className="wl-reading">
            <b>
              {w('Intent', '指令')} {t.evidence.compliance}% · {w('Phrasing', '乐句')} {t.evidence.craft} ·{' '}
              {w('Mix', '混音')} {t.evidence.mix} · ♡ {t.preference}
            </b>
            <small>
              {w('Heuristic scores · compare by ear', '启发式评分 · 请试听确认')} ·{' '}
              {t.evidence.features.join(' / ')}
            </small>
            {t.evidence.quality.melody.themes.map((x) => {
              const [id, part] = x.id.split('/')
              const lane = p.production?.timeline?.lanes.find((l) => l.id === id)
              const name = lane ? [lane.name, part].filter(Boolean).join(' / ') : x.id
              const pct = (v: number | null) => (v == null ? '—' : v + '%')
              return (
                <small key={x.id}>
                  {name} · {x.checked}/{x.total} ({pct(x.coveragePct)}) ·{' '}
                  {x.partial
                    ? w('Not measured', '未测量')
                    : [
                        w('Exact notes', '原音符保留') + ' ' + pct(x.retained),
                        '+' + x.added + ' / −' + x.removed + ' · F1 ' + pct(x.noteF1Pct),
                        'Δ ♩ ' + x.densityChangePct + '%',
                        w('Rhythm match', '节奏保留') + ' ' + pct(x.rhythmPct),
                        w('Interval match', '音程保留') + ' ' + pct(x.intervalPct),
                      ].join(' · ')}
                </small>
              )
            })}
            <small>
              {w('Phrasing', '乐句')} · ↘ {t.evidence.quality.melody.resolved}/
              {t.evidence.quality.melody.tones} · Δ {t.evidence.quality.form.contrast} ·{' '}
              {w('Articulation', '演奏法')} ⚠ {t.evidence.quality.performance.flags}/
              {t.evidence.quality.performance.checked} · A/B n=
              {t.evidence.quality.human.n}
            </small>
            {t.automatic && (
              <small>
                {t.automatic.focus?.code} · {t.automatic.brief}
              </small>
            )}
            <small>
              {t.evidence.reading.context.sections
                .map((s) => s.section + ' ' + s.occurrence + ' · ' + s.character)
                .join(' → ')}{' '}
              · ♫ ×{t.evidence.reading.context.repeats}
            </small>
            {t.report.stereoAdvice.map((h) => (
              <small key={h.code}>{h.advice}</small>
            ))}
            {t.evidence.clauses.map((c, j) => (
              <div className="wl-row" key={j}>
                <small>
                  {c.request} · {c.from}–{c.to} · {c.action} · Δ {c.notesDelta} MIDI · {c.focus.chord}{' '}
                  {c.focus.cadence} · {c.focus.seconds}s{' '}
                  {c.signal &&
                    ' · ' +
                      c.signal.before +
                      ' → ' +
                      c.signal.after +
                      ' dBFS · R/L Δ ' +
                      c.signal.balance +
                      ' dB'}
                </small>
                {[0, 1].map((k) => (
                  <button key={k} onClick={() => run(() => compare(t.project, k, c.focus.seconds))}>
                    {k ? 'B' : 'A'} · {w('Focus', '片段')}
                  </button>
                ))}
              </div>
            ))}
            <details>
              <summary>{w('Phrase map', '乐句地图')}</summary>
              {t.evidence.reading.phrases.map((f, j) => (
                <div key={j}>
                  {f.from}–{f.to} · {f.cue} · {f.localKey} · {f.functions.join(' ')} {f.cadence} · {f.density}{' '}
                  MIDI
                  {[0, 1].map((k) => (
                    <button
                      key={k}
                      onClick={() =>
                        run(() => {
                          const clock = grid(p)
                          return compare(
                            t.project,
                            k,
                            clock.bars[f.from - 1],
                            clock.bars[f.to] ?? clock.duration,
                          )
                        })
                      }
                    >
                      {k ? 'B' : 'A'} · {w('Listen')}
                    </button>
                  ))}
                  {(['before', 'after'] as const).map((phase, k) => {
                    const line = t.evidence.comparisons[j][phase]
                    return (
                      <small key={phase}>
                        {k ? 'B' : 'A'} · {line.chords.join(' ')} · {line.density} MIDI ·{' '}
                        {line.contour
                          .map((x) => (x > 0 ? '↗' + x : x < 0 ? '↘' + Math.abs(x) : '→'))
                          .join(' ') || '—'}
                      </small>
                    )
                  })}
                </div>
              ))}
            </details>
          </div>
          <Readout r={t.report} />
        </article>
      ))}
      {check && (
        <>
          <h4>{w('Before', '处理前')}</h4>
          <Readout r={check.before} />
          {check.rounds.map((r, i) => (
            <small key={i}>
              {i + 1} · {r.label} · Δ {r.scoreChange} · {r.report.peak} dBTP {r.improved ? '✓' : '×'}
            </small>
          ))}
          {check.after && (
            <>
              <h4>{w('After', '处理后')}</h4>
              <Readout r={check.after} />
            </>
          )}
          <div className="wl-row">
            {check.approved ? (
              <>
                <button onClick={() => run(async () => listen(await renderSong(applyEdits(p, check.edits))))}>
                  {w('Listen')}
                </button>
                <button onClick={() => run(() => stage(check.edits, 'Mix repair'))}>
                  {w('Review repair', '审阅修复')}
                </button>
              </>
            ) : (
              <small>{w('No verified improvement', '复测未发现可靠改善，保留原版')}</small>
            )}
            <button
              onClick={() =>
                download(
                  new Blob([JSON.stringify(check, null, 2)], { type: 'application/json' }),
                  'Listening.json',
                )
              }
            >
              JSON
            </button>
          </div>
        </>
      )}
      <details>
        <summary>{w('External audio reviewer', '外部音频听评')}</summary>
        <p>
          {w(
            'Only Send uploads up to 12 seconds of stereo audio and metrics to the endpoint below.',
            '仅点击发送后，才会将最多 12 秒的立体声音频和指标上传到下方地址。',
          )}
        </p>
        <div className="wl-row">
          <input
            aria-label="Reviewer URL"
            placeholder="https://…"
            value={url}
            onChange={(e) => endpoint(e.target.value)}
          />
          <input
            type="password"
            aria-label="Bearer token"
            autoComplete="off"
            placeholder="Bearer"
            value={key}
            onChange={(e) => password(e.target.value)}
          />
          <input
            placeholder={w('Audio model (optional)', '音频模型（可选）')}
            value={model}
            onChange={(e) => selectModel(e.target.value)}
          />
          <button
            disabled={!url}
            onClick={() => run(async () => comment(await audioOpinion(p, url, key, model)))}
          >
            {w('Send 12s excerpt', '发送 12 秒片段')}
          </button>
        </div>
        {advice && <p>{advice}</p>}
      </details>
    </details>
  )
}

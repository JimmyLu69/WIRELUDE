import { useState, useEffect } from 'react'
import { audioOpinion, auditionPlan, checkRepair, type Listening } from './ear.ts'
import { word as w } from './StudioTools.tsx'
import { renderSong } from './song-render.ts'
import { applyEdits } from './core.ts'
import { levels } from './deck.ts'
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
        ?.filter((v) => v.range + v.hands + v.breath + v.technique > 0)
        .map((v) => (
          <small key={v.id}>
            ⚠ {v.source} · {w('Range', '音域')} {v.range} · {w('Fingering', '指法')} {v.hands} ·{' '}
            {w('Breath', '换气')} {v.breath} · {w('Articulation', '演奏法')} {v.technique}
          </small>
        ))}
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
export function Director({ p, idea, stage, run, listen }: DeskProps & { idea: string }) {
  const [trials, put] = useState<Awaited<ReturnType<typeof auditionPlan>>>([])
  const [check, set] = useState<Awaited<ReturnType<typeof checkRepair>>>()
  const [model, selectModel] = useState('')
  const [style, enable] = useState(false),
    [url, endpoint] = useState(''),
    [key, password] = useState(''),
    [advice, comment] = useState('')
  useEffect(() => {
    put([])
    set(undefined)
  }, [idea, style, p])
  function describe() {
    try {
      return previewPlan(p, idea)
        .map((o) =>
          [
            o.firstBar + '–' + o.lastBar,
            o.parts?.join(' + '),
            o.direction,
            o.gainDb != null ? o.gainDb + ' dB' : '',
            o.exclude?.length ? '🔒 ' + o.exclude.join(', ') : '',
            o.protectedKeys?.length ? '🔒 MIDI ' + o.protectedKeys.join(', ') : '',
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .join(' → ')
    } catch {
      return ''
    }
  }
  const [matched, pair] = useState<{ project: Project; buffers: AudioBuffer[] }>()
  async function compare(q: Project, index: number) {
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
    listen(buffers[index])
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
      {idea.trim() && <small>{describe()}</small>}
      <div className="wl-row">
        <button
          className="primary"
          disabled={!idea.trim()}
          onClick={() =>
            run(async () => {
              put([])
              put(await auditionPlan(p, idea, style))
            })
          }
        >
          {w('Measure arrangements', '测量编曲方案')}
        </button>
        <label>
          <input type="checkbox" checked={style} onChange={(e) => enable(e.target.checked)} />
          {w('Whole song only · tone, FX and automation', '仅全曲指令 · 音色、效果与自动化')}
        </label>
        <button
          onClick={() =>
            run(async () => {
              set(undefined)
              set(await checkRepair(p))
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

import { useState, useRef, useEffect } from 'react'
import type { Project, Edit } from './types.ts'
import { musicReview, goals, type MusicOptions } from './music-critic.ts'
import { word as w, Numeric } from './StudioTools.tsx'
import { applyEdits } from './core.ts'
import { printMix } from './mix-feedback.ts'
const localDecision = (value: string) => {
  const text: Record<string, string> = {
    'Review the chord changes': '检查和弦进行',
    'Check scored harmony against audio': '结合音频核对和声',
    'Compare repeated sections': '对比重复段落',
    'Keep the form': '保留段落结构',
    'Soften upper mids': '减弱中高频',
    'Preserve timbre': '保留音色',
    'Vary accents': '变化重音',
    'Keep phrasing': '保留乐句',
    'Try a narrow cut': '尝试窄频段衰减',
    'Check balance': '检查平衡',
    'Discard overloads and regressions': '放弃过载或退步的版本',
    'Keep best verified proposal': '保留复测通过的最佳候选',
    'Analysis only': '仅分析',
    'analysis only': '仅分析',
    budget: '达到轮数上限',
    locked: '受锁定保护',
    converged: '已收敛',
    'time limit': '达到时间上限',
    'no improvement': '连续两轮没有改善',
    silence: '无声',
    'no threshold crossed': '未超出检测阈值',
    varied: '力度或时值有变化',
    unknown: '无法判断',
    'no overlap': '未检测到重叠',
    'ambiguous key': '调性候选接近',
    'low-mid buildup': '中低频堆积',
    'masking risk': '存在掩蔽风险',
    overload: '检测到过载',
    bright: '高频偏强',
    'sustained energy': '持续能量偏高',
    'mono risk': '单声道兼容风险',
    'uniform velocity and timing': '力度和节奏过于统一',
    'repeated bars': '重复小节',
  }
  return value
    .split(', ')
    .map((v) =>
      w(
        v,
        text[v] ??
          v
            .replace(' repeated bars', ' 个重复小节')
            .replace('% above 2 kHz', '% 能量在 2 kHz 以上')
            .replace(/Aim for (.+) LUFS within (.+) dBTP/, '目标 $1 LUFS，峰值上限 $2 dBTP'),
      ),
    )
    .join(' · ')
}
const preference = 'wirelude.coach.preferences.2'
function prefs(): MusicOptions {
  try {
    return JSON.parse(localStorage.getItem(preference) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
export function Coach({
  p,
  master,
  stage,
  run,
  listen,
}: {
  p: Project
  master: number
  stage: (edits: Edit[], label: string) => Promise<void>
  run: (job: () => Promise<void>) => void
  listen: (b: AudioBuffer) => void
}) {
  const [config, set] = useState<MusicOptions>(prefs),
    [state, status] = useState(''),
    [report, show] = useState<Awaited<ReturnType<typeof musicReview>>>()
  const controller = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => controller.current?.abort(), [])
  function change(patch: MusicOptions) {
    const next = { ...config, ...patch }
    set(next)
    show(undefined)
    localStorage.setItem(preference, JSON.stringify(next))
  }
  function analyze(budget: number) {
    run(async () => {
      const ac = new AbortController()
      controller.current = ac
      try {
        const result = await musicReview(p, { ...config, budget, master }, ac.signal, status)
        if (!ac.signal.aborted) show(result)
      } catch (e) {
        if (!ac.signal.aborted) throw e
      } finally {
        status('')
      }
    })
  }
  const estimate = (key: { name: string; alternative?: string } | null) =>
    key ? [key.name, key.alternative].filter(Boolean).join(' / ') : '—'
  const high = Math.max(-60, ...(report?.audio.barDb ?? []).map((x) => x ?? -120))
  const display = (v: string) =>
    w(
      v[0].toUpperCase() + v.slice(1),
      (
        { balanced: '均衡', warm: '温暖', clear: '清晰', punch: '冲击力', natural: '自然演奏' } as Record<
          string,
          string
        >
      )[v],
    )
  return (
    <div className="wl-page">
      <section>
        <div className="wl-row">
          <h3>{w('Listening notes', '听感分析')}</h3>
          <select
            disabled={!!state}
            value={config.goal ?? 'balanced'}
            onChange={(e) => change({ goal: e.target.value as MusicOptions['goal'] })}
          >
            {goals.map((g) => (
              <option key={g} value={g}>
                {display(g)}
              </option>
            ))}
          </select>
          <Numeric
            name="LUFS"
            min={-30}
            max={-10}
            value={config.target ?? -16}
            save={(target) => change({ target })}
          />
          <Numeric
            name="dBTP"
            min={-9}
            max={-1.2}
            value={config.ceiling ?? -1.5}
            save={(ceiling) => change({ ceiling })}
          />
          <Numeric
            name={w('Passes', '最多轮数')}
            min={1}
            max={8}
            step={1}
            value={config.budget ?? 3}
            save={(budget) => change({ budget })}
          />
          {state ? (
            <button onClick={() => controller.current?.abort()}>
              {state} · {w('Cancel')}
            </button>
          ) : (
            <>
              <button onClick={() => analyze(0)}>{w('Analyze', '分析')}</button>
              <button className="primary" onClick={() => analyze(config.budget ?? 3)}>
                {w('Try and measure', '尝试并复测')}
              </button>
            </>
          )}
        </div>
        {!report ? (
          <small>
            {w(
              'Local preferences • Proposals only • No audio upload',
              '偏好保存在本机。分析和复测不会覆盖工程或上传音频。',
            )}
          </small>
        ) : (
          <>
            <div className="wl-row">
              {w('Project', '工程')} <strong>{report.score.declaredKey || '—'}</strong>
              {w('Score estimate', '乐谱推测')} <strong>{estimate(report.score.inferredKey)}</strong>{' '}
              {w('Audio estimate', '音频推测')} <strong>{estimate(report.audio.audioKey)}</strong>{' '}
              {report.audio.attacksPerSecond} {w('attacks/s', '次起音/秒')}
              {report.score.partial && <small>{w('Partial score coverage', '部分声音未包含在乐谱中')}</small>}
            </div>
            <div className="wl-contour">
              {report.score.sections.map((s, i) => (
                <div key={i} title={[report.audio.barDb[i] ?? '—', 'dB', s.notes].join(' ')}>
                  <span>{s.chord?.name ?? '–'}</span>
                  <i style={{ height: Math.max(2, 68 + 2 * ((report.audio.barDb[i] ?? -120) - high)) }} />
                  <small>
                    {s.bar}
                    {s.repeatOf ? ' ↺ ' + s.repeatOf : ''}
                  </small>
                </div>
              ))}
            </div>
            <div className="wl-row">
              {report.before.integratedLufs} → {report.best.integratedLufs} LUFS ·{' '}
              {report.before.inputPeakDbtp} → {report.best.inputPeakDbtp} dBTP · {report.trials.length}{' '}
              {w('passes', '轮')} · {localDecision(report.stop)}
              {report.edits.length > 0 && (
                <>
                  {[false, true].map((alt) => (
                    <button
                      key={+alt}
                      onClick={() =>
                        run(async () => {
                          const audio = await printMix(alt ? applyEdits(p, report.edits) : p, master)
                          const gain =
                            10 **
                            ((Math.min(report.before.integratedLufs!, report.best.integratedLufs!) -
                              audio.metrics.integratedLufs!) /
                              20)
                          for (let ch = 0; ch < 2; ch++) {
                            const x = audio.buffer.getChannelData(ch)
                            for (let i = 0; i < x.length; i++) x[i] *= gain
                          }
                          listen(audio.buffer)
                        })
                      }
                    >
                      {alt ? 'B' : 'A'}
                    </button>
                  ))}
                  <button
                    className="primary"
                    onClick={() => run(() => stage(report.edits, 'Coach · ' + report.goal))}
                  >
                    {w('Review draft', '审阅草稿')}
                  </button>
                </>
              )}
            </div>
            <div className="wl-table">
              <table>
                <tbody>
                  {report.roles.map((r, i) => (
                    <tr key={r.role}>
                      <th>
                        {w(r.role, ['作曲', '编曲', '音色设计', '演奏', '混音', '母带', '审听', '制作人'][i])}
                      </th>
                      <td>{i === 7 ? display(r.evidence) : localDecision(r.evidence)}</td>
                      <td>{localDecision(r.decision)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details>
              <summary>{w('Measurements', '详细测量')}</summary>
              <pre>{JSON.stringify({ ...report, edits: undefined }, null, 2)}</pre>
            </details>
          </>
        )}
      </section>
    </div>
  )
}

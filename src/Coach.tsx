import { scoreMap } from './score-map.ts'
import { sectionNames, voiceParts } from './passage.ts'
import { useMemo, useState, useRef, useEffect } from 'react'
import type { Project, Edit } from './types.ts'
import { strategies } from './develop.ts'
import { soundProfile, type Profile } from './hearing.ts'
import { ensemble, musicReview, goals, type MusicOptions } from './music-critic.ts'
import { word as w, Numeric } from './StudioTools.tsx'
import { BlindTest, Taste } from './ListeningLab.tsx'
import {
  restore,
  saveVotes,
  preferenceFor,
  tasteModel,
  memoryKey,
  shareKey,
  tasteChanged,
  type Vote,
} from './preference.ts'
const localDecision = (value: string) => {
  const text: Record<string, string> = {
    'Review the chord changes': '检查和弦进行',
    'Check scored harmony against audio': '结合音频核对和声',
    'Compare repeated sections': '对比重复段落',
    'Keep the form': '保留段落结构',
    'Soften upper mids': '减弱中高频',
    'Add subtle tube saturation': '加入轻微电子管饱和',
    'Shape the attack': '塑造起音',
    'Resolve octave leaps': '收窄大跳',
    tense: '紧张',
    energetic: '活跃',
    reflective: '沉思',
    relaxed: '舒缓',
    active: '动感',
    subdued: '内敛',
    rest: '休止',
    intro: '前奏',
    drop: '高潮',
    chorus: '副歌',
    bridge: '桥段',
    verse: '主歌',
    tonic: '主功能',
    dominant: '属功能',
    predominant: '下属功能',
    'tonic substitute': '主功能替代',
    chromatic: '调外和弦',
    'Vary accents': '变化重音',
    'Thin the opening and bring layers back': '精简开头配器，逐步加入声部',
    'Answer the beat with a quiet pickup': '用轻奏弱起回应节拍',
    'Invert the motif against local harmony': '按局部和声倒影发展动机',
    'Echo the opening articulation': '用开头的演奏方式回应尾句',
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
    'no improvement': '没有候选通过复测',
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
function formName(section: { description?: string; label: string; occurrence: number }) {
  const cn: Record<string, string> = {
    'Ensemble return': '全编制回归',
    'Melodic variation': '旋律变奏',
    'Opening theme': '主题呈示',
    'Ensemble build': '合奏递进',
    'Layer entry': '声部加入',
    'Thinner texture': '编制收减',
    'Melody handoff': '旋律交接',
    Development: '展开',
    'Theme variation': '主题变奏',
  }
  return section.description
    ? w(section.description, cn[section.description]) +
        ' · ' +
        localDecision(section.label) +
        ' ' +
        section.occurrence
    : localDecision(section.label)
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
  listen: (b: AudioBuffer, completed?: () => void) => void
}) {
  const [config, set] = useState<MusicOptions>(prefs),
    [state, status] = useState(''),
    [report, show] = useState<Awaited<ReturnType<typeof musicReview>>>()
  const [reference, match] = useState<Profile>()
  const [votes, record] = useState(restore),
    [remember, persist] = useState(() => !!localStorage.getItem(memoryKey))
  function save(a: Vote[], on: boolean) {
    saveVotes(a, on)
    record(a)
    persist(on)
    if (!on) localStorage.removeItem(shareKey)
    window.dispatchEvent(new Event(tasteChanged))
  }
  const [scope, restrict] = useState<
    Pick<
      MusicOptions,
      | 'parts'
      | 'preserveMelody'
      | 'section'
      | 'occurrence'
      | 'only'
      | 'from'
      | 'to'
      | 'allowPitch'
      | 'development'
      | 'strategy'
      | 'resolution'
      | 'pulses'
      | 'seed'
    >
  >({})
  const form = useMemo(
    () => scoreMap(p).music.form.filter((f) => sectionNames.some((k) => k === f.label)),
    [p],
  )
  const limits = p.production?.timeline?.lanes.filter((l) => l.source !== 'group') ?? p.tracks
  function limit(options: typeof scope) {
    show(undefined)
    restrict({ ...scope, ...options })
  }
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
        const result = await musicReview(
          p,
          {
            ...config,
            ...scope,
            budget,
            master,
            reference,
            learned: remember
              ? tasteModel(votes, config.goal ?? 'balanced', ensemble(p)).direction
              : undefined,
            weights: remember
              ? tasteModel(votes, config.goal ?? 'balanced', ensemble(p)).priorities
              : undefined,
            preferredRole: remember ? preferenceFor(votes, config.goal ?? 'balanced') : undefined,
          },
          ac.signal,
          status,
        )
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
    <div className="wl-page wl-coach">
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
        <div className="wl-coach-settings">
          <details>
            <summary>
              {w('Edit scope', '修改范围')} ·{' '}
              {scope.only ? limits.find((t) => t.id === scope.only![0])?.name : w('All tracks', '全部音轨')}
            </summary>
            <fieldset className="wl-row" disabled={!!state}>
              <select
                aria-label={w('Track')}
                value={scope.only?.[0] ?? ''}
                onChange={(e) => limit({ only: e.target.value ? [e.target.value] : undefined })}
              >
                <option value="">{w('All tracks', '全部音轨')}</option>
                {limits.map((l) => (
                  <option value={l.id} key={l.id} disabled={l.locked}>
                    {l.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={w('Section', '段落')}
                value={scope.section ? scope.section + '/' + scope.occurrence : ''}
                onChange={(e) => {
                  const f = form.find((f) => f.label + '/' + f.occurrence === e.target.value)
                  limit({
                    section: f?.label as MusicOptions['section'],
                    occurrence: f?.occurrence,
                    from: undefined,
                    to: undefined,
                  })
                }}
              >
                <option value="">{w('All bars', '全部小节')}</option>
                {form.map((f) => (
                  <option key={f.from} value={f.label + '/' + f.occurrence}>
                    {formName(f)} · {f.from}–{f.to} {f.detail.slice(0, 2).join(' / ')}
                  </option>
                ))}
              </select>
              <select
                aria-label={w('Part', '声部')}
                value={scope.parts?.[0] ?? ''}
                onChange={(e) =>
                  limit({
                    parts: e.target.value ? [e.target.value as (typeof voiceParts)[number]] : undefined,
                  })
                }
              >
                <option value="">{w('All tracks', '全部音轨')}</option>
                {voiceParts.slice(0, 4).map((k) => (
                  <option key={k} value={k}>
                    {w(k[0].toUpperCase() + k.slice(1))}
                  </option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={!!scope.preserveMelody}
                  onChange={(e) => limit({ preserveMelody: e.target.checked })}
                />
                {w('Keep melody', '保留旋律')}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={scope.from != null}
                  onChange={(e) =>
                    limit(e.target.checked ? { from: 0, to: 16 } : { from: undefined, to: undefined })
                  }
                />
                {w('Note range', '音符范围')}
              </label>
              {scope.from != null && (
                <>
                  <Numeric
                    name={w('From')}
                    value={scope.from}
                    max={scope.to! - 1}
                    step={1}
                    save={(from) => limit({ from })}
                  />
                  <Numeric
                    name={w('To')}
                    value={scope.to!}
                    min={scope.from + 1}
                    max={p.production?.timeline ? 16384 : 128}
                    step={1}
                    save={(to) => limit({ to })}
                  />
                  <small>{w('Sixteenth steps. End excluded.', '按十六分音符计，结束位置不包含在内。')}</small>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={!!scope.allowPitch}
                  onChange={(e) => limit({ allowPitch: e.target.checked })}
                />
                {w('Allow pitch edits', '允许改动音高')}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!scope.development}
                  onChange={(e) => limit({ development: e.target.checked })}
                />
                {w('Develop a phrase', '发展乐句与配器')}
              </label>
              <select
                aria-label={w('Composition', '创作策略')}
                value={scope.strategy ?? ''}
                onChange={(e) =>
                  limit({ strategy: (e.target.value as MusicOptions['strategy']) || undefined })
                }
              >
                <option value="">{w('Automatic', '自动')}</option>
                {strategies.map((name, i) => (
                  <option key={name} value={name}>
                    {w(
                      name.replaceAll('_', ' '),
                      ['发展动机', '重新配和声', '配器', '过渡填充', '节奏变奏', '演奏人性化'][i],
                    )}
                  </option>
                ))}
              </select>
              {scope.strategy && (
                <Numeric
                  name={w('Seed', '种子')}
                  value={scope.seed ?? 0}
                  step={1}
                  max={65535}
                  save={(seed) => limit({ seed })}
                />
              )}
              {scope.strategy === 'create_variations' && (
                <>
                  <Numeric
                    name={w('Pulses', '脉冲数')}
                    max={128}
                    value={scope.pulses ?? 6}
                    step={1}
                    save={(pulses) => limit({ pulses })}
                  />
                  <Numeric
                    name={w('Steps per beat', '每拍步数')}
                    min={1}
                    max={16}
                    value={scope.resolution ?? 4}
                    step={1}
                    save={(resolution) => limit({ resolution })}
                  />
                </>
              )}
              <Numeric
                name={w('Time limit', '时间限制') + ' (s)'}
                min={1}
                max={240}
                step={1}
                value={(config.budgetMs ?? 60000) / 1000}
                save={(v) => change({ budgetMs: v * 1000 })}
              />
            </fieldset>
          </details>
          <details>
            <summary>
              {w('Reference audio', '参考音频')} · {reference ? w('On', '启用') : w('Off', '关闭')}
            </summary>
            <div className="wl-row">
              <label className="wl-file">
                {w('Choose local audio', '选择本地音频')}
                <input
                  type="file"
                  accept="audio/*"
                  hidden
                  disabled={!!state}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file)
                      run(async () => {
                        if (file.size > 64 * 1024 * 1024)
                          throw Error(w('Choose a file under 64 MB', '请选择小于 64 MB 的文件'))
                        const audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(
                          await file.arrayBuffer(),
                        )
                        const profile = soundProfile(audio)
                        if (!profile.bass && !profile.air && !profile.crest)
                          throw Error(w('Silent reference', '参考音频是静音'))
                        match(profile)
                        show(undefined)
                      })
                  }}
                />
              </label>
              {reference && (
                <>
                  <small>
                    {w('Bass · Air · Crest · Width · Contrast', '低频 · 高频 · 峰均比 · 宽度 · 起伏')}{' '}
                    {Object.values(reference).join(' / ')}
                  </small>
                  <button
                    onClick={() => {
                      match(undefined)
                      show(undefined)
                    }}
                  >
                    {w('Clear', '清除')}
                  </button>
                </>
              )}
            </div>
          </details>
          <Taste {...{ votes, remember, save }} goal={config.goal ?? 'balanced'} />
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
            <details>
              <summary>
                {w('Audio and performance', '音频与演奏')} · {report.audio.pulse?.bpm ?? '—'} BPM ·{' '}
                {report.performance.total} {w('Warnings', '提示')}
              </summary>
              <small>
                {w('Estimated onsets', '估计起音')} {report.audio.onsets.length} ·{' '}
                {w('Modeled connections', '建模衔接')} {report.performance.transitions.modeled} /{' '}
                {report.performance.transitions.requested} · {w('Recorded transitions', '过渡录音')}{' '}
                {report.performance.transitions.recorded}
              </small>
              {report.referenceDistance != null && (
                <p>
                  {w('Reference distance', '参考距离')} {report.referenceDistance} →{' '}
                  {report.trials.map((t) => t.referenceDistance).join(' / ')}
                </p>
              )}
              {report.performance.warnings.slice(0, 10).map((v, i) => (
                <p key={i}>
                  {v.lane} · {v.step.toFixed(2)} · {w('MIDI')} {v.pitch} · {v.issue}
                </p>
              ))}
              {report.structure.map((s) => (
                <p key={s.from}>
                  {s.from}–{s.to} · {s.combined} · {s.audibleBars} {w('Audible bars', '有声小节')} ·{' '}
                  {Math.round(s.confidence * 100)}%
                </p>
              ))}
              <small>
                {report.audio.changes
                  .filter((f) => f.chord)
                  .slice(0, 32)
                  .map((f) => f.seconds + 's ' + f.chord)
                  .join(' · ')}
              </small>
            </details>
            <div className="wl-contour" aria-label={w('Energy', '能量')}>
              {report.score.sections.map((s, i) => (
                <div
                  key={i}
                  title={[
                    report.audio.barDb[i] ?? '—',
                    'dB',
                    localDecision(report.score.music.harmony[i]?.fn ?? 'unknown'),
                    report.score.music.harmony[i]?.cadence,
                    report.score.music.harmony[i]?.local,
                  ]
                    .filter((x) => x != null)
                    .join(' ')}
                >
                  <span>
                    {s.chord?.name ?? '–'} {report.score.music.harmony[i]?.degree ?? ''}
                  </span>
                  <i style={{ height: Math.max(2, 44 + 1.5 * ((report.audio.barDb[i] ?? -120) - high)) }} />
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
            </div>
            <div className="wl-row">
              <strong>{w('Groove', '律动')}</strong>
              <small>
                {w('Kick / bass', '底鼓与贝斯')} {report.score.music.groove.kickBassPct ?? '—'}% ·{' '}
                {w('Swing')} {report.score.music.groove.swingPct ?? '—'}% · {w('Mood estimate', '情绪推测')}{' '}
                {localDecision(report.emotion.label)} ({Math.round(report.emotion.confidence * 100)}%) ·{' '}
                {w('Side energy', '侧向能量')} {report.timbre.sidePct ?? '—'}%
              </small>
            </div>
            <div className="wl-row">
              {!!report.score.music.changes.length && (
                <details>
                  <summary>
                    {w('Chord changes', '和弦变化')} · {report.score.music.changes.length}
                  </summary>
                  {report.score.music.changes.map((c) => (
                    <small key={c.start}>
                      {c.bar} · {c.start}–{c.end}　{c.chord}
                      {c.inversion ? '/' + c.bass : ''} {c.cadence} · {Math.round(c.confidence * 100)}%　
                    </small>
                  ))}
                </details>
              )}
              {report.score.music.form.map((r) => (
                <span key={r.from} title={r.active.join(' · ')}>
                  {r.from}–{r.to} {formName(r)} · {Math.round(r.confidence * 100)}%{' · '}
                  {
                    (
                      {
                        entry: w('Enter', '进入'),
                        exit: w('Exit', '退出'),
                        response: w('Response', '回应'),
                        harmony: w('Harmony', '和声'),
                        rest: w('Rest', '休止'),
                        build: w('Build', '增强'),
                        release: w('Release', '收束'),
                        continuation: w('Continue', '延续'),
                      } as Record<string, string>
                    )[r.feature]
                  }{' '}
                  {r.detail.join(' · ')}{' '}
                  {r.active.length > 0 && (
                    <small>
                      {' '}
                      · {w('Peak', '峰值')} {r.peakBar}
                    </small>
                  )}
                </span>
              ))}
            </div>
            {report.score.music.melody.length > 0 && (
              <details>
                <summary>
                  {w('Melodic contour', '旋律走向')} · {report.score.music.melody.length}
                </summary>
                {report.score.music.melody.map((line) => {
                  const levels = [0]
                  for (const step of line.contour) levels.push(levels.at(-1)! + step)
                  const lo = Math.min(...levels),
                    hi = Math.max(...levels)
                  return (
                    <div className="wl-line" key={line.id}>
                      <strong>{limits.find((t) => t.id === line.id)?.name ?? line.id}</strong>
                      <svg viewBox="0 0 280 45">
                        <polyline
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={2}
                          points={levels
                            .map(
                              (v, i) =>
                                4 +
                                (270 * i) / Math.max(1, levels.length - 1) +
                                ',' +
                                (40 - (34 * (v - lo)) / Math.max(1, hi - lo)),
                            )
                            .join(' ')}
                        />
                      </svg>
                      <small>
                        {w('Phrases', '乐句')} {line.phrases} · {w('Maximum leap', '最大跳进')} {line.maxLeap}{' '}
                        · {w('Motifs', '动机')} {line.motifs.length}
                      </small>
                    </div>
                  )
                })}
              </details>
            )}
            {report.flags.length > 0 && (
              <div className="wl-alerts">
                {report.flags.map((s) => (
                  <span key={s}>{localDecision(s)}</span>
                ))}
              </div>
            )}
            {report.trials.some((t) => !t.audible.changed) && (
              <small>
                {w('No audible change', '未检测到声音变化')} ×{' '}
                {report.trials.filter((t) => !t.audible.changed).length}
              </small>
            )}
            <BlindTest
              key={report.elapsedMs}
              {...{ p, master, report, run, listen, stage }}
              vote={(v) => save([...votes, v].slice(-500), remember)}
            />
            <div className="wl-row">
              <strong>
                {w('Proposals', '候选提案')} · {report.trials.length}
              </strong>
              {!!report.edits.length && (
                <button
                  className="primary"
                  onClick={() => run(() => stage(report.edits, 'Coach · ' + report.goal))}
                >
                  {w('Review best draft', '审阅优选草稿')}
                </button>
              )}
              <small>
                {report.renders} × · {report.elapsedMs} ms
              </small>
            </div>
            <div className="wl-table">
              <table>
                <tbody>
                  {report.roles.map((r, i) => (
                    <tr key={r.role + i}>
                      <th>
                        {w(
                          r.role,
                          (
                            {
                              Composer: '作曲',
                              Arranger: '编曲',
                              'Sound designer': '音色设计',
                              Performer: '演奏',
                              'Mix engineer': '混音',
                              Mastering: '母带',
                              Critic: '审听',
                              Producer: '制作人',
                            } as Record<string, string>
                          )[r.role],
                        )}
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

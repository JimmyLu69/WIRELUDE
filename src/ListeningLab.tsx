import { useState, useRef } from 'react'
import { excerpt } from './audible.ts'
import { applyEdits } from './core.ts'
import { printMix } from './mix-feedback.ts'
import type { Project, Edit } from './types.ts'
import type { musicReview } from './music-critic.ts'
import {
  voteSchema,
  ballot,
  shareKey,
  tasteChanged,
  matchLevels,
  preferenceFor,
  tasteModel,
  summarizeVotes,
  type Vote,
} from './preference.ts'
import { word as w } from './StudioTools.tsx'
import { download } from './util.ts'
type Report = Awaited<ReturnType<typeof musicReview>>
export function BlindTest({
  p,
  master,
  report,
  listen,
  run,
  stage,
  vote,
}: {
  p: Project
  master: number
  report: Report
  listen: (b: AudioBuffer, completed?: () => void) => void
  run: (job: () => Promise<void>) => void
  stage: (edits: Edit[], label: string) => Promise<void>
  vote: (v: Vote) => void
}) {
  const rows = report.trials.filter(
    (t) => t.safe && t.edits.length && t.lufs != null && t.reason !== 'time limit',
  )
  const [focus, setFocus] = useState(false)
  const [choice, choose] = useState(
    Math.max(
      0,
      rows.findLastIndex((t) => t.accepted),
    ),
  )
  const [swap, flip] = useState(() => crypto.getRandomValues(new Uint8Array(1))[0] & 1)
  const trial = useRef(0)
  const [heard, mark] = useState(0),
    [revealed, reveal] = useState(false)
  const [ratings, rate] = useState<number[][]>(() => [Array(5).fill(0), Array(5).fill(0)])
  const [listener, setListener] = useState(''),
    [piece, setPiece] = useState('')
  const [note, annotate] = useState('')
  if (!rows.length || report.before.integratedLufs == null) return null
  const t = rows[choice] ?? rows[0]
  const pair = matchLevels([report.before.integratedLufs, t.lufs!])
  function reset(index: number) {
    trial.current++
    choose(index)
    flip(crypto.getRandomValues(new Uint8Array(1))[0] & 1)
    mark(0)
    reveal(false)
    rate([Array(5).fill(0), Array(5).fill(0)])
    annotate('')
  }
  const labels = [
    w('Melody', '旋律'),
    w('Groove', '律动'),
    w('Timbre', '音色'),
    w('Space', '空间'),
    w('Expression', '表现力'),
  ]
  const record = (which: number) => {
    if (revealed || heard !== 3 || !ratings.flat().every((x) => x)) return
    vote(
      voteSchema.parse({
        id: crypto.randomUUID(),
        at: Date.now(),
        role: t.role,
        goal: report.goal,
        choice: which < 0 ? 'tie' : which === swap ? 'original' : 'draft',
        matchLufs: pair.target,
        context: report.context,
        profileDelta: t.profileDelta,
        listener: listener || undefined,
        piece: piece || undefined,
        original: ratings[swap],
        draft: ratings[1 - swap],
        note,
      }),
    )
    reveal(true)
  }
  return (
    <section className="wl-blind">
      <div className="wl-row">
        <strong>{w('Blind comparison', '等响度盲听')}</strong>
        <select
          value={choice}
          aria-label={w('Candidate', '候选版本')}
          onChange={(e) => reset(+e.target.value)}
        >
          {rows.map((b, i) => (
            <option key={b.round} value={i}>
              {w('Candidate', '候选版本') + ' ' + b.round + (revealed && i === choice ? ' · ' + b.role : '')}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={focus}
            onChange={(e) => {
              setFocus(e.target.checked)
              reset(choice)
            }}
          />
          {w('Changed range', '仅听改动区间')}
        </label>
        <small>
          {pair.target} LUFS ·{' '}
          {revealed ? (
            <>
              {w('Lower is better', '指标越低越好')} {report.rubric.baseline} →{' '}
              {Math.round(100 * (report.rubric.baseline - t.musicalDelta)) / 100}
            </>
          ) : (
            w('Listen to both versions, then rate each from 1 to 5.', '先听完两个版本，再分别打 1 到 5 分。')
          )}
        </small>
      </div>
      <div className="wl-table">
        <table>
          <thead>
            <tr>
              <th>{w('Listen', '试听')}</th>
              {labels.map((v) => (
                <th key={v}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[0, 1].map((i) => (
              <tr key={i}>
                <td>
                  <button
                    className={heard & (1 << i) ? 'selected' : ''}
                    onClick={() =>
                      run(async () => {
                        const at = trial.current
                        const alt = i !== swap
                        const { buffer, metrics } = await printMix(alt ? applyEdits(p, t.edits) : p, master)
                        if (
                          metrics.integratedLufs === null ||
                          Math.abs(metrics.integratedLufs - (alt ? t.lufs! : report.before.integratedLufs!)) >
                            0.2
                        )
                          throw Error('The render changed. Analyze again.')
                        const gain = pair.gains[+alt]
                        for (let c = 0; c < 2; c++) {
                          const x = buffer.getChannelData(c)
                          for (let j = 0; j < x.length; j++) x[j] *= gain
                        }
                        if (at === trial.current)
                          listen(focus ? excerpt(buffer, t.audible.from, t.audible.to) : buffer, () => {
                            if (at === trial.current) mark((old) => old | (1 << i))
                          })
                      })
                    }
                  >
                    {i ? 'B' : 'A'} {revealed ? (i === swap ? w('Original') : w('Draft')) : ''}
                  </button>
                </td>
                {labels.map((label, j) => (
                  <td key={label}>
                    <select
                      disabled={revealed || !(heard & (1 << i))}
                      aria-label={(i ? 'B ' : 'A ') + label}
                      value={ratings[i][j]}
                      onChange={(e) => {
                        const a = ratings.map((x) => x.slice())
                        a[i][j] = Number(e.target.value)
                        rate(a)
                      }}
                    >
                      {Array.from({ length: 6 }, (_, n) => (
                        <option key={n} value={n}>
                          {n || '—'}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>{w('Anonymous panel codes (optional)', '匿名盲听编号（可选）')}</summary>
        <label>
          {w('Listener code', '听众编号')}
          <input
            maxLength={48}
            value={listener}
            onChange={(e) => setListener(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
          />
        </label>
        <label>
          {w('Work code', '作品编号')}
          <input
            maxLength={48}
            value={piece}
            onChange={(e) => setPiece(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
          />
        </label>
      </details>
      <div className="wl-row">
        <input
          aria-label={w('Notes')}
          placeholder={w('Notes')}
          maxLength={250}
          disabled={revealed}
          value={note}
          onChange={(e) => annotate(e.target.value)}
        />
        {revealed ? (
          <button onClick={() => reset(choice)}>{w('Again', '重新盲听')}</button>
        ) : (
          ['A', w('Tie', '平局'), 'B'].map((s, i) => (
            <button
              key={i}
              disabled={heard !== 3 || !ratings.flat().every((x) => x)}
              onClick={() => record([0, -1, 1][i])}
            >
              {i === 1 ? s : w('Prefer', '更喜欢') + ' ' + s}
            </button>
          ))
        )}
        {revealed && (
          <button
            className="primary"
            onClick={() => run(() => stage(t.edits, 'A/B · ' + t.role + ' · ' + report.goal))}
          >
            {w('Review draft', '审阅草稿')}
          </button>
        )}
      </div>
    </section>
  )
}
export function Taste({
  votes,
  remember,
  save,
  goal,
}: {
  votes: Vote[]
  remember: boolean
  save: (a: Vote[], persist: boolean) => void
  goal: Vote['goal']
}) {
  const [share, toggle] = useState(() => localStorage.getItem(shareKey) === 'yes')
  const info = summarizeVotes(votes.map((v) => v.choice))
  const role = preferenceFor(votes, goal)
  const model = tasteModel(votes, goal)
  return (
    <details className="wl-taste">
      <summary>
        {w('Listening history', '盲听记录')} · {votes.length} ·{' '}
        {remember ? w('On', '开启') : w('Off', '关闭')}
      </summary>
      <div className="wl-row">
        <label>
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => {
              if (!e.target.checked) toggle(false)
              save(votes, e.target.checked)
            }}
          />
          {w('Remember preferences on this device', '在此设备记住偏好')}
        </label>
        {remember && location.protocol !== 'file:' && (
          <label>
            <input
              type="checkbox"
              checked={share}
              onChange={(e) => {
                const on = e.target.checked
                toggle(on)
                if (on) localStorage.setItem(shareKey, 'yes')
                else localStorage.removeItem(shareKey)
                window.dispatchEvent(new Event(tasteChanged))
              }}
            />
            {w('Share preferred roles with local MCP', '向本机 MCP 分享优先角色')}
          </label>
        )}
        <span>
          {w('Draft')} {info.draft} · {w('Original')} {info.original} · {w('Tie', '平局')} {info.ties} ·{' '}
          {info.preference === null ? '—' : Math.round(info.preference * 100) + '%'}
          {info.interval
            ? ' · ' +
              w('95% CI', '95% 置信区间') +
              ' ' +
              info.interval.map((v) => Math.round(v * 100) + '%').join(' – ')
            : ''}
        </span>
        <small>
          {remember && model.count > 0 && (
            <span>
              {w('Melody · Groove · Timbre · Space · Expression', '旋律 · 律动 · 音色 · 空间 · 表现力')}　
              {model.axes.join(' / ')}
              <br />
              {w('Bass · Air · Crest · Width · Contrast', '低频 · 高频 · 峰均比 · 宽度 · 起伏')}　
              {model.direction.join(' / ')}
              <br />
            </span>
          )}
          {w('Preferred role', '优先角色')} · {remember ? (role ?? '—') : '—'}
        </small>
        <button
          onClick={() => {
            toggle(false)
            save([], false)
          }}
        >
          {w('Forget all', '清除全部')}
        </button>
        <button
          disabled={!votes.length}
          onClick={() =>
            download(
              new Blob([JSON.stringify({ schema: 'wirelude-listening/1', votes }, null, 2)], {
                type: 'application/json',
              }),
              'wirelude-listening.json',
            )
          }
        >
          {w('Export')}
        </button>
        <label className="wl-file">
          {w('Import', '导入')}
          <input
            type="file"
            hidden
            accept=".json"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              try {
                if (f.size > 2e6) throw Error('File too large')
                const next = ballot.parse(JSON.parse(await f.text())).votes
                save([...new Map([...votes, ...next].map((v) => [v.id, v])).values()].slice(-500), remember)
              } catch (e) {
                window.alert(String(e))
              }
            }}
          />
        </label>
      </div>
      {votes
        .slice()
        .reverse()
        .map((v) => (
          <div key={v.id} className="wl-row">
            <small>
              {new Date(v.at).toLocaleDateString()} · {v.role} · {v.goal} · {v.original.join('/')} →{' '}
              {v.draft.join('/')}
            </small>
            <select
              value={v.choice}
              aria-label={w('Preference', '偏好')}
              onChange={(e) =>
                save(
                  votes.map((x) => (x.id === v.id ? { ...x, choice: e.target.value as Vote['choice'] } : x)),
                  remember,
                )
              }
            >
              <option value="draft">{w('Draft')}</option>
              <option value="original">{w('Original')}</option>
              <option value="tie">{w('Tie', '平局')}</option>
            </select>
            <input
              value={v.note}
              aria-label={w('Notes')}
              maxLength={250}
              onChange={(e) =>
                save(
                  votes.map((x) => (x.id === v.id ? { ...x, note: e.target.value } : x)),
                  remember,
                )
              }
            />
            <button
              onClick={() =>
                save(
                  votes.filter((x) => x.id !== v.id),
                  remember,
                )
              }
            >
              {w('Remove')}
            </button>
          </div>
        ))}
    </details>
  )
}

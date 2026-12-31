import { ReferenceStudio } from './ReferenceStudio.tsx'
import { HistoryDesk } from './History.tsx'
import { Director } from './Director.tsx'
import { StageRoom, CompareTakes, type OpenDeck } from './StageRoom.tsx'
import { version as appVersion } from '../package.json'
import { scoreMap } from './score-map.ts'
import { branchSet, previewPlan } from './arrange.ts'
import { useEffect, useState, useRef, useMemo } from 'react'
import {
  GitBranch,
  Blend,
  Play,
  Pause,
  Square,
  AudioLines,
  History,
  SlidersHorizontal,
  LayoutList,
  Activity,
  Undo2,
  Redo2,
  Download,
} from 'lucide-react'
import { Delivery } from './Delivery.tsx'
import { conductor } from './conductor.ts'
import { Coach } from './Coach.tsx'
import { ProductionTimeline } from './ProductionTimeline.tsx'
import { StudioMix, StudioDiagnostics } from './StudioAnalysis.tsx'
import { actionLabel, briefHelp } from './plain-brief.ts'
import { getLanguage } from './i18n.ts'
import { word as w, RackTools } from './StudioTools.tsx'
import { request, type Send, download, msg } from './util.ts'
import { renderSong } from './song-render.ts'
import { SampleLink } from './SampleLink.tsx'
import { portableCopy } from './portable.ts'
import { type Engine, exportWav } from './audio.ts'
import { addVersion, mergeVersion, type Version, type VersionInfo } from './versions.ts'
import type { Session, Edit } from './types.ts'
import { changes, selectedEdits } from './cherry.ts'
import './production.css'

type Props = {
  s: Session
  send: Send
  engine: Engine
  master: number
  portable: boolean
  playing: boolean
  start: (pos: number) => void
  stop: () => void
  close: () => void
}
const storeKey = 'wirelude.versions.1'
function localTree(): Version[] {
  return JSON.parse(localStorage.getItem(storeKey) ?? '[]')
}

function Versions({
  s,
  portable,
  stage,
  run,
  listen,
  open,
}: {
  open: OpenDeck
  s: Session
  portable: boolean
  stage: (edits: Edit[], label: string) => Promise<void>
  run: (job: () => Promise<void>) => void
  listen: (b: AudioBuffer) => void
}) {
  const [list, set] = useState<VersionInfo[]>([]),
    [label, name] = useState(''),
    [selected, choose] = useState<Version>()
  const [error, fail] = useState('')
  const [brief, setBrief] = useState(''),
    [track, setTrack] = useState('lead')
  const [idea, describe] = useState('')
  const [checks, feedback] = useState<ReturnType<typeof branchSet>['feedback']>([])
  const partName = (id: string) =>
    getLanguage() === 'zh-Hans'
      ? (({ drums: '鼓', bass: '贝斯', pad: '伴奏', lead: '主旋律' } as Record<string, string>)[id] ?? id)
      : id
  const guidance = useMemo(() => {
    if (!/太吵|融入不进去|融不进去|太突出|太响|有点吵|有点突兀/.test(idea)) return
    try {
      const [o] = previewPlan(s.project, idea)
      if (!o?.inferred) return
      const song = scoreMap(s.project)
      if (o.parts?.includes('drums')) {
        const options = ['鼓降低1dB', '鼓降低3dB', '鼓更稀', '鼓的混响少一点']
        return {
          summary: w(
            'Try a quieter drum part before changing its density or room.',
            '先试听降低鼓音量，再比较稀疏鼓点或减少房间混响。',
          ),
          options: options.filter((option) => {
            try {
              return previewPlan(s.project, option).length > 0
            } catch {
              return false
            }
          }),
        }
      }
      const size = o.lastBar - o.firstBar + 1
      const count = (start: number) =>
        song.sections.slice(start, start + size).reduce((a, b) => a + b.notes, 0)
      const range = '第' + o.firstBar + '到' + o.lastBar + '小节'
      const activity =
        o.firstBar > size
          ? w('Note onsets, previous → ending', '音符起奏数，前段 → 结尾') +
            ' ' +
            count(o.firstBar - size - 1) +
            ' → ' +
            count(o.firstBar - 1)
          : ''
      return { summary: activity, options: [range + '整体降低1dB', range + '鼓降低2dB', range + '伴奏更稀'] }
    } catch {
      return
    }
  }, [idea, s.project])
  const hint = useMemo(() => {
    if (!idea.trim()) return ''
    try {
      return previewPlan(s.project, idea)
        .map((o) =>
          [
            o.section,
            o.firstBar + '–' + o.lastBar,
            o.parts?.map(partName).join(' + ') || w('All parts', '全部声部'),
            o.drumKeys?.length ? 'MIDI ' + o.drumKeys.join(', ') : '',
            o.exclude?.length ? '🔒 ' + o.exclude.map(partName).join(', ') : '',
            o.targetLane
              ? s.project.production?.timeline?.lanes.find((l) => l.id === o.targetLane)?.name
              : '',
            actionLabel(o, getLanguage() === 'zh-Hans'),
            o.gainDb != null ? o.gainDb + ' dB' : '',
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .join('  →  ')
    } catch (e) {
      return briefHelp(msg(e), getLanguage() === 'zh-Hans')
    }
  }, [idea, s.project])
  async function arrange() {
    const title = (label.trim() || idea.trim()).slice(0, 80)
    if (portable) {
      const next = branchSet(localTree(), s.project, s.revision, 'Studio', title, idea)
      localStorage.setItem(storeKey, JSON.stringify(next.tree))
      feedback(next.feedback)
    } else {
      const result = await request<{ feedback: typeof checks }>('versions', {
        action: 'arrange',
        brief: idea,
        label: title,
        author: 'Studio',
        revision: s.revision,
      })
      feedback(result.feedback ?? [])
    }
    await fetchList()
  }
  const [running, startBranches] = useState(false)
  async function parallel() {
    startBranches(true)
    try {
      const { branches } = await request<{ branches: { provider: string; error?: string }[] }>('branches', {
        revision: s.revision,
        track,
        prompt: brief,
      })
      fail(
        branches
          .filter((row) => row.error)
          .map((row) => row.provider + ' · ' + row.error)
          .join(' / '),
      )
      await fetchList()
    } finally {
      startBranches(false)
    }
  }
  const fetchList = async () =>
    set(portable ? localTree().reverse() : await request<VersionInfo[]>('versions'))
  useEffect(() => {
    void fetchList().catch((e) => fail(msg(e)))
  }, [s.revision])
  const get = async (id: string) =>
    portable
      ? localTree().find((v) => v.id === id)!
      : await request<Version>('versions', { action: 'get', id })
  async function save(draft: boolean) {
    const input = {
      label: label.trim() || s.project.name + ' · ' + s.revision,
      author: 'Studio',
      revision: s.revision,
    }
    if (portable) {
      const tree = localTree()
      localStorage.setItem(
        storeKey,
        JSON.stringify(
          addVersion(tree, draft ? s.draft!.project : s.project, { ...input, parent: tree.at(-1)?.id }),
        ),
      )
    } else await request('versions', { ...input, action: 'save', draft })
    name('')
    await fetchList()
  }
  const diff = selected ? changes(s.project, selected.project) : []
  return (
    <div className="wl-page">
      <section>
        <div className="wl-row">
          <input
            placeholder={w('Name this version', '版本名称')}
            value={label}
            maxLength={80}
            onChange={(e) => name(e.target.value)}
          />
          <button className="primary" onClick={() => run(() => save(false))}>
            <GitBranch size={14} />
            {w('Save version', '保存版本')}
          </button>
          {s.draft && <button onClick={() => run(() => save(true))}>{w('Save draft', '保存草稿')}</button>}
          <button onClick={() => run(fetchList)}>{w('Refresh')}</button>
        </div>
        <div className="wl-row">
          {error && <p>{error}</p>}
          {!list.length && (
            <p>
              {w('Save a starting point before exploring variations.', '先保存一个起点，再试验不同方向。')}
            </p>
          )}
        </div>
        <div className="wl-row">
          <input
            style={{ flex: '1 1 220px' }}
            placeholder={w('Describe the edit', '描述你的修改')}
            value={idea}
            maxLength={400}
            onChange={(e) => {
              describe(e.target.value)
              feedback([])
            }}
          />
          <button
            disabled={!idea.trim()}
            onClick={() =>
              run(() =>
                arrange().catch((e) => {
                  throw Error(briefHelp(msg(e), getLanguage() === 'zh-Hans'))
                }),
              )
            }
          >
            {w('Create variations', '生成变奏')}
            {/混响|换成|少一点|太吵|融入|降低|reverb|switch/i.test(idea) ? '' : ' × 3'}
          </button>
        </div>
        {checks.length > 0 && (
          <div className="wl-row">
            {checks.map((r, i) => (
              <small key={i}>
                {'ABC'[i]} ·{' '}
                {r.parts
                  .map(
                    (id) =>
                      s.project.production?.timeline?.lanes.find((l) => l.id === id)?.name ?? partName(id),
                  )
                  .join(' + ')}{' '}
                · {r.changes} {w('Changes', '项改动')} ·{' '}
                {r.gainDb !== undefined ? r.gainDb + ' dB' : 'Δ ' + r.notesDelta + ' ' + w('Notes', '音符')}
              </small>
            ))}
          </div>
        )}
        {hint && (
          <small className="wl-intent" aria-live="polite">
            {hint}
          </small>
        )}
        {guidance && (
          <div className="wl-row wl-guidance">
            <small>{guidance.summary}</small>
            {guidance.options.map((option) => (
              <button
                key={option}
                onClick={() => {
                  describe(option)
                  feedback([])
                }}
              >
                {option}
              </button>
            ))}
          </div>
        )}
        <Director key={'director-' + s.revision} p={s.project} {...{ idea, stage, run, listen }} />
        {!portable && (
          <details className="wl-duet">
            <summary>
              {'Codex + Claude Code · '}
              {w('Parallel branches', '并行分支')}
            </summary>
            <p>
              {w(
                'Send the project data and request to both CLIs. Each result is saved as a separate version.',
                '会把工程数据和提示词发给两个本地 CLI，结果分别保存成版本，保留当前草稿。',
              )}
            </p>
            <div className="wl-row">
              <select value={track} onChange={(e) => setTrack(e.target.value)} aria-label={w('Track')}>
                {s.project.tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <input
                value={brief}
                maxLength={4000}
                placeholder={w('Describe the edit', '描述你的修改')}
                onChange={(e) => setBrief(e.target.value)}
              />
              <button className="primary" onClick={() => run(parallel)} disabled={running || !brief.trim()}>
                {w('Send to both', '同时发送')}
              </button>
            </div>
          </details>
        )}
        {list.length > 0 && <CompareTakes base={s.project} {...{ open, stage, run, get, list }} />}
        <div className="wl-versions">
          <div>
            {list.map((row) => {
              const parent = list.find((item) => item.id === row.parent)
              return (
                <button
                  key={row.id}
                  className={row.id === selected?.id ? 'selected' : ''}
                  onClick={() => run(async () => choose(await get(row.id)))}
                >
                  <GitBranch size={14} />
                  <span>
                    <b>{row.label}</b>
                    <small>
                      {row.author} · r{row.revision} · {new Date(row.time).toLocaleTimeString()}{' '}
                      {parent ? ' ← ' + parent.label : ''}
                    </small>
                  </span>
                </button>
              )
            })}
          </div>
          {selected && (
            <div>
              <h3>{selected.label}</h3>
              <div className="wl-row">
                <button onClick={() => run(async () => listen(await renderSong(selected.project)))}>
                  <Play size={14} />
                  {w('Listen')}
                </button>
                <button
                  disabled={!diff.length}
                  onClick={() => run(() => stage(selectedEdits(s.project, diff), selected.label))}
                >
                  {w('Preview version', '预览版本')}
                </button>
                <button
                  disabled={!selected.parent}
                  onClick={() =>
                    run(async () => {
                      const parent = await get(selected.parent!)
                      const { edits, conflicts } = mergeVersion(parent.project, selected.project, s.project)
                      if (conflicts.length)
                        throw Error(w('Conflicts', '有冲突') + ' · ' + conflicts.join(' / '))
                      if (!edits.length) throw Error(w('No changes', '没有差异'))
                      await stage(edits, selected.label)
                    })
                  }
                >
                  {w('Merge changes', '合并改动')}
                </button>
                <button
                  onClick={() =>
                    download(new Blob([JSON.stringify(selected.project, null, 2)]), 'version.json')
                  }
                >
                  JSON
                </button>
              </div>
              {diff.map((item) => (
                <p key={item.id}>
                  {item.label} · {item.detail}
                </p>
              ))}
            </div>
          )}
        </div>
        <HistoryDesk
          key={'memory-' + s.revision}
          p={s.project}
          {...{ stage, listen, run, idea, describe, list, get, selected, choose }}
        />
      </section>
    </div>
  )
}
function Connections() {
  const [status, set] = useState('')
  useEffect(() => {
    let dead = false
    const read = async () => {
      const x = await request<{
        version: string
        tools: number
        lastMcp?: { version: string; tools: number; at: number }
      }>('capabilities').catch(() => null)
      if (dead) return
      const last = x?.lastMcp
      set(
        !x || x.version !== appVersion
          ? w('Restart studio', '请重启本地服务')
          : !last || Date.now() - last.at > 120000
            ? w('Waiting for wirelude_read', '等待 wirelude_read')
            : last.version !== x.version || last.tools !== x.tools
              ? w('Reconnect MCP', '请重连 MCP')
              : last.version + ' · ' + last.tools + ' tools · ' + new Date(last.at).toLocaleTimeString(),
      )
    }
    void read()
    const timer = setInterval(read, 5000)
    return () => {
      dead = true
      clearInterval(timer)
    }
  }, [])
  return (
    <div className="wl-row">
      <strong>MCP · {appVersion}</strong>
      <span>{status}</span>
      <code>npm run doctor</code>
    </div>
  )
}
export function ProductionStudio({ s, engine, send, master, portable, playing, start, stop, close }: Props) {
  const [page, go] = useState(location.hash === '#reference' ? 7 : 0),
    [busy, setBusy] = useState(false),
    [message, fail] = useState(''),
    [pos, move] = useState(0)
  const [aud, setAud] = useState(false)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const current = useRef(s.revision)
  current.current = s.revision
  const p = s.project,
    prod = p.production ?? { master: [] },
    lanes = prod.timeline?.lanes ?? []
  const clock = prod.timeline ? conductor(prod.timeline, p.bpm) : undefined,
    bar = clock?.barAt(pos) ?? Math.floor(pos / 16),
    local = pos - (clock?.markers[bar].start ?? bar * 16),
    unit = clock?.markers[bar].unit ?? 4
  const tabs = [
    w('Timeline', '时间线'),
    w('Master effects', '母带效果'),
    w('Mix lab', '自动混音'),
    w('Diagnostics', '诊断'),
    w('Versions', '版本'),
    w('Coach', '音乐分析'),
    w('Live', '现场'),
    w('References', '参考创作'),
  ]
  const icons = [LayoutList, SlidersHorizontal, AudioLines, Activity, History, AudioLines, Activity, Blend]
  useEffect(() => () => cancel.current?.(), [])
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => move(engine.getStep()), 90)
    return () => clearInterval(id)
  }, [playing, engine])
  function run(job: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    fail('')
    void job()
      .catch((e) => fail(msg(e)))
      .finally(() => setBusy(false))
  }
  function idle() {
    stop()
    cancel.current?.()
    setAud(false)
  }
  const open: OpenDeck = (done) => {
    idle()
    const io = engine.openDeck(() => {
      setAud(false)
      done()
    })
    cancel.current = io.cancel
    setAud(true)
    return io
  }
  function seek(step: number) {
    move(step)
    if (playing) start(step)
  }
  function listen(buffer: AudioBuffer, completed?: () => void) {
    idle()
    setAud(true)
    cancel.current = engine.audition(
      async () => buffer,
      (e) => {
        setAud(false)
        if (e) fail(msg(e))
      },
      completed,
    )
  }
  async function write(edits: Edit[], label: string, proposal = false) {
    if (s.draft) throw Error(w('Review the existing proposal first', '请先审阅已有草稿'))
    if (s.revision !== current.current) throw Error(w('Project changed', '工程已更新'))
    if (!(await send({ type: proposal ? 'propose' : 'apply', edits, label }, s.revision)))
      throw Error(w('Check the edit and try again', '请检查修改范围或路由'))
    if (proposal) {
      idle()
      close()
    }
  }
  const stage = (edits: Edit[], label: string) => write(edits, label, true)
  function save(value: typeof prod) {
    const task = () =>
      write([{ op: 'production', value: value.timeline || value.master.length ? value : null }], 'Production')
    void task()
      .then(() => fail(''))
      .catch((e) => fail(msg(e)))
  }
  const common = { p, master, engine, run, stage, listen }
  return (
    <div className="wl-production">
      <div className="wl-bar">
        <nav>
          {tabs.map((tab, i) => {
            const Icon = icons[i]
            return (
              <button
                key={i}
                className={page === i ? 'selected' : ''}
                onClick={() => {
                  if (page === 7 && i !== 7 && aud) idle()
                  go(i)
                  fail('')
                }}
              >
                <Icon size={15} />
                {tab}
              </button>
            )
          })}
        </nav>
        <div className="wl-row">
          <button
            title={w('Undo')}
            disabled={!s.canUndo || !!s.draft}
            onClick={() => send({ type: 'undo' }, s.revision)}
          >
            <Undo2 size={14} />
          </button>
          <button
            title={w('Redo')}
            disabled={!s.canRedo || !!s.draft}
            onClick={() => send({ type: 'redo' }, s.revision)}
          >
            <Redo2 size={14} />
          </button>
          <button
            title={w('Play')}
            className="primary"
            onClick={() => {
              if (playing || aud) idle()
              else start(pos)
            }}
          >
            {playing || aud ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button
            title={w('Stop')}
            onClick={() => {
              idle()
              move(0)
            }}
          >
            <Square size={13} />
          </button>
          <code>
            {bar + 1}
            {'.'}
            {Math.floor((local * unit) / 16) + 1}
            {'.'}
            {Math.floor(local % (16 / unit)) + 1}
          </code>
          <button
            title={w('Export WAV')}
            onClick={() => run(async () => download(await exportWav(p, master), p.name + '.wav'))}
          >
            <Download size={14} />
            {'WAV'}
          </button>
          <button
            title={w('Portable project', '打包工程及采样')}
            onClick={() => run(async () => download(await portableCopy(s, [], portable), p.name + '.html'))}
          >
            {'HTML'}
          </button>
        </div>
      </div>
      {!portable && <SampleLink s={s} visible={page === 2 || page === 5} />}
      {s.draft && (
        <div className="wl-info">
          {w('Review the existing proposal first', '当前显示已提交版本。请先审阅现有草稿再编辑。')}
        </div>
      )}
      {busy && <progress />}
      {message && (
        <p className="wl-info" role="alert">
          {message}
        </p>
      )}
      <ReferenceStudio
        {...{ p, busy, aud, idle, stage, listen, run, master }}
        visible={page === 7}
        draft={!!s.draft}
      />
      {page === 7 ? null : page === 0 ? (
        <ProductionTimeline {...{ p, prod, save, run, fail, position: pos, seek, listen, open }} />
      ) : page === 1 ? (
        <div className="wl-page">
          <section>
            <Delivery {...{ p, master, run }} />
            <h3>{tabs[1]}</h3>
            <p>
              {w(
                'Processing order runs from top to bottom. The output guard remains last.',
                '由上到下处理，最后经过主音量和输出保护。',
              )}
            </p>
            <RackTools
              {...{ open, run }}
              measure={(i) => renderSong({ ...p, production: { ...prod, master: prod.master.slice(0, i) } })}
              chain={prod.master}
              lanes={lanes}
              save={(master) => save({ ...prod, master })}
            />
          </section>
        </div>
      ) : page === 2 ? (
        <StudioMix key={s.revision} {...common} />
      ) : page === 3 ? (
        <>
          {!portable && <Connections />}
          <StudioDiagnostics key={s.revision} {...common} />
        </>
      ) : page === 5 ? (
        <Coach key={s.revision} {...common} />
      ) : page === 6 ? (
        <StageRoom key={s.revision} {...{ s, portable, stage, run, open, listen }} />
      ) : (
        <Versions {...{ s, portable, stage, run, listen, open }} />
      )}
    </div>
  )
}

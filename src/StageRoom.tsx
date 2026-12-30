import { useEffect, useState, useRef, useMemo } from 'react'
import { word as w } from './StudioTools.tsx'
import { grid, LoopBank, nextEdge, compareAudio, combineParts } from './deck.ts'
import {
  defaultMatrix,
  states,
  exportGame,
  gameLayers,
  stateGains,
  cuePlan,
  type CuePack,
} from './game-score.ts'
import { joinLoop, type Engine } from './audio.ts'
import { download, msg, request } from './util.ts'
import type { Project, Session, Edit } from './types.ts'
import { IDS } from './types.ts'
import { changes, selectedEdits } from './cherry.ts'
import { renderSong, PatternCache } from './song-render.ts'
import { mergeVersion, type Version, type VersionInfo } from './versions.ts'
import { applyEdits } from './core.ts'
import { scoreMap } from './score-map.ts'
import { jamBar } from './jam.ts'
import { Play, Square } from 'lucide-react'
export type OpenDeck = (done: () => void) => ReturnType<Engine['openDeck']>
type Stage = (edits: Edit[], label: string) => Promise<void>
type Run = (job: () => Promise<void>) => void
function useBank(open: OpenDeck) {
  const ref = useRef<LoopBank | undefined>(undefined)
  const [live, active] = useState(false)
  const stop = () => ref.current?.close()
  useEffect(() => () => ref.current?.close(), [])
  async function start(prepare: (d: LoopBank) => Promise<void>) {
    stop()
    const io = open(() => {
      active(false)
      ref.current = undefined
    })
    const d = (ref.current = new LoopBank(io))
    try {
      await io.ready
      if (!d.active) return
      await prepare(d)
      if (d.active) active(true)
    } catch (e) {
      d.close()
      throw e
    }
  }
  return { live, start, stop, ref }
}
const partName = (id: string) =>
  ({ drums: w('Drums', '鼓组'), bass: w('Bass', '贝斯'), lead: w('Lead', '主音'), pad: w('Pad', '铺底') })[
    id
  ] ?? id
const cueName = (i: number) => w(states[i], ['探索', '紧张', '战斗', '首领战', '胜利'][i])
export function CompareTakes({
  base,
  list,
  get,
  stage,
  open,
  run,
}: {
  base: Project
  list: VersionInfo[]
  get: (id: string) => Promise<Version>
  stage: Stage
  open: OpenDeck
  run: Run
}) {
  const [expanded, expand] = useState(false)
  const [ids, set] = useState<string[]>(['', '', ''])
  const [picks, assign] = useState<Record<string, number>>({})
  const [range, trim] = useState(true),
    [active, show] = useState(0)
  const bank = useBank(open),
    gains = useRef<number[]>([])
  const [seconds, duration] = useState(0)
  const available = () => Promise.all(ids.map(async (id) => (id ? (await get(id)).project : base)))
  async function start(d: LoopBank) {
    const { buffers, gains: levels, seconds } = await compareAudio(await available(), range)
    if (!d.active) return
    gains.current = levels
    d.start(
      buffers,
      levels.map((v, i) => (i === 0 ? v : 0)),
    )
    show(0)
    duration(seconds)
  }
  const roles =
    base.production?.timeline?.lanes
      .filter((l) => l.source !== 'group' && !['mix', ...IDS].includes(l.source))
      .map((l) => [l.id, l.name]) ?? []
  return (
    <details
      className="wl-duet wl-deck"
      onToggle={(e) => {
        expand(e.currentTarget.open)
        if (!e.currentTarget.open) bank.stop()
      }}
    >
      <summary>{w('Compare & combine', '对比与组合')} · A / B / C</summary>
      {expanded && (
        <>
          <div className="wl-takes">
            {ids.map((id, i) => (
              <div key={i}>
                <button
                  className={bank.live && i === active ? 'selected' : ''}
                  disabled={!bank.live}
                  onClick={() => {
                    bank.ref.current?.mix(gains.current.map((v, j) => (j === i ? v : 0)))
                    show(i)
                  }}
                >
                  {'ABC'[i]}
                </button>
                <select
                  aria-label={'Take ' + 'ABC'[i]}
                  value={id}
                  onChange={(e) => {
                    bank.stop()
                    set(ids.map((v, j) => (j === i ? e.target.value : v)))
                  }}
                >
                  <option value="">{w('Original')}</option>
                  {list.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <div className="wl-row">
            <label>
              <input
                type="checkbox"
                checked={range}
                onChange={(e) => {
                  bank.stop()
                  trim(e.target.checked)
                }}
              />
              {w('Changed range', '仅听改动区间')}
            </label>
            <button
              className="primary"
              disabled={ids.every((x) => !x)}
              onClick={() => (bank.live ? bank.stop() : run(() => bank.start(start)))}
            >
              {bank.live ? <Square size={13} /> : <Play size={13} />}{' '}
              {bank.live ? w('Stop') : w('Matched loop', '等响循环')}
            </button>
            {bank.live && (
              <small>
                {seconds.toFixed(2)} s ·{' '}
                {gains.current.map((g) => (20 * Math.log10(g)).toFixed(1)).join(' / ')} dB
              </small>
            )}
          </div>
          <div className="wl-row">
            {[
              ...IDS.map((k) => [k, partName(k)]),
              ...roles,
              ...[36, 38, 42, 46].map((k) => ['drums/' + k, 'MIDI ' + k]),
            ].map(([key, name]) => (
              <label key={key}>
                {name}{' '}
                <select
                  value={picks[key] ?? -1}
                  aria-label={'Part ' + key}
                  onChange={(e) => assign({ ...picks, [key]: +e.target.value })}
                >
                  <option value={-1}>—</option>
                  {ids.map(
                    (id, i) =>
                      id && (
                        <option key={i} value={i}>
                          {'ABC'[i]}
                        </option>
                      ),
                  )}
                </select>
              </label>
            ))}
          </div>
          <button
            onClick={() =>
              run(async () => {
                bank.stop()
                await stage(combineParts(base, await available(), picks), 'A / B / C')
              })
            }
          >
            {w('Review combination', '审阅组合')}
          </button>
        </>
      )}
    </details>
  )
}
export function GameScore({ p, open, run }: { p: Project; open: OpenDeck; run: Run }) {
  const [matrix, set] = useState(defaultMatrix),
    [state, choose] = useState(0)
  const [beat, quantize] = useState(false),
    [fade, smooth] = useState(0.22)
  const [text, write] = useState('')
  const [time, when] = useState(0)
  const [path, route] = useState<number[]>([])
  const pack = useRef<CuePack | undefined>(undefined)
  const bank = useBank(open)
  const get = async () => pack.current ?? (pack.current = await gameLayers(p))
  function cue(i: number, m = matrix) {
    choose(i)
    const d = bank.ref.current,
      a = pack.current
    if (!d?.active || !a || !d.duration) return
    const edge = nextEdge(d.now + 0.04, d.anchor, d.duration, beat ? a.plan.beats : a.plan.bars)
    d.mix(stateGains(a, m, i), edge, fade)
    when((edge - d.anchor) % d.duration)
  }
  function input() {
    const { cues, gains } = cuePlan(text, matrix)
    set(gains)
    route(cues)
    cue(cues[0], gains)
  }
  return (
    <section className="wl-deck">
      <h3>{w('Game score', '游戏配乐')}</h3>
      <div className="wl-row">
        <button
          className="primary"
          onClick={() =>
            bank.live
              ? bank.stop()
              : run(() =>
                  bank.start(async (d) => {
                    const pack = await get()
                    d.start(pack.buffers, stateGains(pack, matrix, state))
                    when(0)
                  }),
                )
          }
        >
          {bank.live ? <Square size={14} /> : <Play size={14} />}{' '}
          {bank.live ? w('Stop') : w('Play layers', '播放分层')}
        </button>
        <select aria-label="Quantize cue" value={Number(beat)} onChange={(e) => quantize(!!+e.target.value)}>
          <option value={0}>{w('Next bar', '下一小节')}</option>
          <option value={1}>{w('Next beat', '下一拍')}</option>
        </select>
        <label>
          {w('Fade', '淡化')} {fade.toFixed(2)} s{' '}
          <input
            type="range"
            min={0.02}
            max={2}
            step={0.01}
            value={fade}
            onChange={(e) => smooth(+e.target.value)}
          />
        </label>
        {bank.live && (
          <small>
            {cueName(state)} · {time.toFixed(2)} s
          </small>
        )}
      </div>
      <div className="wl-row">
        {states.map((v, i) => (
          <button key={v} className={i === state ? 'selected' : ''} onClick={() => cue(i)}>
            {cueName(i)}
          </button>
        ))}
      </div>
      <div className="wl-layers">
        {IDS.map((id, j) => (
          <label key={id}>
            <span>{partName(id)}</span>
            <strong>{Math.round(matrix[state][j] * 100)}%</strong>
            <input
              type="range"
              step={0.01}
              min={0}
              max={1}
              value={matrix[state][j]}
              onChange={(e) => {
                const m = matrix.map((row, i) =>
                  i === state ? row.map((v, k) => (j === k ? +e.target.value : v)) : row,
                )
                set(m)
                cue(state, m)
              }}
            />
          </label>
        ))}
      </div>
      <div className="wl-row">
        <input
          placeholder={w('Combat', '战斗')}
          aria-label="Cue"
          value={text}
          onChange={(e) => write(e.target.value)}
        />
        <button onClick={() => run(async () => input())}>{w('Cue', '切换状态')}</button>
        <button
          onClick={() =>
            run(async () => {
              const value = await get()
              download(await exportGame(value, matrix, fade, beat, path), 'Wirelude-score.zip')
            })
          }
        >
          Unity + Godot · ZIP
        </button>
      </div>
      {path.length > 1 && (
        <div className="wl-row">
          {path.map((v, i) => (
            <button key={i} onClick={() => cue(v)}>
              {i + 1} · {cueName(v)}
            </button>
          ))}
        </div>
      )}
      <small>
        {w('Timeline stems', '时间线分轨')} ·{' '}
        {w(
          'Before groups and master. Mix clips use the four original tracks.',
          '编组和母带处理前的分轨。混音片段使用原始四轨。',
        )}
      </small>
    </section>
  )
}
function JamMap({ current, bar }: { current: Project; bar: number }) {
  const sections = useMemo(() => scoreMap(current).sections, [current])
  const start = Math.max(0, Math.floor((bar - 1) / 16) * 16)
  const window = sections.slice(start, start + 16)
  const peak = Math.max(1, ...window.map((s) => s.notes))
  return (
    <div className="wl-jam-map" dir="ltr">
      {window.map((s, i) => (
        <div key={i} aria-current={bar === start + i + 1 ? 'step' : undefined} title={s.chord?.name}>
          <div>
            <i style={{ height: (100 * s.notes) / peak + '%' }} />
          </div>
          <span>{start + i + 1}</span>
        </div>
      ))}
    </div>
  )
}
export function Ensemble({
  s,
  open,
  run,
  stage,
  portable,
}: {
  s: Session
  open: OpenDeck
  run: Run
  stage: Stage
  portable: boolean
}) {
  const bank = useBank(open)
  const [current, set] = useState<Project>(s.project)
  const take = useRef(current)
  const [role, choose] = useState<'drums' | 'bass' | 'both'>('both')
  const [auto, enable] = useState(true)
  const [info, report] = useState('')
  const [beat, at] = useState(0)
  const midi = useRef<number | undefined>(undefined)
  const [device, setDevice] = useState('')
  const [brief, describe] = useState('')
  const release = useRef<(() => void) | undefined>(undefined)
  const preparing = useRef(false)
  const epoch = useRef(0)
  const until = useRef(0)
  const lead = useRef(0.1)
  const patternCache = useMemo(() => new PatternCache(), [s.project])
  const previous = useRef<Project[]>([])
  const project = s.project
  const clock = useMemo(() => grid(project), [project])
  const mounted = useRef(true)
  const seed = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      epoch.current++
      release.current?.()
    }
  }, [])
  function listenMIDI() {
    return run(async () => {
      if (device) {
        release.current?.()
        setDevice('')
        midi.current = undefined
        return
      }
      if (!navigator.requestMIDIAccess) throw Error('Web MIDI is unavailable')
      const m = await navigator.requestMIDIAccess({ sysex: false })
      if (!mounted.current) return
      const ports = Array.from(m.inputs.values())
      if (!ports.length) throw Error('No MIDI input')
      const on = (event: MIDIMessageEvent) => {
        const data = event.data
        if (data && (data[0] & 240) === 144 && data[2] > 0) {
          midi.current = data[1]
          setDevice('MIDI · ' + data[1])
        }
      }
      for (const x of ports) x.addEventListener('midimessage', on)
      release.current = () => ports.forEach((x) => x.removeEventListener('midimessage', on))
      setDevice(ports.map((x) => x.name).join(', ') || 'MIDI')
    })
  }
  async function next(manual?: Project, history = true) {
    const d = bank.ref.current
    if (!d?.active || !d.duration) return
    if (!manual && (preparing.current || d.now < until.current)) return
    const token = ++epoch.current
    const begin = d.now
    const edge = nextEdge(begin + lead.current, d.anchor, d.duration, clock.bars)
    const bar = clock.bars.findIndex((t) => Math.abs(t - ((edge - d.anchor) % d.duration)) < 0.003)
    const index = bar < 0 ? 0 : bar
    preparing.current = true
    try {
      const version = manual ?? jamBar(project, index, role, seed.current++, midi.current, take.current)
      const buffer = joinLoop(await renderSong(version, { patternCache }))
      if (!d.active || epoch.current !== token) return
      // Reserve enough time for the measured cost of the full score, even
      // when it takes longer than one bar. Keep playing the old loop on a miss.
      lead.current = Math.max((d.now - begin) * 1.25 + 0.1, lead.current * 0.75)
      if (!manual && d.now + 0.04 >= edge) {
        report(w('Waiting for next bar', '等待下一小节'))
        until.current = edge + 0.03
        return
      }
      if (manual && d.revoke()) until.current = 0
      const time = manual
        ? nextEdge(Math.max(until.current, d.now + 0.04), d.anchor, d.duration, clock.bars)
        : edge
      d.replace(buffer, time)
      until.current = time + 0.04
      if (!history) previous.current.pop()
      if (history) {
        previous.current.push(take.current)
        if (previous.current.length > 8) previous.current.shift()
      }
      take.current = version
      set(version)
      const destination = manual
        ? clock.bars.findIndex((t) => Math.abs(t - ((time - d.anchor) % d.duration)) < 0.003)
        : index
      report(
        (history ? '' : w('Undo') + ' · ') +
          w('Next bar', '下一小节') +
          ' · ' +
          (destination < 0 ? 1 : destination + 1) +
          ' · ' +
          (manual ? 'A/B' : role === 'both' ? partName('drums') + ' + ' + partName('bass') : partName(role)),
      )
    } catch (e) {
      report(msg(e))
      until.current = d.now + 0.75
    } finally {
      if (epoch.current === token) preparing.current = false
    }
  }
  useEffect(() => {
    if (!bank.live) return
    const timer = setInterval(() => {
      const d = bank.ref.current
      if (!d?.active) return
      const i = clock.bars.findLastIndex((t) => t <= d.elapsed)
      at(i + 1)
      if (auto) void next()
    }, 160)
    return () => clearInterval(timer)
  }, [bank.live, role, auto])
  function undo() {
    enable(false)
    const d = bank.ref.current,
      last = previous.current.at(-1)
    if (!last || !d?.active) return
    if (d.revoke()) {
      previous.current.pop()
      take.current = last
      set(last)
      report(w('Undo'))
      until.current = 0
    } else void next(last, false)
  }
  async function duet() {
    enable(false)
    const { branches } = await request<{ branches: { version?: { id: string }; error?: string }[] }>(
      'branches',
      { revision: s.revision, track: 'drums', prompt: brief, duet: true },
    )
    if (!mounted.current) return
    let combined = take.current
    for (const item of branches) {
      if (!item.version) throw Error(item.error ?? 'Missing branch')
      const v = await request<Version>('versions', { action: 'get', id: item.version.id })
      const result = mergeVersion(project, v.project, combined)
      if (result.conflicts.length) throw Error(result.conflicts.join('/'))
      if (result.edits.length) combined = applyEdits(combined, result.edits)
    }
    if (bank.ref.current?.active) await next(combined)
    else {
      take.current = combined
      set(combined)
    }
  }
  return (
    <section className="wl-deck">
      <h3>{w('Live ensemble', '实时合奏')}</h3>
      <div className="wl-row">
        <button
          className="primary"
          onClick={() =>
            bank.live
              ? bank.stop()
              : run(() =>
                  bank.start(async (d) => {
                    if (clock.duration > 180) throw Error('Select a shorter loop (≤180 s)')
                    until.current = 0
                    const start = d.now
                    const first = joinLoop(await renderSong(take.current, { patternCache }))
                    lead.current = (d.now - start) * 1.1 + 0.1
                    report('')
                    d.start([first], [1])
                  }),
                )
          }
        >
          {bank.live ? <Square size={14} /> : <Play size={14} />}{' '}
          {bank.live ? w('Stop') : w('Start jam', '开始合奏')}
        </button>
        <select value={role} aria-label="Jam parts" onChange={(e) => choose(e.target.value as typeof role)}>
          <option value="both">
            {w('Drums')} + {w('Bass')}
          </option>
          <option value="drums">{w('Drums')}</option>
          <option value="bass">{w('Bass')}</option>
        </select>
        <label>
          <input type="checkbox" checked={auto} onChange={(e) => enable(e.target.checked)} />
          {w('Auto variation', '自动变奏')}
        </label>
        <button className={device ? 'selected' : ''} onClick={listenMIDI}>
          {device || 'MIDI → ' + w('Bass')}
        </button>
        {bank.live && (
          <small>
            {beat} / {clock.bars.length} · {info}
          </small>
        )}
      </div>
      <JamMap current={current} bar={bank.live ? beat : 0} />
      <div className="wl-row">
        <button disabled={!bank.live || auto} onClick={() => void next()}>
          {w('Next bar', '下一小节')}
        </button>
        <button disabled={!previous.current.length || !bank.live} onClick={undo}>
          {w('Undo')}
        </button>
        <button
          disabled={current === project}
          onClick={() => {
            enable(false)
            bank.stop()
            previous.current = []
            take.current = project
            set(project)
          }}
        >
          {w('Original')}
        </button>
        <button
          disabled={current === project || !!s.draft}
          onClick={() =>
            run(async () => {
              bank.stop()
              await stage(selectedEdits(project, changes(project, current)), 'Live ensemble')
            })
          }
        >
          {w('Review', '审阅')}
        </button>
      </div>
      <small>
        {w(
          'Local variations follow the next bar. MIDI guides the bass. Only reviewed edits enter the project.',
          '本地变奏在下一小节进入。MIDI 引导贝斯，审阅后才写入工程。',
        )}
      </small>
      {!portable && (
        <details>
          <summary>
            Codex · {w('Drums')} + Claude Code · {w('Bass')}
          </summary>
          <p>
            {w(
              'Send the current score and instructions to both CLIs. Each take is saved in Versions.',
              '将当前乐谱和要求发送给两个本地 CLI。各自的候选会保存在版本中。',
            )}
          </p>
          <div className="wl-row">
            <input
              value={brief}
              maxLength={3800}
              placeholder={w('Describe the edit', '描述你的修改')}
              onChange={(e) => describe(e.target.value)}
            />
            <button disabled={!brief.trim()} onClick={() => run(duet)}>
              {w('Send to both', '同时发送')}
            </button>
          </div>
        </details>
      )}
    </section>
  )
}
export function StageRoom(props: { s: Session; open: OpenDeck; run: Run; stage: Stage; portable: boolean }) {
  return (
    <div className="wl-page">
      <Ensemble {...props} />
      <GameScore p={props.s.project} open={props.open} run={props.run} />
    </div>
  )
}

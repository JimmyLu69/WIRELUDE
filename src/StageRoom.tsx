import { SceneDesk } from './SceneDesk.tsx'
import { Hum } from './Hum.tsx'
import { useEffect, useState, useRef, useMemo } from 'react'
import { useProjectValue } from './local-project.ts'
import { word as w } from './StudioTools.tsx'
import { grid, LoopBank, nextEdge, compareAudio, combineParts } from './deck.ts'
import {
  defaultMatrix,
  states,
  exportGame,
  gameLayers,
  gameLayout,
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
import { barRender, recentBars } from './bar-render.ts'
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
export function GameScore({
  p,
  open,
  run,
  portable,
}: {
  p: Project
  open: OpenDeck
  run: Run
  portable: boolean
}) {
  const [matrix, set, dirty] = useProjectValue(
    p,
    'game/matrix',
    defaultMatrix,
    (v): v is number[][] =>
      Array.isArray(v) &&
      v.length === states.length &&
      v.every(
        (row) =>
          Array.isArray(row) && row.length === 4 && row.every((n) => Number.isFinite(n) && n >= 0 && n <= 1),
      ),
  )
  const [state, choose] = useProjectValue(
    p,
    'game/state',
    0,
    (v): v is number => typeof v === 'number' && !!states[v],
  )
  const [beat, quantize] = useProjectValue(p, 'game/beat', false)
  const [fade, smooth] = useProjectValue(
    p,
    'game/fade',
    0.22,
    (v): v is number => typeof v === 'number' && v >= 0.02 && v <= 2,
  )
  const [text, write] = useProjectValue(p, 'game/text', '')
  const [time, when] = useState(0)
  const [path, route] = useProjectValue<number[]>(
    p,
    'game/path',
    [],
    (v): v is number[] => Array.isArray(v) && v.every((n) => !!states[n]),
  )
  const [introBars, intro] = useState(0)
  const [endBar, endAt] = useState(0)
  const [postRoll, tail] = useState(4)
  const [processed, processMix] = useState(false)
  const layout = useMemo(() => {
    try {
      return gameLayout(p, endBar || undefined).layers
    } catch {
      // An incomplete end-bar entry can be outside the score during typing.
      return []
    }
  }, [p, endBar])
  const pack = useRef<CuePack | undefined>(undefined)
  const bank = useBank(open)
  const pending = useRef<Promise<CuePack> | undefined>(undefined)
  useEffect(() => {
    bank.stop()
    pack.current = undefined
    pending.current = undefined
  }, [p, processed, endBar, introBars, postRoll])
  const get = async () => {
    if (pack.current) return pack.current
    const job = (pending.current ??= gameLayers(p, {
      processed,
      bars: endBar || undefined,
      introBars,
      tailSeconds: postRoll,
    }))
    try {
      const next = await job
      if (job !== pending.current) throw Error(w('Mix changed. Try again.', '混音已改变，请再试。'))
      return (pack.current = next)
    } finally {
      if (pending.current === job) pending.current = undefined
    }
  }
  function cue(i: number, m = matrix) {
    choose(i)
    const d = bank.ref.current,
      a = pack.current
    if (!d?.active || !a || !d.duration) return
    const intro = a.loopStartFrame / 48000
    const points = beat ? a.plan.beats : a.plan.bars
    const repeating = intro > 0 && d.now + 0.04 >= d.anchor + d.duration
    const edge = repeating
      ? nextEdge(
          d.now + 0.04,
          d.anchor + d.duration,
          d.duration - intro,
          points.filter((x) => x >= intro).map((x) => x - intro),
        )
      : nextEdge(d.now + 0.04, d.anchor, d.duration, points)
    d.mix(stateGains(a, m, i), edge, fade)
    when(
      intro && edge >= d.anchor + d.duration
        ? intro + ((edge - d.anchor - d.duration) % (d.duration - intro))
        : (edge - d.anchor) % d.duration,
    )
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
      {dirty && <small role="alert">{w('Storage full', '本地存储已满')}</small>}
      <div className="wl-row">
        <button
          className="primary"
          onClick={() =>
            bank.live
              ? bank.stop()
              : run(() =>
                  bank.start(async (d) => {
                    const pack = await get()
                    d.start(
                      pack.buffers,
                      stateGains(pack, matrix, state),
                      pack.loopStartFrame
                        ? { buffers: pack.repeats, start: pack.loopStartFrame / 48000 }
                        : undefined,
                    )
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
      {layout.length > 0 && layout.length <= 16 && (
        <details>
          <summary>
            {cueName(state)} · {layout.length} × WAV
          </summary>
          {layout.map(({ lane, role, name }, i) => (
            <div key={i} className="wl-row" title={lane.id}>
              <code>layer{i}.wav</code>
              <span>
                {name} · {partName(IDS[role])}
              </span>
              <strong>{Math.round(matrix[state][role] * 100)}%</strong>
            </div>
          ))}
        </details>
      )}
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
              const value = pack.current
                ? pack.current
                : await gameLayers(p, {
                    archive: true,
                    introBars,
                    bars: endBar || undefined,
                    tailSeconds: postRoll,
                    processed,
                  })
              download(await exportGame(value, matrix, fade, beat, path), 'Wirelude-score.zip')
            })
          }
        >
          Unity + Godot + Unreal · ZIP
        </button>
        <label>
          Intro{' '}
          <input
            aria-label="Intro"
            type="number"
            min={0}
            max={Math.max(0, (p.production?.timeline?.bars ?? p.patch?.bars ?? 8) - 1)}
            value={introBars}
            onChange={(e) => intro(Number(e.target.value))}
          />{' '}
          bars
        </label>
        <label>
          {w('Last bar', '循环终点小节')}{' '}
          <input
            type="number"
            min={1}
            max={p.production?.timeline?.bars ?? p.patch?.bars ?? 8}
            placeholder={String(p.production?.timeline?.bars ?? p.patch?.bars ?? 8)}
            value={endBar || ''}
            onChange={(e) => endAt(Number(e.target.value))}
          />
        </label>
        <label>
          {w('Tail (s)', '尾音（秒）')}{' '}
          <input
            type="number"
            min={0}
            max={12}
            step={0.25}
            value={postRoll}
            onChange={(e) => tail(Number(e.target.value))}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={processed}
            onChange={(e) => {
              bank.stop()
              pack.current = undefined
              pending.current = undefined
              processMix(e.target.checked)
            }}
          />
          {w('Include groups and master', '包含编组和母带')}
        </label>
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
      <SceneDesk cues={path} {...{ p, open, run, portable, matrix, beat, fade, state }} load={get} />
      <small>
        {w('Timeline stems', '时间线分轨')} ·{' '}
        {processed
          ? w(
              'Set all layers to 100% to match the finished loop after safety gain. Nonlinear effects depend on layer order.',
              '各层均设为 100% 时匹配带安全增益的成品循环。非线性效果随分层顺序而变。',
            )
          : w(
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
  const [role, choose] = useState<Parameters<typeof jamBar>[2]>('both')
  const [ahead, prepare] = useState(2),
    [capture, limit] = useState(4),
    [quartet, expand] = useState(false)
  const activeAudio = useRef<AudioBuffer | undefined>(undefined),
    lastAudio = useRef<AudioBuffer | undefined>(undefined)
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
      const last = Math.min(clock.bars.length, index + (manual || !auto ? 1 : ahead))
      let version = manual ?? take.current
      if (!manual) {
        for (let bar = index; bar < last; bar++) {
          try {
            version = jamBar(project, bar, role, seed.current++, midi.current, version)
          } catch (e) {
            if (!(e instanceof Error) || e.message !== 'No playable notes in the next bar') throw e
          }
        }
        if (version === take.current) throw Error('No playable notes in the next bar')
      }
      const buffer =
        manual || !activeAudio.current
          ? joinLoop(await renderSong(version, { patternCache }))
          : await barRender(
              version,
              activeAudio.current,
              clock.bars[index],
              clock.bars[last] ?? clock.duration,
              patternCache,
            )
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
      lastAudio.current = activeAudio.current
      activeAudio.current = buffer
      until.current = time + (manual ? 0 : clock.bars[last - 1] - clock.bars[index]) + 0.04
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
  }, [bank.live, role, auto, ahead])
  function undo() {
    enable(false)
    const d = bank.ref.current,
      last = previous.current.at(-1)
    if (!last || !d?.active) return
    if (d.revoke()) {
      activeAudio.current = lastAudio.current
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
      { revision: s.revision, track: 'drums', prompt: brief, duet: true, quartet },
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
                    epoch.current++
                    preparing.current = false
                    until.current = 0
                    const start = d.now
                    const first = joinLoop(await renderSong(take.current, { patternCache }))
                    lead.current = (d.now - start) * 1.1 + 0.1
                    report('')
                    activeAudio.current = first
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
          <option value="lead">{partName('lead')}</option>
          <option value="pad">{partName('pad')}</option>
          <option value="all">{w('All parts', '全部声部')}</option>
        </select>
        <label>
          {w('Prepare', '预备')}
          <select aria-label="Bars ahead" value={ahead} onChange={(e) => prepare(+e.target.value)}>
            {[2, 3, 4].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          {w('Bars', '小节')}
        </label>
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
      {bank.live && (
        <div className="wl-row">
          <label>
            {w('Last bars', '最近小节')}
            <select aria-label="Recent bars" value={capture} onChange={(e) => limit(+e.target.value)}>
              {[1, 2, 4, 8].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <button
            disabled={!!s.draft || current === project}
            onClick={() =>
              run(async () => {
                const deck = bank.ref.current
                if (!deck?.active) return
                const time = deck.elapsed
                const end = clock.bars.findLastIndex((t) => t <= time)
                const audible = time >= 0 && deck.scheduled ? (previous.current.at(-1) ?? current) : current
                const edits = recentBars(project, audible, end, capture)
                bank.stop()
                await stage(edits, 'Jam · ' + capture)
              })
            }
          >
            {w('Capture to review', '截取并审阅')}
          </button>
        </div>
      )}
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
            <label>
              <input type="checkbox" checked={quartet} onChange={(e) => expand(e.target.checked)} />+ Codex ·{' '}
              {partName('lead')} + Claude Code · {partName('pad')}
            </label>
            <button disabled={!brief.trim()} onClick={() => run(duet)}>
              {quartet ? w('Four parts', '四声部') : w('Send to both', '同时发送')}
            </button>
          </div>
        </details>
      )}
    </section>
  )
}
export function StageRoom(props: {
  listen: (b: AudioBuffer) => void
  s: Session
  open: OpenDeck
  run: Run
  stage: Stage
  portable: boolean
}) {
  return (
    <div className="wl-page">
      <Ensemble {...props} />
      <section className="wl-deck">
        <Hum p={props.s.project} {...props} />
      </section>
      <GameScore portable={props.portable} p={props.s.project} open={props.open} run={props.run} />
    </div>
  )
}

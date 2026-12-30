import { useEffect, useRef, useState } from 'react'
import { grid, nextEdge } from './deck.ts'
import type { Project } from './types.ts'
import type { OpenDeck } from './StageRoom.tsx'
import { states, type CuePack } from './game-score.ts'
import { type Scene, pickup, exportScenes, printScene, sceneDefaults, type SceneMark } from './scenes.ts'
import { word as w } from './StudioTools.tsx'
import { download, msg } from './util.ts'
import { useProjectValue } from './local-project.ts'
type Playing = {
  node: AudioBufferSourceNode
  level: GainNode
  start: number
  edges: number[]
  duration: number
}
export function SceneDesk({
  p,
  load,
  matrix,
  state,
  fade,
  beat,
  open,
  run,
  portable,
}: {
  p: Project
  load: () => Promise<CuePack>
  matrix: number[][]
  state: number
  fade: number
  beat: boolean
  open: OpenDeck
  run: (fn: () => Promise<void>) => void
  portable: boolean
}) {
  const bars = grid(p).bars.length
  const [scenes, set] = useProjectValue(
    p,
    'scenes/' + bars,
    sceneDefaults(bars),
    (v): v is Scene[] =>
      Array.isArray(v) &&
      v.length === states.length &&
      v.every(
        (x) =>
          x &&
          Number.isInteger(x.first) &&
          Number.isInteger(x.last) &&
          x.first >= 1 &&
          x.last <= bars &&
          x.last >= x.first &&
          typeof x.rate === 'number' &&
          x.rate >= 0.7 &&
          x.rate <= 1.4 &&
          typeof x.filter === 'number' &&
          x.filter >= 0 &&
          x.filter <= 1,
      ),
  )
  const [marks, mark] = useProjectValue<SceneMark[]>(
    p,
    'markers',
    [],
    (v): v is SceneMark[] =>
      Array.isArray(v) &&
      v.every(
        (x) => x && Number.isFinite(x.time) && x.time >= 0 && Number.isInteger(x.state) && states[x.state],
      ),
  )
  const [hp, health] = useState(1),
    [linked, connect] = useState(false),
    [current, show] = useState(-1)
  const [film, clip] = useState(''),
    [message, report] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const bus = useRef<ReturnType<OpenDeck> | undefined>(undefined),
    playing = useRef<Playing | undefined>(undefined)
  const seq = useRef(0),
    last = useRef(-1)
  const scene = scenes[state]
  useEffect(
    () => () => {
      bus.current?.cancel()
    },
    [],
  )
  useEffect(
    () => () => {
      if (film) URL.revokeObjectURL(film)
    },
    [film],
  )
  async function trigger(index: number, life = hp) {
    if (!states[index]) return
    if (!bus.current || bus.current.closed)
      bus.current = open(() => {
        seq.current++
        playing.current = undefined
        show(-1)
        bus.current = undefined
      })
    const io = bus.current,
      id = ++seq.current
    try {
      await io.ready
      const pack = await load()
      if (io.closed || id !== seq.current) return
      const { audio, edges } = printScene(pack, matrix, index, scenes[index], beat, life)
      const c = io.ctx,
        prior = playing.current
      const t = prior
        ? nextEdge(Math.max(c.currentTime + 0.025, prior.start), prior.start, prior.duration, prior.edges)
        : c.currentTime + 0.045
      const attach = (b: AudioBuffer, loop: boolean, start: number) => {
        const node = c.createBufferSource(),
          level = c.createGain()
        node.loop = loop
        node.buffer = b
        node.connect(level).connect(io.out)
        io.sources.add(node)
        node.onended = () => {
          io.sources.delete(node)
          node.disconnect()
          level.disconnect()
        }
        node.start(start)
        return { node, level }
      }
      if (prior) {
        prior.level.gain.cancelAndHoldAtTime(t)
        prior.level.gain.linearRampToValueAtTime(0, t + fade)
        prior.node.stop(t + fade + 0.05)
        const impact = attach(pickup(pack), false, Math.max(t - 0.14, c.currentTime + 0.005))
        impact.level.gain.value = 0.32
      }
      const { node, level } = attach(audio, true, t)
      level.gain.setValueAtTime(0, t)
      level.gain.linearRampToValueAtTime(0.82, t + (prior ? fade : 0.018))
      playing.current = { node, level, start: t, edges, duration: audio.duration }
      show(index)
      report(states[index] + ' · ' + audio.duration.toFixed(2) + ' s · ' + Math.round(life * 100) + '% HP')
    } catch (e) {
      if (id === seq.current) {
        report(msg(e))
        io.cancel()
      }
    }
  }
  useEffect(() => {
    if (!linked || portable) return
    const on = (event: Event) => {
      const { state, hp = 1 } = (event as CustomEvent).detail
      health(hp)
      // A game may drive a loop only after a local user gesture has opened the deck.
      if (bus.current && !bus.current.closed) void trigger(state, hp)
      else report(states[state] + ' · ' + w('Start preview', '启动试听'))
    }
    window.addEventListener('wirelude:game', on)
    return () => window.removeEventListener('wirelude:game', on)
  })
  return (
    <details className="wl-duet wl-scene">
      <summary>
        {w('Interactive scenes', '互动场景')} · {w('Video markers', '录像打点')}
      </summary>
      <p>
        {w(
          'Select a state above and choose its bar range. Playback rate also changes pitch.',
          '先在上方选择状态，再指定小节。变速会同步改变音高。',
        )}
      </p>
      <div className="wl-row">
        <b>{states[state]}</b>
        {(['first', 'last', 'rate', 'filter'] as const).map((k, i) => (
          <label key={k}>
            {w(['Start', 'End', 'Rate', 'Filter'][i], ['开始', '结束', '速率', '滤波'][i])}
            <input
              aria-label={'Scene ' + k}
              type="number"
              min={i < 2 ? 1 : i === 2 ? 0.7 : 0}
              max={i < 2 ? bars : i === 2 ? 1.4 : 1}
              step={i < 2 ? 1 : 0.05}
              value={scene[k]}
              onChange={(e) => {
                const v = e.target.valueAsNumber
                if (Number.isFinite(v))
                  set(
                    scenes.with(state, {
                      ...scene,
                      [k]: Math.max(+e.target.min, Math.min(+e.target.max, i < 2 ? Math.round(v) : v)),
                    }),
                  )
              }}
            />
          </label>
        ))}
        <label>
          Boss HP · {Math.round(hp * 100)}%
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={hp}
            onChange={(e) => health(+e.target.value)}
            onPointerUp={(e) => {
              if (current === 3) void trigger(3, +e.currentTarget.value)
            }}
          />
        </label>
      </div>
      <div className="wl-row">
        {states.map((v, i) => (
          <button key={i} className={current === i ? 'selected' : ''} onClick={() => void trigger(i)}>
            ▷ {v}
          </button>
        ))}
        <button disabled={current < 0} onClick={() => bus.current?.cancel()}>
          ■
        </button>
        {!portable && (
          <label>
            <input type="checkbox" checked={linked} onChange={(e) => connect(e.target.checked)} />
            {w('Local game link', '本地游戏连接')}
          </label>
        )}
        <button
          onClick={() =>
            run(async () =>
              download(
                await exportScenes(await load(), matrix, scenes, beat, fade, marks),
                'Wirelude-scenes.zip',
              ),
            )
          }
        >
          {w('Export scenes', '导出场景')} · ZIP
        </button>
      </div>
      <small>{message}</small>
      <div className="wl-row">
        <label className="wl-file">
          {w('Local video', '本地录像')}
          <input
            hidden
            aria-label="Scene video"
            type="file"
            accept="video/*"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) {
                last.current = -1
                clip(URL.createObjectURL(f))
              }
            }}
          />
        </label>
        <button
          disabled={!film}
          onClick={() => {
            const time = +video.current!.currentTime.toFixed(3)
            mark([...marks.filter((x) => x.time !== time), { state, time }].sort((a, b) => a.time - b.time))
          }}
        >
          {w('Add marker', '添加标记')} · {states[state]}
        </button>
      </div>
      {film && (
        <video
          ref={video}
          controls
          muted
          playsInline
          src={film}
          style={{ maxWidth: '100%', maxHeight: 260 }}
          onPause={() => {
            last.current = -1
            bus.current?.cancel()
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget
            if (v.paused) return
            const i = marks.findLastIndex((m) => m.time <= v.currentTime)
            if (i !== last.current) {
              last.current = i
              if (i >= 0) void trigger(marks[i].state)
              else bus.current?.cancel()
            }
          }}
        />
      )}
      {marks.length > 0 && (
        <div className="wl-row">
          {marks.map((m, i) => (
            <span key={i}>
              <button
                onClick={() => {
                  if (video.current) video.current.currentTime = m.time
                  void trigger(m.state)
                }}
              >
                {m.time} s · {states[m.state]}
              </button>
              <button onClick={() => mark(marks.filter((_, j) => i !== j))}>×</button>
            </span>
          ))}
        </div>
      )}
    </details>
  )
}

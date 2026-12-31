import { canAssign } from './melodic-role.ts'
import { PackShelf } from './PackShelf.tsx'
import { useEffect, useState, useRef } from 'react'
import { conductor } from './conductor.ts'
import { PerformanceGrid, EditAudio, Moves } from './PerformanceGrid.tsx'
import { Music2, Plus, Copy, Scissors, Snowflake, Lock, Unlock, Trash2 } from 'lucide-react'
import {
  initialSong,
  acousticBand,
  clipTrackNotes,
  clipNoteTime,
  sourceNotes,
  makeClip,
  makeLane,
  compTake,
  splitClip,
  laneSources,
  styles,
  type Lane,
  type Clip,
  type Production,
} from './production.ts'
import { word as w, title, Numeric, RackTools, TakeRecorder } from './StudioTools.tsx'
import { encodeWav } from './audio.ts'
import { renderSong } from './song-render.ts'
import type { Project } from './types.ts'
import { decodeSample, storeSample } from './samples.ts'
import { installBank, inspectBank } from './voices-bank-files.ts'
import { colors, download, noteName } from './util.ts'

const laneTones = [colors.bass, colors.pad, colors.lead, colors.drums, 'var(--audio)', 'var(--secondary)']
function laneColor(source: Lane['source'], index: number) {
  if (source === 'drums' || source === 'bass' || source === 'lead' || source === 'pad') return colors[source]
  return laneTones[index % laneTones.length]
}

function Preview({ c, l, p }: { c: Clip; l: Lane; p: Project }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current!,
      g = el.getContext('2d')!
    const ww = el.width,
      hh = el.height
    g.clearRect(0, 0, ww, hh)
    g.fillStyle = getComputedStyle(el).color
    const notes =
      c.localNotes || c.notes.length
        ? c.notes
        : p.tracks
            .filter((t) => l.source === 'mix' || t.id === (l.from ?? l.source))
            .flatMap((t) => clipTrackNotes(t, c))
    if (c.samples.length) {
      let current = true
      void decodeSample(new OfflineAudioContext(2, 1, 48000), c.samples[c.take])
        .then((b) => {
          if (!current) return
          const x = b.getChannelData(0)
          for (let i = 0; i < ww; i++) {
            let peak = 0
            for (let k = 0; k < 16; k++) {
              const f = (i + k / 16) / ww
              const pos = Math.floor(
                (((c.offset + ((c.reverse ? 1 - f : f) * c.length) / c.stretch) * 15) / p.bpm) * b.sampleRate,
              )
              peak = Math.max(peak, Math.abs(x[pos] ?? 0))
            }
            g.fillRect(i, ((1 - peak) * hh) / 2, 1, Math.max(1, peak * hh))
          }
        })
        .catch(() => {})
      return () => {
        current = false
      }
    }
    for (const n of notes)
      g.fillRect(
        (((n.step - c.offset) * c.stretch) / c.length) * ww,
        hh - ((n.pitch - 20) * hh) / 90,
        Math.max(2, ((n.length * c.stretch) / c.length) * ww - 1),
        2,
      )
  }, [c, l, p])
  return <canvas ref={canvas} width={480} height={34} />
}
type Props = {
  open: import('./matched.tsx').OpenDeck
  listen: (b: AudioBuffer) => void
  p: Project
  prod: Production
  save: (value: Production) => void
  run: (job: () => Promise<void>) => void
  fail: (s: string) => void
  position: number
  seek: (step: number) => void
}
import { localPrints, directSong } from './live-song.ts'
export function ProductionTimeline({ p, prod, save, run, fail, position, seek, listen, open }: Props) {
  const song = prod.timeline
  const [source, selectSource] = useState<Lane['source']>('piano')
  const drag = useRef<{ clip: Clip; pointer: number; x: number; edge: number; result?: Clip }>(undefined)
  const [active, select] = useState(''),
    [clip, focus] = useState(''),
    [manualZoom, scale] = useState(64)
  const [fit, setFit] = useState(true)
  const [width, resize] = useState(0)
  const viewport = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const measure = () => resize(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [!!song])
  const [at, setAt] = useState(0),
    [pitch, setPitch] = useState(60),
    [length, setLength] = useState(2),
    [velocity, setVelocity] = useState(0.8)
  const [start, setStart] = useState(0),
    [end, setEnd] = useState(16),
    [take, pick] = useState(0)
  const [program, programId] = useState(0)
  const [pedalStep, setPedalStep] = useState(0)
  const [latency, setLatency] = useState(() => Number(localStorage.getItem('wirelude.input.ms') ?? 0))
  useEffect(() => {
    const update = () => setLatency(Number(localStorage.getItem('wirelude.input.ms') ?? 0))
    window.addEventListener('wirelude-input-offset', update)
    return () => window.removeEventListener('wirelude-input-offset', update)
  }, [])
  const [curve, setCurve] = useState<'automation' | 'panAutomation' | 'sendAutomation'>('automation')
  if (!song)
    return (
      <div className="wl-intro">
        <div className="wl-overview">
          <div className="wl-caption">
            <Music2 size={16} />
            <strong>{p.name}</strong>
            <small>{p.bpm} BPM</small>
          </div>
          {p.tracks.map((track) => {
            const lo = Math.min(...track.notes.map((n) => n.pitch))
            const extent = Math.max(7, Math.max(...track.notes.map((n) => n.pitch)) - lo)
            return (
              <div
                key={track.id}
                className="wl-overview-lane"
                style={
                  {
                    '--tone': colors[track.id],
                    opacity: track.muted ? 0.4 : 1,
                  } as React.CSSProperties
                }
              >
                <b>{track.name}</b>
                <svg role="img" aria-label={track.name} viewBox="0 0 512 42" preserveAspectRatio="none">
                  {track.notes.map((n, j) => (
                    <rect
                      key={j}
                      x={n.step * 4}
                      y={34 - ((n.pitch - lo) * 28) / extent}
                      width={Math.max(2, n.length * 4 - 1)}
                      height={3.5}
                      rx={1.5}
                      fill="currentColor"
                      opacity={0.4 + n.velocity * 0.6}
                    />
                  ))}
                  <path
                    d={'M' + (position % 128) * 4 + ' 0v42'}
                    stroke="var(--ink)"
                    opacity=".65"
                    strokeWidth="1.5"
                  />
                </svg>
              </div>
            )
          })}
        </div>
        <h2>{w('Build a song', '把当前工程扩展成整首歌')}</h2>
        <p>
          {w(
            'Start with a repeating mix or edit the four parts separately. The original pattern stays editable.',
            '把当前混音铺到时间线上，或把四条编曲轨分开编辑。原有音符和接线会保留。',
          )}
        </p>
        <div className="wl-row">
          <button className="primary" onClick={() => save({ ...prod, timeline: initialSong(p) })}>
            {w('Use current mix', '使用当前混音')}
          </button>
          <button
            onClick={() =>
              save({
                ...prod,
                timeline: {
                  bars: 16,
                  lanes: p.tracks.map((t) => ({
                    ...makeLane(t.id, t.name),
                    clips: [makeClip(0, 128), makeClip(128, 128)],
                  })),
                },
              })
            }
          >
            {w('Start from tracks', '使用四条独立轨')}
          </button>
          <button onClick={() => save({ ...prod, timeline: acousticBand(p) })}>
            {w('Acoustic band', '实录乐队')}
          </button>
          <button onClick={() => save({ ...prod, timeline: { bars: 16, lanes: [] } })}>
            {w('Blank timeline', '空白时间线')}
          </button>
        </div>
      </div>
    )
  const lanes = song.lanes
  const l = lanes.find((row) => row.id === active) ?? lanes[0]
  const c = l?.clips.find((row) => row.id === clip) ?? l?.clips[0]
  const noteAt = c && (at < c.at || at >= c.at + c.length) ? c.at : at
  const clock = conductor(song, p.bpm),
    span = clock.span,
    mark = clock.markers[clock.barAt(position)]
  const zoom = fit && width > 162 ? Math.min(172, ((width - 162) * 16) / span) : manualZoom
  const prints = localPrints(p)
  const barBeat = (step: number) => {
    if (step >= span) return w('Bar', '小节') + ' ' + song.bars + ' · ' + w('End', '曲终')
    const m = clock.markers[clock.barAt(step)]
    return (
      w('Bar', '小节') +
      ' ' +
      (m.bar + 1) +
      ' · ' +
      w('Beat', '拍') +
      ' ' +
      +(1 + ((step - m.start) * m.unit) / 16).toFixed(2)
    )
  }
  let labelAt = 0
  const ticks = clock.markers.map(({ start, bar }) => {
    const x = (start * zoom) / 16
    if (x < labelAt) return ''
    labelAt = x + 6 + 7 * String(bar + 1).length
    return bar + 1
  })
  const tempoChange = (fields: Partial<Pick<typeof mark, 'bpm' | 'unit' | 'beats'>> | null) => {
    const { bar, bpm, beats, unit } = mark
    const changes = (song.changes ?? []).filter((c) => c.bar !== bar)
    if (fields) changes.push({ bar, bpm, beats, unit, ...fields })
    save({ ...prod, timeline: { ...song, changes: changes.sort((a, b) => a.bar - b.bar) } })
  }
  const choose = (l: Lane, c?: Clip) => {
    select(l.id)
    focus(c?.id ?? '')
    setStart(c?.at ?? 0)
    setAt(c ? Math.floor(c.at + c.length / 2) : 0)
    setEnd(c ? c.at + c.length : 16)
    pick(c?.take ?? 0)
  }
  const update = (rows: Lane[]) => save({ ...prod, timeline: { ...song, lanes: rows } })
  const change = (partial: Partial<Lane>, target = l) =>
    update(lanes.map((row) => (row.id === target.id ? { ...target, ...partial } : row)))
  const splice = (...next: Clip[]) => change({ clips: l.clips.flatMap((x) => (x.id === c.id ? next : x)) })
  const modify = (part: Partial<Clip>) => splice({ ...c, ...part })
  function dragClip(e: React.PointerEvent<HTMLButtonElement>, lane: Lane, clip: Clip) {
    if (e.button !== 0 || lane.frozen || lane.locked) return
    const el = e.currentTarget
    const rect = el.getBoundingClientRect()
    const margin = Math.min(9, rect.width / 4)
    const edge = e.clientX - rect.left < margin ? -1 : rect.right - e.clientX < margin ? 1 : 0
    drag.current = { clip, pointer: e.pointerId, edge, x: e.clientX }
    el.setPointerCapture(e.pointerId)
  }
  function moveClip(e: React.PointerEvent<HTMLButtonElement>, lane: Lane, clip: Clip) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId || d.clip !== clip || lane.locked || lane.frozen) return
    if (Math.abs(e.clientX - d.x) < 3 && !d.result) return
    const delta = Math.round(((e.clientX - d.x) * 16) / zoom)
    const updated = { ...clip }
    if (!d.edge) updated.at = Math.max(0, Math.min(span - clip.length, clip.at + delta))
    else if (d.edge === -1) {
      const shift = Math.max(
        -clip.at,
        clip.reverse ? -Infinity : -clip.offset * clip.stretch,
        Math.min(clip.length - 0.01, delta),
      )
      updated.at += shift
      updated.length -= shift
      if (!clip.reverse) updated.offset = Math.max(0, clip.offset + shift / clip.stretch)
    } else {
      const length = Math.min(
        span - clip.at,
        Math.max(0.01, clip.length + delta),
        clip.reverse ? clip.length + clip.offset * clip.stretch : Infinity,
      )
      updated.length = length
      if (clip.reverse) updated.offset = Math.max(0, clip.offset + (clip.length - length) / clip.stretch)
    }
    const el = e.currentTarget
    el.style.left = (updated.at * zoom) / 16 + 'px'
    el.style.width = Math.max(4, (updated.length * zoom) / 16 - 1) + 'px'
    d.result = updated
  }
  function dropClip(e: React.PointerEvent<HTMLButtonElement>, lane: Lane, clip: Clip, commit: boolean) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    drag.current = undefined
    const el = e.currentTarget
    el.style.left = (clip.at * zoom) / 16 + 'px'
    el.style.width = Math.max(4, (clip.length * zoom) / 16 - 1) + 'px'
    if (!d.result || !commit || lane.locked || lane.frozen || d.clip !== clip) return
    if (d.result.at === clip.at && d.result.length === clip.length) return
    change({ clips: lane.clips.map((v) => (v === clip ? d.result! : v)) }, lane)
  }
  const add = (src: Lane['source']) => {
    const row = makeLane(src, label(src) + ' ' + (lanes.length + 1))
    if (src !== 'group' && src !== 'sample') {
      if (!['mix', 'drums', 'pad', 'bass', 'lead'].includes(src))
        row.from = ['drumRoom', 'membrane', 'rustykit'].includes(src)
          ? 'drums'
          : ['electricBass', 'doubleBass', 'pickedbass'].includes(src)
            ? 'bass'
            : 'lead'
      row.clips.push(makeClip(0, Math.min(128, span)))
    }
    choose(row, row.clips[0])
    update([...lanes, row])
  }
  const insertTake = async (files: Blob[]) => {
    const ids = []
    let max = 1
    for (const f of files) {
      const id = await storeSample(f instanceof File ? f.name : 'Take ' + new Date().toISOString(), f)
      max = Math.max(
        max,
        ((await decodeSample(new OfflineAudioContext(2, 1, 48000), id)).duration * p.bpm) / 15,
      )
      ids.push(id)
    }
    if (c?.samples.length) modify({ samples: [...c.samples, ...ids], take: c.samples.length })
    else {
      const start = Math.min(span - 1, Math.floor(position))
      const offset = files[0] instanceof File ? 0 : Math.min(max - 0.01, (latency * p.bpm) / 15000)
      const next = { ...makeClip(start, Math.min(max - offset, span - start)), offset, samples: ids }
      choose(l, next)
      change({ clips: [...l.clips, next] })
    }
  }
  const groups = lanes.filter((g) => g.id !== l?.id && g.source === 'group')
  const copy = () => {
    const b = { ...c, id: crypto.randomUUID(), at: c.at + c.length }
    choose(l, b)
    change({ clips: [...l.clips, b] })
  }
  const dur = clock.duration
  const sourceNames = [
    '完整混音',
    '鼓',
    '贝斯',
    '主音',
    '铺底',
    '录音 / 采样',
    '编组',
    '钢琴',
    '吉他',
    '电贝斯',
    '弦乐',
    '长笛',
    '鼓房',
    '鼓膜',
    '管体',
    '小提琴',
    '大提琴',
    '竖琴',
    '小号',
    '拱面吉他 · 双拾音',
    '五层电贝斯',
    '实录鼓 · 双麦',
    '柔音钢琴 · 踏板',
    '低音提琴',
    '单簧管',
    '古筝 · 建模',
    '二胡 · 建模',
    '琵琶 · 建模',
    '古琴 · 建模',
    '笛子 · 建模',
    '尺八 · 建模',
    '人声合唱 · 建模',
    '模态键盘',
  ]
  const label = (src: Lane['source']) => w(title(src), sourceNames[laneSources.indexOf(src)])
  const locked = l?.locked || !!l?.frozen
  const points = l?.[curve] ?? []
  return (
    <div className="wl-song">
      <div className="wl-row wl-toolbar">
        <select
          aria-label={w('Instrument')}
          value={source}
          onChange={(e) => selectSource(e.target.value as typeof source)}
        >
          {laneSources.map((src) => (
            <option key={src} value={src}>
              {label(src)}
            </option>
          ))}
        </select>
        <button className="primary" onClick={() => add(source)}>
          <Plus size={15} />
          {w('Add track', '添加轨道')}
        </button>
        <Numeric
          name={w('Bars')}
          min={1}
          max={song.changes?.length ? 1024 : Math.floor((1200 * p.bpm) / 240)}
          step={1}
          value={song.bars}
          save={(bars) => save({ ...prod, timeline: { ...song, bars } })}
        />
        <span>
          {lanes.length} {w('Tracks')} · {Math.floor(dur / 60)}
          {'∶'}
          {String(Math.floor(dur % 60)).padStart(2, '0')}
        </span>
        <input
          type="range"
          aria-label={w('Zoom')}
          min={1}
          max={172}
          value={zoom}
          onChange={(e) => {
            setFit(false)
            scale(+e.target.value)
          }}
        />
        <button
          aria-pressed={fit}
          className={fit ? 'selected' : ''}
          onClick={() => {
            setFit(true)
            if (viewport.current) viewport.current.scrollLeft = 0
          }}
        >
          {w('Fit song', '全曲')}
        </button>
        <Numeric
          name={'#' + (mark.bar + 1) + ' BPM'}
          min={40}
          max={240}
          value={mark.bpm}
          save={(bpm) => tempoChange({ bpm })}
        />
        <Numeric
          name={w('Beats', '拍数')}
          min={1}
          max={16}
          step={1}
          value={mark.beats}
          save={(beats) => tempoChange({ beats })}
        />
        <select
          aria-label={w('Beat unit', '拍号分母')}
          value={mark.unit}
          onChange={(e) => tempoChange({ unit: Number(e.target.value) as typeof mark.unit })}
        >
          {[2, 4, 8, 16].map((u) => (
            <option value={u} key={u}>
              {'/ ' + u}
            </option>
          ))}
        </select>
        {song.changes?.some((x) => x.bar === mark.bar) && (
          <button onClick={() => tempoChange(null)}>{w('Reset tempo', '移除变速点')}</button>
        )}
        {prints.length > 0 && (
          <small
            className="wl-print-summary"
            title={prints
              .map((f) =>
                [
                  song.lanes.find((l) => l.id === f.lane)?.name,
                  f.through.map(title).join(' → '),
                  f.seconds.toFixed(1) + 's',
                  f.inputs.join(' + '),
                ].join(' · '),
              )
              .join('\n')}
          >
            {directSong(p) ? w('Local freeze', '局部冻结') : w('Full render', '整曲渲染')} · {prints.length}
          </small>
        )}
        <button onClick={() => save({ master: prod.master })}>{w('Remove timeline', '移除时间线')}</button>
      </div>
      <div className="wl-grid">
        <div className="wl-scroll" ref={viewport} dir="ltr">
          <div className="wl-board" style={{ width: 160 + (span / 16) * zoom }}>
            <div className="wl-lane wl-ruler">
              <b>{w('Tracks')}</b>
              {clock.markers.map(({ start, end, bar: i, bpm, beats, unit }) => (
                <button
                  className={song.changes?.some((t) => t.bar === i) ? 'selected' : ''}
                  aria-label={w('Bar', '小节') + ' ' + (i + 1)}
                  title={barBeat(start) + ' · ' + bpm + ' BPM · ' + beats + '/' + unit}
                  style={{ width: ((end - start) * zoom) / 16 }}
                  key={i}
                  onClick={() => seek(start)}
                >
                  {ticks[i]}
                </button>
              ))}
            </div>
            {lanes.map((row, i) => (
              <div
                key={row.id}
                className={'wl-lane ' + (l === row ? 'active' : '')}
                style={
                  {
                    '--cell': zoom + 'px',
                    '--tone': laneColor(row.source, i),
                  } as React.CSSProperties
                }
              >
                <div className="wl-name">
                  <button onClick={() => choose(row, row.clips[0])}>
                    <b>
                      {row.locked ? '● ' : row.frozen ? '❄ ' : ''}
                      {row.name}
                    </b>
                  </button>
                  <div className="wl-row">
                    {(['mute', 'solo'] as const).map((key) => (
                      <button
                        key={key}
                        className={row[key] ? 'selected' : ''}
                        disabled={row.locked}
                        onClick={() => change({ [key]: !row[key] }, row)}
                      >
                        {key === 'mute' ? 'M' : 'S'}
                      </button>
                    ))}
                    <small>{label(row.source)}</small>
                  </div>
                </div>
                <div
                  className="wl-events"
                  onDoubleClick={(e) => {
                    if (e.target !== e.currentTarget || row.locked || row.frozen || row.source === 'group')
                      return
                    const at = Math.floor(e.nativeEvent.offsetX / zoom) * 16
                    const next = makeClip(at, Math.min(16, span - at))
                    choose(row, next)
                    change({ clips: [...row.clips, next] }, row)
                  }}
                >
                  {row.clips.map((event, j) => (
                    <button
                      key={event.id}
                      title={row.name + ' · ' + barBeat(event.at) + ' → ' + barBeat(event.at + event.length)}
                      className={'wl-event ' + (event === c ? 'current' : '')}
                      style={{
                        left: (event.at * zoom) / 16,
                        width: Math.max(4, (event.length * zoom) / 16 - 1),
                      }}
                      onPointerDown={(e) => dragClip(e, row, event)}
                      onPointerMove={(e) => moveClip(e, row, event)}
                      onPointerUp={(e) => dropClip(e, row, event, true)}
                      onLostPointerCapture={(e) => dropClip(e, row, event, false)}
                      onClick={() => choose(row, event)}
                    >
                      <span>
                        {row.name} · {event.samples.length ? 'T' + (event.take + 1) : j + 1}
                      </span>
                      <Preview c={event} l={row} p={p} />
                      {!row.locked && !row.frozen && (
                        <>
                          <i className="wl-edge left" />
                          <i className="wl-edge right" />
                        </>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <i className="wl-needle" style={{ left: 160 + (position / 16) * zoom }} />
          </div>
        </div>
        {l && (
          <aside className="wl-details">
            <div className="wl-row">
              <input
                aria-label={w('Track name')}
                key={l.id + l.name}
                defaultValue={l.name}
                disabled={l.locked}
                onBlur={(e) => {
                  if (e.target.value !== l.name) change({ name: e.target.value })
                }}
              />
              {canAssign(l) && (
                <select
                  aria-label={w('Musical role', '音乐角色')}
                  disabled={l.locked || !!l.frozen}
                  value={l.musicalRole ?? ''}
                  onChange={(e) =>
                    change({ musicalRole: (e.target.value || undefined) as typeof l.musicalRole })
                  }
                >
                  <option value="">{w('Auto', '自动')}</option>
                  <option value="melody">{w('Melody', '主旋律')}</option>
                  <option value="accompaniment">{w('Accompaniment', '伴奏')}</option>
                </select>
              )}
              <button title={w('Lock')} onClick={() => change({ locked: !l.locked })}>
                {l.locked ? <Lock size={15} /> : <Unlock size={15} />}
              </button>
              <button
                title={w('Delete')}
                disabled={l.locked}
                onClick={() => update(lanes.filter((r) => r !== l))}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <fieldset disabled={l.locked}>
              {l.source !== 'group' && !l.frozen && (
                <PackShelf key={l.id} lane={l} change={change} listen={listen} run={run} />
              )}
              <div className="wl-fields">
                <Numeric name={w('Level')} value={l.volume} max={2} save={(volume) => change({ volume })} />
                <Numeric name={w('Pan')} value={l.pan} min={-1} save={(pan) => change({ pan })} />
                {(['parent', 'send', 'vca'] as const)
                  .filter((k) => k !== 'vca' || l.source !== 'group')
                  .map((key) => (
                    <label key={key}>
                      {key === 'vca' ? 'VCA' : key === 'send' ? w('Send') : w('Group')}
                      <select
                        value={l[key] ?? ''}
                        onChange={(e) => change({ [key]: e.target.value || undefined })}
                      >
                        <option value="">{w('None')}</option>
                        {groups.map((g) => (
                          <option value={g.id} key={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                {l.send && (
                  <Numeric
                    name={w('Send')}
                    value={l.sendGain ?? 0.25}
                    save={(sendGain) => change({ sendGain })}
                  />
                )}
              </div>
              <div className="wl-row">
                {l.source !== 'group' && (
                  <button
                    onClick={() =>
                      l.frozen
                        ? change({ frozen: undefined })
                        : run(async () => {
                            const buf = await renderSong(p, { lane: l.id, rawLane: true })
                            change({
                              frozen: await storeSample(l.name + ' · freeze', encodeWav(buf, 0, true), true),
                            })
                          })
                    }
                  >
                    <Snowflake size={13} />
                    {l.frozen ? w('Unfreeze', '解冻') : w('Freeze track', '冻结轨道')}
                  </button>
                )}
                <button
                  onClick={() =>
                    run(async () =>
                      download(encodeWav(await renderSong(p, { lane: l.id }), 0, true), l.name + '.wav'),
                    )
                  }
                >
                  {w('Export stem', '导出分轨')}
                </button>
              </div>
              <details>
                <summary>
                  {w('Automation')} · {points.length}
                </summary>
                <select
                  aria-label={w('Automation')}
                  value={curve}
                  onChange={(e) => setCurve(e.target.value as typeof curve)}
                >
                  <option value="automation">{w('Level')}</option>
                  <option value="panAutomation">{w('Pan')}</option>
                  <option value="sendAutomation">{w('Send')}</option>
                </select>
                <Moves
                  key={l.id + curve}
                  points={points}
                  position={position}
                  span={span}
                  pan={curve === 'panAutomation'}
                  level={curve === 'automation'}
                  base={curve === 'automation' ? 1 : curve === 'panAutomation' ? l.pan : (l.sendGain ?? 0.25)}
                  save={(v) => change({ [curve]: v })}
                />
                {points.map((v, i) => (
                  <div key={v.step} className="wl-row">
                    <Numeric
                      name={String(v.step)}
                      value={v.value}
                      min={curve === 'panAutomation' ? -1 : 0}
                      max={curve === 'automation' ? 2 : 1}
                      save={(value) =>
                        change({ [curve]: points.map((q, k) => (k === i ? { ...v, value } : q)) })
                      }
                    />
                    <Numeric
                      name={w('Curve', '曲率')}
                      min={-1}
                      max={1}
                      value={v.bend ?? 0}
                      save={(bend) =>
                        change({ [curve]: points.map((q, k) => (k === i ? { ...v, bend } : q)) })
                      }
                    />
                    <button onClick={() => change({ [curve]: points.filter((q) => q !== v) })}>{'−'}</button>
                  </div>
                ))}
                <button
                  onClick={() =>
                    change({
                      [curve]: [
                        ...points.filter((x) => x.step !== Math.floor(position)),
                        {
                          step: Math.floor(position),
                          value:
                            curve === 'automation'
                              ? 1
                              : curve === 'panAutomation'
                                ? l.pan
                                : (l.sendGain ?? 0.25),
                        },
                      ].sort((a, b) => a.step - b.step),
                    })
                  }
                >
                  {w('Add at playhead', '在播放头添加')}
                </button>
              </details>
            </fieldset>
            <fieldset disabled={locked}>
              {l.source !== 'group' && (
                <div className="wl-row">
                  <button
                    onClick={() => {
                      const b = makeClip(Math.floor(position), Math.min(16, span - Math.floor(position)))
                      choose(l, b)
                      change({ clips: [...l.clips, b] })
                    }}
                  >
                    {w('Add clip', '新建片段')}
                  </button>
                  <label className="wl-file">
                    {w('Import takes', '导入多遍录音')}
                    <input
                      hidden
                      type="file"
                      accept="audio/*"
                      multiple
                      onChange={(e) => {
                        const fs = Array.from(e.target.files ?? [])
                        if (fs.length) run(() => insertTake(fs))
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <Numeric
                    name={w('Input offset (ms)', '录音延迟补偿 (ms)')}
                    max={500}
                    step={1}
                    value={latency}
                    save={(ms) => {
                      setLatency(ms)
                      localStorage.setItem('wirelude.input.ms', String(ms))
                    }}
                  />
                  <TakeRecorder done={(f) => run(() => insertTake([f]))} fail={fail} />
                </div>
              )}
              {c && (
                <>
                  <h4>
                    {w('Clip')} · {barBeat(c.at)}
                    {' → '}
                    {barBeat(c.at + c.length)}
                  </h4>
                  <div className="wl-fields">
                    {(['at', 'length', 'offset', 'stretch', 'gain', 'fadeIn', 'fadeOut'] as const).map(
                      (key, i) => (
                        <Numeric
                          key={key}
                          name={w(
                            ['Start', 'Length', 'Offset', 'Stretch', 'Gain', 'Fade in', 'Fade out'][i],
                            ['起始步', '长度', '素材偏移', '拉伸倍率', '增益', '淡入', '淡出'][i],
                          )}
                          value={c[key]}
                          min={key === 'stretch' ? 0.25 : key === 'length' ? 0.01 : 0}
                          max={key === 'stretch' ? 4 : key === 'gain' ? 2 : span}
                          save={(v) => modify({ [key]: v })}
                        />
                      ),
                    )}
                    <button
                      className={c.reverse ? 'selected' : ''}
                      onClick={() => modify({ reverse: !c.reverse })}
                    >
                      {w('Reverse')}
                    </button>
                  </div>
                  <div className="wl-row">
                    <button title={w('Duplicate')} disabled={c.at + 2 * c.length > span} onClick={copy}>
                      <Copy size={14} />
                    </button>
                    <button title={w('Delete clip')} onClick={() => splice()}>
                      <Trash2 size={14} />
                    </button>
                    <button
                      onClick={() => {
                        try {
                          splice(...splitClip(c, at))
                        } catch (e) {
                          fail(String(e))
                        }
                      }}
                    >
                      <Scissors size={14} />
                      {w('Cut at', '切分步')}
                    </button>
                    <Numeric name="" value={at} step={1} max={span} save={setAt} />
                  </div>
                  {c.samples.length > 0 && (
                    <>
                      <EditAudio l={l} c={c} dt={15 / p.bpm} run={run} save={(clips) => change({ clips })} />
                      <select value={c.take} onChange={(e) => modify({ take: +e.target.value })}>
                        {c.samples.map((s, i) => (
                          <option key={s + i} value={i}>
                            {w('Take')} {i + 1}
                          </option>
                        ))}
                      </select>
                      <div className="wl-fields">
                        <Numeric name={w('From')} value={start} max={span} save={setStart} />
                        <Numeric name={w('To')} value={end} max={span} save={setEnd} />
                        <Numeric
                          name={w('Take')}
                          value={take + 1}
                          min={1}
                          step={1}
                          max={c.samples.length}
                          save={(v) => pick(v - 1)}
                        />
                        <button
                          onClick={() => {
                            try {
                              splice(...compTake(c, start, end, take))
                            } catch (e) {
                              fail(String(e))
                            }
                          }}
                        >
                          {w('Comp region', '拼选片段')}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
              {l.source !== 'group' && (
                <>
                  <details open>
                    <summary>{w('Instrument')}</summary>
                    <div className="wl-fields">
                      <select
                        aria-label={w('Source')}
                        value={l.source}
                        onChange={(e) =>
                          change({
                            source: e.target.value as Lane['source'],
                            pack: undefined,
                            bank: undefined,
                          })
                        }
                      >
                        {laneSources
                          .filter((s) => s !== 'group')
                          .map((s) => (
                            <option key={s} value={s}>
                              {label(s)}
                            </option>
                          ))}
                      </select>
                      <select
                        aria-label={w('Articulation')}
                        value={l.style}
                        onChange={(e) => change({ style: e.target.value as Lane['style'] })}
                      >
                        {styles.map((s, i) => (
                          <option key={s} value={s}>
                            {w(
                              title(s),
                              [
                                '自然',
                                '轻柔',
                                '断奏',
                                '连奏',
                                '拨弦',
                                '扫弦',
                                '滑音',
                                '锤弦',
                                '勾弦',
                                '闷音',
                                '拨片',
                                '击弦',
                                '分弓',
                                '气声',
                                '勾弦弹响',
                                '幽灵音',
                                '指弹',
                                '跳弓',
                                '震音',
                                '颤音',
                                '啊',
                                '咿',
                                '哦',
                                '泛音',
                                '掌根闷音',
                                '延音',
                              ][i],
                            )}
                          </option>
                        ))}
                      </select>
                      {l.source === 'piano' && (
                        <details>
                          <summary>
                            {w('Pedal', '踏板')} · {l.pedalCurve?.length ?? 0}
                          </summary>
                          <Numeric
                            name={w('Step', '步')}
                            min={0}
                            max={16384}
                            step={0.25}
                            value={pedalStep}
                            save={setPedalStep}
                          />
                          <Numeric
                            name={w('Pedal', '踏板')}
                            value={l.pedalCurve?.find((v) => v.step === pedalStep)?.value ?? l.pedal}
                            save={(value) =>
                              change({
                                pedalCurve: [
                                  ...(l.pedalCurve ?? []).filter((v) => v.step !== pedalStep),
                                  { step: pedalStep, value },
                                ].sort((a, b) => a.step - b.step),
                              })
                            }
                          />
                          {l.pedalCurve?.map((point) => (
                            <button
                              key={point.step}
                              onClick={() =>
                                change({ pedalCurve: l.pedalCurve?.filter((v) => v.step !== point.step) })
                              }
                            >
                              {point.step} · {point.value} ×
                            </button>
                          ))}
                        </details>
                      )}
                      <Numeric
                        name={w('Voice limit', '复音上限')}
                        value={l.polyphony ?? 0}
                        min={0}
                        max={128}
                        step={1}
                        save={(polyphony) => change({ polyphony: polyphony || undefined })}
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={!!l.continuePhrase}
                          onChange={(e) => change({ continuePhrase: e.target.checked })}
                        />
                        {w('Connect adjacent phrases', '连续演奏相邻乐句')}
                      </label>
                      <select
                        aria-label={w('Voice allocation', '声部分配')}
                        value={l.voiceMode ?? 'quietest'}
                        onChange={(e) => change({ voiceMode: e.target.value as typeof l.voiceMode })}
                      >
                        {['quietest', 'rotate', 'reuse', 'mono', 'strings'].map((x, i) => (
                          <option key={x} value={x}>
                            {w(title(x), ['最弱音优先', '轮转', '同音复用', '单声部', '按弦分配'][i])}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => {
                          const input = window.prompt(
                            w('Semitone offsets by voice', '各声部半音偏移'),
                            l.voiceOffsets?.join(',') ?? '',
                          )
                          if (input === null) return
                          const offsets = input.trim() ? input.split(',').map(Number) : undefined
                          if (
                            offsets &&
                            (offsets.length > 128 ||
                              offsets.some((n) => !Number.isInteger(n) || Math.abs(n) > 24))
                          )
                            return window.alert(w('Use integers from −24 to 24', '请输入 −24 到 24 的整数'))
                          change({ voiceOffsets: offsets })
                        }}
                      >
                        {w('Voice offsets', '声部偏移')} {l.voiceOffsets?.join(',')}
                      </button>
                      {['piano', 'feltkeys', 'modalKeys'].includes(l.source) && (
                        <>
                          <Numeric
                            name={w('Soft pedal', '弱音踏板')}
                            value={l.softPedal ?? 0}
                            save={(softPedal) => change({ softPedal })}
                          />
                          <Numeric
                            name={w('Hammer', '击弦声')}
                            value={l.hammer ?? 0}
                            save={(hammer) => change({ hammer })}
                          />
                        </>
                      )}
                      {['guitar', 'electricBass', 'archtop', 'pickedbass'].includes(l.source) && (
                        <>
                          <Numeric
                            name={w('Fret', '把位')}
                            value={l.fretHand ?? 0}
                            step={1}
                            max={24}
                            save={(v) => change({ fretHand: v || undefined })}
                          />
                          <Numeric
                            name={w('Glide', '滑音') + ' ms'}
                            value={l.glideMs ?? 0}
                            max={600}
                            step={1}
                            save={(v) => change({ glideMs: v || undefined })}
                          />
                          <Numeric
                            name={w('Palm mute', '掌根闷音')}
                            value={l.palm ?? 0}
                            save={(palm) => change({ palm })}
                          />
                          <Numeric
                            name={w('Pick position', '拨弦位置')}
                            value={l.pickPoint ?? l.position}
                            save={(pickPoint) => change({ pickPoint })}
                          />
                        </>
                      )}
                      {['strings', 'violin', 'cello', 'erhu'].includes(l.source) && (
                        <Numeric
                          name={w('Bow speed', '弓速')}
                          value={l.bowSpeed ?? 0.5}
                          save={(bowSpeed) => change({ bowSpeed })}
                        />
                      )}
                      {['membrane', 'drumRoom', 'rustykit'].includes(l.source) && (
                        <>
                          <Numeric
                            name={w('Shell', '鼓腔')}
                            value={l.shell ?? 0.5}
                            save={(shell) => change({ shell })}
                          />
                          {l.source !== 'membrane' && (
                            <label>
                              <input
                                type="checkbox"
                                checked={!!l.phaseFlip}
                                onChange={(e) => change({ phaseFlip: e.target.checked })}
                              />
                              {w('Overhead', '顶麦')} Ø
                            </label>
                          )}
                        </>
                      )}
                      {['winds', 'pipe', 'clarinet', 'trumpet', 'shakuhachi', 'dizi'].includes(l.source) && (
                        <>
                          <Numeric
                            name={w('Breath pressure', '气压')}
                            value={l.breathPressure ?? 0.5}
                            save={(breathPressure) => change({ breathPressure })}
                          />
                          <label>
                            <input
                              type="checkbox"
                              checked={!!l.doubleTongue}
                              onChange={(e) => change({ doubleTongue: e.target.checked })}
                            />
                            {w('Double tongue', '双吐')}
                          </label>
                        </>
                      )}
                      {['winds', 'pipe', 'dizi', 'shakuhachi', 'clarinet', 'trumpet'].includes(l.source) && (
                        <Numeric
                          name={w('Breath (s)', '换气间隔（秒）')}
                          min={1}
                          max={20}
                          step={0.5}
                          value={l.breathSeconds ?? 6}
                          save={(breathSeconds) => change({ breathSeconds })}
                        />
                      )}
                      {['violin', 'strings', 'cello'].includes(l.source) && (
                        <Numeric
                          name={w('Bow pressure', '弓压')}
                          value={l.bowPressure ?? 0.5}
                          save={(bowPressure) => change({ bowPressure })}
                        />
                      )}
                      {l.source === 'drumRoom' && (
                        <Numeric
                          name={w('Mic alignment', '话筒对齐')}
                          value={l.micAlign ?? 0}
                          save={(micAlign) => change({ micAlign })}
                        />
                      )}
                      {['drumRoom', 'rustykit'].includes(l.source) &&
                        (['bleed', 'overhead', 'openness'] as const).map((k, i) => (
                          <Numeric
                            key={k}
                            name={w(title(k), ['串音', '顶置话筒', '踩镲开度'][i])}
                            value={l[k] ?? [0.12, 0.45, 0.6][i]}
                            save={(v) => change({ [k]: v })}
                          />
                        ))}
                      {['drumRoom', 'rustykit'].includes(l.source) && (
                        <Numeric
                          name={w('Close mic', '近讲话筒')}
                          value={l.closeMic ?? 1}
                          save={(closeMic) => change({ closeMic })}
                        />
                      )}
                      {['violin', 'cello', 'strings'].includes(l.source) && !l.bank && !l.pack && (
                        <Numeric
                          name={w('Players', '演奏人数')}
                          min={1}
                          max={8}
                          step={1}
                          value={l.ensemble ?? 1}
                          save={(ensemble) => change({ ensemble })}
                        />
                      )}
                      {['piano', 'feltkeys'].includes(l.source) && !l.pack && (
                        <Numeric
                          name={w('Resonance', '共鸣')}
                          value={l.resonance ?? 0.18}
                          save={(resonance) => change({ resonance })}
                        />
                      )}
                      {[
                        'guitar',
                        'electricBass',
                        'pickedbass',
                        'archtop',
                        'guqin',
                        'guzheng',
                        'pipa',
                        'erhu',
                        'dizi',
                      ].includes(l.source) && (
                        <>
                          <Numeric
                            name={w('Bend cents', '推弦音分')}
                            value={l.bendCents ?? 0}
                            min={-200}
                            max={200}
                            step={1}
                            save={(bendCents) => change({ bendCents })}
                          />
                          {l.style === 'strum' && (
                            <>
                              <Numeric
                                name={w('Strum ms', '扫弦间隔')}
                                min={0}
                                max={90}
                                step={1}
                                value={l.strumMs ?? 17}
                                save={(strumMs) => change({ strumMs })}
                              />
                              <select
                                value={l.stroke ?? 'down'}
                                onChange={(e) => change({ stroke: e.target.value as Lane['stroke'] })}
                              >
                                {['down', 'up', 'alternate'].map((s, i) => (
                                  <option value={s} key={s}>
                                    {w(s, ['下扫', '上扫', '交替'][i])}
                                  </option>
                                ))}
                              </select>
                            </>
                          )}
                        </>
                      )}
                      <Numeric
                        name={w('Player detail', '演奏细节')}
                        value={l.touch ?? 0}
                        save={(touch) => change({ touch })}
                      />
                      {(['human', 'room', 'pedal', 'position', 'noise'] as const).map((k, i) => (
                        <Numeric
                          key={k}
                          name={
                            k === 'position' && l.source === 'archtop'
                              ? w('Pickup blend', '电拾音比例')
                              : k === 'position' && l.source === 'choir'
                                ? w('Vowel', '元音')
                                : w(title(k), ['人性化', '房间', '踏板', '演奏位置', '离键噪声'][i])
                          }
                          value={l[k]}
                          save={(v) => change({ [k]: v })}
                        />
                      ))}
                    </div>
                    <label className="wl-file">
                      {w('Release sample', '离键采样')}
                      <input
                        hidden
                        type="file"
                        accept="audio/*"
                        onChange={(e) => {
                          const f = e.target.files?.[0]
                          if (f)
                            run(async () =>
                              change({ pack: undefined, releaseSample: await storeSample(f.name, f) }),
                            )
                        }}
                      />
                    </label>
                    <div className="wl-row">
                      <Numeric
                        name={w('Program')}
                        value={program + 1}
                        min={1}
                        step={1}
                        max={1024}
                        save={(v) => programId(v - 1)}
                      />
                      <label className="wl-file">
                        {l.bank?.name ?? 'SFZ / SF2 / WAV'}
                        <input
                          hidden
                          type="file"
                          multiple
                          onChange={(e) => {
                            const files = Array.from(e.target.files ?? [])
                            if (files.length)
                              run(async () => {
                                const kit = await inspectBank(files)
                                if (!kit.programs[program]) throw Error('Program 1–' + kit.programs.length)
                                change({
                                  pack: undefined,
                                  bank: await installBank(await kit.load(program)),
                                  source: 'sample',
                                  from: l.from ?? 'lead',
                                })
                              })
                            e.target.value = ''
                          }}
                        />
                      </label>
                      {l.bank && (
                        <>
                          <small>
                            {w('Velocity')} ×{' '}
                            {new Set(l.bank.zones.filter((z) => !z.off).map((z) => z.velLo)).size} · {'RR'} ×{' '}
                            {Math.max(...l.bank.zones.map((z) => z.cycle))} · {w('Legato')} ×{' '}
                            {l.bank.zones.filter((z) => z.legato).length} · {w('Release')} ×{' '}
                            {l.bank.zones.filter((z) => z.off).length}
                          </small>
                          <button onClick={() => change({ bank: undefined })}>{w('Remove')}</button>
                        </>
                      )}
                    </div>
                  </details>
                  {c?.patternNotes && !c.samples.length && (l.source === 'mix' || l.source in colors) && (
                    <button onClick={() => modify({ patternNotes: undefined })}>
                      {w('Follow source', '跟随源轨')}
                    </button>
                  )}
                  {c && !c.samples.length && !['mix', 'bass', 'lead', 'drums', 'pad'].includes(l.source) && (
                    <details>
                      <summary>
                        {w('Notes')} · {c.notes.length}
                      </summary>
                      <PerformanceGrid
                        updateLane={change}
                        key={l.id + c.id}
                        p={p}
                        l={l}
                        c={c}
                        run={run}
                        save={(notes) => modify({ notes, localNotes: true })}
                      />
                      <select
                        value={l.from ?? ''}
                        onChange={(e) => change({ from: (e.target.value as Lane['from']) || undefined })}
                      >
                        <option value="">{w('None')}</option>
                        {p.tracks.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() =>
                          modify({
                            localNotes: true,
                            notes: sourceNotes(p, l, { ...c, localNotes: false, notes: [] }),
                          })
                        }
                      >
                        {w('Copy notes', '复制音符')}
                      </button>
                      {(c.localNotes || c.notes.length > 0) && (
                        <button onClick={() => modify({ notes: [], localNotes: false })}>
                          {w('Follow source', '跟随源轨')}
                        </button>
                      )}
                      <div className="wl-fields">
                        <Numeric
                          name={w('Step')}
                          min={c.at}
                          max={c.at + c.length - 0.01}
                          value={noteAt}
                          save={setAt}
                        />
                        <Numeric
                          name={noteName(pitch)}
                          value={pitch}
                          min={21}
                          max={108}
                          step={1}
                          save={setPitch}
                        />
                        <Numeric name={w('Length')} min={0.01} max={span} value={length} save={setLength} />
                        <Numeric name={w('Velocity')} min={0.01} value={velocity} save={setVelocity} />
                      </div>
                      <button
                        onClick={() => {
                          try {
                            const note = { ...clipNoteTime(c, noteAt, length), pitch, velocity }
                            modify({
                              localNotes: true,
                              notes: [...sourceNotes(p, l, c), note].sort((a, b) => a.step - b.step),
                            })
                          } catch (err) {
                            fail(String(err))
                          }
                        }}
                      >
                        {w('Add note')}
                      </button>
                      {c.notes.map((n, i) => (
                        <div className="wl-row" key={i}>
                          <small>
                            {n.step} · {noteName(n.pitch)} · {n.length}
                          </small>
                          <button
                            onClick={() =>
                              modify({ localNotes: true, notes: c.notes.filter((x) => x !== n) })
                            }
                          >
                            {'−'}
                          </button>
                        </div>
                      ))}
                    </details>
                  )}
                </>
              )}
              <details open>
                <summary>
                  {w('Effects')} · {l.chain.length}
                </summary>
                <RackTools
                  {...{ open, run }}
                  lanes={lanes.filter((n) => n !== l)}
                  chain={l.chain}
                  measure={(i) =>
                    renderSong(
                      {
                        ...p,
                        production: {
                          ...prod,
                          timeline: {
                            ...song,
                            lanes: lanes.map((row) =>
                              row === l ? { ...row, chain: row.chain.slice(0, i) } : row,
                            ),
                          },
                        },
                      },
                      { lane: l.id, rawLane: true },
                    )
                  }
                  save={(chain) => change({ chain })}
                />
              </details>
            </fieldset>
          </aside>
        )}
      </div>
    </div>
  )
}

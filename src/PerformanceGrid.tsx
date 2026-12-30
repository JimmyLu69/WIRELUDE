import { useRef, useState, useEffect } from 'react'
import { word as w, Numeric } from './StudioTools.tsx'
import type { Project } from './types.ts'
import { sourceNotes, type Lane, type Clip, type PerformanceNote } from './production.ts'
import {
  noteStats,
  adjustNotes,
  performanceMidi,
  transients,
  sliceRecording,
  crossfade,
  writeMoves,
} from './edits-studio.ts'
import { processTake } from './extensions.ts'
import { encodeWav } from './audio.ts'
import { decodeSample, storeSample } from './samples.ts'

export function PerformanceGrid({
  p,
  l,
  c,
  save,
  run,
}: {
  p: Project
  l: Lane
  c: Clip
  save: (notes: PerformanceNote[]) => void
  run: (task: () => Promise<void>) => void
}) {
  const [selection, select] = useState<number[]>([]),
    [velocity, gain] = useState(1),
    [q, quantize] = useState(0.75)
  const [box, setBox] = useState<number[]>()
  const notes = sourceNotes(p, l, c)
  const first = c.offset,
    span = c.length / c.stretch
  const x = (n: number) => (640 * (n - first)) / span,
    y = (n: number) => 4 * (108 - n)
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return [(640 * (e.clientX - rect.left)) / rect.width, (352 * (e.clientY - rect.top)) / rect.height]
  }
  const ghosts = p
    .production!.timeline!.lanes.flatMap((lane) => {
      if (lane === l || lane.mute) return []
      return lane.clips
        .filter((a) => a.at < c.at + c.length && a.at + a.length > c.at && !a.samples.length)
        .flatMap((a) =>
          sourceNotes(p, lane, a).map((n) => ({
            ...n,
            step: first + (a.at - c.at + (n.step - a.offset) * a.stretch) / c.stretch,
            length: (n.length * a.stretch) / c.stretch,
          })),
        )
    })
    .slice(0, 1800)
  const selected = notes.filter((_, i) => !selection.length || selection.includes(i))
  const apply = (v: number, grid: number, semi = 0) => save(adjustNotes(notes, selection, v, grid, semi))
  return (
    <>
      <div className="wl-row">
        <strong>{noteStats(selected) ?? '–'}</strong>
        {selected.length + ' / ' + notes.length}
        <label className="wl-file">
          {w('Import MIDI', '导入 MIDI')}
          <input
            type="file"
            hidden
            accept=".mid,.midi"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (f)
                run(async () => {
                  save(
                    performanceMidi(new Uint8Array(await f.arrayBuffer()), Math.min(16384, c.offset + span)),
                  )
                  select([])
                })
            }}
          />
        </label>
      </div>
      <svg
        className="wl-roll"
        viewBox="0 0 640 352"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          setBox([...point(e), ...point(e)])
        }}
        onPointerMove={(e) => {
          if (box) setBox([...box.slice(0, 2), ...point(e)])
        }}
        onPointerCancel={() => setBox(undefined)}
        onPointerUp={(e) => {
          if (!box) return
          const [a, b] = box,
            [d, f] = point(e),
            lo = Math.min(a, d) - 1,
            hi = Math.max(a, d) + 1
          select(
            notes.flatMap((n, i) =>
              x(n.step + n.length) >= lo &&
              x(n.step) <= hi &&
              y(n.pitch) + 4 >= Math.min(b, f) &&
              y(n.pitch) <= Math.max(b, f)
                ? [i]
                : [],
            ),
          )
          setBox(undefined)
        }}
      >
        {Array.from(
          { length: 88 },
          (_, i) =>
            [1, 3, 6, 8, 10].includes((108 - i) % 12) && (
              <rect key={i} y={4 * i} width={640} height={4} fill="currentColor" opacity=".06" />
            ),
        )}
        {Array.from({ length: Math.min(256, Math.ceil(span / 4)) }, (_, i) => (
          <path
            key={i}
            d={'M' + (2560 * i) / span + ' 0v352'}
            stroke="currentColor"
            opacity={i % 4 ? 0.12 : 0.3}
          />
        ))}
        {[ghosts, notes].map((a, layer) => (
          <g key={layer}>
            {a.map((n, i) => (
              <rect
                key={i}
                x={x(n.step)}
                y={y(n.pitch)}
                width={Math.max(3, (640 * n.length) / span)}
                height={4}
                fill={!layer ? 'currentColor' : selection.includes(i) ? '#ed8437' : 'var(--blue)'}
                opacity={layer ? 0.4 + 0.6 * n.velocity : 0.2}
              />
            ))}
          </g>
        ))}
        {box && (
          <rect
            x={Math.min(box[0], box[2])}
            y={Math.min(box[1], box[3])}
            width={Math.abs(box[2] - box[0])}
            height={Math.abs(box[3] - box[1])}
            stroke="var(--blue)"
            fill="var(--blue)"
            fillOpacity=".12"
          />
        )}
      </svg>
      <small>
        {w('Drag to select • Empty selection edits all notes', '拖框选择音符，清空选区后编辑整段')}
      </small>
      <div className="wl-fields">
        <Numeric name={w('Velocity')} value={velocity} min={0.1} max={2} save={gain} />
        <button onClick={() => apply(velocity, 0)}>{'× ' + velocity}</button>
        <Numeric name={w('Quantize')} value={q} save={quantize} />
        <button onClick={() => apply(1, q)}>{'1/16'}</button>
        <button onClick={() => apply(1, 0, -1)}>{'−1'}</button>
        <button onClick={() => apply(1, 0, 1)}>{'+1'}</button>
      </div>
    </>
  )
}
export function EditAudio({
  l,
  c,
  dt,
  save,
  run,
}: {
  l: Lane
  c: Clip
  dt: number
  save: (clips: Clip[]) => void
  run: (task: () => Promise<void>) => void
}) {
  const splice = (...clips: Clip[]) => save(l.clips.flatMap((x) => (c === x ? clips : x)))
  const edges = async () =>
    transients(await decodeSample(new OfflineAudioContext(2, 1, 48000), c.samples[c.take]))
  return (
    <div className="wl-row">
      <button onClick={() => run(async () => splice(...sliceRecording(c, await edges(), dt)))}>
        {w('Slice attacks', '瞬态切片')}
      </button>
      <button
        onClick={() =>
          run(async () => {
            const start = (await edges()).find((t) => t >= c.offset * dt)
            if (start != null) splice({ ...c, offset: start / dt, trimHead: 0, trimTail: 0 })
          })
        }
      >
        {w('Align attack', '对齐起音')}
      </button>
      <button onClick={() => run(async () => save(crossfade(l, c.id)))}>{w('Crossfade', '交叉淡化')}</button>
      <label className="wl-file">
        {w('WASM to new take', 'WASM 处理为新录音')}
        <input
          type="file"
          hidden
          accept=".wasm"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (f && c.samples.length < 128)
              run(async () => {
                const b = await decodeSample(new OfflineAudioContext(2, 1, 48000), c.samples[c.take])
                const out = await processTake(b, await f.arrayBuffer())
                const key = await storeSample(f.name + ' · DSP', encodeWav(out, 0, true), true)
                splice({ ...c, samples: [...c.samples, key], take: c.samples.length })
              })
          }}
        />
      </label>
      <label className="wl-file">
        {w('Replace take', '重链录音')}
        <input
          hidden
          type="file"
          accept="audio/*"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (f)
              run(async () => splice({ ...c, samples: c.samples.with(c.take, await storeSample(f.name, f)) }))
          }}
        />
      </label>
    </div>
  )
}
export function Moves({
  points,
  position,
  pan,
  level,
  base,
  span,
  save,
}: {
  points: Lane['automation']
  position: number
  pan: boolean
  level: boolean
  base: number
  span: number
  save: (v: Lane['automation']) => void
}) {
  const [mode, choose] = useState('touch'),
    [armed, arm] = useState(false),
    [value, set] = useState(base)
  const moves = useRef(new Map<number, number>()),
    touch = useRef(false),
    latch = useRef(false)
  useEffect(() => {
    if (armed && (mode === 'write' || latch.current || touch.current) && moves.current.size < 4000)
      moves.current.set(Math.floor(position * 4) / 4, value)
  }, [position, value, mode, armed])
  return (
    <div className="wl-row">
      <select disabled={armed} value={mode} onChange={(e) => choose(e.target.value)}>
        {['touch', 'latch', 'write'].map((m, i) => (
          <option key={m} value={m}>
            {w(['Touch', 'Latch', 'Write'][i], ['触碰', '锁存', '写入'][i])}
          </option>
        ))}
      </select>
      <button
        className={armed ? 'selected' : ''}
        onClick={() => {
          if (armed) {
            const take = Array.from(moves.current, ([step, value]) => ({ step, value })).sort(
              (a, b) => a.step - b.step,
            )
            if (take.length) save(writeMoves(points, take, mode, span, base))
          }
          moves.current.clear()
          latch.current = false
          touch.current = false
          arm(!armed)
        }}
      >
        {armed ? w('Finish', '写入完成') : w('Arm', '准备录制')}
      </button>
      <input
        type="range"
        disabled={!armed}
        min={pan ? -1 : 0}
        max={level ? 2 : 1}
        step={0.01}
        value={value}
        onPointerDown={(e) => {
          touch.current = true
          latch.current = mode === 'latch'
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onLostPointerCapture={() => {
          touch.current = false
        }}
        onChange={(e) => {
          set(+e.target.value)
          moves.current.set(Math.floor(position * 4) / 4, +e.target.value)
        }}
      />
    </div>
  )
}

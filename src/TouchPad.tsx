import { useRef, useState, type PointerEvent } from 'react'
import type { PatchNode } from './patchTypes'
import { motionPath, type MotionPoint } from './voices-path'

type Props = { node: PatchNode; set: (change: Partial<PatchNode>) => void }
type Point = { x: number; y: number; ms: number }
const rounded = (v: number) => Math.round(v * 10000) / 10000
const constrain = (v: number) => rounded(Math.max(-1, Math.min(1, v)))

function encode(points: Point[], xy: boolean): MotionPoint[] {
  const duration = Math.max(1, points.at(-1)!.ms - points[0].ms)
  const samples = new Map<number, MotionPoint>()
  for (const p of points) {
    const t = rounded(xy ? (p.ms - points[0].ms) / duration : (p.x + 1) / 2)
    samples.set(t, [t, p.x, p.y])
  }
  const path = Array.from(samples.values()).sort(([a], [b]) => a - b)
  if (path.length === 1) {
    const [, x, y] = path[0]
    return [
      [0, x, y],
      [1, x, y],
    ]
  }
  if (path.length <= 192) return path
  return Array.from({ length: 192 }, (_, i) => path[Math.round((i * (path.length - 1)) / 191)])
}

function MotionEditor({ node, set }: Props) {
  const xy = node.kind === 'fubble'
  const transfer = node.kind === 'curve'
  const [record, setRecord] = useState(false)
  const held = useRef<Point[]>([])
  const [preview, setPreview] = useState<MotionPoint[] | null>(null)
  const path =
    preview ??
    (transfer && !node.text
      ? Array.from({ length: 101 }, (_, i): MotionPoint => {
          const x = i / 50 - 1
          return [i / 100, x, Math.sign(x) * Math.abs(x) ** node.params.power]
        })
      : motionPath(node.text))
  const coords = path.map(([time, x, y]) => [(xy ? (x + 1) / 2 : time) * 300, (1 - y) * 60])
  const name = xy
    ? 'Draw an XY gesture'
    : transfer
      ? 'Draw a transfer curve'
      : record
        ? 'Hold and move'
        : 'Draw a control curve'
  function add(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = constrain((2 * (event.clientX - rect.left)) / rect.width - 1)
    const y = constrain(1 - (2 * (event.clientY - rect.top)) / rect.height)
    if (held.current.length > 384) held.current = held.current.filter((_, i) => i % 2 === 0)
    held.current.push({ x, y, ms: event.timeStamp })
    const next = encode(held.current, xy || record)
    setPreview(next)
    return next
  }
  function clear() {
    held.current = []
    setPreview(null)
  }
  return (
    <div>
      <div className="pt-row">
        {name}
        {node.kind === 'controlRecorder' && (
          <button type="button" aria-pressed={record} onClick={() => setRecord(!record)}>
            {record ? 'Draw' : 'Record'}
          </button>
        )}
        <button type="button" onClick={() => set({ text: '' })}>
          Reset
        </button>
      </div>
      <svg
        aria-label={name}
        viewBox="0 0 300 120"
        preserveAspectRatio="none"
        style={{
          width: '100%',
          height: 125,
          background: 'var(--fill)',
          borderRadius: 8,
          touchAction: 'none',
          cursor: 'crosshair',
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return
          event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          held.current = []
          add(event)
        }}
        onPointerMove={(event) => {
          if (held.current.length && event.currentTarget.hasPointerCapture(event.pointerId)) add(event)
        }}
        onPointerCancel={clear}
        onLostPointerCapture={clear}
        onPointerUp={(event) => {
          if (!held.current.length || !event.currentTarget.hasPointerCapture(event.pointerId)) return
          const text = JSON.stringify(add(event))
          const seconds = (event.timeStamp - held.current[0].ms) / 1000
          clear()
          if ((record || xy) && seconds > 0.1) {
            set({ text, params: { ...node.params, duration: Math.min(20, Math.round(seconds * 100) / 100) } })
          } else set({ text })
        }}
      >
        <path d="M0 60H300 M150 0V120 M75 0V120 M225 0V120" stroke="var(--rail)" fill="none" />
        <polyline
          points={coords.map((pair) => pair.join(',')).join(' ')}
          fill="none"
          stroke="var(--blue)"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        <circle cx={coords[0][0]} cy={coords[0][1]} r={4} fill="var(--drums)" />
        <circle cx={coords.at(-1)![0]} cy={coords.at(-1)![1]} r={3} fill="var(--blue)" />
      </svg>
      <small>
        {xy
          ? 'The orange dot marks the start. Drawing speed is preserved.'
          : transfer
            ? 'Input runs from −1 to +1. Reset to use the exponent.'
            : record
              ? 'Drag vertically to record. Release to save the gesture and duration.'
              : 'Left to right spans one loop. The center line is zero.'}
      </small>
    </div>
  )
}

export function TouchPad({ node, set }: Props) {
  if (node.kind === 'gridSliders') {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 4 }}>
        {Array.from({ length: 8 }, (_, i) => {
          const key = 's' + (i + 1)
          const v = node.params[key]
          const current = node.params.lane === i + 1
          return (
            <div key={key} style={{ display: 'grid', gridTemplateRows: '96px 24px', justifyItems: 'center' }}>
              <input
                type="range"
                aria-label={'Grid slider ' + (i + 1)}
                min={-1}
                max={1}
                step={0.01}
                style={{
                  writingMode: 'vertical-lr',
                  direction: 'rtl',
                  width: 18,
                  height: '100%',
                  accentColor: current ? 'var(--drums)' : 'var(--blue)',
                }}
                key={v}
                defaultValue={v}
                onPointerUp={(e) =>
                  set({ params: { ...node.params, [key]: Number(e.currentTarget.value), lane: i + 1 } })
                }
                onKeyUp={(e) =>
                  set({ params: { ...node.params, [key]: Number(e.currentTarget.value), lane: i + 1 } })
                }
              />
              <button
                type="button"
                aria-pressed={current}
                onClick={() => set({ params: { ...node.params, lane: i + 1 } })}
              >
                {i + 1}
              </button>
            </div>
          )
        })}
      </div>
    )
  }
  if (!['controlRecorder', 'fubble', 'curve'].includes(node.kind)) return null
  return <MotionEditor key={node.id} node={node} set={set} />
}

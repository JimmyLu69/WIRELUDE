import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import './BarRuler.css'

type Range = [number, number]
type Props = {
  onPosition: (step: number) => void
  region?: Range
  setRegion?: (range?: Range) => void
  loop: boolean
}
type Gesture = { pointer: number; x: number; from: number; dragged: boolean }
const bars = Array.from({ length: 8 }, (_, i) => i)
const bound = (n: number, last: number) => Math.max(0, Math.min(last, n))
const beat = (position: number) => bound(Math.floor(position * 4), 31)
const bar = (cursor: number) => Math.floor(cursor / 4)
const help = 'Click to seek. Left and right move one beat. Up and down move one bar.'
const loopHelp =
  'Drag to loop bars. Shift-Enter selects one bar. Shift-arrow extends the range. Double-click, Escape or Delete clears it.'
function at(e: PointerEvent<HTMLDivElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  return bound(((e.clientX - r.left) * 8) / Math.max(1, r.width), 8)
}
// Treat the rightmost boundary as exclusive, whichever way the drag started.
function interval(a: number, b: number): Range {
  const first = bound(Math.floor(Math.min(a, b)), 7)
  const end = Math.ceil(Math.max(a, b))
  return [first, Math.max(first + 1, end)]
}

export function BarRuler({ onPosition, region, setRegion, loop }: Props) {
  const [cursor, move] = useState((setRegion && region ? region[0] : 0) * 4)
  const [preview, paint] = useState<Range>()
  const [hover, show] = useState<number>()
  const start = useRef<Gesture | undefined>(undefined)
  const anchor = useRef<number | undefined>(undefined)
  const queued = useRef<number | undefined>(undefined)
  const position = useRef(onPosition)
  useEffect(() => {
    position.current = onPosition
  }, [onPosition])
  const range = setRegion ? (preview ?? region) : undefined
  const status = range
    ? (loop || preview ? 'Loop' : 'Inactive loop') +
      (range[1] === range[0] + 1 ? ' bar ' + range[1] : ' bars ' + (range[0] + 1) + ' through ' + range[1])
    : ''
  const instructions = setRegion ? help + ' ' + loopHelp : help

  function cancelClick() {
    window.clearTimeout(queued.current)
    queued.current = undefined
  }
  function cancel() {
    cancelClick()
    start.current = undefined
    paint(undefined)
    show(undefined)
  }
  useEffect(() => {
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      cancelClick()
    }
  }, [])
  useLayoutEffect(() => {
    if (!setRegion || !region) {
      anchor.current = undefined
      cancelClick()
    }
    if (!setRegion) cancel()
  }, [!!setRegion, !!region])

  function seek(index: number) {
    anchor.current = undefined
    move(index)
    position.current(index * 4)
  }
  function clear() {
    cancel()
    anchor.current = undefined
    if (region) setRegion?.()
  }
  function press(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || start.current) return
    cancelClick()
    anchor.current = undefined
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { pointer: e.pointerId, x: e.clientX, from: at(e), dragged: false }
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const g = start.current
    if (!g) {
      if (e.pointerType === 'mouse') show(beat(at(e)))
      return
    }
    if (g.pointer !== e.pointerId) return
    const pos = at(e)
    g.dragged ||= Math.abs(e.clientX - g.x) >= 4
    if (g.dragged && setRegion) {
      show(undefined)
      const next = interval(g.from, pos)
      paint((r) => (r && r[0] === next[0] && r[1] === next[1] ? r : next))
    } else show(beat(pos))
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const g = start.current
    if (!g || g.pointer !== e.pointerId) return
    const pos = at(e)
    const moved = g.dragged || Math.abs(e.clientX - g.x) >= 4
    cancel()
    if (moved && setRegion) {
      const next = interval(g.from, pos)
      const forward = pos >= g.from
      anchor.current = forward ? next[0] : next[1] - 1
      move((forward ? next[1] - 1 : next[0]) * 4)
      setRegion(next)
      return
    }
    // A double-click clears an existing range without restarting playback on
    // either click. With no loop range, a single click seeks immediately.
    const index = beat(pos)
    if (setRegion && region) queued.current = window.setTimeout(() => seek(index), 250)
    else seek(index)
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return
    const { key, shiftKey } = e
    const remove = key === 'Escape' || key === 'Delete' || key === 'Backspace'
    const direction =
      key === 'ArrowLeft'
        ? -1
        : key === 'ArrowRight'
          ? 1
          : key === 'ArrowUp' || key === 'PageUp'
            ? 4
            : key === 'ArrowDown' || key === 'PageDown'
              ? -4
              : 0
    if (remove && (!setRegion || (!start.current && !region))) return
    if (!remove && !direction && !['Home', 'End', 'Enter'].includes(key)) return
    e.preventDefault()
    e.stopPropagation()
    if (start.current) {
      cancel()
      return
    }
    cancelClick()
    show(undefined)
    if (remove) {
      clear()
      return
    }
    if (shiftKey && setRegion) {
      const current = bar(cursor)
      if (key === 'Enter' || !region || anchor.current === undefined) anchor.current = current
      const next = key === 'Home' ? 0 : key === 'End' ? 7 : bound(current + Math.sign(direction), 7)
      move(next * 4)
      setRegion([Math.min(anchor.current, next), Math.max(anchor.current, next) + 1])
      return
    }
    const next = key === 'Home' ? 0 : key === 'End' ? 31 : bound(cursor + direction, 31)
    seek(next)
  }
  return (
    <div
      className="measure wl-ruler"
      role="slider"
      tabIndex={0}
      aria-label="Arrangement ruler"
      title={instructions}
      aria-description={instructions}
      aria-valuemin={1}
      aria-valuemax={32}
      aria-valuenow={cursor + 1}
      aria-valuetext={
        'Bar ' + (bar(cursor) + 1) + ', beat ' + ((cursor % 4) + 1) + (status ? '. ' + status : '')
      }
      aria-orientation="horizontal"
      onKeyDown={key}
      onPointerDown={press}
      onPointerMove={drag}
      onPointerUp={release}
      onPointerLeave={() => show(undefined)}
      onPointerCancel={cancel}
      onLostPointerCapture={(e) => {
        if (start.current?.pointer === e.pointerId) cancel()
      }}
      onClick={(e) => {
        if (e.detail === 0 && !start.current) seek(cursor)
      }}
      onDoubleClick={(e) => {
        if (setRegion) {
          e.preventDefault()
          clear()
        }
      }}
    >
      {bars.map((i) => (
        <div key={i} className={range && range[0] <= i && i < range[1] ? 'wl-ruler-selected' : undefined}>
          {i + 1}
        </div>
      ))}
      {range && (
        <span
          aria-hidden="true"
          className={'wl-ruler-range' + (preview ? ' is-pending' : loop ? '' : ' is-inactive')}
          style={{ left: range[0] * 12.5 + '%', width: (range[1] - range[0]) * 12.5 + '%' }}
        />
      )}
      {hover !== undefined && !preview && (
        <span aria-hidden="true" className="wl-ruler-hover" style={{ left: hover * 3.125 + '%' }} />
      )}
      <span aria-hidden="true" className="wl-ruler-cursor" style={{ left: cursor * 3.125 + '%' }} />
    </div>
  )
}

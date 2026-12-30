import { useEffect, useMemo, useRef, useState, type PointerEvent as Pointer } from 'react'
import { noteStream, stepsFor } from './patch.ts'
import { streamId } from './taps.ts'
import { clamp } from './events-kit.ts'
import type { Patch, PatchNode } from './patchTypes.ts'
import type { Project, Note } from './types.ts'

type Props = {
  node: PatchNode
  project: Project
  patch: Patch
  playing: boolean
  engine: { getStep(): number; trigger(id: string, note: Note): unknown }
  notify: (message: string) => void
}

// Read the input cables before the automatic strum transform. Named taps can carry
// different parts of one chord even when they originate at the same graph node.
export function strumInput(project: Project, patch: Patch, id: string, cycle = 0) {
  const streams = noteStream({ ...project, patch }, cycle)
  const span = stepsFor(patch)
  const interval = patch.swingInterval ?? 1
  return patch.cables
    .filter((c) => c.to === id && c.port === 'events')
    .flatMap((c) => streams.get(streamId(c)) ?? [])
    .slice(0, 4096)
    .map((n) => {
      const phase = n.step % (2 * interval)
      const swing = (patch.swing ?? 0) * Math.min(phase, 2 * interval - phase)
      return { ...n, step: Math.min(span - 0.0001, n.step + swing) }
    })
    .sort((a, b) => a.step - b.step)
}
export function stringsAt(input: Note[], step: number) {
  const held = new Map<number, Note>()
  for (const n of input) {
    if (n.step > step) break
    if (n.step + n.length > step) held.set(n.pitch, n)
  }
  return [...held.values()].sort((a, b) => a.pitch - b.pitch).slice(0, 64)
}
const noteName = (pitch: number) => {
  const p = Math.round(pitch)
  return ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][p % 12] + (Math.floor(p / 12) - 1)
}
const keyOf = (notes: Note[]) => notes.map((n) => n.step + '/' + n.pitch).join(' ')

export function StrumControl({ node, project, patch, playing, engine, notify }: Props) {
  const [cycle, advance] = useState(0)
  const [position, slide] = useState(0.5)
  const [chord, show] = useState<Note[]>([])
  const drag = useRef<{ pointer: number; last: number; signature: string } | undefined>(undefined)
  const input = useMemo(() => {
    try {
      return strumInput(project, patch, node.id, cycle)
    } catch {
      return []
    }
  }, [project, patch, node.id, cycle])
  useEffect(() => {
    let previous = engine.getStep(),
      signature: string | undefined
    const span = stepsFor(patch)
    const tick = () => {
      const step = engine.getStep()
      if (step < previous - span * 0.5) advance((i) => i + 1)
      previous = step
      const next = stringsAt(input, step)
      const marker = keyOf(next)
      if (signature !== marker) {
        show(next)
        signature = marker
      }
    }
    tick()
    if (!playing) {
      advance(0)
      drag.current = undefined
      return
    }
    const timer = window.setInterval(tick, 40)
    return () => window.clearInterval(timer)
  }, [input, engine, patch, playing])

  function strike(held: Note[], i: number, step: number) {
    const note = held[i]
    if (!note) return
    engine.trigger(node.id, { ...note, step: 0, length: Math.min(2, note.step + note.length - step) })
  }
  function ready() {
    if (!playing) {
      notify('Press Play before strumming.')
      return false
    }
    return !node.bypass
  }
  function stroke(e: Pointer<HTMLDivElement>) {
    const d = drag.current
    if (!d || e.pointerId !== d.pointer || !playing || node.bypass) return
    const box = e.currentTarget.getBoundingClientRect()
    const x = clamp((e.clientX - box.left) / box.width, 0, 1)
    slide(x)
    const step = engine.getStep()
    const held = stringsAt(input, step)
    const signature = keyOf(held)
    if (signature !== d.signature) {
      d.signature = signature
      d.last = -1
    }
    if (!held.length) return
    const target = Math.min(held.length - 1, Math.floor(x * held.length))
    const direction = target < d.last ? -1 : 1
    // Fast drags can skip pointer samples. Trigger each crossed pitch exactly once.
    for (let i = d.last < 0 ? target : d.last + direction; i !== target + direction; i += direction)
      strike(held, i, step)
    d.last = target
  }
  const selected = Math.max(0, Math.min(chord.length - 1, Math.floor(position * chord.length)))
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Live strum</b>
        <span>{chord.length ? chord.length + ' held' : 'No held notes'}</span>
      </div>
      <div
        role="slider"
        aria-label="Strum held chord"
        aria-valuemin={1}
        aria-valuemax={Math.max(1, chord.length)}
        aria-valuenow={selected + 1}
        aria-valuetext={chord.length ? noteName(chord[selected].pitch) : 'No held notes'}
        aria-disabled={!!node.bypass}
        tabIndex={0}
        style={{
          position: 'relative',
          height: 88,
          borderRadius: 6,
          border: '1px solid var(--line)',
          background: 'var(--fill)',
          cursor: 'ew-resize',
          userSelect: 'none',
          touchAction: 'none',
          overflow: 'hidden',
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current || !ready()) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { pointer: e.pointerId, last: -1, signature: '' }
          stroke(e)
        }}
        onPointerMove={stroke}
        onPointerUp={(e) => {
          if (drag.current?.pointer === e.pointerId) drag.current = undefined
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
        }}
        onKeyDown={(e) => {
          if (!['Home', 'End', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(e.key)) return
          e.preventDefault()
          e.stopPropagation()
          if (!ready()) return
          const step = engine.getStep(),
            held = stringsAt(input, step)
          if (!held.length) return
          const index = clamp(
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? held.length - 1
                : selected + (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0),
            0,
            held.length - 1,
          )
          slide((index + 0.5) / held.length)
          strike(held, index, step)
        }}
      >
        {chord.map((n, i) => (
          <div
            key={n.pitch}
            style={{
              position: 'absolute',
              left: (100 * (i + 0.5)) / chord.length + '%',
              top: 5,
              bottom: 5,
              transform: 'translateX(-50%)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 5,
              color: i === selected ? 'var(--mint)' : 'var(--secondary)',
            }}
          >
            <i style={{ width: i === selected ? 3 : 1, flex: 1, background: 'currentColor' }} />
            {(chord.length < 8 || i === selected) && (
              <span style={{ fontSize: 10 }}>{noteName(n.pitch)}</span>
            )}
          </div>
        ))}
        <div
          style={{
            position: 'absolute',
            top: '38%',
            left: 100 * position + '%',
            height: 18,
            width: 11,
            borderRadius: 4,
            background: 'var(--drums)',
            border: '1px solid var(--line)',
            transform: 'translateX(-50%)',
          }}
        />
      </div>
      <small>
        {node.bypass
          ? 'Enable the module to strum.'
          : !playing
            ? 'Press Play and drag across the strings.'
            : chord.length
              ? 'Sweep in either direction, or use the arrow keys. Manual strokes are live only.'
              : 'Connect sustained notes to Events. Strings light up while those notes are held.'}
      </small>
    </div>
  )
}

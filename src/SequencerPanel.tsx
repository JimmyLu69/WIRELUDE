import { useEffect, useRef, useState, type PointerEvent as Pointer } from 'react'
import type { PatchNode } from './patchTypes.ts'
import { clamp, mod } from './events-kit.ts'
import { eventTextExamples } from './events.ts'
import {
  drumRows,
  paintCells,
  ringPhase,
  sliderTokens,
  strength,
  writeDot,
  type Dot,
} from './sequencer-tools.ts'

type Props = {
  node: PatchNode
  set: (changes: Partial<PatchNode>, reason?: string) => void
  notify: (message: string) => void
  engine: { getStep: () => number }
  playing: boolean
}

function Drums({ node, set, notify }: Props) {
  const text = node.text ?? eventTextExamples.drumSequencer
  const [preview, draw] = useState<string>()
  const [page, go] = useState(0)
  const [level, brush] = useState(7)
  const [mode, choose] = useState<'toggle' | 'velocity' | 'erase'>('toggle')
  const [pitch, key] = useState(46)
  const rows = drumRows(text)
  const length = Math.max(16, ...rows.map((r) => r.cells.length))
  const pages = Math.ceil(Math.max(1, ...rows.map((r) => r.cells.length)) / 8)
  const active = Math.min(page, pages - 1)
  const stroke = useRef<
    { pointer: number; base: string; text: string; erase: boolean; row: number; col: number } | undefined
  >(undefined)
  function paint(button: HTMLButtonElement, y: number) {
    const drag = stroke.current
    if (!drag) return
    const row = Number(button.dataset.row),
      col = Number(button.dataset.col)
    const line = rows[row]
    if (!line || line.cells[col] === undefined) return
    const rect = button.getBoundingClientRect()
    const amount = mode === 'velocity' ? clamp(Math.ceil((9 * (rect.bottom - y)) / rect.height), 1, 9) : level
    const begin = drag.row === row ? drag.col : col
    const indices = line.cells.slice(Math.min(begin, col), Math.max(begin, col) + 1)
    drag.text = paintCells(drag.text, indices, drag.erase ? '.' : String(amount))
    drag.row = row
    drag.col = col
    draw(drag.text)
  }
  function end(commit: boolean) {
    const drag = stroke.current
    stroke.current = undefined
    draw(undefined)
    if (!commit || !drag || drag.text === drag.base) return
    if (drag.base !== text) return notify('Pattern changed during this stroke. Draw again.')
    set({ text: drag.text }, 'Draw drum pattern')
  }
  function addLane() {
    const next = text.trimEnd() + (text.trimEnd() ? '\n' : '') + pitch + ': ' + '.'.repeat(length)
    if (next.length > 8192 || next.split(/[;\n]+/).length > 32)
      return notify('Pattern is full. Shorten the text before adding a row.')
    set({ text: next }, 'Add drum lane')
    key(Math.min(127, pitch + 1))
  }
  return (
    <div className="pt-box sq">
      <div className="pt-row">
        <b>Drum grid</b>
        <button aria-label="Previous drum steps" disabled={!active} onClick={() => go(active - 1)}>
          ‹
        </button>
        <span>
          {active * 8 + 1}–{active * 8 + 8}
        </span>
        <button aria-label="Next drum steps" disabled={active + 1 >= pages} onClick={() => go(active + 1)}>
          ›
        </button>
      </div>
      <div className="sq-switch">
        {(['toggle', 'velocity', 'erase'] as const).map((m, i) => (
          <button key={m} aria-pressed={mode === m} onClick={() => choose(m)}>
            {['Draw', 'Velocity', 'Erase'][i]}
          </button>
        ))}
      </div>
      {mode === 'toggle' && (
        <label>
          Strength
          <input
            aria-label="Drum brush strength"
            type="range"
            min="1"
            max="9"
            value={level}
            onChange={(e) => brush(+e.target.value)}
          />
          {level}/9
        </label>
      )}
      <div
        className="sq-grid"
        onPointerDown={(e) => {
          if (e.button !== 0 || stroke.current) return
          const b = (e.target as Element).closest<HTMLButtonElement>('button[data-col]')
          if (!b || b.disabled) return
          const row = Number(b.dataset.row),
            col = Number(b.dataset.col)
          const erase = mode === 'erase' || (mode === 'toggle' && strength(text[rows[row].cells[col]]) > 0)
          stroke.current = { pointer: e.pointerId, text, base: text, erase, row, col }
          e.currentTarget.setPointerCapture(e.pointerId)
          paint(b, e.clientY)
        }}
        onPointerMove={(e) => {
          if (stroke.current?.pointer !== e.pointerId) return
          const b = document
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<HTMLButtonElement>('button[data-col]')
          if (b && e.currentTarget.contains(b) && !b.disabled) paint(b, e.clientY)
        }}
        onPointerUp={(e) => {
          if (stroke.current?.pointer === e.pointerId) end(true)
        }}
        onPointerCancel={() => end(false)}
        onLostPointerCapture={() => end(false)}
      >
        <span />
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i}>{active * 8 + i + 1}</span>
        ))}
        {rows.map((row, r) => (
          <div className="sq-line" key={r}>
            <b title={'MIDI ' + row.pitch}>{row.label}</b>
            {Array.from({ length: 8 }, (_, i) => {
              const col = active * 8 + i,
                index = row.cells[col]
              const v = index === undefined ? 0 : strength((preview ?? text)[index])
              const label = 'Drum ' + row.label + ' step ' + (col + 1)
              return (
                <button
                  data-row={r}
                  data-col={col}
                  key={i}
                  disabled={index === undefined}
                  aria-pressed={!!v}
                  aria-label={label}
                  title={label + ' · ' + Math.round(100 * v) + '%'}
                  onClick={(e) => {
                    if (e.detail !== 0) return
                    const token = mode === 'erase' || (mode === 'toggle' && v) ? '.' : String(level)
                    set({ text: paintCells(text, [index], token) }, 'Edit drum step')
                  }}
                >
                  <i style={{ height: 100 * v + '%' }} />
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <small>
        {mode === 'velocity'
          ? 'Drag vertically inside a step for strength 1–9.'
          : 'Drag across steps. Shorter rows keep their own loop length.'}
      </small>
      <div className="pt-row">
        <label>
          Pitch
          <input
            aria-label="New drum pitch"
            type="number"
            min="0"
            max="127"
            value={pitch}
            onChange={(e) => key(clamp(Math.round(+e.target.value), 0, 127))}
          />
        </label>
        <button disabled={rows.length >= 32} onClick={addLane}>
          + Lane
        </button>
      </div>
    </div>
  )
}

function Cycle({ node, set, engine, playing }: Props) {
  const p = node.params
  const [preview, spin] = useState<number>()
  const phase = preview ?? mod(p.phase, 1)
  const pointer = useRef<number | undefined>(undefined)
  const hand = useRef<SVGLineElement>(null)
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      hand.current?.setAttribute(
        'transform',
        'rotate(' + 360 * mod(engine.getStep() / p.period, 1) + ' 100 100)',
      )
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [playing, engine, p.period])
  function location(e: Pointer<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width - 0.5,
      y = (e.clientY - r.top) / r.height - 0.5
    return x * x + y * y < 0.03 ? undefined : ringPhase(x, y, p.count)
  }
  function commit(phase: number) {
    if (phase !== p.phase) set({ params: { ...p, phase } }, 'Rotate beat ring')
  }
  function resize(by: number) {
    set({ params: { ...p, count: clamp(p.count + by, 1, 64) } }, 'Change ring divisions')
  }
  const gap = 360 / p.count
  return (
    <div className="pt-box sq">
      <div className="pt-row">
        <b>Beat ring</b>
        <button aria-label="Fewer divisions" disabled={p.count <= 1} onClick={() => resize(-1)}>
          −
        </button>
        <span>{p.count} hits</span>
        <button aria-label="More divisions" disabled={p.count >= 64} onClick={() => resize(1)}>
          +
        </button>
      </div>
      <svg
        className="sq-ring"
        viewBox="0 0 200 200"
        role="slider"
        tabIndex={0}
        aria-label="Ring phase"
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={phase}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) {
            e.preventDefault()
            e.stopPropagation()
            commit(e.key === 'Home' ? 0 : mod(phase + (e.key === 'ArrowRight' ? 0.01 : -0.01), 1))
          }
        }}
        onPointerDown={(e) => {
          const v = location(e)
          if (e.button !== 0 || v === undefined || pointer.current !== undefined) return
          pointer.current = e.pointerId
          e.currentTarget.setPointerCapture(e.pointerId)
          spin(v)
        }}
        onPointerMove={(e) => {
          if (pointer.current === e.pointerId) spin(location(e) ?? phase)
        }}
        onPointerUp={(e) => {
          if (pointer.current !== e.pointerId) return
          pointer.current = undefined
          commit(location(e) ?? phase)
          spin(undefined)
        }}
        onLostPointerCapture={() => {
          pointer.current = undefined
          spin(undefined)
        }}
      >
        <circle cx={100} cy={100} r={78} fill="none" stroke="var(--rail)" strokeWidth={7} />
        {Array.from({ length: p.count }, (_, i) => (
          <g key={i}>
            <path d="M100 5v8" stroke="var(--secondary)" transform={'rotate(' + i * gap + ' 100 100)'} />
            <g transform={'rotate(' + (i + phase) * gap + ' 100 100)'}>
              <circle
                cx={100}
                cy={100}
                r={67}
                fill="none"
                stroke="var(--blue)"
                opacity=".55"
                strokeWidth={4}
                pathLength="1"
                strokeDasharray={p.gate / p.count + ' 1'}
                transform="rotate(-90 100 100)"
              />
              <circle
                cx={100}
                cy={22}
                r={Math.min(5, 165 / p.count)}
                fill={i === 0 ? 'var(--drums)' : 'var(--blue)'}
              />
            </g>
          </g>
        ))}
        <text x={100} y={99} textAnchor="middle" fill="currentColor" fontSize="22">
          {(phase * 100).toFixed(1)}%
        </text>
        <text x={100} y={118} textAnchor="middle" fill="var(--secondary)" fontSize="10">
          PHASE
        </text>
        {playing && (
          <line ref={hand} x1={100} y1={7} x2={100} y2={42} stroke="var(--ink)" strokeWidth={1.6} />
        )}
      </svg>
      <small>
        Drag the ring to rotate all hits. The inner arcs show the gate. One division is{' '}
        {(p.period / p.count).toFixed(2)} steps.
      </small>
    </div>
  )
}

function Sliders({ node, set, notify }: Props) {
  const text = node.text ?? eventTextExamples.sliderSequencer
  const [selected, pick] = useState(0)
  const [preview, draw] = useState<string>()
  const [pitch, key] = useState(42)
  const drag = useRef<{ pointer: number; base: string; dot?: Dot; result: string } | undefined>(undefined)
  const dots = sliderTokens(preview ?? text)
  const chosen = dots[selected]
  function write(result: string) {
    if (result.length > 8192 || result.split(/[,\s|]+/).filter(Boolean).length > 512)
      return notify('Pattern is full. Shorten the text before adding events.')
    if (result !== text) set({ text: result }, 'Edit slider events')
  }
  function move(e: Pointer<SVGSVGElement>) {
    const track = drag.current
    if (!track || track.pointer !== e.pointerId) return
    const r = e.currentTarget.getBoundingClientRect()
    const pos = (((e.clientX - r.left) * 240) / r.width - 10) / 220
    const y = (((e.clientY - r.top) * 112) / r.height - 9) / 94
    track.result = writeDot(track.base, track.dot, pos, y, track.dot?.pitch ?? String(pitch))
    draw(track.result)
  }
  return (
    <div className="pt-box sq">
      <div className="pt-row">
        <b>Event positions</b>
        <label>
          New pitch
          <input
            type="number"
            aria-label="Slider new pitch"
            min={0}
            max={127}
            value={pitch}
            onChange={(e) => key(clamp(Math.round(+e.target.value), 0, 127))}
          />
        </label>
      </div>
      <svg
        className="sq-slide"
        viewBox="0 0 240 112"
        aria-label="Slider timeline"
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return
          const index = Number((e.target as Element).closest('[data-index]')?.getAttribute('data-index'))
          const dot = dots[index]
          pick(dot ? index : dots.length)
          drag.current = { pointer: e.pointerId, base: text, dot, result: text }
          e.currentTarget.setPointerCapture(e.pointerId)
          if (!dot) move(e)
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          const current = drag.current
          if (current?.pointer !== e.pointerId) return
          if (current.base === text) write(current.result)
          else notify('Pattern changed during this gesture. Try again.')
          drag.current = undefined
          draw(undefined)
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
          draw(undefined)
        }}
      >
        {Array.from({ length: 17 }, (_, i) => (
          <path
            key={i}
            d={'M' + (10 + (i * 220) / 16) + ' 9v94'}
            stroke={i % 4 ? 'var(--line)' : 'var(--rail)'}
          />
        ))}
        {[9, 56, 103].map((y) => (
          <path key={y} d={'M10 ' + y + 'h220'} stroke="var(--line)" />
        ))}
        {dots.map((d, i) => {
          const x = 10 + d.at * 220,
            y = 103 - d.velocity * 94
          return (
            <g
              key={i}
              data-index={i}
              transform={'translate(' + x + ' ' + y + ')'}
              fill={selected === i ? 'var(--drums)' : 'var(--blue)'}
            >
              <rect x={-1.2} width={2.4} height={Math.max(0, 103 - y)} opacity=".75" />
              <circle r={8} fill="transparent" />
              <circle r={4.5} />
            </g>
          )
        })}
      </svg>
      <small>
        Click to add. Drag a dot for time and velocity. Positions are shown before Slide and Curve.
      </small>
      {chosen && (
        <>
          <div className="pt-row">
            <select aria-label="Slider event" value={selected} onChange={(e) => pick(+e.target.value)}>
              {dots.map((d, i) => (
                <option key={i} value={i}>
                  {i + 1} · {d.pitch} · {(100 * d.at).toFixed(1)}%
                </option>
              ))}
            </select>
            <button
              onClick={() => {
                write((text.slice(0, chosen.index) + text.slice(chosen.index + chosen.raw.length)).trim())
                pick(Math.max(0, selected - 1))
              }}
            >
              Delete
            </button>
          </div>
          <label>
            Position
            <input
              type="range"
              aria-label="Slider position"
              key={chosen.raw + 'x'}
              min={0}
              max={9999}
              defaultValue={Math.round(chosen.at * 10000)}
              onPointerUp={(e) =>
                write(
                  writeDot(text, chosen, +e.currentTarget.value / 10000, 1 - chosen.velocity, chosen.pitch),
                )
              }
              onKeyUp={(e) =>
                write(
                  writeDot(text, chosen, +e.currentTarget.value / 10000, 1 - chosen.velocity, chosen.pitch),
                )
              }
            />
          </label>
          <span>
            Step {(mod(chosen.at ** node.params.warp + node.params.phase, 1) * node.params.period).toFixed(3)}{' '}
            · Velocity {chosen.velocity.toFixed(2)}
          </span>
        </>
      )}
    </div>
  )
}

export function SequencerPanel(props: Props) {
  const kind = props.node.kind
  if (kind === 'drumSequencer') return <Drums {...props} />
  if (kind === 'circleSequencer') return <Cycle {...props} />
  if (kind === 'sliderSequencer') return <Sliders {...props} />
  return null
}

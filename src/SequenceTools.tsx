import { useRef, useEffect, useState } from 'react'
import type { PatchNode, Stage, Ring } from './patchTypes.ts'
import type { Note } from './types.ts'
import type { ToolProps } from './PatchTools.tsx'
import { stepsFor } from './patch.ts'
import { combineTake } from './studioSequences.ts'
import { startLiveTake } from './commands.ts'
import { readPitch } from './events-kit.ts'

export function SequenceTools(props: ToolProps) {
  const { node } = props
  if (node.kind === 'circleSequencer') return <Rings {...props} />
  if (node.kind === 'm185Sequencer') return <Stages {...props} />
  if (node.kind === 'noteLooper' || node.kind === 'playSequencer') return <Overdub {...props} />
  return null
}
export function stageDefaults(node: PatchNode): Stage[] {
  return Array.from({ length: 8 }, (_, i) => {
    const token = node.text?.split(/\s+/)[i] ?? '.'
    const parts = token.replace(/!$/, '').split('*')
    const pitch = readPitch(parts[0])
    return {
      pitch: Number.isFinite(pitch) ? Math.round(Math.max(0, Math.min(127, pitch))) : 60,
      count: Math.min(8, Math.max(0, Math.floor(Number(parts[1]) || 1))),
      gate: parts[0] === '.' ? 'rest' : token.endsWith('!') ? 'repeat' : 'hold',
    }
  })
}
function Stages({ node, set }: ToolProps) {
  const rows = node.stages ?? stageDefaults(node)
  const edit = (i: number, d: Partial<Stage>) =>
    set({ stages: rows.map((s, j) => (i === j ? { ...s, ...d } : s)) }, 'Edit stage ' + (i + 1))
  return (
    <div className="pt-box">
      <b>Stage bank · {node.stages ? 'panel' : 'text'}</b>
      <div
        style={{ display: 'grid', gridTemplateColumns: '18px 1fr 1fr 1.5fr', gap: 4, alignItems: 'center' }}
      >
        <span>#</span>
        <small>Pitch</small>
        <small>Pulses</small>
        <small>Gate</small>
        {rows.map((s, i) => (
          <div key={i} style={{ display: 'contents' }}>
            <b>{i + 1}</b>
            {(['pitch', 'count'] as const).map((k) => (
              <input
                aria-label={'Stage ' + (i + 1) + ' ' + k}
                style={{ minWidth: 0, width: '100%', padding: 4 }}
                key={k}
                type="number"
                min={0}
                max={k === 'pitch' ? 127 : 8}
                value={s[k]}
                onChange={(e) =>
                  edit(i, {
                    [k]: Math.max(0, Math.min(k === 'pitch' ? 127 : 8, Math.round(+e.target.value))),
                  })
                }
              />
            ))}
            <select
              aria-label={'Stage ' + (i + 1) + ' gate'}
              style={{ minWidth: 0, width: '100%', padding: 2 }}
              value={s.gate}
              onChange={(e) => edit(i, { gate: e.target.value as Stage['gate'] })}
            >
              {['repeat', 'once', 'hold', 'rest'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <small>Set pulses to zero to skip a stage. Editing a row activates the panel.</small>
      {node.stages && (
        <button onClick={() => set({ stages: undefined }, 'Restore text stages')}>Use text pattern</button>
      )}
    </div>
  )
}
function Rings({ node, set }: ToolProps) {
  const [index, select] = useState(0)
  const p = node.params
  const rings: Ring[] = node.rings ?? [
    { pitch: p.pitch, phase: -p.phase / p.count, values: Array(p.count).fill(p.velocity) },
  ]
  const i = Math.min(index, rings.length - 1)
  const ring = rings[i]
  const update = (d: Partial<Ring>) =>
    set({ rings: rings.map((r, j) => (i === j ? { ...r, ...d } : r)) }, 'Edit ring ' + (i + 1))
  const drag = useRef<{ j: number; y: number; v: number } | undefined>(undefined)
  const [ghost, preview] = useState<{ j: number; v: number }>()
  return (
    <div className="pt-box">
      <b>Independent rings</b>
      <div className="pt-row">
        {rings.map((_, j) => (
          <button key={j} className={j === i ? 'on' : ''} onClick={() => select(j)}>
            R{j + 1}
          </button>
        ))}
        <button
          disabled={rings.length >= 4}
          onClick={() => {
            set(
              {
                rings: [
                  ...rings,
                  { pitch: Math.min(127, ring.pitch + 1), phase: 0, values: Array(8).fill(0) },
                ],
              },
              'Add ring',
            )
            select(rings.length)
          }}
        >
          + Ring
        </button>
      </div>
      <svg aria-label="Ring velocities" viewBox="0 0 232 232" style={{ touchAction: 'none', width: '100%' }}>
        {rings.map((r, j) => {
          const radius = 102 - 22 * j
          return (
            <g key={j}>
              <circle
                cx={116}
                cy={116}
                r={radius}
                fill="none"
                stroke={i === j ? 'var(--secondary)' : 'var(--line)'}
              />
              {r.values.map((value, k) => {
                const v = i === j && ghost?.j === k ? ghost.v : value
                const x = (k / r.values.length - r.phase) * Math.PI * 2
                return (
                  <circle
                    aria-label={'Ring ' + (j + 1) + ' beat ' + (k + 1)}
                    key={k}
                    cx={116 + Math.sin(x) * radius}
                    cy={116 - Math.cos(x) * radius}
                    r={3 + v * 5}
                    fill={v ? (i === j ? 'var(--blue)' : 'var(--lead)') : 'var(--rail)'}
                    stroke="var(--surface)"
                    onPointerDown={(e) => {
                      select(j)
                      e.currentTarget.setPointerCapture(e.pointerId)
                      drag.current = { j: k, y: e.clientY, v: value }
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current
                      if (d && d.j === k && Math.abs(e.clientY - d.y) > 2)
                        preview({ j: k, v: Math.min(1, Math.max(0, d.v + (d.y - e.clientY) / 80)) })
                    }}
                    onPointerCancel={() => {
                      drag.current = undefined
                      preview(undefined)
                    }}
                    onPointerUp={() => {
                      if (!drag.current) return
                      drag.current = undefined
                      update({
                        values: r.values.map((v, t) => (t === k ? (ghost?.v ?? (value ? 0 : 0.5)) : v)),
                      })
                      preview(undefined)
                    }}
                  />
                )
              })}
            </g>
          )
        })}
      </svg>
      <small>Click a dot to toggle. Drag up or down to set velocity.</small>
      <label>
        Pitch
        <input
          type="number"
          min={0}
          max={127}
          value={ring.pitch}
          onChange={(e) => update({ pitch: Math.round(Math.max(0, Math.min(127, +e.target.value))) })}
        />
      </label>
      <label>
        Steps
        <input
          type="number"
          min={1}
          max={64}
          value={ring.values.length}
          onChange={(e) =>
            update({
              values: Array.from(
                { length: Math.min(64, Math.max(1, +e.target.value)) },
                (_, j) => ring.values[j] ?? 0,
              ),
            })
          }
        />
      </label>
      <label>
        Offset
        <input
          type="range"
          min={-1}
          max={1}
          step={0.001}
          key={i + ':' + ring.phase}
          defaultValue={ring.phase}
          onPointerUp={(e) => update({ phase: +e.currentTarget.value })}
          onKeyUp={(e) => update({ phase: +e.currentTarget.value })}
        />
      </label>
      {rings.length > 1 && (
        <button onClick={() => set({ rings: rings.filter((_, j) => i !== j) }, 'Remove ring')}>
          Remove R{i + 1}
        </button>
      )}
      {node.rings && (
        <button onClick={() => set({ rings: undefined }, 'Restore single ring')}>Restore simple ring</button>
      )}
    </div>
  )
}
function Overdub({ node, patch, set, playing, engine, notify }: ToolProps) {
  const [writing, arm] = useState(false)
  const [erase, erasing] = useState(false)
  const [hits, count] = useState(0)
  const pending = useRef<Note[]>([])
  const cancel = useRef<(() => void) | undefined>(undefined)
  const [slot, pick] = useState(0)
  const [key, choose] = useState(60)
  useEffect(() => () => cancel.current?.(), [])
  const done = () => {
    cancel.current?.()
    arm(false)
    if (pending.current.length)
      set(
        { pattern: combineTake(node, pending.current, stepsFor(patch), erase) },
        erase ? 'Erase played notes' : 'Record notes',
      )
    else notify('No notes captured. Release held keys before finishing.')
    pending.current = []
    count(0)
  }
  useEffect(() => {
    if (!playing && writing) done()
  }, [playing])
  const start = () => {
    pending.current = []
    count(0)
    cancel.current = startLiveTake(node.id, (n) => {
      if (pending.current.length < 4096) {
        pending.current.push(n)
        count(pending.current.length)
      }
    })
    arm(true)
  }
  const slots = Array.from({ length: 4 }, (_, j) => node.slots?.[j] ?? [])
  const on = !!node.muted?.includes(key)
  return (
    <div className="pt-box">
      <b>Loop performance · {node.pattern?.length ?? 0} notes</b>
      <small>Play a connected MIDI controller or hold the pads below. Release before ending a take.</small>
      <div className="pt-row">
        <button
          className={writing ? 'is-red' : ''}
          disabled={!playing && !writing}
          onClick={writing ? done : start}
        >
          {writing ? 'Finish · ' + hits : '● Write'}
        </button>
        <label>
          <input
            type="checkbox"
            disabled={writing}
            checked={erase}
            onChange={(e) => erasing(e.target.checked)}
          />
          Erase
        </label>
        <button disabled={writing} onClick={() => set({ pattern: [] }, 'Clear notes')}>
          Clear
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 3 }}>
        {Array.from({ length: 8 }, (_, i) => Math.min(127, key + i)).map((pitch, i) => (
          <button
            key={i}
            disabled={!playing}
            style={{ background: 'var(--fill)', touchAction: 'none' }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              const off = engine.trigger(node.id, { pitch, step: 0, length: 1, velocity: 0.8 })
              e.currentTarget.onlostpointercapture = () => off?.()
            }}
          >
            {pitch}
          </button>
        ))}
      </div>
      <label>
        Pitch
        <input
          type="number"
          value={key}
          min={0}
          max={127}
          onChange={(e) => choose(Math.round(Math.max(0, Math.min(127, +e.target.value))))}
        />
      </label>
      <div className="pt-row">
        <button
          onClick={() =>
            set(
              { muted: on ? node.muted?.filter((x) => x !== key) : [...(node.muted ?? []), key] },
              'Mute lane',
            )
          }
        >
          {on ? 'Unmute' : 'Mute'} {key}
        </button>
        <button onClick={() => set({ pattern: node.pattern?.filter((e) => e.pitch !== key) }, 'Delete lane')}>
          Delete lane
        </button>
      </div>
      <div className="pt-row">
        <select aria-label="Note bank" value={slot} onChange={(e) => pick(+e.target.value)}>
          {slots.map((ns, i) => (
            <option key={i} value={i}>
              {'ABCD'[i]} · {ns.length}
            </option>
          ))}
        </select>
        <button
          disabled={writing}
          onClick={() =>
            set({ slots: slots.map((s, i) => (i === slot ? (node.pattern ?? []) : s)) }, 'Store note loop')
          }
        >
          Store
        </button>
        <button
          disabled={writing || !slots[slot].length}
          onClick={() => set({ pattern: slots[slot] }, 'Load note loop')}
        >
          Load
        </button>
      </div>
    </div>
  )
}

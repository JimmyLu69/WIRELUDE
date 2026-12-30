import { useEffect, useRef, useState } from 'react'
import {
  connectPad,
  connectGrid,
  connectKontrol,
  controllerSession,
  controllerSpecs,
  disconnectController,
  gridPitch,
  listPads,
  rumble,
  watchGrid,
  type Hit,
} from './controllers.ts'
import { performanceIO } from './patchAudio'
import type { PatchNode } from './patchTypes'
import type { Note } from './types'
import { msg } from './util'

type Props = {
  node: PatchNode
  set: (change: Partial<PatchNode>) => void
  play: (pitch: number, velocity?: number) => void
}
type Slot = { id: string; first: number; stride: number; flip: boolean }
export function Controllers(props: Props) {
  if (!Object.hasOwn(controllerSpecs, props.node.kind)) return null
  return <Device key={props.node.id + props.node.kind} {...props} />
}

function Device({ node, set, play }: Props) {
  const { kind, id, params: p } = node
  const game = kind === 'psMove' || kind === 'controlTactileFeedback'
  const feedback = kind === 'controlTactileFeedback'
  const grid = kind === 'comboGrid'
  const session = controllerSession(id)
  const access = performanceIO.midi
  const ports = Array.from(access?.inputs.values() ?? []).filter((port) => port.state === 'connected')
  const [pads, scan] = useState<Gamepad[]>([])
  const [error, warn] = useState('')
  const [slots, assign] = useState<Slot[]>(
    () =>
      session?.panels?.map(({ port, ...rest }) => ({ id: port.id, ...rest })) ??
      Array.from({ length: grid ? 2 : 1 }, () => ({ id: '', first: 36, stride: 8, flip: false })),
  )
  const [notes, write] = useState<Note[] | undefined>()
  const [last, mark] = useState<Hit>()
  const [, redraw] = useState(0)
  const device = session?.gamepad
  const refresh = () => redraw((x) => x + 1)
  // Repaint meters independently of the event rate. Sessions outlive the inspector.
  useEffect(() => {
    if (!session) return
    const timer = window.setInterval(refresh, 100)
    return () => window.clearInterval(timer)
  }, [session])
  function handle(hit: Hit) {
    mark(hit)
    if (notes) {
      const pitch = p.base + hit.y,
        step = hit.x
      if (pitch > 127) {
        warn('Lower the root pitch to fit this row.')
        return
      }
      write((before) => {
        if (!before) return before
        const match = (n: Note) => n.step === step && n.pitch === pitch
        if (before.some(match)) return before.filter((n) => !match(n))
        if (before.length >= 4096) return before
        return [...before, { pitch, step, velocity: hit.velocity, length: 1 }]
      })
    } else {
      const pitch = gridPitch(hit, p)
      if (pitch > 127) warn('Lower the root pitch or row interval to play this pad.')
      else play(pitch, hit.velocity)
    }
  }
  const latest = useRef(handle)
  latest.current = handle
  useEffect(() => (grid ? watchGrid(id, (h) => latest.current(h)) : undefined), [id, grid])
  function update(i: number, change: Partial<Slot>) {
    assign(slots.map((s, j) => (i === j ? { ...s, ...change } : s)))
  }
  function attempt(fn: () => void) {
    warn('')
    try {
      fn()
    } catch (e) {
      warn(msg(e))
    }
    refresh()
  }
  const connect = () => {
    if (!access) throw Error('Enable Web MIDI first.')
    const panels = slots.map(({ id, ...rest }) => {
      const port = access.inputs.get(id)
      if (!port) throw Error('Select a connected MIDI input for each panel.')
      return { port, ...rest }
    })
    if (grid) connectGrid(node, access, panels)
    else connectKontrol(node, access, panels[0].port)
  }
  return (
    <div className="pt-box">
      {session ? (
        <>
          <b style={{ overflowWrap: 'anywhere' }}>{session.name}</b>
          <button onClick={() => attempt(() => disconnectController(id))}>
            Disconnect device{grid ? 's' : ''}
          </button>
          {session.error && <small role="alert">{session.error}</small>}
        </>
      ) : game ? (
        <>
          <small>Press a button on the gamepad, then scan.</small>
          <button
            onClick={() =>
              attempt(() => {
                const found = listPads()
                scan(found)
                if (!found.length) warn('No connected gamepads are visible to this browser.')
              })
            }
          >
            Scan gamepads
          </button>
          {pads.map((pad) => (
            <button
              key={pad.index}
              onClick={() =>
                attempt(() => {
                  const current = listPads().find((d) => d.index === pad.index && d.id === pad.id)
                  if (!current) throw Error('Gamepad disconnected. Scan again.')
                  connectPad(node, current)
                })
              }
            >
              {'Connect ' + (pad.index + 1) + ' · ' + pad.id}
            </button>
          ))}
        </>
      ) : !access ? (
        <small>Enable Web MIDI below to choose {grid ? 'pad inputs' : 'a keyboard port'}.</small>
      ) : (
        <>
          <small>
            {grid
              ? 'Assign the first note and distance between rows for each panel. Use 36 / 8 for Push User and 11 / 10 for a decimal layout.'
              : 'Use MIDI mode and choose the keyboard MIDI port. Set up eight consecutive CCs on the keyboard.'}
          </small>
          {slots.map((slot, i) => (
            <div className="pt-box" key={i}>
              <select
                aria-label={grid ? 'Grid panel ' + (i + 1) : 'Keyboard MIDI port'}
                value={slot.id}
                onChange={(e) => update(i, { id: e.target.value })}
              >
                <option value="">{grid ? 'Panel ' + (i + 1) : 'Select input'}</option>
                {ports.map((port) => (
                  <option key={port.id} value={port.id}>
                    {port.name || port.id}
                  </option>
                ))}
              </select>
              {grid && (
                <>
                  <div className="pt-row">
                    First
                    <input
                      type="number"
                      aria-label={'First note ' + (i + 1)}
                      min={0}
                      max={64}
                      value={slot.first}
                      onChange={(e) => update(i, { first: +e.target.value })}
                    />
                    Stride
                    <input
                      type="number"
                      aria-label={'Row stride ' + (i + 1)}
                      min={8}
                      max={17}
                      value={slot.stride}
                      onChange={(e) => update(i, { stride: +e.target.value })}
                    />
                  </div>
                  <label>
                    <input
                      type="checkbox"
                      checked={slot.flip}
                      onChange={(e) => update(i, { flip: e.target.checked })}
                    />
                    Top row first
                  </label>
                </>
              )}
            </div>
          ))}
          {grid && (
            <div className="pt-row">
              <button disabled={slots.length <= 2} onClick={() => assign(slots.slice(0, -1))}>
                − Panel
              </button>
              <button
                disabled={slots.length >= 4}
                onClick={() => assign([...slots, { ...slots.at(-1)!, id: '' }])}
              >
                + Panel
              </button>
            </div>
          )}
          <button disabled={slots.some((s) => !s.id)} onClick={() => attempt(connect)}>
            {grid ? 'Connect grids' : 'Connect knobs'}
          </button>
        </>
      )}
      {device && feedback && (
        <button
          onClick={() => {
            warn('')
            void rumble(device, p, 1).catch((e) => warn(msg(e)))
          }}
        >
          Test rumble
        </button>
      )}
      {device && !feedback && (
        <>
          <small>
            {device.axes.length} axes · {device.buttons.length} buttons · indices start at 0
          </small>
          {p.index >= (p.source === 1 ? device.buttons.length : device.axes.length) && (
            <small role="alert">Index unavailable on this device.</small>
          )}
          <small>Axes {device.axes.map((v, i) => i + '=' + v.toFixed(2)).join(' · ')}</small>
          <small>
            Pressed{' '}
            {device.buttons
              .flatMap((v, i) => (v.value > 0 ? [i + '=' + v.value.toFixed(2)] : []))
              .join(' · ') || '—'}
          </small>
          {p.source === 0 && (
            <button
              onClick={() => {
                session.center = device.axes[p.index] ?? 0
              }}
            >
              Center axis here
            </button>
          )}
        </>
      )}
      {session?.knobs && (
        <>
          <small>Last CC {session.lastCC ?? '—'} · select an encoder</small>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,minmax(0,1fr))', gap: 4 }}>
            {session.knobs.map((v, i) => (
              <button
                key={i}
                aria-pressed={p.knob === i + 1}
                style={{ display: 'block', padding: 2, color: p.knob === i + 1 ? 'var(--mint)' : undefined }}
                onClick={() => set({ params: { ...p, knob: i + 1 } })}
              >
                {p.first + i}
                <br />
                {Math.round(v * 100)}%
              </button>
            ))}
          </div>
          <button
            disabled={session.lastCC === undefined || session.lastCC > 120}
            onClick={() => set({ params: { ...p, first: session.lastCC! } })}
          >
            Use last CC as knob 1
          </button>
          <small>MIDI templates only. NKS, screens and lighting are not controlled.</small>
        </>
      )}
      {session && !grid && !feedback && (
        <label>
          CV {session.value.toFixed(3)} <meter min={-1} max={1} value={session.value} />
        </label>
      )}
      {session?.panels && (
        <>
          <small>
            {last
              ? 'Panel position ' +
                (last.x + 1) +
                ' × ' +
                (last.y + 1) +
                ' · velocity ' +
                Math.round(last.velocity * 127)
              : 'Play pads with the transport running.'}
          </small>
          <div
            style={{
              display: 'grid',
              gap: 2,
              gridTemplateColumns: 'repeat(' + Math.min(session.panels.length, [4, 1, 2][p.layout]) + ',1fr)',
            }}
          >
            {session.panels.map((panel, i) => {
              const width = [4, 1, 2][p.layout]
              return (
                <div
                  key={panel.port.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(8,1fr)',
                    gap: 1,
                    gridColumn: (i % width) + 1,
                    gridRow: Math.ceil(session.panels!.length / width) - Math.floor(i / width),
                  }}
                >
                  {Array.from({ length: 64 }, (_, j) => {
                    const x = (i % width) * 8 + (j % 8),
                      y = Math.floor(i / width) * 8 + 7 - Math.floor(j / 8)
                    const lit =
                      session.held?.has(x + ',' + y) ||
                      notes?.some((n) => n.step === x && n.pitch === p.base + y)
                    return (
                      <i
                        key={j}
                        style={{ aspectRatio: '1', background: lit ? 'var(--mint)' : 'var(--rail)' }}
                      />
                    )
                  })}
                </div>
              )
            })}
          </div>
          {!notes && <button onClick={() => write([...(node.pattern ?? [])])}>Write steps</button>}
        </>
      )}
      {notes && (
        <>
          <small>Columns are steps. Rows are semitones from root. Keep before leaving the panel.</small>
          <div className="pt-row">
            <button
              onClick={() => {
                set({ pattern: notes.toSorted((a, b) => a.step - b.step) })
                write(undefined)
              }}
            >
              Keep {notes.length}
            </button>
            <button onClick={() => write([])}>Clear</button>
            <button onClick={() => write(undefined)}>Cancel</button>
          </div>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

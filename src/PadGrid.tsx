import { useEffect, useRef, useState } from 'react'
import type { PatchNode } from './patchTypes'
import { performanceIO } from './patchAudio'
import { noteName } from './util'

type Props = {
  node: PatchNode
  set: (change: Partial<PatchNode>) => void
  play: (pitch: number, velocity?: number) => void
}

// Push 2 User Port, from the lower left (36) to upper right (99).
// https://github.com/Ableton/push-interface/blob/main/doc/AbletonPush2MIDIDisplayInterface.asc
export function pushPad(data?: Uint8Array | null) {
  if (!data || data.length < 3) return
  const [status, key, value] = data
  if ((status !== 0x90 && status !== 0x80) || key < 36 || key > 99 || value > 127) return
  return { index: key - 36, velocity: status === 0x80 ? 0 : value / 127 }
}

export function updatePadLights(port: MIDIOutput, colors: number[], previous: number[] = []) {
  if (port.state !== 'connected') return
  for (let i = 0; i < 64; i++) {
    const color = colors[i] ?? 0
    if (previous[i] === color || !Number.isInteger(color) || color < 0 || color > 127) continue
    try {
      port.send([0x90, i + 36, color])
    } catch {
      break
    }
  }
}

import { notifyGrid } from './scriptHost.ts'
export function PadGrid({ node, set, play }: Props) {
  const push = node.kind === 'push2Control'
  const [perform, mode] = useState(push)
  const [velocity, setVelocity] = useState(0.8)
  const [length, setLength] = useState(1)
  const [bank, setBank] = useState(0)
  const [base, setBase] = useState(push ? 36 : 60)
  const [held, hold] = useState(new Set<number>())
  const [inputId, input] = useState('')
  const [outputId, output] = useState(() => performanceIO.destination?.id ?? '')
  const [lights, light] = useState(false)
  const [, refresh] = useState(0)
  const page = Math.min(bank, (node.params.pages ?? 1) - 1)
  const pattern = node.pattern ?? []
  const midi = push ? performanceIO.midi : undefined
  const inputs = midi ? Array.from(midi.inputs.values()) : []
  // Opt in separately to feedback. Do not address arbitrary synthesizers with LED notes.
  const outputs = midi
    ? Array.from(midi.outputs.values()).filter(
        (p) => /push/i.test(p.name ?? '') && /user|port\s*2|midiout2/i.test(p.name ?? ''),
      )
    : []
  const source = inputs.find((p) => p.id === inputId)
  const destination = outputs.find((p) => p.id === outputId)
  const target = lights ? destination : undefined
  const index = (step: number, pitch: number) => (pitch - base) * 8 + step - page * 8
  const cells = new Map(
    pattern
      .filter((n) => n.pitch >= base && n.pitch < base + 8 && n.step >= page * 8 && n.step < (page + 1) * 8)
      .map((n) => [index(Math.floor(n.step), n.pitch), n]),
  )
  function handle(i: number, strength: number) {
    if (node.kind === 'grid') notifyGrid(node.id, page * 8 + (i % 8), Math.floor(i / 8), strength)
    hold((prev) => {
      const next = new Set(prev)
      if (strength) next.add(i)
      else next.delete(i)
      return next
    })
    if (!strength) return
    if (perform) {
      if (base + i <= 127) play(base + i, strength)
      return
    }
    const pitch = base + Math.floor(i / 8),
      step = page * 8 + (i % 8)
    const selected = cells.get(i)
    set({
      pattern: selected
        ? pattern.filter((n) => n !== selected)
        : [...pattern, { pitch, step, length, velocity: strength }],
    })
  }
  const latest = useRef(handle)
  latest.current = handle
  useEffect(() => {
    if (!midi) return
    const changed = () => {
      refresh((v) => v + 1)
      if (target?.state === 'disconnected') light(false)
      if (source?.state === 'disconnected') hold(new Set())
    }
    midi.addEventListener('statechange', changed)
    return () => midi.removeEventListener('statechange', changed)
  }, [midi, target, source])
  useEffect(() => {
    if (!source) return
    const receive = (e: MIDIMessageEvent) => {
      const hit = pushPad(e.data)
      if (hit) latest.current(hit.index, hit.velocity)
    }
    source.addEventListener('midimessage', receive)
    return () => source.removeEventListener('midimessage', receive)
  }, [source])
  const last = useRef<number[]>([])
  useEffect(() => {
    if (!target) return
    return () => {
      updatePadLights(target, [], last.current)
      last.current = []
    }
  }, [target])
  useEffect(() => {
    if (!target) return
    const colors = Array.from({ length: 64 }, (_, i) =>
      held.has(i)
        ? 126
        : perform
          ? base + i > 127
            ? 0
            : (base + i) % 12 === 0
              ? 126
              : 1
          : cells.has(i)
            ? 126
            : 0,
    )
    updatePadLights(target, colors, last.current)
    last.current = colors
  })
  return (
    <div className="pt-box">
      <div className="pt-row">
        <button
          aria-pressed={perform}
          style={perform ? { color: 'var(--action)' } : {}}
          onClick={() => mode(true)}
        >
          Play pads
        </button>
        <button
          aria-pressed={!perform}
          style={!perform ? { color: 'var(--action)' } : {}}
          onClick={() => mode(false)}
        >
          Write steps
        </button>
        <span>8 × 8</span>
      </div>
      <div className="pt-row">
        <button aria-label="Lower pad range" disabled={!base} onClick={() => setBase(Math.max(0, base - 8))}>
          −
        </button>
        <span>
          {noteName(base)} – {noteName(Math.min(127, base + (perform ? 63 : 7)))}
        </span>
        <button
          aria-label="Raise pad range"
          disabled={base >= 120}
          onClick={() => setBase(Math.min(120, base + 8))}
        >
          +
        </button>
      </div>
      <div
        aria-label="Pad matrix"
        role="group"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(8,minmax(0,1fr))', gap: 3 }}
      >
        {Array.from({ length: 64 }, (_, screen) => {
          const row = 7 - Math.floor(screen / 8),
            col = screen % 8,
            i = row * 8 + col
          const key = base + (perform ? i : row)
          const selected = perform ? undefined : cells.get(i)
          const on = held.has(i) || !!selected
          const name = noteName(key) + (perform ? '' : ' · step ' + (page * 8 + col + 1))
          return (
            <button
              type="button"
              key={i}
              disabled={key > 127}
              aria-label={name}
              title={name}
              aria-pressed={on}
              style={{
                touchAction: 'none',
                aspectRatio: '1',
                minHeight: 0,
                padding: 0,
                width: '100%',
                fontSize: 9,
                borderRadius: 4,
                background: on
                  ? 'var(--action)'
                  : perform && key % 12 === 0
                    ? 'var(--tint)'
                    : col % 4 === 0
                      ? 'var(--rail)'
                      : 'var(--fill)',
                color: on ? 'white' : 'var(--secondary)',
                opacity: selected?.velocity ? 0.45 + 0.55 * selected.velocity : 1,
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                handle(i, velocity)
              }}
              onLostPointerCapture={() => handle(i, 0)}
              onClick={(e) => {
                if (e.detail === 0) {
                  handle(i, velocity)
                  handle(i, 0)
                }
              }}
            >
              {key <= 127 && (perform || col === 0 || on) ? noteName(key) : ''}
            </button>
          )
        })}
      </div>
      {!perform && (
        <div className="pt-row">
          <button aria-label="Previous pad page" disabled={page <= 0} onClick={() => setBank(page - 1)}>
            ‹
          </button>
          <span>
            Steps {page * 8 + 1}–{page * 8 + 8}
          </span>
          <button
            aria-label="Next pad page"
            disabled={page + 1 >= node.params.pages}
            onClick={() => setBank(page + 1)}
          >
            ›
          </button>
          <button
            disabled={!cells.size}
            onClick={() => {
              const visible = new Set(cells.values())
              set({ pattern: pattern.filter((n) => !visible.has(n)) })
            }}
          >
            Clear pads
          </button>
        </div>
      )}
      <label>
        Velocity{' '}
        <input
          aria-label="Pad velocity"
          type="range"
          style={{ maxWidth: '54%' }}
          min=".01"
          max="1"
          step=".01"
          value={velocity}
          onChange={(e) => setVelocity(+e.target.value)}
        />
        {Math.round(velocity * 100)}%
      </label>
      {!perform && (
        <label>
          Gate{' '}
          <input
            aria-label="Pad gate"
            type="range"
            style={{ maxWidth: '54%' }}
            min=".125"
            max="8"
            step=".125"
            value={length}
            onChange={(e) => setLength(+e.target.value)}
          />
          {length}
        </label>
      )}
      <small>
        {perform
          ? 'Start playback, then tap a pad to sound a note.'
          : 'Tap to add or remove notes. Set velocity and gate before drawing.'}
      </small>
      {push && (
        <>
          <small>Enable Web MIDI and press User on Push 2. Choose its User Port (Port 2 on Windows).</small>
          {midi && (
            <>
              <select
                aria-label="Pad input"
                value={inputId}
                onChange={(e) => {
                  input(e.target.value)
                  hold(new Set())
                }}
              >
                <option value="">MIDI pad input off</option>
                {inputs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Push light output"
                value={destination?.id ?? ''}
                onChange={(e) => {
                  output(e.target.value)
                  light(false)
                }}
              >
                <option value="">Choose Push User Port</option>
                {outputs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button disabled={!destination} aria-pressed={lights} onClick={() => light(!lights)}>
                {lights ? 'Disable pad lights' : 'Enable pad lights'}
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}

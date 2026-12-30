import { useEffect, useMemo, useRef, useState } from 'react'
import type { Engine } from './audio.ts'
import type { PatchNode, Patch } from './patchTypes.ts'
import { noteStream } from './patch.ts'
import { liveSource, type Note, type Project } from './types.ts'
import { chordNames, scaleMatches } from './events-monitors.ts'
import { names, scales } from './events-theory.ts'
import { harmonicNode } from './harmony.ts'
import { gridPitches, keyboardParams, liveStrip, stripButton } from './gridLayouts.ts'
import {
  expressionAt,
  flushNow,
  liveHistory,
  moveBender,
  pedalHeld,
  setPedal,
  type MotionMemory,
} from './performanceRuntime.ts'
import { noteRule, ruleLimit } from './noteRules.ts'
import { noteName } from './util.ts'

type Props = {
  node: PatchNode
  patch: Patch
  project: Project
  engine: Engine
  playing: boolean
  events: Note[]
  set: (change: Partial<PatchNode>, label?: string) => void
  save: (patch: Patch, label: string) => void
  notify: (message: string) => void
}

const monitors = [
  'scaleDetect',
  'chordDisplayer',
  'gridNoteDisplayer',
  'gridKeyboard',
  'modulationVisualizer',
  'noteStream',
  'unstablePitch',
  'unstablePressure',
  'unstableModWheel',
  'mpeSmoother',
  'mpeTweaker',
  'pitchBender',
]

function Bend({ node }: Props) {
  const [v, set] = useState(0)
  const move = (x: number) => {
    set(x)
    moveBender(node.id, x)
  }
  useEffect(() => {
    const reset = () => move(0)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('blur', reset)
      moveBender(node.id, 0)
    }
  }, [node.id])
  return (
    <div className="pt-box">
      <label>Live bend {v.toFixed(2)} st</label>
      <input
        aria-label="Live bend"
        type="range"
        value={v}
        min={-node.params.range}
        max={node.params.range}
        step=".01"
        onChange={(e) => move(+e.currentTarget.value)}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onLostPointerCapture={() => move(0)}
        onKeyUp={() => move(0)}
        onBlur={() => move(0)}
      />
      <small>Springs back on release. The Bend control above sets the stored offset.</small>
    </div>
  )
}
function Pedal({ node }: Props) {
  const [down, hold] = useState(() => pedalHeld(node.id))
  useEffect(() => {
    hold(pedalHeld(node.id))
  }, [node.id, node.params.open])
  return (
    <div className="pt-box">
      <button
        disabled={!node.params.open}
        aria-pressed={down}
        onClick={() => {
          setPedal(node.id, !down)
          hold(!down)
        }}
      >
        {down ? 'Release sustained keys' : 'Hold live notes'}
      </button>
      <small>
        Replaying a sustained key releases its old voice. Hardware CC64 also works per MIDI channel.
      </small>
    </div>
  )
}

function Rules({ node, events, set }: Props) {
  const [lines, edit] = useState((node.text ?? '').split('\n'))
  const errors = lines.map((s) => {
    if (!s?.trim()) return ''
    try {
      noteRule(s)
      return ''
    } catch (e) {
      return String((e as Error).message)
    }
  })
  const valid = !errors.some(Boolean)
  return (
    <div className="pt-box">
      <b>Parallel outputs</b>
      {Array.from('ABCDE', (key, i) => (
        <label key={key}>
          {key}
          <input
            aria-label={'Rule ' + key}
            type="text"
            value={lines[i] ?? ''}
            maxLength={ruleLimit}
            aria-invalid={!!errors[i]}
            title={errors[i] || undefined}
            onChange={(e) => {
              const next = lines.slice()
              next[i] = e.target.value
              edit(next)
            }}
            placeholder="0"
            style={{ width: '88%' }}
          />
        </label>
      ))}
      {!valid && (
        <small role="alert">
          {errors
            .map((error, i) => error && 'ABCDE'[i] + ' · ' + error)
            .filter(Boolean)
            .join(' ')}
        </small>
      )}
      <button
        disabled={!valid}
        onClick={() =>
          set(
            { text: Array.from({ length: 5 }, (_, i) => lines[i]?.trim() || '0').join('\n') },
            'Set note routes',
          )
        }
      >
        Apply rules
      </button>
      <button
        onClick={() =>
          set(
            { params: { ...node.params, raw: 1, reject: 0 }, text: '1\n1\n1\n1\n1' },
            'Reset five MIDI routes',
          )
        }
      >
        Reset all five · MIDI
      </button>
      <details>
        <summary>Local variables and loops</summary>
        <small>
          Each output starts fresh on every note. Up to 256 loop checks per note. Try this rule to route the
          root, third and fifth.
        </small>
        <code dir="ltr" style={{ display: 'block', whiteSpace: 'normal', userSelect: 'all' }}>
          var pc := p % 12; pc = 0 or pc = 4 or pc = 7
        </code>
      </details>
      <small>
        Choose taps A–E on outgoing cables. A also feeds Match and Reject. First outlet · {events.length}{' '}
        notes.
      </small>
      <small>
        Try inrange(48,p,72) and vel &gt;= 90 or if(p &lt; 60, v &gt; .5, i % 2 = 0). Unused rows are silent.
      </small>
    </div>
  )
}

function Grid({ props, held, keyboard }: { props: Props; held: Note[]; keyboard?: PatchNode }) {
  const { node, engine, playing, notify } = props
  const live = node.kind === 'gridKeyboard'
  const linked = keyboard && harmonicNode(keyboard, props.patch)
  const p = linked?.params ?? {
    ...Object.fromEntries(Object.entries(keyboardParams).map(([k, v]) => [k, v.initial])),
    root: 36,
    width: 8,
    row: 8,
    col: 1,
  }
  const release = useRef(new Map<number, () => void>())
  const strip = liveStrip(linked ?? node)
  const [, refresh] = useState(0)
  useEffect(() => {
    const off = () => {
      for (const done of release.current.values()) done()
      release.current.clear()
    }
    window.addEventListener('blur', off)
    return () => {
      window.removeEventListener('blur', off)
      off()
    }
  }, [playing, node])
  const lift = (i: number) => {
    release.current.get(i)?.()
    release.current.delete(i)
  }
  function press(i: number, pitches: number[]) {
    if (!playing) {
      notify('Press Play before performing.')
      return
    }
    const button = stripButton(i, p)
    if (button !== undefined) {
      const off = strip.press(button)
      if (off) release.current.set(i, off)
      if (button === 'keys' && !strip.state.keys)
        for (const k of release.current.keys()) if (stripButton(k, p) === undefined) lift(k)
      refresh((n) => n + 1)
      return
    }
    if (release.current.has(i)) {
      lift(i)
      if (strip.state.keys) return
    }
    const stops = strip
      .voice(pitches)
      .map((pitch) => engine.trigger(node.id, { pitch, velocity: p.strike, step: 0, length: 2 }))
    release.current.set(i, () => stops.forEach((f) => f?.()))
  }
  return (
    <div
      role="group"
      aria-label="Performance grid"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(' + p.width + ', minmax(0,1fr))', gap: 2 }}
    >
      {Array.from({ length: p.width * 8 }, (_, k) => {
        const i = (7 - Math.floor(k / p.width)) * p.width + (k % p.width)
        const notes = gridPitches(i, p)
        const button = stripButton(i, p)
        const hold = button === undefined && strip.state.keys
        const velocity =
          button !== undefined
            ? Number(strip.down(button))
            : held.reduce((v, n) => (notes.includes(Math.round(n.pitch)) ? Math.max(n.velocity, v) : v), 0)
        const label =
          typeof button === 'number'
            ? button === 0
              ? 'Root'
              : (button > 0 ? '+' : '') + button
            : button && { enabled: 'Mix', chords: 'Ch.L', keys: 'K.L' }[button]
        const title =
          button === undefined
            ? notes.map(noteName).join(' · ')
            : typeof button === 'number'
              ? 'Chord degree ' + label
              : { enabled: 'Toggle chord tones', chords: 'Toggle chord latch', keys: 'Toggle key latch' }[
                  button
                ]
        return (
          <button
            key={i}
            type="button"
            title={title}
            aria-label={'Pad ' + (i + 1) + ' ' + title}
            aria-pressed={velocity > 0}
            disabled={!live || (!notes.length && button === undefined)}
            style={{
              touchAction: 'none',
              padding: 0,
              minHeight: 23,
              minWidth: 0,
              borderRadius: 3,
              fontSize: 9,
              opacity: velocity ? 0.45 + 0.55 * velocity : 1,
              background: velocity
                ? 'var(--action)'
                : notes[0] % 12 === p.root % 12
                  ? 'var(--tint)'
                  : 'var(--fill)',
              color: velocity ? 'white' : 'var(--ink)',
            }}
            onPointerDown={(e) => {
              if (e.button === 0) {
                e.currentTarget.setPointerCapture(e.pointerId)
                press(i, notes)
              }
            }}
            onLostPointerCapture={() => {
              if (!hold) lift(i)
            }}
            onClick={(e) => {
              if (e.detail === 0) {
                press(i, notes)
                if (!hold) window.setTimeout(() => lift(i), 180)
              }
            }}
          >
            {label ?? (p.width <= 8 && notes.length ? noteName(notes[0]) : '')}
          </button>
        )
      })}
    </div>
  )
}

function ExpressionRows({ notes, now }: { notes: { note: Note; start: number }[]; now: number }) {
  const states = useRef(new WeakMap<Note, { memory: MotionMemory; time: number }>())
  if (!notes.length) return <small>Waiting for a held note</small>
  return (
    <>
      {notes.slice(-16).map(({ note, start }, i) => {
        const src = note[liveSource]
        const time = Math.max(0, (now - start) / 1000)
        const old = states.current.get(note)
        const memory = old && old.time <= time ? old.memory : new Map()
        const m = expressionAt(note, time, src?.changes, memory, Math.max(0, time - (old?.time ?? 0)), true)
        states.current.set(note, { memory, time })
        const channel = note.voice ?? src?.channel
        return (
          <div key={i} style={{ fontSize: 11, fontFamily: 'var(--mono)' }}>
            <div>
              {channel === undefined ? 'Global' : 'Voice ' + (channel + 1)} · {noteName(note.pitch)} · Pan{' '}
              {(note.pan ?? 0).toFixed(2)}
            </div>
            <div>Bend {m.bend.toFixed(3)} st</div>
            <div className="pt-row">
              Press. <meter max={1} value={m.pressure} />
              {m.pressure.toFixed(2)}
            </div>
            <div className="pt-row">
              Wheel <meter max={1} value={m.wheel} />
              {m.wheel.toFixed(2)}
            </div>
          </div>
        )
      })}
    </>
  )
}

function Monitor(props: Props) {
  const { node, patch, events, project, engine, playing, set, save } = props
  const p = node.params
  const [now, tick] = useState(() => performance.now())
  const [reset, clear] = useState<{ time: number; step: number }>()
  const [selection, choose] = useState('')
  const [target, link] = useState('')
  const step = engine.getStep()
  const ms = 15000 / project.bpm
  const bar = ((patch.beats ?? 4) * 16) / (patch.beatUnit ?? 4)
  const span = (patch.bars ?? 8) * bar
  const width = (p.window ?? 2) * 1000
  const grids = patch.nodes.filter((n) => n.kind === 'gridKeyboard')
  const gridId = node.kind === 'gridNoteDisplayer' ? node.text : target
  const selected = grids.find((n) => n.id === gridId) ?? grids[0]
  const mirrors = useMemo(() => {
    if (node.kind !== 'gridKeyboard') return []
    const targets = patch.nodes.filter(
      (n) =>
        n.kind === 'gridNoteDisplayer' &&
        !n.bypass &&
        (n.text || patch.nodes.find((k) => k.kind === 'gridKeyboard')?.id) === node.id,
    )
    if (!targets.length) return []
    const streams = noteStream({ ...project, patch })
    return targets.map((n) => ({ id: n.id, events: streams.get(n.id) ?? [] }))
  }, [node, project, patch])
  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => tick(performance.now()), 55)
    return () => window.clearInterval(timer)
  }, [playing])
  const previous = useRef(step)
  const [lap, next] = useState(0)
  useEffect(() => {
    if (previous.current - step > span / 2) next((n) => n + 1)
    previous.current = step
  }, [step, span])
  const timeline = useMemo(() => {
    const hit = playing ? step : 0
    const scheduled = mirrors.length ? [...events, ...mirrors.flatMap((m) => m.events)] : events
    const rows = scheduled.flatMap((note) => {
      const when = note.step - hit
      const start = now + when * ms
      const end = start + note.length * ms
      const ret = [{ note, start, end }]
      if (lap && node.kind === 'noteStream') {
        const laps = Math.min(lap, Math.ceil(width / (span * ms)))
        for (let j = 1; j <= laps; j++)
          ret.push({ note, start: start - j * span * ms, end: end - j * span * ms })
      }
      if (lap && node.kind === 'scaleDetect')
        ret.push({ note, start: start - span * ms, end: end - span * ms })
      return ret
    })
    if (playing)
      for (const { id } of [node, ...mirrors])
        for (const x of liveHistory(id)) rows.push({ note: x.note, start: x.started, end: x.ended })
    return rows.filter((r) => r.start <= now + 0.01).sort((a, b) => a.start - b.start)
  }, [node, step, playing, events, now, ms, lap, span, mirrors, width])
  const held = timeline.filter((x) => x.end > now)
  const notes = held.map((x) => x.note)
  const gridSelect =
    grids.length > 0 ? (
      <select
        aria-label="Linked grid keyboard"
        value={selected?.id ?? ''}
        onChange={(e) => {
          if (node.kind === 'gridNoteDisplayer') set({ text: e.target.value }, 'Link grid keyboard')
          else link(e.target.value)
        }}
      >
        {grids.map((n) => (
          <option key={n.id} value={n.id}>
            {n.name ?? n.id}
          </option>
        ))}
      </select>
    ) : null
  if (node.kind === 'gridKeyboard' || node.kind === 'gridNoteDisplayer')
    return (
      <div className="pt-box">
        {node.kind === 'gridNoteDisplayer' && gridSelect}
        <Grid props={props} held={notes} keyboard={node.kind === 'gridKeyboard' ? node : selected} />
        {node.kind === 'gridKeyboard' && stripButton(0, p) !== undefined && (
          <small>
            Hold a degree at left, then play a key. Mix toggles harmony, Ch.L latches degrees, K.L latches
            keys. Preserve root keeps the played pitch.
          </small>
        )}
        <small>
          {node.kind === 'gridKeyboard'
            ? 'Connect MIDI controller → Grid keyboard → instrument. Latch toggles held pads.'
            : selected
              ? 'Mirroring ' + selected.id
              : 'Chromatic preview · add a grid keyboard to mirror its layout.'}
        </small>
      </div>
    )
  if (node.kind === 'scaleDetect') {
    const history = timeline.filter((x) => !reset || x.start > reset.time + 60).map((x) => x.note)
    const { root, intervals, matches } = scaleMatches(history)
    const name = matches.includes(selection) ? selection : matches[0]
    return (
      <div className="pt-box">
        <b>{history.length ? names[root] + ' · ' + intervals.join(' ') : 'Waiting for notes'}</b>
        <select aria-label="Scale matches" value={name ?? ''} onChange={(e) => choose(e.target.value)}>
          {!name && <option value="">No exact scale</option>}
          {matches.map((x) => (
            <option key={x} value={x}>
              {names[root]} {x}
            </option>
          ))}
        </select>
        <button
          disabled={!name}
          onClick={() => save({ ...patch, harmony: { root, mode: name } }, 'Apply detected patch scale')}
        >
          Apply to patch
        </button>
        {gridSelect}
        {selected && (
          <button
            disabled={!name}
            onClick={() =>
              save(
                {
                  ...patch,
                  nodes: patch.nodes.map((n) =>
                    n !== selected
                      ? n
                      : {
                          ...selected,
                          localScale: patch.harmony ? true : selected.localScale,
                          params: {
                            ...selected.params,
                            layout: 2,
                            root: Math.min(9, Math.floor(n.params.root / 12)) * 12 + root,
                            scale: Object.keys(scales).indexOf(name),
                          },
                        },
                  ),
                },
                'Apply detected scale',
              )
            }
          >
            Apply to keyboard
          </button>
        )}
        <button onClick={() => clear({ time: performance.now(), step })}>Reset detection</button>
      </div>
    )
  }
  if (node.kind === 'chordDisplayer')
    return (
      <div className="pt-box">
        {notes.length ? chordNames(notes, p).map((x) => <b key={x}>{x}</b>) : <small>No held chord</small>}
      </div>
    )
  if (node.kind === 'noteStream') {
    const rows = timeline.filter((x) => x.end >= now - width).slice(-256)
    return <Roll {...{ rows, width, now, bar, ms, step }} />
  }
  return (
    <div className="pt-box">
      {node.kind === 'pitchBender' && <Bend {...props} />}
      <ExpressionRows notes={held} now={now} />
    </div>
  )
}

function Roll({
  rows,
  now,
  width,
  bar,
  ms,
  step,
}: {
  rows: { start: number; end: number; note: Note }[]
  now: number
  width: number
  bar: number
  ms: number
  step: number
}) {
  const pitches = rows.map((r) => r.note.pitch)
  const [bounds, fit] = useState([128, -1])
  const lo = Math.min(bounds[0], ...pitches),
    hi = Math.max(bounds[1], ...pitches)
  useEffect(() => {
    if (lo !== bounds[0] || hi !== bounds[1]) fit([lo, hi])
  }, [lo, hi, bounds])
  const height = 110 / Math.max(1, hi - lo + 1)
  const x = (t: number) => 230 * (1 + (t - now) / width)
  return (
    <div className="pt-box">
      <svg className="pt-plot" viewBox="0 0 230 110" aria-label="Note history">
        {Array.from({ length: 1 + Math.ceil(width / (ms * bar)) }, (_, i) => {
          const t = x(now - ((step % bar) + i * bar) * ms)
          return <path key={i} d={'M' + t + ' 0v110'} stroke="var(--line)" />
        })}
        {rows.map(({ start, end, note: n }, i) => (
          <rect
            key={i}
            x={x(start)}
            y={(hi - n.pitch) * height}
            width={Math.max(1, x(Math.min(now, end)) - x(start))}
            height={Math.max(1, height - 0.6)}
            fill={end > now ? 'var(--blue)' : 'var(--lead)'}
            opacity={0.2 + 0.8 * n.velocity}
          />
        ))}
      </svg>
      <button onClick={() => fit([Math.min(128, ...pitches), Math.max(-1, ...pitches)])}>
        Fit pitch range
      </button>
    </div>
  )
}

export function PerformanceTools(props: Props) {
  const { node } = props
  if (node.kind === 'sustainPedal') return <Pedal key={node.id} {...props} />
  if (node.kind === 'noteFlusher') return <button onClick={() => flushNow(node.id)}>Flush now</button>
  if (node.kind === 'noteExpression') return <Rules key={node.id + node.text} {...props} />
  if (monitors.includes(node.kind)) return <Monitor key={node.id} {...props} />
  return null
}

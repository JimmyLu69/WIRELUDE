import { useState, useEffect, useRef, type PointerEvent as Pointer } from 'react'
import { captureScene, recall, switches } from './commands.ts'
import { specs, stepsFor } from './patch.ts'
import { performanceIO } from './patchAudio.ts'
import type { ToolProps } from './PatchTools.tsx'
import type { Command } from './patchTypes.ts'
import { sliderIndex } from './provider.ts'
import { decks } from './vinyl.ts'

export function ControlStudio(props: ToolProps) {
  const { node: n, patch } = props
  switch (n.kind) {
    case 'output':
      return (
        <small>
          The master stays stereo. Explicit channels use the audio device during playback. The stereo WAV
          folds extra buses into the mix.
        </small>
      )
    case 'feedback':
      return (
        <div className="pt-box">
          <b>Delayed return</b>
          <small>
            Return feeds earlier modules. Through continues forward. While a return is wired the main path
            stays dry.
          </small>
          <select
            aria-label="Delay return target"
            value=""
            onChange={(e) =>
              props.save(
                {
                  ...patch,
                  cables: [...patch.cables, { from: n.id, to: e.target.value, port: 'audio', tap: 'Return' }],
                },
                'Connect delay return',
              )
            }
          >
            <option value="" disabled>
              Return to…
            </option>
            {patch.nodes
              .filter((v) => v.id !== n.id && specs[v.kind].inputs?.includes('audio') && v.kind !== 'output')
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name ?? t.id}
                </option>
              ))}
          </select>
        </div>
      )
    case 'curveLooper':
      return <DrawCurve {...props} />
    case 'gridSliders':
      return <GridFaders {...props} />
    case 'vinylControl':
      return <Deck {...props} />
    case 'selector':
    case 'groupControl':
    case 'noteToggle':
    case 'songBuilder':
      return <Groups {...props} />
    case 'eventCanvas':
    case 'boundsToPulse':
      return <ControlEvents {...props} />
    case 'dataProvider':
      return (
        <small>
          Raw values preserve their units. With On pulse selected, connect an event source or{' '}
          <button
            onClick={() => props.engine.trigger(n.id, { pitch: 60, step: 0, length: 0.1, velocity: 1 })}
          >
            Sample now
          </button>
        </small>
      )
    default:
      return null
  }
}
function Groups({ node, patch, set, save, notify }: ToolProps) {
  const targets = node.targets ?? []
  const scenes = node.scenes ?? []
  const sequence = node.kind === 'songBuilder'
  const choices = patch.nodes.filter((n) => n.id !== node.id)
  const assign = (num: number) => {
    const key = node.kind === 'selector' ? 'active' : 'enabled'
    const updated = { ...node, params: { ...node.params, [key]: num } }
    save(
      recall(
        { ...patch, nodes: patch.nodes.map((n) => (n.id === node.id ? updated : n)) },
        switches(node, num),
      ),
      'Switch group',
    )
  }
  const capture = () => {
    try {
      set(
        {
          scenes: [...scenes, captureScene(patch, node, 'Scene ' + String.fromCharCode(65 + scenes.length))],
        },
        'Store scene',
      )
    } catch (e) {
      notify(String(e))
    }
  }
  return (
    <div className="pt-box">
      <b>{sequence ? 'Scene bank' : 'Control targets'}</b>
      <select
        value=""
        aria-label="Add control target"
        onChange={(e) => set({ targets: [...targets, e.target.value] }, 'Add control target')}
      >
        <option value="" disabled>
          + Target…
        </option>
        {choices.map((n) => (
          <optgroup key={n.id} label={n.name ?? n.id}>
            <option value={n.id} disabled={targets.includes(n.id)}>
              {n.name ?? n.id} · enabled
            </option>
            {!sequence &&
              Object.entries(specs[n.kind].params)
                .filter(([, s]) => s.min === 0 && s.max === 1)
                .map(([k, s]) => (
                  <option disabled={targets.includes(n.id + '/' + k)} key={k} value={n.id + '/' + k}>
                    {s.label}
                  </option>
                ))}
          </optgroup>
        ))}
      </select>
      {targets.map((t, i) => (
        <div className="pt-row" key={i}>
          {node.kind === 'selector' ? (
            <button className={node.params.active === i ? 'on' : ''} onClick={() => assign(i)}>
              {i + 1} · {t}
            </button>
          ) : (
            <span>{t}</span>
          )}
          <button onClick={() => set({ targets: targets.filter((_, j) => i !== j) }, 'Remove target')}>
            ×
          </button>
        </div>
      ))}
      {node.kind === 'groupControl' && (
        <div className="pt-row">
          <button onClick={() => assign(1)}>Enable group</button>
          <button onClick={() => assign(0)}>Disable group</button>
        </div>
      )}
      {node.kind === 'noteToggle' && (
        <small>
          Notes hold the target open until the last release. Target a module or an automatable control.
        </small>
      )}
      {sequence && (
        <>
          <small>
            {targets.length ? 'Captures the selected modules.' : 'Captures every other module.'} Use letters
            A–Z in the order field. Enable Sequence for timed playback. Type STOP to end.
          </small>
          <button disabled={scenes.length >= 26} onClick={capture}>
            + Capture scene
          </button>
          {scenes.map((s, i) => (
            <div key={i} className="pt-box">
              <div className="pt-row">
                <b>{String.fromCharCode(65 + i)}</b>
                <input
                  aria-label="Scene name"
                  style={{ width: '55%' }}
                  key={s.name}
                  defaultValue={s.name}
                  maxLength={64}
                  onBlur={(e) => {
                    if (s.name !== e.target.value)
                      set(
                        { scenes: scenes.map((c, j) => (i === j ? { ...c, name: e.target.value } : c)) },
                        'Rename scene',
                      )
                  }}
                />
                <button onClick={() => save(recall(patch, s.values), 'Recall ' + s.name)}>Recall</button>
              </div>
              <label>
                Steps
                <input
                  aria-label={'Scene ' + (i + 1) + ' duration'}
                  type="number"
                  min={1}
                  max={6144}
                  value={s.duration ?? node.params.length}
                  onChange={(e) =>
                    set(
                      {
                        scenes: scenes.map((c, j) =>
                          i === j ? { ...c, duration: Math.min(6144, Math.max(1, +e.target.value)) } : c,
                        ),
                      },
                      'Scene length',
                    )
                  }
                />
              </label>
              <div className="pt-row">
                <button
                  onClick={() =>
                    set(
                      {
                        scenes: scenes.map((c, j) =>
                          i === j ? { ...s, values: captureScene(patch, node, s.name).values } : c,
                        ),
                      },
                      'Update scene',
                    )
                  }
                >
                  Replace
                </button>
                <button
                  disabled={scenes.length >= 26}
                  onClick={() =>
                    set({ scenes: [...scenes, { ...s, name: s.name.slice(0, 55) + ' copy' }] }, 'Copy scene')
                  }
                >
                  Copy
                </button>
                <button onClick={() => set({ scenes: scenes.filter((_, j) => i !== j) }, 'Delete scene')}>
                  Delete
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
function ControlEvents({ node, patch, set, engine, playing }: ToolProps) {
  const bounds = node.kind === 'boundsToPulse'
  const options = patch.nodes
    .filter((n) => n.id !== node.id)
    .flatMap((n) => [
      ...(!bounds
        ? [{ target: n.id, key: '$enabled', label: n.id + ' · on', min: 0, max: 1, step: 1, initial: 1 }]
        : []),
      ...Object.entries(specs[n.kind].params)
        .filter(
          ([k]) =>
            specs[n.kind].modulatable?.includes(k) ||
            ['Sequencer', 'Note', 'Pulse'].includes(specs[n.kind].group),
        )
        .map(([key, p]) => ({
          ...p,
          target: n.id,
          key,
          label: n.id + ' · ' + p.label,
          initial: n.params[key],
        })),
    ])
  const [key, pick] = useState(node.watch ? node.watch.target + '/' + node.watch.key : '')
  const option = options.find((o) => o.target + '/' + o.key === key)
  const [value, change] = useState<number>()
  const [step, pos] = useState(0)
  const [snap, grid] = useState(1)
  const [rec, arm] = useState(false)
  const capture = useRef<Command[]>([])
  const cues = node.cues ?? []
  function write(events: Command[]) {
    const dict = new Map<string, Command>()
    for (const e of [...cues, ...events]) dict.set([e.target, e.key, e.step].join(':'), e)
    const updated = [...dict.values()]
    if (updated.length > 512) return
    set({ cues: updated.sort((a, b) => a.step - b.step) }, 'Schedule controls')
  }
  const span = stepsFor(patch)
  return (
    <div className="pt-box">
      <b>{bounds ? 'Watch a slider' : 'Control events · ' + cues.length + '/512'}</b>
      <select
        aria-label="Control event target"
        value={key}
        onChange={(e) => {
          pick(e.target.value)
          change(undefined)
          const [target, k] = e.target.value.split('/')
          if (bounds)
            set(
              {
                watch: target ? { target, key: k, normalized: true } : undefined,
                params: { ...node.params, low: 0, high: 1 },
              },
              'Watch a parameter',
            )
        }}
      >
        <option value="">Choose target…</option>
        {options.map((o) => (
          <option key={o.target + '/' + o.key} value={o.target + '/' + o.key}>
            {o.label}
          </option>
        ))}
      </select>
      {bounds ? (
        <small>
          Fires at crossings in live slider movements and saved automation. Select Min or Max on a patch
          cable. The default sends both.
        </small>
      ) : (
        option && (
          <>
            <div className="pt-row">
              <label>
                Step{' '}
                <input
                  type="number"
                  min={0}
                  max={span - 0.001}
                  value={step}
                  onChange={(e) => pos(Math.max(0, Math.min(span - 0.001, +e.target.value)))}
                />
              </label>
              <select aria-label="Event snap" value={snap} onChange={(e) => grid(+e.target.value)}>
                {[0.125, 0.25, 0.5, 1, 2, 4, 8, 16].map((v) => (
                  <option key={v} value={v}>
                    {v} step
                  </option>
                ))}
              </select>
            </div>
            <label>
              Value <b>{value ?? option.initial}</b>
            </label>
            <input
              aria-label="Event value"
              type="range"
              step={option.step}
              min={option.min}
              max={option.max}
              value={value ?? option.initial}
              onChange={(e) => {
                const v = +e.target.value
                change(v)
                if (playing && rec) {
                  engine.setParam(option.target, option.key, v)
                  const cmd = {
                    target: option.target,
                    key: option.key,
                    step: (Math.round(engine.getStep() / snap) * snap) % span,
                    value: v,
                  }
                  const list = capture.current
                  if (list.at(-1)?.step === cmd.step) list.pop()
                  if (list.length + cues.length < 512) list.push(cmd)
                }
              }}
            />
            <div className="pt-row">
              <button
                disabled={cues.length >= 512}
                onClick={() =>
                  write([{ target: option.target, key: option.key, value: value ?? option.initial, step }])
                }
              >
                Set event
              </button>
              <button
                disabled={!playing && !rec}
                className={rec ? 'is-red' : ''}
                onClick={() => {
                  if (rec && capture.current.length) write(capture.current)
                  capture.current = []
                  arm(!rec)
                }}
              >
                {rec ? 'Finish' : '● Record moves'}
              </button>
            </div>
          </>
        )
      )}
      {!bounds &&
        cues.map((c, i) => (
          <button
            key={i}
            title="Click to remove"
            onClick={() => set({ cues: cues.filter((_, j) => j !== i) }, 'Remove event')}
          >
            {c.step} · {c.target}/{c.key} = {c.value} ×
          </button>
        ))}
    </div>
  )
}
function GridFaders({ node, set }: ToolProps) {
  const p = node.params
  const [input, choose] = useState('')
  const port = performanceIO.midi?.inputs.get(input)
  const update = (x: number, y: number) => {
    const { id, value } = sliderIndex(x, y, !!p.orientation)
    set({ params: { ...p, [id]: value } }, 'Move ' + id)
  }
  const live = useRef(update)
  live.current = update
  useEffect(() => {
    if (!port) return
    function onPad(e: MIDIMessageEvent) {
      if (!e.data) return
      const [status, key, value] = e.data
      if ((status & 240) === 144 && key >= 36 && key < 100 && value)
        live.current((key - 36) % 8, 7 - Math.floor((key - 36) / 8))
    }
    port.addEventListener('midimessage', onPad)
    return () => port.removeEventListener('midimessage', onPad)
  }, [port])
  return (
    <div className="pt-box">
      <b>Grid faders</b>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8,1fr)', gap: 3 }}>
        {Array.from({ length: 64 }, (_, k) => {
          const x = k % 8,
            y = Math.floor(k / 8)
          const { id, value } = sliderIndex(x, y, !!p.orientation)
          return (
            <button
              aria-label={id + ' ' + Math.round(value * 100) + '%'}
              key={k}
              onClick={() => update(x, y)}
              style={{ minHeight: 20, background: value <= p[id] ? 'var(--blue)' : 'var(--rail)' }}
            />
          )
        })}
      </div>
      <small>Select a lane on each outgoing cable. Optional MIDI pads use keys 36–99 from bottom left.</small>
      <select value={input} aria-label="Fader pad input" onChange={(e) => choose(e.target.value)}>
        <option value="">MIDI input off</option>
        {Array.from(performanceIO.midi?.inputs.values() ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  )
}
function Deck({ node, set }: ToolProps) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((v) => v + 1), 200)
    return () => clearInterval(t)
  }, [])
  const deck = decks.get(node.id)
  return (
    <div className="pt-box">
      <b>
        {deck
          ? (deck.speed / deck.reference).toFixed(3) + ' × · ' + Math.round(deck.speed) + ' Hz'
          : 'Select Learn reference and play stereo timecode.'}
      </b>
      <button
        disabled={!deck || Math.abs(deck.speed) < 200 || Math.abs(deck.speed) > 3000}
        onClick={() => {
          if (deck)
            set(
              { params: { ...node.params, reference: Math.round(Math.abs(deck.speed)), deck: 2 } },
              'Lock deck reference',
            )
        }}
      >
        Lock measured speed
      </button>
      <small>
        Needs stereo quadrature input. Adjust the amount on the destination cable to set its scale.
      </small>
    </div>
  )
}
function DrawCurve({ node, set }: ToolProps) {
  const [drawing, draw] = useState<number[]>()
  const init = Array.from(
    { length: 129 },
    (_, i) =>
      node.curve?.[Math.min(node.curve.length - 1, i)]?.y ??
      node.params['s' + (1 + (Math.floor(i / 16) % 8))],
  )
  const last = useRef<number | null>(null)
  const save = (v: number[]) => set({ curve: v.map((y, i) => ({ x: i / 128, y })) }, 'Draw control curve')
  const paint = (e: Pointer<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = Math.max(0, Math.min(128, Math.round((128 * (e.clientX - box.left)) / box.width))),
      y = Math.min(1, Math.max(-1, 1 - (2 * (e.clientY - box.top)) / box.height))
    const prev = last.current ?? x,
      a = (drawing ?? init).slice(),
      v = a[prev]
    for (let i = Math.min(prev, x); i <= Math.max(prev, x); i++)
      a[i] = x === prev ? y : v + ((y - v) * (i - prev)) / (x - prev)
    last.current = x
    draw(a)
    return a
  }
  return (
    <div className="pt-box">
      <b>Curve editor</b>
      <svg
        aria-label="Loop curve"
        viewBox="0 0 256 112"
        style={{ background: 'var(--fill)', touchAction: 'none', width: '100%' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          paint(e)
        }}
        onPointerMove={(e) => {
          if (last.current !== null) paint(e)
        }}
        onPointerCancel={() => {
          last.current = null
          draw(undefined)
        }}
        onPointerUp={(e) => {
          save(paint(e))
          last.current = null
          draw(undefined)
        }}
      >
        <path d="M0 56 H256" stroke="var(--rail)" />
        <polyline
          stroke="var(--blue)"
          strokeWidth={2}
          fill="none"
          points={(drawing ?? init).map((v, i) => 2 * i + ',' + (56 - v * 54)).join(' ')}
        />
      </svg>
      <div className="pt-row">
        <button
          onClick={() => {
            let a = Math.random() * 2 - 1,
              b = Math.random() * 2 - 1
            save(
              init.map((_, i) => {
                if (i % 16 === 0) {
                  a = b
                  b = Math.random() * 2 - 1
                }
                return a + ((b - a) * (i % 16)) / 16
              }),
            )
          }}
        >
          Randomize
        </button>
        <button onClick={() => set({ curve: undefined }, 'Restore eight steps')}>Use steps</button>
      </div>
    </div>
  )
}

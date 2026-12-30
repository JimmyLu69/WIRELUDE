import { useEffect, useRef, useState } from 'react'
import { Play, Square, ChevronLeft, ChevronRight, AudioLines } from 'lucide-react'
import { factorySounds, withSound } from './sounds'
import { soundPreview } from './soundPreview'
import type { Engine } from './audio'
import type { PatchNode } from './patchTypes'
import { translate as tr } from './i18n'
import './sound-picker.css'

export function SoundPicker({
  node,
  bpm,
  engine,
  apply,
  disabled,
}: {
  node: PatchNode
  bpm: number
  engine: Engine
  apply: (params: PatchNode['params'], name: string) => void
  disabled: boolean
}) {
  const [index, pick] = useState(0)
  const [listening, listen] = useState<'Original' | 'Preview'>()
  const [match, level] = useState(true)
  const [error, show] = useState('')
  const stop = useRef<() => void>(undefined)
  useEffect(() => () => stop.current?.(), [node.id, node.kind])
  const options = factorySounds(node.kind)
  if (!options.length) return null
  const chosen = options[index] ?? options[0]
  const same = Object.entries(chosen.set).every(([key, value]) => node.params[key] === value)
  function select(i: number) {
    stop.current?.()
    pick((i + options.length) % options.length)
    show('')
  }
  function play(which: 'Preview' | 'Original') {
    stop.current?.()
    if (which === listening) return
    show('')
    listen(which)
    const sound = which === 'Original' ? node : withSound(node, chosen)
    try {
      stop.current = engine.audition(
        () => soundPreview(sound, bpm, match),
        (e) => {
          listen(undefined)
          if (e) show(String(e))
        },
      )
    } catch (e) {
      listen(undefined)
      show(String(e))
    }
  }
  return (
    <section className="sounds" aria-label="Sound presets">
      <div className="sound-title">
        <AudioLines size={15} />
        <b>Sound presets</b>
        <span dir="ltr">
          {index + 1} / {options.length}
        </span>
      </div>
      <div className="sound-select">
        <button aria-label="Previous preset" onClick={() => select(index - 1)}>
          <ChevronLeft size={14} />
        </button>
        <select aria-label="Sound preset" value={index} onChange={(e) => select(+e.target.value)} dir="ltr">
          {options.map((s, i) => (
            <option value={i} key={s.name}>
              {s.name}
            </option>
          ))}
        </select>
        <button aria-label="Next preset" onClick={() => select(index + 1)}>
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="sound-listen">
        {(['Original', 'Preview'] as const).map((label) => (
          <button key={label} aria-pressed={label === listening} onClick={() => play(label)}>
            {label === listening ? (
              <Square size={11} fill="currentColor" />
            ) : (
              <Play size={11} fill="currentColor" />
            )}
            {tr(label)}
          </button>
        ))}
      </div>
      <div className="sound-bottom">
        <label>
          <input
            type="checkbox"
            checked={match}
            onChange={(e) => {
              stop.current?.()
              level(e.target.checked)
            }}
          />
          Match level
        </label>
        <button
          className="use-sound"
          disabled={disabled || same}
          onClick={() => {
            stop.current?.()
            apply(chosen.set, chosen.name)
          }}
        >
          Apply
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </section>
  )
}

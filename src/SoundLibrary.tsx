import { useRef, useState, useEffect } from 'react'
import { Play, Plus, Square, AudioLines, SlidersHorizontal } from 'lucide-react'
import { factorySounds, type Sound } from './sounds'
import { makeNode, specs } from './patch'
import type { Engine } from './audio'
import { soundPreview } from './soundPreview'
import { moduleTitle } from './i18n'
import './sound-library.css'

const bank = [
  'oscillator',
  'fmSynth',
  'karplusStrong',
  'additive',
  'freeverb',
  'delay',
  'multiTapDelay',
  'distortion',
  'compressor',
  'bitcrush',
  'basicEq',
  'chorus',
  'flanger',
  'phaser',
].flatMap((kind) => factorySounds(kind).map((sound) => ({ kind, ...sound })))
function overview(buf: AudioBuffer) {
  const left = buf.getChannelData(0),
    right = buf.getChannelData(1)
  return Array.from({ length: 144 }, (_, i) => {
    let peak = 0
    for (let j = Math.floor((i * buf.length) / 144); j < ((i + 1) * buf.length) / 144; j++)
      peak = Math.max(peak, Math.abs(left[j]), Math.abs(right[j]))
    return Math.min(1, Math.sqrt(peak * 2))
  })
}
type Entry = Sound & { kind: string }
type Props = {
  engine: Engine
  bpm: number
  disabled: boolean
  add: (kind: string, set: Sound['set']) => void
}
export function SoundLibrary({ engine, bpm, disabled, add }: Props) {
  const [fx, effects] = useState(false)
  const [kind, category] = useState('')
  const [note, pitch] = useState(57)
  const [sound, select] = useState<Entry>(bank[0])
  const [raw, dry] = useState(false)
  const [match, normalize] = useState(true)
  const [active, setActive] = useState(false)
  const [bars, plot] = useState<number[]>([])
  const [error, fail] = useState('')
  const stop = useRef<() => void>(undefined)
  useEffect(() => () => stop.current?.(), [])
  function show(s: Entry, play = true, clean = raw, p = note, m = match) {
    stop.current?.()
    stop.current = undefined
    select(s)
    fail('')
    plot([])
    if (!play) return
    setActive(true)
    const n = makeNode(s.kind, 'preview', 0, 0, s.set)
    try {
      stop.current = engine.audition(
        async () => {
          const b = await soundPreview(n, bpm, m, 48000, p, clean)
          if (stop.current === cancel) plot(overview(b))
          return b
        },
        (e) => {
          setActive(false)
          stop.current = undefined
          if (e) fail(String(e))
        },
      )
      const cancel = stop.current
    } catch (e) {
      setActive(false)
      fail(String(e))
    }
  }
  const options = bank.filter((s) => fx !== (specs[s.kind].group === 'Synths'))
  const visible = options.filter((s) => !kind || s.kind === kind)
  return (
    <div className="sound-library">
      <div className="sl-filter">
        <div className="segment">
          {[false, true].map((isEffect) => (
            <button
              key={String(isEffect)}
              aria-pressed={fx === isEffect}
              onClick={() => {
                if (fx === isEffect) return
                effects(isEffect)
                dry(false)
                category('')
                show(
                  bank.find((s) => (specs[s.kind].group === 'Synths') !== isEffect)!,
                  false,
                )
              }}
            >
              {isEffect ? <SlidersHorizontal size={14} /> : <AudioLines size={14} />}
              {isEffect ? 'Effects' : 'Instruments'}
            </button>
          ))}
        </div>
        <select
          aria-label="Modules"
          value={kind}
          onChange={(e) => {
            const id = e.target.value
            category(id)
            if (id && id !== sound.kind)
              show(
                bank.find((s) => s.kind === id)!,
                false,
              )
          }}
        >
          <option value="">All modules</option>
          {Array.from(new Set(options.map((s) => s.kind))).map((id) => (
            <option value={id} key={id}>
              {moduleTitle(specs[id].name)}
            </option>
          ))}
        </select>
      </div>
      <div className="sl-monitor">
        <button
          aria-label={active ? 'Stop' : 'Play'}
          onClick={() => (active ? stop.current?.() : show(sound))}
        >
          {active ? <Square size={15} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
        </button>
        <div>
          <small>{moduleTitle(specs[sound.kind].name)}</small>
          <strong dir="auto">{sound.name}</strong>
        </div>
        <svg viewBox="0 0 432 92" preserveAspectRatio="none" aria-hidden="true">
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            d={
              bars.length
                ? bars
                    .map((v, i) => 'M' + (3 * i + 1) + ' ' + (46 - 44 * v) + 'v' + Math.max(1, 88 * v))
                    .join('')
                : 'M0 46h432'
            }
          />
        </svg>
      </div>
      <div className="sl-controls">
        {fx ? (
          <div className="segment">
            {[true, false].map((d) => (
              <button
                key={String(d)}
                aria-pressed={raw === d}
                onClick={() => {
                  dry(d)
                  show(sound, true, d)
                }}
              >
                {d ? 'Dry' : 'Processed'}
              </button>
            ))}
          </div>
        ) : (
          <label>
            Pitch
            <select
              dir="ltr"
              aria-label="Pitch"
              value={note}
              onChange={(e) => {
                pitch(+e.target.value)
                show(sound, true, false, +e.target.value)
              }}
            >
              {[33, 45, 57, 69, 81].map((n) => (
                <option key={n} value={n}>
                  {'A' + (n - 21) / 12}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <input
            type="checkbox"
            checked={match}
            onChange={(e) => {
              normalize(e.target.checked)
              show(sound, active, raw, note, e.target.checked)
            }}
          />
          Match level
        </label>
      </div>
      <div key={kind + String(fx)} className="sl-grid">
        {visible.map((s) => (
          <button
            key={s.name}
            onClick={() => {
              dry(false)
              show(s, true, false)
            }}
            aria-pressed={sound === s}
          >
            <span dir="auto">{s.name}</span>
            <small>{moduleTitle(specs[s.kind].name)}</small>
            {active && sound === s ? <AudioLines size={16} /> : <Play size={12} />}
          </button>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
      <div className="sl-add">
        <span dir="ltr">
          {visible.length} / {bank.length}
        </span>
        <button
          className="primary"
          disabled={disabled}
          onClick={() => {
            stop.current?.()
            add(sound.kind, sound.set)
          }}
        >
          <Plus size={15} />
          Add module
        </button>
      </div>
    </div>
  )
}

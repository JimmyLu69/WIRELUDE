import { useRef, useState, useEffect } from 'react'
import { acousticInfo, instruments } from './voices-acoustic.ts'
import { translate as tr } from './i18n.ts'
import { Play, Plus, Square, AudioLines, SlidersHorizontal, Headphones } from 'lucide-react'
import { factorySounds, type Sound } from './sounds'
import { makeNode, specs } from './patch'
import type { Engine } from './audio'
import { soundPreview } from './soundPreview'
import { moduleTitle } from './i18n'
import './sound-library.css'

const bank = [
  'acoustic',
  'oscillator',
  'fmSynth',
  'karplusStrong',
  'additive',
  'convolutionRoom',
  'analogTape',
  'stereoSpace',
  'mastering',
  'dynamicEq',
  'bandCompressor',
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
const pitchName = (p: number) =>
  ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][p % 12] + (Math.floor(p / 12) - 1)
function Keyboard({ note, base, play }: { note: number; base: number; play: (n: number) => void }) {
  const anchor = Math.min(84, Math.max(12, Math.floor((base - 6) / 12) * 12))
  const keys = Array.from({ length: 24 }, (_, i) => anchor + i)
  let white = 0
  return (
    <div className="sl-keys" dir="ltr">
      {keys.map((k) => {
        const black = pitchName(k).includes('♯')
        const x = (white / 14) * 100
        if (!black) white++
        return (
          <button
            key={k}
            className={black ? 'accidental' : ''}
            aria-pressed={note === k}
            aria-label={pitchName(k)}
            title={pitchName(k)}
            onClick={() => play(k)}
            style={black ? { left: x + '%' } : {}}
          >
            {k % 12 === 0 ? pitchName(k) : null}
          </button>
        )
      })}
    </div>
  )
}
type Props = {
  compare: () => void
  engine: Engine
  bpm: number
  disabled: boolean
  add: (kind: string, set: Sound['set']) => void
}
export function SoundLibrary({ engine, bpm, disabled, add, compare }: Props) {
  const [fx, effects] = useState(false)
  const [kind, category] = useState('')
  const [note, pitch] = useState(57)
  const [base, octave] = useState(57)
  const [velocity, pressure] = useState(100)
  const [sound, select] = useState<Entry>(bank[0])
  const [input, chooseInput] = useState(-1)
  const [raw, dry] = useState(false)
  const [match, normalize] = useState(true)
  const [active, setActive] = useState(false)
  const [bars, plot] = useState<number[]>([])
  const [error, fail] = useState('')
  const stop = useRef<() => void>(undefined)
  useEffect(() => () => stop.current?.(), [])
  const info = sound.kind === 'acoustic' ? acousticInfo(sound.set.instrument) : null
  const playKey = (p: number) => {
    pitch(p)
    show(sound, true, false, p)
  }
  function show(s: Entry, play = true, clean = raw, p = note, m = match, v = velocity, probe = input) {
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
          const b = await soundPreview(n, bpm, m, 48000, p, clean, v / 127, probe)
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
          <small>{info ? tr(instruments[sound.set.instrument]) : moduleTitle(specs[sound.kind].name)}</small>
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
                octave(+e.target.value)
                show(sound, true, false, +e.target.value)
              }}
            >
              {[...new Set([33, 45, 57, 69, 81, 93, note])]
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {pitchName(n)}
                  </option>
                ))}
            </select>
          </label>
        )}
        {fx && (
          <label>
            <select
              aria-label="Audio input"
              value={input}
              onChange={(e) => {
                const v = +e.target.value
                chooseInput(v)
                show(sound, true, raw, note, match, velocity, v)
              }}
            >
              <option value={-1}>Test signal</option>
              {instruments.map((name, i) => (
                <option value={i} key={name}>
                  {tr(name)}
                </option>
              ))}
            </select>
          </label>
        )}
        {!fx && (
          <label className="sl-velocity">
            Velocity
            <select
              aria-label="Velocity"
              dir="ltr"
              value={velocity}
              onChange={(e) => {
                const v = +e.target.value
                pressure(v)
                show(sound, true, false, note, match, v)
              }}
            >
              {[24, 48, 72, 100, 127].map((v) => (
                <option key={v}>{v}</option>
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
      {!fx && <Keyboard base={base} note={note} play={playKey} />}
      {info && (
        <div className="sl-spec">
          <span>
            Recorded notes{' '}
            <b dir="ltr">
              {pitchName(info.keys[0])}–{pitchName(info.keys.at(-1)!)}
            </b>
          </span>
          <span>
            Velocity layers <b>{info.layers}</b>
          </span>
          <span>
            Recordings <b>{info.count}</b>
          </span>
        </div>
      )}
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
            <small>
              {s.kind === 'acoustic' ? tr(instruments[s.set.instrument]) : moduleTitle(specs[s.kind].name)}
            </small>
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
          className="sl-abx"
          onClick={compare}
          title="ABX listening test"
          aria-label="ABX listening test"
        >
          <Headphones size={14} />
          ABX
        </button>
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

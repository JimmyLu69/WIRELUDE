import { useEffect, useRef, useState } from 'react'
import { Volume2 } from 'lucide-react'
import type { Engine } from './audio.ts'
import type { PatchNode } from './patchTypes.ts'
import { translate as tr } from './i18n'
import {
  createDrums,
  drumKits,
  drumTaps,
  drumNotes,
  padSpec,
  drumContour,
  drumSettings,
} from './voices-drums.ts'
import { clip, gain } from './voices-tools.ts'

type Key = keyof typeof padSpec
type Group = 'Tone' | 'Noise' | 'Pitch' | 'Filter'
const fields: Record<Group, Key[]> = {
  Tone: ['Wave', 'Tone', 'Drive', 'Pan', 'ToneAttack', 'ToneDecay'],
  Noise: ['Noise', 'NoiseAttack', 'NoiseDecay'],
  Pitch: ['Start', 'End', 'PitchAttack', 'PitchDecay'],
  Filter: ['CutStart', 'CutEnd', 'Q', 'FilterAttack', 'FilterDecay'],
}
const tiles = { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4 }
const active = (is: boolean) => ({
  display: 'flex',
  flexDirection: 'column' as const,
  alignItems: 'center',
  gap: 3,
  padding: '6px 1px',
  background: is ? 'color-mix(in srgb, var(--blue) 10%, var(--panel))' : 'var(--surface)',
  color: is ? 'var(--blue)' : 'var(--ink)',
  borderColor: is ? 'var(--blue)' : 'var(--line)',
  whiteSpace: 'normal' as const,
  minWidth: 0,
  overflowWrap: 'anywhere' as const,
  lineHeight: 1.2,
})

export function DrumPanel({
  node,
  set,
  engine,
}: {
  node: PatchNode
  set: (change: Partial<PatchNode>) => void
  engine: Engine
}) {
  const [pad, select] = useState(0)
  const [group, tab] = useState<Group>('Tone')
  const [adjust, drag] = useState<Partial<Record<Key, number>>>({})
  const stop = useRef<(() => void) | undefined>(undefined)
  const [error, warn] = useState('')
  const prefix = 'd' + pad
  const { params } = node
  const data = { ...drumSettings(params, pad), ...adjust }
  useEffect(
    () => () => {
      stop.current?.()
    },
    [node.id, engine],
  )
  const change = (key: Key, v: number) => {
    drag({})
    if (v !== params[prefix + key]) set({ params: { ...params, [prefix + key]: v } })
  }
  function reset(all: boolean) {
    const next = { ...params }
    for (const k in next) if (all ? /^d[0-7][A-Z]/.test(k) : k.startsWith(prefix)) next[k] = -1
    set({ params: next })
  }
  function preview(i: number) {
    try {
      warn('')
      stop.current = engine.audition(
        async () => {
          const s = drumSettings(params, i)
          const life = Math.max(s.ToneAttack + s.ToneDecay, s.NoiseAttack + s.NoiseDecay)
          const seconds = params.kit ? Math.min(5, (life * params.decay) / 0.24 / 1000) : 1.8 * params.decay
          const rate = 48000
          const ctx = new OfflineAudioContext(2, Math.ceil((seconds + 0.03) * rate), rate)
          const unit = createDrums(ctx, node)
          try {
            unit.output!.connect(gain(ctx, 0.42)).connect(ctx.destination)
            unit.trigger?.(0, 0.15, drumNotes[i], 1)
            return await ctx.startRendering()
          } finally {
            unit.dispose?.()
          }
        },
        (error) => {
          if (error) warn(String(error))
        },
      )
    } catch (e) {
      warn(String(e))
    }
  }
  function control(key: Key) {
    const { label, options, min, max, step, unit } = padSpec[key]
    const display = tr(label)
    const aria = tr(drumTaps[pad]) + ' · ' + tr(group) + ' · ' + display
    const v = data[key]
    if (options)
      return (
        <label key={key}>
          {display}
          <select aria-label={aria} value={v} onChange={(e) => change(key, Number(e.target.value))}>
            {options.map((o, i) => (
              <option key={o} value={i}>
                {tr(o)}
              </option>
            ))}
          </select>
        </label>
      )
    const centered = key === 'Pan'
    const fromField = (value: number) => (centered ? (value + 1) / 2 : value)
    const asField = centered ? Number((2 * v - 1).toFixed(2)) : v
    const title = key === 'CutStart' && v === 10000 ? tr('Off') : unit
    return (
      <div key={key} className="pt-control">
        <div className="pt-row">
          <span>
            {display} {title}
          </span>
          <input
            key={String(asField)}
            type="number"
            aria-label={aria + ' ' + tr('Value')}
            defaultValue={asField}
            min={centered ? -1 : min}
            max={max}
            step={centered ? 0.02 : step}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const x = e.currentTarget.valueAsNumber
              if (Number.isFinite(x)) {
                const newValue = +clip(Math.round(fromField(x) / step) * step, min, max).toFixed(3)
                if (newValue !== v) change(key, newValue)
                else e.currentTarget.value = String(asField)
              } else e.currentTarget.value = String(asField)
            }}
          />
        </div>
        <input
          type="range"
          aria-label={aria}
          min={centered ? -1 : min}
          max={max}
          step={centered ? 0.02 : step}
          value={asField}
          onChange={(e) => drag({ [key]: fromField(e.target.valueAsNumber) })}
          onPointerUp={(e) => change(key, fromField(e.currentTarget.valueAsNumber))}
          onKeyUp={(e) => {
            if (adjust[key] !== undefined) change(key, fromField(e.currentTarget.valueAsNumber))
          }}
          onPointerCancel={() => drag({})}
          onBlur={() => {
            if (adjust[key] !== undefined) change(key, v)
          }}
        />
      </div>
    )
  }
  return (
    <div className="pt-box">
      <label>
        {tr('Drum kit')}
        <select
          aria-label={tr('Drum kit')}
          value={params.kit ?? 0}
          onChange={(e) => set({ params: { ...params, kit: Number(e.target.value) } })}
        >
          {drumKits.map((name, i) => (
            <option key={name} value={i}>
              {tr(name)}
            </option>
          ))}
        </select>
      </label>
      <div style={tiles}>
        {[4, 5, 6, 7, 0, 1, 2, 3].map((i) => (
          <button
            key={i}
            aria-pressed={pad === i}
            aria-label={tr(drumTaps[i])}
            style={active(pad === i)}
            onClick={() => {
              select(i)
              void preview(i)
            }}
          >
            <span style={{ fontFamily: 'var(--mono)', opacity: 0.75 }}>
              {i} · {drumNotes[i]}
            </span>
            {tr(drumTaps[i])}
          </button>
        ))}
      </div>
      <div className="pt-row">
        <b>{tr(drumTaps[pad])}</b>
        <button onClick={() => void preview(pad)}>
          <Volume2 size={13} /> {tr('Preview')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {!!params.kit && (
        <>
          <div style={tiles}>
            {(Object.keys(fields) as Group[]).map((name) => {
              const a = data[`${name}Attack`],
                d = data[`${name}Decay`]
              const points = Array.from({ length: 40 }, (_, i) => {
                const t = (i * (a + d)) / 39
                const env = drumContour(t, a, d, name === 'Noise' ? 1 : name === 'Pitch' ? 4 : 2)
                return i + ',' + (17 - 15 * env)
              })
              return (
                <button
                  key={name}
                  style={active(name === group)}
                  aria-pressed={name === group}
                  onClick={() => tab(name)}
                >
                  <svg viewBox="0 0 39 19" style={{ width: '84%', height: 24 }} aria-hidden="true">
                    <polyline points={points.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.4" />
                  </svg>
                  {tr(name)}
                </button>
              )
            })}
          </div>
          {fields[group].map(control)}
          <div className="pt-row">
            <button
              disabled={!Object.keys(params).some((k) => k.startsWith(prefix) && params[k] >= 0)}
              onClick={() => reset(false)}
            >
              {tr('Reset pad')}
            </button>
            <button
              disabled={!Object.keys(params).some((k) => /^d[0-7][A-Z]/.test(k) && params[k] >= 0)}
              onClick={() => reset(true)}
            >
              {tr('Reset all pads')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

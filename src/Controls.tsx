import { translate as tr } from './i18n'
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { clamp } from './util.ts'

export type Notify = (message: string) => void
export type ParamProps = {
  label: string
  value: number
  min: number
  max: number
  step?: number
  log?: boolean
  format?: (n: number) => string
  set: (v: number, commit: boolean) => void
  disabled?: boolean
  color?: string
}
export function Knob({ label, value, min, max, step = 0.01, format, log, set, disabled, color }: ParamProps) {
  const pointer = useRef<{ y: number; v: number; last: number } | null>(null)
  const progress = log ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min)
  const clean = (num: number) => +clamp(Math.round(num / step) * step, min, max).toFixed(4)
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!pointer.current || disabled) return
    const { y, v } = pointer.current
    const t = clamp(v + (y - e.clientY) / (e.shiftKey ? 720 : 115), 0, 1)
    const target = clean(log ? min * Math.pow(max / min, t) : min + t * (max - min))
    if (target !== pointer.current.last) {
      pointer.current.last = target
      set(target, false)
    }
  }
  function finish() {
    if (pointer.current) {
      const v = pointer.current.last
      pointer.current = null
      set(v, true)
    }
  }
  return (
    <div className="dial" style={{ color }}>
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={tr(label)}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-disabled={disabled}
        title={tr(label) + ' · drag vertically or use arrow keys'}
        className="knob"
        onPointerDown={(e) => {
          if (disabled) return
          e.currentTarget.setPointerCapture(e.pointerId)
          pointer.current = { y: e.clientY, v: progress, last: value }
        }}
        onPointerMove={move}
        onLostPointerCapture={finish}
        onKeyDown={(e) => {
          if (disabled || !e.key.startsWith('Arrow')) return
          e.preventDefault()
          set(
            clean(
              value +
                (['ArrowUp', 'ArrowRight'].includes(e.key) ? 1 : -1) *
                  (e.shiftKey ? step : Math.max(step, log ? value * 0.08 : (max - min) / 90)),
            ),
            true,
          )
        }}
      >
        <svg viewBox="0 0 48 48">
          <circle
            cx="24"
            cy="24"
            r="21"
            stroke="var(--rail)"
            strokeWidth="2.8"
            fill="none"
            pathLength="100"
            strokeDasharray="75 100"
            transform="rotate(135 24 24)"
            strokeLinecap="round"
          />
          <circle
            cx="24"
            cy="24"
            r="21"
            stroke="currentColor"
            strokeWidth="2.8"
            fill="none"
            pathLength="100"
            strokeDasharray={progress * 75 + ' 100'}
            transform="rotate(135 24 24)"
            strokeLinecap="round"
          />
        </svg>
        <div className="knobcap">
          <span style={{ transform: 'rotate(' + (-135 + progress * 270) + 'deg)' }} />
        </div>
      </div>
      <b>{tr(label)}</b>
      <span>{format ? format(value) : value}</span>
    </div>
  )
}

export function Slider({ label, value, min, max, step = 0.01, set, disabled, color }: ParamProps) {
  const draft = useRef<number | null>(null)
  const drag = useRef(false)
  function finish() {
    if (draft.current !== null) {
      set(draft.current, true)
      draft.current = null
    }
    drag.current = false
  }
  return (
    <input
      type="range"
      className="slider"
      aria-label={tr(label)}
      title={tr(label)}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      style={
        {
          color,
          background: 'transparent',
          '--level':
            'linear-gradient(to right,currentColor ' +
            (100 * (value - min)) / (max - min) +
            '%,var(--rail) 0%)',
        } as CSSProperties
      }
      onPointerDown={() => {
        drag.current = true
      }}
      onChange={(e) => {
        const v = +e.target.value
        if (drag.current) draft.current = v
        set(v, !drag.current)
      }}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onBlur={finish}
    />
  )
}

export function Modal({
  title,
  children,
  onClose,
}: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal-body">
        <div className="modal-title">
          <h2>{tr(title)}</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function NumberField({
  precision = 0,
  value,
  min,
  max,
  label,
  save,
}: {
  value: number
  min: number
  max: number
  label: string
  precision?: number
  save: (v: number) => void
}) {
  const [val, setVal] = useState(String(value))
  useLayoutEffect(() => setVal(String(value)), [value])
  return (
    <input
      aria-label={tr(label)}
      type="number"
      min={min}
      max={max}
      step={precision ? 'any' : 1}
      value={val}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setVal(String(value))
          e.currentTarget.value = String(value)
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => {
        const n = clamp(Number((+e.target.value).toFixed(precision)) || value, min, max)
        setVal(String(n))
        if (n !== value) save(n)
      }}
    />
  )
}

import { translate as tr } from './i18n'
import { useLayoutEffect, useState, useRef, type PointerEvent } from 'react'
import { Monitor, Sun, Moon } from 'lucide-react'
import { clamp } from './util.ts'

function preference(name: string) {
  try {
    return localStorage.getItem('wirelude.' + name)
  } catch {
    return null
  }
}
function remember(name: string, value: string) {
  try {
    localStorage.setItem('wirelude.' + name, value)
  } catch {
    /* A local HTML file can have storage disabled. */
  }
}
export const appearances = [
  { value: 'system', label: 'System', icon: Monitor, keywords: '自动 跟随系统' },
  { value: 'light', label: 'Light', icon: Sun, keywords: '浅色 白天' },
  { value: 'dark', label: 'Dark', icon: Moon, keywords: '深色 黑色 夜间' },
] as const
type Appearance = (typeof appearances)[number]['value']

export function useAppearance() {
  const [appearance, setAppearance] = useState<Appearance>(() => {
    const stored = preference('appearance')
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  })
  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => {
      const dark = appearance === 'dark' || (appearance === 'system' && system.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', dark ? '#1c1c1e' : '#f5f5f7')
    }
    update()
    remember('appearance', appearance)
    system.addEventListener('change', update)
    return () => system.removeEventListener('change', update)
  }, [appearance])
  return [appearance, setAppearance] as const
}

export function AppearancePicker({
  appearance,
  set,
}: {
  appearance: Appearance
  set: (value: Appearance) => void
}) {
  return (
    <div className="appearance" role="group" aria-label="Appearance">
      {appearances.map(({ icon: Icon, value, label }) => (
        <button
          key={value}
          title={tr(label + ' appearance')}
          aria-label={tr(label + ' appearance')}
          aria-pressed={appearance === value}
          onClick={() => set(value)}
        >
          <Icon />
          {tr(label)}
        </button>
      ))}
    </div>
  )
}

const defaultSplit = 53
export function RackDivider() {
  const divider = useRef<HTMLDivElement>(null)
  const [split, setSplit] = useState(() => clamp(Number(preference('split')) || defaultSplit, 32, 72))
  const [limits, setLimits] = useState([32, 72])
  const drag = useRef<{ pointer: number; percent: number } | null>(null)
  const [min, max] = limits
  const value = clamp(split, min, max)
  useLayoutEffect(() => {
    const el = divider.current!.parentElement!
    const measure = () => {
      const h = el.clientHeight || 1
      const lo = clamp(Math.ceil(29500 / h), 32, 53)
      setLimits([lo, clamp(Math.floor(100 - 28500 / h), lo, 72)])
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    divider.current!.parentElement!.style.setProperty('--arr-height', value + '%')
  }, [value])
  function update(percent: number, persist = true) {
    const next = clamp(Math.round(percent), min, max)
    if (drag.current) drag.current.percent = next
    setSplit(next)
    if (persist) remember('split', String(next))
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerId !== drag.current?.pointer) return
    remember('split', String(drag.current.percent))
    drag.current = null
  }
  return (
    <div
      ref={divider}
      role="separator"
      aria-label="Resize arrangement"
      aria-orientation="horizontal"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={value + '% arrangement'}
      tabIndex={0}
      className="rack-divider"
      title="Drag to resize · Double-click to reset"
      onDoubleClick={() => update(defaultSplit)}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current !== null) return
        drag.current = { pointer: e.pointerId, percent: value }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.pointerId !== drag.current?.pointer) return
        const rect = e.currentTarget.parentElement!.getBoundingClientRect()
        update(((e.clientY - rect.top) / rect.height) * 100, false)
      }}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onKeyDown={(e) => {
        const target: Record<string, number> = {
          ArrowDown: value + 2,
          ArrowUp: value - 2,
          Home: min,
          End: max,
          Enter: defaultSplit,
        }
        if (!Object.hasOwn(target, e.key)) return
        e.preventDefault()
        update(target[e.key])
      }}
    />
  )
}

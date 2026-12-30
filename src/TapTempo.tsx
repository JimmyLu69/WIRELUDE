import { Hand } from 'lucide-react'
import { translate as tr } from './i18n'
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { addTap, TAP_SETTLE_MS, type TapSeries } from './tapTempo.ts'

export type TapTempoHandle = { tap: () => void; cancel: () => void }
type Props = {
  bpm: number
  revision: number
  disabled?: boolean
  onPreview?: (bpm: number | undefined) => void
  onCommit: (bpm: number, revision: number) => void | Promise<unknown>
}

export const TapTempo = forwardRef<TapTempoHandle, Props>(function TapTempo(props, ref) {
  const button = useRef<HTMLButtonElement>(null)
  const latest = useRef(props)
  const series = useRef<TapSeries | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const saving = useRef(false)
  const [display, setDisplay] = useState<TapSeries>()
  const { bpm, revision, disabled } = props
  const blocked = !!disabled || revision < 0

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current)
    if (!series.current) return
    series.current = undefined
    saving.current = false
    setDisplay(undefined)
    latest.current.onPreview?.(undefined)
  }, [])

  useLayoutEffect(() => {
    latest.current = props
  })
  useLayoutEffect(cancel, [bpm, revision, blocked, cancel])
  useLayoutEffect(
    () => () => {
      window.clearTimeout(timer.current)
      if (series.current) latest.current.onPreview?.(undefined)
      series.current = undefined
    },
    [],
  )

  const tap = useCallback(() => {
    const current = latest.current
    if (current.disabled || current.revision < 0 || saving.current) return
    const next = addTap(series.current, performance.now())
    if (!next || next === series.current) return
    window.clearTimeout(timer.current)
    series.current = next
    setDisplay(next)
    current.onPreview?.(next.bpm)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      button.current?.animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }], 135)
    }
    timer.current = window.setTimeout(() => {
      if (series.current !== next) return
      const active = latest.current
      if (
        active.disabled ||
        active.revision !== current.revision ||
        active.bpm !== current.bpm ||
        next.bpm === undefined ||
        next.bpm === current.bpm
      ) {
        cancel()
        return
      }
      const finish = () => {
        if (series.current === next) cancel()
      }
      saving.current = true
      try {
        const result = active.onCommit(next.bpm, current.revision)
        if (result) void result.then(finish, finish)
        else finish()
      } catch (error) {
        finish()
        throw error
      }
    }, TAP_SETTLE_MS)
  }, [cancel])

  useImperativeHandle(ref, () => ({ tap, cancel }), [tap, cancel])
  const status = display?.bpm
    ? display.bpm + tr(' BPM · pause to apply')
    : display
      ? tr('Tap again to estimate BPM')
      : tr('Tap quarter notes to set tempo')
  return (
    <button
      type="button"
      ref={button}
      disabled={blocked}
      aria-label="Tap tempo"
      aria-description={status}
      title={status}
      onClick={tap}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && series.current) {
          event.stopPropagation()
          cancel()
        }
        if (event.key === ' ' || event.key === 'Enter') {
          event.stopPropagation()
          if (event.repeat) event.preventDefault()
        }
      }}
      style={{
        height: 28,
        width: 'clamp(28px, 6vw, 38px)',
        maxWidth: 38,
        padding: 0,
        fontSize: 'clamp(10px, 2vw, 11px)',
        fontWeight: 600,
        fontFamily: 'Inter, system-ui, sans-serif',
        borderRadius: 6,
        color: display ? 'var(--blue, var(--mint))' : 'var(--secondary)',
        background: display
          ? 'color-mix(in srgb, currentColor 14%, transparent)'
          : 'color-mix(in srgb, var(--ink, currentColor) 6%, transparent)',
      }}
    >
      {tr('Tap').length > 3 ? <Hand size={14} aria-hidden="true" /> : tr('Tap')}
    </button>
  )
})

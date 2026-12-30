import { type Ref, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Metronome } from 'lucide-react'
import type { Engine } from './audio.ts'
import type { ClickSettings } from './metronome.ts'
import './ClickTrack.css'

export function ClickTrack({ engine, buttonRef }: { engine: Engine; buttonRef?: Ref<HTMLButtonElement> }) {
  const [settings, setSettings] = useState(() => engine.getMetronome())
  const [open, setOpen] = useState(false)
  const group = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useId()
  useEffect(() => setSettings(engine.getMetronome()), [engine])
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (!group.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open])
  function update(change: Partial<ClickSettings>) {
    engine.setMetronome(change)
    setSettings(engine.getMetronome())
  }
  const percent = Math.round(settings.level * 100)
  return (
    <div
      className="wl-click"
      ref={group}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === ' ') event.stopPropagation()
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        type="button"
        ref={buttonRef}
        aria-label="Metronome"
        aria-pressed={settings.enabled}
        title={settings.enabled ? 'Mute metronome' : 'Enable metronome'}
        onClick={() => update({ enabled: !settings.enabled })}
      >
        <Metronome size={17} aria-hidden="true" />
      </button>
      <button
        type="button"
        ref={trigger}
        aria-label="Metronome settings"
        title="Metronome settings"
        aria-controls={panel}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div className="wl-click-panel" role="group" aria-label="Metronome settings" id={panel}>
          <label>
            <span>Click level</span>
            <span className="wl-click-readout">{percent}%</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={percent}
              aria-label="Metronome level"
              aria-valuetext={percent + '%'}
              onChange={(event) => update({ level: event.target.valueAsNumber / 100 })}
            />
          </label>
          <label>
            Accent first beat
            <input
              type="checkbox"
              checked={settings.accent}
              onChange={(event) => update({ accent: event.target.checked })}
            />
          </label>
          <small>Playback only · excluded from WAV</small>
        </div>
      )}
    </div>
  )
}

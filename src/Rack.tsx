import { translate as tr, trackTitle } from './i18n'
import { useEffect, useState, useRef, type CSSProperties, type ReactNode } from 'react'
import {
  Cable,
  Repeat2,
  ChevronLeft,
  ChevronRight,
  Lock,
  SlidersVertical,
  Piano,
  ChevronDown,
  Workflow,
  Volume2,
  Unplug,
} from 'lucide-react'
import type { Track, Edit, Note, Project, Wave } from './types.ts'
import { WAVES } from './types.ts'
import type { Patch } from './Arrangement.tsx'
import { Slider, Knob } from './Controls.tsx'
import { steps, clamp, colors, noteName, db, mono } from './util.ts'
import { instruments } from './Arrangement.tsx'
import { instruments as acousticNames, acousticPresets } from './voices-acoustic.ts'
import { drumKits } from './voices-drums.ts'

export type Page = 'Devices' | 'Notes' | 'Mixer'
const waveNames = { sine: 'Sine', triangle: 'Triangle', square: 'Square', sawtooth: 'Sawtooth' }
const units = (n: number) => (n >= 1000 ? +(n / 1000).toFixed(2) + ' kHz' : Math.round(n) + ' Hz')
const percent = (n: number) => Math.round(100 * n) + '%'
const seconds = (n: number) => (n < 1 ? Math.round(n * 1000) + ' ms' : n + ' s')
const col = [colors.bass, colors.pad, colors.lead, colors.drums]
export function Signal({ form, rate = 2, depth = 1 }: { form: Wave; rate?: number; depth?: number }) {
  const count = rate
  const points = steps(241).map((i) => {
    const phase = ((i * count) / 240 + 0.5) % 1
    const value =
      form === 'sawtooth'
        ? phase * 2 - 1
        : form === 'sine'
          ? Math.sin(phase * Math.PI * 2)
          : form === 'square'
            ? phase < 0.5
              ? -1
              : 1
            : 1 - 4 * Math.abs(phase - 0.5)
    return i + ',' + (28 + value * (17 * depth + 3))
  })
  return (
    <polyline
      points={points.join(' ')}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      vectorEffect="non-scaling-stroke"
      strokeLinejoin="round"
    />
  )
}

function Graph({ t, idx }: { t: Track; idx: number }) {
  let path = ''
  const x = clamp((Math.log(t.cutoff / 80) / Math.log(200)) * 190 + 25, 22, 216)
  const a = Math.pow(t.attack, 0.35) * 89 + 6,
    r = 226 - Math.sqrt(t.release / 2) * 92
  if (idx === 1)
    path =
      'M 0,20 L ' +
      (x - 20) +
      ',20 Q ' +
      (x - 4) +
      ',' +
      (20 - t.resonance * 1.8) +
      ' ' +
      x +
      ',' +
      (20 - t.resonance * 0.8) +
      ' C ' +
      (x + 15) +
      ',19 ' +
      (x + 16) +
      ',48 ' +
      (x + 55) +
      ',50 L 250,50'
  if (idx === 2)
    path =
      'M 2,51 L ' +
      a +
      ',5 Q ' +
      (a + 9) +
      ',25 ' +
      (a + 26) +
      ',26 L ' +
      r +
      ',26 Q ' +
      (r + 5) +
      ',50 238,51'
  return (
    <svg viewBox="0 0 240 56" className="scope" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={'fill' + idx} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".26" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M0,28 H240" stroke="currentColor" opacity=".19" strokeDasharray="3 3" />
      {idx === 0 && <Signal form={t.wave} rate={3} />}
      {idx === 3 && (
        <Signal form="sine" rate={1.4 + Math.sqrt(t.lfoRate) * 0.75} depth={0.4 + 0.6 * t.lfoDepth} />
      )}
      {path && (
        <>
          <path d={path + ' V56 H0 Z'} fill={'url(#fill' + idx + ')'} />
          <path
            d={path}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
          {idx === 1 ? (
            <circle cx={x} cy={20 - t.resonance * 0.8} r={3.4} fill="currentColor" />
          ) : (
            [a, a + 26, r].map((cx, k) => (
              <circle key={k} cx={cx} cy={k ? 26 : 5} r={3} fill="currentColor" />
            ))
          )}
        </>
      )}
    </svg>
  )
}
function ModCable({
  target,
  route,
  disabled,
}: {
  target: Track['lfoTarget']
  route: (t: Track['lfoTarget']) => void
  disabled: boolean
}) {
  const origin = useRef<HTMLButtonElement>(null)
  const [path, setPath] = useState('')
  const [drag, setDrag] = useState('')
  useEffect(() => {
    const source = origin.current!
    const rack = source.closest('.modules')!
    const socket = rack.querySelector<HTMLElement>('[data-destination="' + target + '"] .target-jack')
    if (!socket) {
      setPath('')
      return
    }
    const update = () => {
      const from = source.getBoundingClientRect(),
        to = socket.getBoundingClientRect()
      const x = to.left - from.left,
        y = to.top - from.top
      const gap = parseFloat(getComputedStyle(rack).columnGap) / 2
      const top = source.parentElement!.getBoundingClientRect().top - from.top - 14
      setPath(
        target === 'volume'
          ? 'M0 0 C -9 22 ' + (x + 9) + ' 22 ' + x + ' 0'
          : 'M0 0 Q ' +
              -gap +
              ' 0 ' +
              -gap +
              ' -16 L ' +
              -gap +
              ' ' +
              (top + 14) +
              ' Q ' +
              -gap +
              ' ' +
              top +
              ' ' +
              (-gap - 15) +
              ' ' +
              top +
              ' L ' +
              (x + gap + 15) +
              ' ' +
              top +
              ' Q ' +
              (x + gap) +
              ' ' +
              top +
              ' ' +
              (x + gap) +
              ' ' +
              (top + 14) +
              ' V ' +
              (y - 13) +
              ' Q ' +
              (x + gap) +
              ' ' +
              y +
              ' ' +
              x +
              ' ' +
              y,
      )
    }
    const observer = new ResizeObserver(update)
    observer.observe(rack)
    observer.observe(socket.parentElement!)
    update()
    return () => observer.disconnect()
  }, [target])
  return (
    <>
      <svg className="mod-cable" aria-hidden="true" width="1" height="1">
        <path d={drag || path} fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" />
      </svg>
      <button
        className="jack in route-jack"
        ref={origin}
        disabled={disabled}
        aria-label="Patch LFO"
        title="Drag to the filter or envelope, or click to cycle"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const r = e.currentTarget.getBoundingClientRect()
          const x = e.clientX - r.left - 6,
            y = e.clientY - r.top - 6
          setDrag('M0 0 C -26 0 ' + (x + 25) + ' ' + (y + 15) + ' ' + x + ' ' + y)
        }}
        onPointerCancel={() => setDrag('')}
        onPointerUp={(e) => {
          if (!drag) return
          const el = document
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<HTMLElement>('[data-destination]')
          if (el) route(el.dataset.destination as Track['lfoTarget'])
          setDrag('')
        }}
        onClick={(e) => {
          if (e.detail && (Math.abs(e.nativeEvent.offsetX) > 18 || Math.abs(e.nativeEvent.offsetY) > 18))
            return
          route(target === 'cutoff' ? 'volume' : target === 'volume' ? 'off' : 'cutoff')
        }}
      />
    </>
  )
}
// A rack timbre is a single track edit. Keep the channel mix, delay send,
// arrangement and track identity out of every preset, including the defaults.
function timbre(
  name: string,
  wave: Wave,
  cutoff: number,
  resonance: number,
  attack: number,
  release: number,
  lfoTarget: Track['lfoTarget'],
  lfoRate: number,
  lfoDepth: number,
) {
  return { name, controls: { wave, cutoff, resonance, attack, release, lfoTarget, lfoRate, lfoDepth } }
}
const sounds = {
  bass: [
    timbre('Signal', 'sawtooth', 530, 2.6, 0.008, 0.12, 'cutoff', 2, 0.32),
    timbre('Sub Ice', 'sine', 220, 0.75, 0.012, 0.29, 'off', 1, 0),
    timbre('Rubber', 'triangle', 290, 2.1, 0.003, 0.065, 'cutoff', 3, 0.64),
    timbre('Pocket', 'square', 1220, 0.85, 0.002, 0.035, 'off', 1, 0),
    timbre('Tundra', 'sawtooth', 2350, 1.2, 0.038, 0.35, 'volume', 4, 0.55),
    timbre('Acid', 'sawtooth', 870, 3.25, 0.002, 0.086, 'cutoff', 1.5, 0.88),
  ],
  lead: [
    timbre('Signal', 'triangle', 5250, 1.2, 0.006, 0.36, 'cutoff', 0.5, 0.14),
    timbre('Prism', 'sine', 7400, 0.8, 0.003, 1.05, 'volume', 5.4, 0.68),
    timbre('Arcade', 'square', 6200, 0.72, 0.001, 0.046, 'off', 1, 0),
    timbre('Copper', 'sawtooth', 2800, 1.25, 0.025, 0.23, 'cutoff', 0.66, 0.36),
    timbre('Willow', 'triangle', 1120, 0.85, 0.09, 0.53, 'volume', 3.2, 0.42),
    timbre('Beacon', 'square', 1450, 1.8, 0.013, 0.17, 'cutoff', 2, 0.65),
  ],
  pad: [
    timbre('Signal', 'sawtooth', 1750, 0.9, 0.24, 0.76, 'cutoff', 0.25, 0.42),
    timbre('Cirrus', 'sine', 6000, 0.8, 0.52, 1.8, 'volume', 0.35, 0.36),
    timbre('Velvet', 'triangle', 690, 0.74, 0.16, 1.15, 'cutoff', 0.2, 0.36),
    timbre('Ripple', 'square', 1280, 0.83, 0.085, 0.42, 'volume', 4, 0.73),
    timbre('Aurora', 'sawtooth', 4420, 1.1, 0.76, 1.55, 'cutoff', 0.18, 0.7),
    timbre('Hollow', 'square', 530, 1.3, 0.35, 1.25, 'cutoff', 0.4, 0.46),
  ],
}
type DeviceProps = { track: Track; patch: Patch; disabled: boolean }
function SoundPicker({ track: t, patch, disabled }: DeviceProps) {
  const drums = t.id === 'drums'
  const list = t.id === 'drums' ? [] : sounds[t.id]
  const index = drums
    ? (t.drumKit ?? 0)
    : t.acoustic
      ? list.length + t.acoustic - 1
      : list.findIndex((s) => Object.entries(s.controls).every(([k, v]) => t[k as keyof Track] === v))
  const names = drums ? drumKits.map(tr) : [...list.map(({ name }) => name), ...acousticNames.map(tr)]
  const display = names[index] ?? tr('Custom')
  const title = tr(drums ? 'Drum kit' : 'Instrument preset')
  return (
    <label
      className="mod-select"
      title={title + ' · ' + display}
      style={{
        minWidth: 44,
        height: '100%',
        flex: '1 1 auto',
        gap: 2,
        justifyContent: 'flex-start',
        fontWeight: 600,
        color: 'var(--accent)',
      }}
    >
      <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{display}</span>
      <ChevronDown size={13} style={{ flexShrink: 0 }} />
      <select
        aria-label={title}
        disabled={disabled}
        value={index}
        onChange={(e) => {
          const i = Number(e.target.value)
          if (!drums && i >= list.length) {
            const selected = i - list.length
            const recipe = Object.values(acousticPresets).find((s) => s.instrument === selected)!
            patch(t.id, {
              acoustic: selected + 1,
              attack: recipe.attack ?? 0.002,
              release: recipe.release ?? 0.34,
              cutoff: 15700,
              resonance: 0.71,
              lfoTarget: 'off',
              lfoDepth: 0,
            })
          } else
            patch(
              t.id,
              drums ? { drumKit: i } : { ...list[i].controls, ...(t.acoustic ? { acoustic: 0 } : {}) },
            )
        }}
      >
        {index === -1 && (
          <option value={-1} disabled>
            {tr('Custom')}
          </option>
        )}
        {names.map((name, i) => (
          <option value={i} key={i}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}
function Devices({ track: t, patch, disabled }: DeviceProps) {
  const tone = t.id === 'drums'
  const turn = (key: keyof Track) => (v: number, commit: boolean) => patch(t.id, { [key]: v }, commit)
  const module = (idx: number, title: string, detail: ReactNode, controls: ReactNode) => (
    <div
      className={'module module' + idx}
      data-destination={idx === 1 ? 'cutoff' : idx === 2 ? 'volume' : undefined}
      style={{ '--accent': col[idx] } as CSSProperties}
    >
      <div className="device-name">
        <i />
        {tr(title)}
        <span>{mono(idx + 1)}</span>
      </div>
      <div className="device-content">
        <Graph t={t} idx={idx} />
        <div className="detail">{detail}</div>
        <div className="knobs">{controls}</div>
      </div>
      {(idx === 1 || idx === 2) && (
        <>
          <i className="jack in" style={{ color: col[idx - 1] }} />
          <button
            className="jack out target-jack"
            disabled={disabled}
            aria-label={idx === 1 ? 'Route LFO to filter' : 'Route LFO to amplitude'}
            title={idx === 1 ? 'Route LFO to filter' : 'Route LFO to amplitude'}
            onClick={() => patch(t.id, { lfoTarget: idx === 1 ? 'cutoff' : 'volume' })}
          />
        </>
      )}
      {idx === 3 && (
        <ModCable
          target={t.lfoTarget}
          disabled={disabled}
          route={(lfoTarget) => patch(t.id, { lfoTarget })}
        />
      )}
      {idx < 2 && (
        <>
          <i className="jack out" />
          <svg viewBox="0 0 40 80" className="wire" preserveAspectRatio="none">
            <path
              d="M0 29 C 10 29, 10 50, 21 50 S31 29,40 29"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.1"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </>
      )}
    </div>
  )
  return (
    <div className="modules">
      {module(
        0,
        tone ? 'Drum synth' : t.acoustic ? 'Acoustic instruments' : 'Oscillator',
        <>
          <SoundPicker track={t} patch={patch} disabled={disabled} />
          {!t.acoustic && (
            <label
              className="mod-select"
              title={tr(waveNames[t.wave])}
              style={{ minWidth: 44, height: '100%', maxWidth: '51%', gap: 2 }}
            >
              <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                {tr(waveNames[t.wave])}
              </span>
              <ChevronDown size={13} style={{ flexShrink: 0 }} />
              <select
                disabled={disabled}
                aria-label="Waveform"
                value={t.wave}
                onChange={(e) => patch(t.id, { wave: e.target.value as Wave })}
              >
                {WAVES.map((w) => (
                  <option value={w} key={w}>
                    {tr(waveNames[w])}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>,
        <>
          <Knob
            disabled={disabled}
            label="Level"
            min={0}
            max={1}
            value={t.volume}
            set={turn('volume')}
            format={percent}
          />
          <Knob
            disabled={disabled}
            label="Pan"
            min={-1}
            max={1}
            value={t.pan}
            set={turn('pan')}
            format={(v) => (v ? (v < 0 ? 'L ' : 'R ') + Math.round(Math.abs(v) * 100) : tr('Center'))}
          />
        </>,
      )}
      {module(
        1,
        'Filter',
        <span>Low-pass</span>,
        <>
          <Knob
            disabled={disabled}
            log
            label="Cutoff"
            min={80}
            max={16000}
            step={1}
            value={t.cutoff}
            set={turn('cutoff')}
            format={units}
          />
          <Knob
            disabled={disabled}
            label="Resonance"
            min={0.1}
            max={12}
            step={0.1}
            value={t.resonance}
            set={turn('resonance')}
            format={(v) => v.toFixed(1) + ' Q'}
          />
        </>,
      )}
      {module(
        2,
        'Envelope',
        <span>Amplitude</span>,
        <>
          <Knob
            disabled={disabled}
            log
            label="Attack"
            min={0.001}
            max={1}
            step={0.001}
            value={t.attack}
            set={turn('attack')}
            format={seconds}
          />
          <Knob
            disabled={disabled}
            log
            label="Release"
            min={0.02}
            max={2}
            value={t.release}
            set={turn('release')}
            format={seconds}
          />
        </>,
      )}
      {module(
        3,
        'LFO',
        <label className="mod-select">
          {t.lfoTarget === 'off' ? <Unplug size={13} /> : <Cable size={13} />}
          {t.lfoTarget === 'cutoff'
            ? 'Filter cutoff'
            : t.lfoTarget === 'volume'
              ? 'Amplitude'
              : 'Disconnected'}
          <ChevronDown size={13} />
          <select
            aria-label="LFO routing"
            disabled={disabled}
            value={t.lfoTarget}
            onChange={(e) => patch(t.id, { lfoTarget: e.target.value as Track['lfoTarget'] })}
          >
            <option value="cutoff">Filter cutoff</option>
            <option value="volume">Amplitude</option>
            <option value="off">Disconnected</option>
          </select>
        </label>,
        <>
          <Knob
            disabled={disabled}
            log
            label="Rate"
            min={0.1}
            max={12}
            value={t.lfoRate}
            set={turn('lfoRate')}
            format={(v) => v + ' Hz'}
          />
          <Knob
            disabled={disabled}
            label="Depth"
            min={0}
            max={1}
            value={t.lfoDepth}
            set={turn('lfoDepth')}
            format={percent}
          />
        </>,
      )}
    </div>
  )
}

function PianoRoll({
  track: t,
  bar,
  setBar,
  apply,
  disabled,
  looping,
  setBarLoop,
}: Pick<RackProps, 'looping' | 'setBarLoop'> & {
  track: Track
  bar: number
  setBar: (i: number) => void
  apply: (e: Edit) => void
  disabled: boolean
}) {
  const drum = t.id === 'drums'
  const visible = t.notes.filter((n) => n.step >= bar * 16 && n.step < (bar + 1) * 16)
  const [gate, setGate] = useState(1)
  const [base, setBase] = useState(48)
  const [velocity, setVelocity] = useState(0.8)
  useEffect(() => {
    const pitches = visible.map((n) => n.pitch)
    const start = pitches.length ? Math.min(...pitches) : 48
    setBase(clamp(start, 24, 84))
  }, [bar, t.id])
  const rows = drum ? [46, 42, 38, 36] : steps(13).map((i) => base + 12 - i)
  function toggle(step: number, pitch: number) {
    const on = visible.find((n) => n.step === step && n.pitch === pitch)
    const note: Note = { pitch, step, velocity, length: Math.min(128 - step, gate) }
    const notes = on ? visible.filter((n) => n !== on) : [...visible, note]
    apply({ op: 'replace', track: t.id, from: bar * 16, to: bar * 16 + 16, notes })
  }
  const draw = (p: number) =>
    drum
      ? tr(({ 46: 'Open hat', 42: 'Hi-hat', 38: 'Snare', 36: 'Kick' } as Record<number, string>)[p])
      : noteName(p)
  return (
    <div className="roll">
      <div className="roll-tools">
        <button aria-label="Previous bar" onClick={() => setBar((bar + 7) % 8)}>
          <ChevronLeft size={16} />
        </button>
        <label>Bar {bar + 1} / 8</label>
        <button aria-label="Next bar" onClick={() => setBar((bar + 1) % 8)}>
          <ChevronRight size={16} />
        </button>
        {setBarLoop && (
          <button
            className="roll-loop"
            title="Loop this bar"
            aria-label="Loop this bar"
            aria-pressed={looping}
            onClick={() => setBarLoop(looping ? undefined : [bar, bar + 1])}
          >
            <Repeat2 size={16} />
            Loop
          </button>
        )}
        <i className="divider" />
        {!drum && (
          <>
            <button onClick={() => setBase(clamp(base - 12, 24, 84))} disabled={base === 24}>
              − Oct
            </button>
            <button onClick={() => setBase(clamp(base + 12, 24, 84))} disabled={base === 84}>
              + Oct
            </button>
          </>
        )}
        <label>
          Gate{' '}
          <select aria-label="Note duration" value={gate} onChange={(e) => setGate(+e.target.value)}>
            {[1, 2, 4, 8, 16].map((v) => (
              <option key={v} value={v}>
                {'1/' + 16 / v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Velocity{' '}
          <select aria-label="Note velocity" value={velocity} onChange={(e) => setVelocity(+e.target.value)}>
            {[0.25, 0.5, 0.65, 0.8, 1].map((v) => (
              <option key={v} value={v}>
                {percent(v)}
              </option>
            ))}
          </select>
        </label>
        <button
          className="clear"
          disabled={disabled || !visible.length}
          onClick={() => apply({ op: 'replace', track: t.id, from: bar * 16, to: (bar + 1) * 16, notes: [] })}
        >
          Clear bar
        </button>
      </div>
      <div
        className="piano"
        data-bar={bar}
        style={{ gridTemplateRows: '22px repeat(' + rows.length + ',1fr)' }}
      >
        <div className="keyrow beat-line" aria-hidden="true">
          <label>{drum ? 'Drums' : 'Pitch'}</label>
          {steps(16).map((i) => (
            <span key={i}>{i % 4 === 0 ? i / 4 + 1 : '·'}</span>
          ))}
        </div>
        {rows.map((p) => (
          <div key={p} className={'keyrow' + (draw(p).includes('#') ? ' sharp' : '')}>
            <label>{draw(p)}</label>
            {steps(16).map((i) => {
              const step = 16 * bar + i
              const on = visible.find((n) => n.pitch === p && n.step === step)
              const tail = t.notes.find((n) => n.pitch === p && n.step < step && n.step + n.length > step)
              return (
                <button
                  key={i}
                  className={on ? 'hit' : tail ? 'tail' : ''}
                  aria-pressed={!!on}
                  disabled={disabled}
                  onClick={() => toggle(step, p)}
                  title={draw(p) + ' · Step ' + (i + 1)}
                  aria-label={draw(p) + ' step ' + (i + 1)}
                >
                  <span style={{ opacity: on?.velocity }} />
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

function Mixer({ project, patch, preview }: { project: Project; patch: Patch; preview: boolean }) {
  return (
    <div className="mix-grid">
      {project.tracks.map((t) => {
        const Instrument = instruments[t.id]
        return (
          <div className="channel" key={t.id} style={{ '--accent': colors[t.id] } as CSSProperties}>
            <div className="lineup">
              <span className="mix-icon">
                <Instrument size={17} />
              </span>
              <strong>{trackTitle(t)}</strong>
              {t.locked && <Lock size={14} />}
            </div>
            {(['volume', 'pan', 'delay'] as const).map((k) => (
              <div className="mix-slide" key={k}>
                <div>
                  {tr(k)}
                  <small>
                    {k === 'volume'
                      ? db(t[k]) + ' dB'
                      : k === 'pan'
                        ? t.pan === 0
                          ? 'Center'
                          : percent(Math.abs(t.pan)) + (t.pan < 0 ? ' L' : ' R')
                        : percent(t[k])}
                  </small>
                </div>
                <Slider
                  disabled={t.locked || preview}
                  label={trackTitle(t) + ' ' + tr(k)}
                  min={k === 'pan' ? -1 : 0}
                  max={1}
                  value={t[k]}
                  set={(v, c) => patch(t.id, { [k]: v }, c)}
                />
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
type RackProps = {
  looping: boolean
  setBarLoop?: (region?: [number, number]) => void
  project: Project
  track: Track
  patch: Patch
  apply: (edit: Edit) => void
  page: Page
  setPage: (p: Page) => void
  preview: boolean
  bar: number
  setBar: (v: number) => void
}
export function Rack({
  project,
  track,
  patch,
  apply,
  page,
  setPage,
  preview,
  bar,
  setBar,
  looping,
  setBarLoop,
}: RackProps) {
  const Icon = instruments[track.id]
  return (
    <div className="rack" style={{ '--accent': colors[track.id] } as CSSProperties}>
      <div className="rack-top">
        <div className="lineup">
          <div className="rack-label">
            <Icon size={17} />
            <strong>{page === 'Mixer' ? 'All tracks' : trackTitle(track)}</strong>
            {track.locked && page !== 'Mixer' && <Lock size={12} />}
          </div>
          <i className="divider" />
          <div className="segment tabs" role="group" aria-label="Track editor">
            {(['Devices', 'Notes', 'Mixer'] as Page[]).map((p, i) => {
              const TabIcon = [Workflow, Piano, SlidersVertical][i]
              return (
                <button
                  key={p}
                  aria-pressed={p === page}
                  className={p === page ? 'active' : ''}
                  onClick={() => setPage(p)}
                >
                  <TabIcon size={15} />
                  {tr(p)}
                </button>
              )
            })}
          </div>
        </div>
        <div className="lineup rack-output" title="Monitor output">
          <Volume2 size={15} />
          <span className="meter">
            {steps(24).map((i) => (
              <i key={i} />
            ))}
          </span>
        </div>
      </div>
      {page === 'Devices' ? (
        <Devices track={track} patch={patch} disabled={track.locked || preview} />
      ) : page === 'Notes' ? (
        <PianoRoll
          looping={looping}
          setBarLoop={setBarLoop}
          track={track}
          bar={bar}
          setBar={setBar}
          apply={apply}
          disabled={track.locked || preview}
        />
      ) : (
        <Mixer project={project} patch={patch} preview={preview} />
      )}
    </div>
  )
}

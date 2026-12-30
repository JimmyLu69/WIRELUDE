import { useEffect, useRef, useState } from 'react'
import type { PatchNode } from './patchTypes.ts'
import {
  manualPartials,
  partialDetunes,
  writeHarmonics,
  profile,
  spectra,
  spectrumBin,
  maxHarmonics,
  bankSize,
} from './razor.ts'

type Props = { node: PatchNode; set: (next: Partial<PatchNode>, name?: string) => void }
const depth = 100
const width = 1000
const negative = '#ff978d'

function SpectrumHistory({ node }: { node: PatchNode }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const readout = useRef<HTMLElement>(null)
  const [paused, pause] = useState(false)
  const frames = useRef<Float32Array[]>([])
  useEffect(() => {
    const element = canvas.current
    const ctx = element?.getContext('2d')
    if (!ctx || !element || paused) return
    const positive = getComputedStyle(element).color
    const history = frames.current
    const preview = profile(node, 55, 24000)
    let idle = false
    // Keep history local to a visible inspector. No audio callbacks or scene edits.
    function tick() {
      if (!ctx || !element || document.hidden) return
      const live = spectra.get(node.id)
      if (idle && !live) return
      const row = history.length === depth ? history.pop()! : new Float32Array(width)
      row.fill(0)
      const voices = live?.read(row) ?? 0
      const maxHz = live?.nyquist ?? 24000
      if (voices || history.length) {
        history.unshift(row)
        if (!voices && !history.some((frame) => frame.some(Boolean))) history.length = 0
      }
      idle = !history.length
      if (readout.current)
        readout.current.textContent = idle ? 'A1 preview' : voices + (voices === 1 ? ' note' : ' notes')
      element.dataset.frames = String(history.length)
      ctx.clearRect(0, 0, 1140, 510)
      ctx.font = '38px monospace'
      ctx.textAlign = 'center'
      for (const hz of [32, 125, 500, 2000, 8000]) {
        const x = 44 + spectrumBin(hz, maxHz, width)
        ctx.fillStyle = '#293444'
        ctx.fillRect(x, 20, 2, 420)
        ctx.fillStyle = '#9daeb5'
        ctx.fillText(hz >= 1000 ? hz / 1000 + 'k' : String(hz), x, 488)
      }
      const height = (v: number) => Math.max(5, 280 * Math.sqrt(Math.abs(v)))
      for (let age = history.length - 1; age > 0; age--) {
        const older = history[age],
          newer = history[age - 1]
        ctx.strokeStyle = 'rgba(95,158,245,' + 0.84 * (1 - age / depth) + ')'
        ctx.lineWidth = 4
        ctx.beginPath()
        for (let bin = 0; bin < width; bin++) {
          if (!older[bin]) continue
          const x = 44 + bin + age,
            y = 432 - age * 1.38
          ctx.moveTo(x, y - height(older[bin]))
          ctx.lineTo(x - 1, y + 1.38 - height(newer[bin] || older[bin]))
        }
        ctx.stroke()
      }
      const current = idle ? preview : row
      for (let bin = 0; bin < width; bin++) {
        if (!current[bin]) continue
        ctx.fillStyle = current[bin] < 0 ? negative : positive
        ctx.fillRect(44 + bin, 432, 5, -height(current[bin]))
      }
    }
    tick()
    const timer = window.setInterval(tick, 40)
    return () => window.clearInterval(timer)
  }, [node, paused])
  return (
    <>
      <div className="pt-row">
        <b>Spectrum · Hz</b>
        <small ref={readout} />
        <button aria-label="Freeze spectrum history" aria-pressed={paused} onClick={() => pause(!paused)}>
          {paused ? 'Resume' : 'Freeze'}
        </button>
      </div>
      <canvas
        ref={canvas}
        width={1140}
        height={510}
        role="img"
        aria-label="Harmonic spectrum history"
        style={{
          color: 'var(--scope-ink)',
          background: '#101922',
          borderRadius: 6,
          width: '100%',
          display: 'block',
        }}
        title="100 frames · log frequency · coral marks inverted partials"
      />
    </>
  )
}

function Field({
  label,
  value,
  commit,
  step,
}: {
  label: string
  value: number
  commit: (v: number) => void
  step: number
}) {
  return (
    <input
      type="number"
      aria-label={label}
      min={-100}
      max={100}
      step={step}
      defaultValue={value}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          e.currentTarget.value = String(value)
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => {
        const raw = e.target.valueAsNumber
        const bounded = Number.isFinite(raw) ? Math.max(-100, Math.min(100, raw)) : value
        e.target.value = String(bounded)
        if (value !== bounded) commit(bounded)
      }}
    />
  )
}

export function Harmonics({ node, set }: Props) {
  const [index, choose] = useState(0)
  const first = index - (index % bankSize)
  const levels = manualPartials(node.text, maxHarmonics)
  const cents = partialDetunes(node.text, maxHarmonics)
  const count = node.params.partials
  const current = Number((levels[index] * 100).toFixed(4))
  function edit(i: number, level: number, detune: number) {
    levels[i] = level
    cents[i] = detune
    set({ text: writeHarmonics(levels, cents) }, 'Edit harmonic ' + (i + 1))
  }
  return (
    <div className="pt-box">
      <SpectrumHistory node={node} />
      <div className="pt-row">
        <button
          aria-label="Previous harmonics"
          disabled={first === 0}
          onClick={() => choose(index - bankSize)}
        >
          ‹
        </button>
        <b>
          Harmonics {first + 1}–{first + bankSize}
        </b>
        <button
          aria-label="Next harmonics"
          disabled={first + bankSize >= maxHarmonics}
          onClick={() => choose(index + bankSize)}
        >
          ›
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(16,minmax(0,1fr))', gap: 2 }}>
        {levels.slice(first, first + bankSize).map((level, slot) => {
          const i = first + slot
          const name = 'Partial ' + (i + 1) + ' · ' + Math.round(level * 100) + '%'
          return (
            <button
              key={i}
              aria-label={name}
              title={name}
              aria-pressed={i === index}
              style={{
                padding: 0,
                height: 60,
                borderRadius: 2,
                alignItems: 'end',
                opacity: i < count ? 1 : 0.5,
                outline: i === index ? '1px solid var(--ink)' : undefined,
                background: 'var(--fill)',
              }}
              onClick={() => {
                choose(i)
                edit(i, level <= 0 ? 1 : Math.max(0, level - 0.25), cents[i])
              }}
            >
              <i
                style={{
                  background: level < 0 ? 'var(--warning)' : 'var(--audio)',
                  height: 100 * Math.abs(level) + '%',
                  width: '100%',
                }}
              />
            </button>
          )
        })}
      </div>
      <label>
        Detune partial
        <select aria-label="Detune partial" value={index} onChange={(e) => choose(+e.target.value)}>
          {levels.map((_, i) => (
            <option key={i} value={i}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      {index >= count && (
        <button
          onClick={() => set({ params: { ...node.params, partials: index + 1 } }, 'Extend harmonic bank')}
        >
          Enable through {index + 1} · {count} active
        </button>
      )}
      <label>
        Level (%)
        <Field
          key={'l' + index + '/' + current}
          label="Harmonic level"
          step={1}
          value={current}
          commit={(v) => edit(index, v / 100, cents[index])}
        />
      </label>
      <label>
        Cents
        <Field
          key={'c' + index + '/' + cents[index]}
          label="Harmonic cents"
          step={0.1}
          value={cents[index]}
          commit={(v) => edit(index, levels[index], v)}
        />
      </label>
      <div className="pt-row">
        <button onClick={() => set({ text: writeHarmonics(levels, []) }, 'Reset partial tuning')}>
          Reset detuning
        </button>
        <button onClick={() => set({ text: '' }, 'Reset harmonics')}>Reset</button>
      </div>
      <small>
        Tap a bar to trim 25%. Negative levels invert phase. Dimmed harmonics are outside the active count.
        Use Manual for direct levels. Only frequencies below half the sample rate sound.
      </small>
    </div>
  )
}

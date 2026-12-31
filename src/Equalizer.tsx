import { useState } from 'react'
import { matchBands, spectrum } from './match-eq.ts'
export { matchBands } from './match-eq.ts'
import type { Processor } from './production.ts'
import { word as w } from './StudioTools.tsx'
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
export function Equalizer({
  fx,
  change,
  measure,
  after,
}: {
  fx: Processor
  after?: () => Promise<AudioBuffer>
  measure?: () => Promise<AudioBuffer>
  change: (p: Partial<Processor>) => void
}) {
  const [strength, setStrength] = useState(0.65)
  const [pending, wait] = useState(false)
  const [files, set] = useState<(number[] | undefined)[]>([])
  const [drag, update] = useState<Partial<Processor>>()
  const { frequency = 1000, gain = -3, q = fx.kind === 'linearEq' ? 1 : 0.85, bands } = { ...fx, ...drag }
  const graphic = fx.kind === 'graphicEq' || fx.kind === 'matchEq'
  const values = bands ?? (fx.kind === 'matchEq' ? [0, 1, 2, -1, 0, 1, -1, -2] : [0, 0, -3, 0, 0, 0, 0, 0])
  const x = (hz: number) => (480 * Math.log2(hz / 20)) / Math.log2(900)
  const y = (db: number) => 70 - db * 3.3
  const points = graphic ? values.map((g, i) => [63 * 2 ** i, g]) : [[frequency, gain]]
  const curve = Array.from({ length: 121 }, (_, i) => {
    const f = 20 * 900 ** (i / 120),
      u = clamp(Math.log2(f / 63), 0, 7),
      j = Math.floor(u)
    let g = graphic
      ? values[j] + (u - j) * ((values[j + 1] ?? values[j]) - values[j])
      : gain * Math.exp(-2 * (q * Math.log2(f / frequency)) ** 2)
    if (!graphic && fx.kind !== 'linearEq') {
      // Magnitude of the peaking biquad at the session print rate, at full reduction for dynamic EQ.
      const w = (2 * Math.PI * frequency) / 48000,
        t = (2 * Math.PI * f) / 48000,
        A = 10 ** (gain / 40)
      const a = Math.sin(w) / (2 * q),
        re = (Math.cos(t) - Math.cos(w)) ** 2,
        im = (a * Math.sin(t)) ** 2
      g = 10 * Math.log10((re + im * A * A) / (re + im / (A * A)))
    }
    return i * 4 + ',' + y(g)
  }).join(' ')
  function move(e: React.PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    const hz = Math.round(20 * 900 ** clamp((e.clientX - r.left) / r.width, 0, 1))
    const db = Math.round(10 * clamp((70 - ((e.clientY - r.top) * 140) / r.height) / 3.3, -18, 18)) / 10
    if (graphic) {
      const v = values.slice()
      v[clamp(Math.round(Math.log2(hz / 63)), 0, 7)] = db
      return { bands: v }
    }
    return { frequency: hz, gain: db }
  }
  return (
    <div className="wl-eq">
      <svg
        viewBox="0 0 480 140"
        preserveAspectRatio="none"
        aria-label={w('Equalizer')}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          update(move(e))
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) update(move(e))
        }}
        onPointerCancel={() => update(undefined)}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            change(move(e))
            update(undefined)
          }
        }}
      >
        {[63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((hz) => (
          <g key={hz}>
            <line x1={x(hz)} x2={x(hz)} y1={3} y2={125} stroke="currentColor" opacity=".12" />
            <text x={x(hz)} y={137} textAnchor="middle" fontSize={9} fill="currentColor">
              {hz < 1000 ? hz : hz / 1000 + 'k'}
            </text>
          </g>
        ))}
        {[-12, 0, 12].map((v) => (
          <line key={v} x1={0} x2={480} y1={y(v)} y2={y(v)} stroke="currentColor" opacity={v ? 0.12 : 0.35} />
        ))}
        {files.map(
          (row, i) =>
            row && (
              <polyline
                key={i}
                points={row.map((db, j) => x(63 * 2 ** j) + ',' + Math.min(124, 10 - db * 2.5)).join(' ')}
                stroke={i ? '#db9143' : '#6393bc'}
                strokeWidth={2}
                opacity=".76"
                fill="none"
              />
            ),
        )}
        <polyline points={curve} stroke="currentColor" strokeWidth={2} fill="none" />
        {points.map(([hz, g], i) => (
          <circle key={i} cx={x(hz)} cy={y(g)} r={5} fill="#2985f5">
            <title>{hz + ' Hz · ' + g + ' dB'}</title>
          </circle>
        ))}
      </svg>
      <div className="wl-row">
        {measure && after && fx.kind !== 'matchEq' && (
          <button
            disabled={pending}
            onClick={async () => {
              wait(true)
              try {
                const a = spectrum(await measure()),
                  b = spectrum(await after())
                set([a, b])
              } catch (error) {
                window.alert(String(error))
              } finally {
                wait(false)
              }
            }}
          >
            {pending ? '…' : w('Before', '处理前') + ' / ' + w('After', '处理后')}
          </button>
        )}
        {measure && fx.kind === 'matchEq' && (
          <>
            <button
              disabled={pending}
              onClick={async () => {
                wait(true)
                try {
                  const s = spectrum(await measure())
                  set((old) => [s, old[1]])
                } catch (error) {
                  window.alert(String(error))
                } finally {
                  wait(false)
                }
              }}
            >
              {pending ? '…' : w('Analyze', '分析')}
            </button>
            <label>
              {w('Strength', '强度')} · {Math.round(strength * 100)}%
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={strength}
                onChange={(e) => setStrength(+e.target.value)}
              />
            </label>
          </>
        )}
        {Array.from({ length: fx.kind === 'matchEq' ? 2 : 1 }, (_, i) => (
          <label className="wl-file" key={i}>
            {i ? w('Reference', '参考音频') : w('Spectrum', '频谱')}
            {files[i] ? ' ✓' : ''}
            <input
              hidden
              type="file"
              accept="audio/*"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (!f) return
                try {
                  if (f.size > 64 * 1024 * 1024) throw Error('Use a short reference under 64 MB')
                  const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await f.arrayBuffer())
                  const value = spectrum(b)
                  set((old) => {
                    const next = old.slice()
                    next[i] = value
                    return next
                  })
                } catch (err) {
                  window.alert(String(err))
                }
              }}
            />
          </label>
        ))}
        {fx.kind === 'matchEq' && (
          <button
            disabled={!files[0] || !files[1]}
            onClick={() => change({ bands: matchBands(files[0]!, files[1]!, strength) })}
          >
            {w('Match EQ', '匹配均衡')}
          </button>
        )}
        {drag && <small>{graphic ? drag.bands?.join(' · ') : frequency + ' Hz · ' + gain + ' dB'}</small>}
      </div>
    </div>
  )
}

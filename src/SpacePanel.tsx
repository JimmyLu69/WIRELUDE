import { useEffect, useState } from 'react'
import { translate as tr } from './i18n'
import type { PatchNode } from './patchTypes.ts'
import { reflections, irError } from './effects-space.ts'
import { readMaster, type MasterReadout } from './space-meter.ts'

const color = ['var(--blue)', 'var(--secondary)']
function MasterPanel({ id }: { id: string }) {
  const [meter, set] = useState<MasterReadout>()
  useEffect(() => {
    set(readMaster(id))
    const timer = window.setInterval(() => set(readMaster(id)), 100)
    return () => window.clearInterval(timer)
  }, [id])
  const metrics: [string, keyof MasterReadout, string][] = [
    ['Momentary', 'momentary', 'LUFS'],
    ['Integrated', 'integrated', 'LUFS'],
    ['True peak', 'truePeak', 'dBTP'],
    ['Sample peak', 'samplePeak', 'dBFS'],
    ['Gain reduction', 'reduction', 'dB'],
    ['Latency', 'latency', 'ms'],
  ]
  return (
    <div className="pt-box">
      <b>Master meters</b>
      {metrics.map(([label, key, unit]) => {
        const value = meter?.[key]
        const level = value !== undefined && Number.isFinite(value) ? value.toFixed(1) : '—'
        const width =
          value === undefined
            ? 0
            : Math.max(0, Math.min(1, key === 'reduction' ? value / 18 : 1 + value / 60))
        return (
          <div key={key}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
                fontSize: 11,
              }}
            >
              <span>{tr(label)}</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                {level} {unit}
              </strong>
            </div>
            {key !== 'latency' && (
              <div
                style={{
                  height: 3,
                  background: 'var(--line)',
                  borderRadius: 2,
                  overflow: 'hidden',
                  marginTop: 4,
                }}
              >
                <div
                  style={{
                    width: width * 100 + '%',
                    height: '100%',
                    background: color[Number(key === 'reduction')],
                  }}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function SpacePanel({ node }: { node: PatchNode }) {
  const p = node.params
  if (node.kind === 'mastering') return <MasterPanel key={node.id} id={node.id} />
  if (node.kind === 'convolutionRoom') {
    const channels = node.sample ? [] : [reflections(p, -1), reflections(p, 1)]
    return (
      <div className="pt-box">
        <b>Impulse response</b>
        {node.sample ? (
          <>
            <strong>Custom impulse</strong>
            <small>Clear the sample to restore the modelled room.</small>
          </>
        ) : (
          <>
            <small>Modelled room</small>
            <svg
              viewBox="0 0 224 67"
              style={{ width: '100%', display: 'block' }}
              aria-label="Early reflections"
            >
              <path d="M0 33.5H224 M56 0V67 M112 0V67 M168 0V67" stroke="var(--line)" />
              {channels.map((taps, i) => (
                <path
                  key={i}
                  stroke={color[i]}
                  fill="none"
                  d={taps
                    .filter((t) => t.seconds < 0.1)
                    .map(
                      (t) =>
                        'M' +
                        t.seconds * 2240 +
                        ' 33.5v' +
                        (i ? 1 : -1) * Math.min(32, t.gain * 30 * p.early),
                    )
                    .join(' ')}
                />
              ))}
            </svg>
            <div className="pt-row" style={{ justifyContent: 'space-between' }}>
              <small>0 ms</small>
              <small>50</small>
              <small>100 ms</small>
            </div>
            <small>
              {p.length} × {p.width} × {p.height} m · T60 {p.decay.toFixed(2)} s
            </small>
          </>
        )}
        <small>{tr(irError)}</small>
      </div>
    )
  }
  if (node.kind === 'stereoSpace') {
    const r = 10 + 34 * Math.sqrt(p.distance / 20)
    return (
      <div className="pt-box">
        <b>Stereo space</b>
        <svg viewBox="0 0 224 98" style={{ width: '100%', display: 'block' }} aria-label="Azimuth">
          <g transform="translate(112 49)" fill="none" stroke="var(--line)">
            <circle r="46" />
            <circle r="25" />
            <path d="M-52 0H52M0 -46V46" />
            <path d="M0 -6L5 4H-5Z" fill="var(--ink)" stroke="none" />
            {[-1, 1].map((side, i) => (
              <g key={i} transform={'rotate(' + (p.azimuth + side * p.spread * 0.5) + ')'} stroke={color[i]}>
                <path d={'M0 0V-' + r} strokeDasharray="2 2" />
                <circle cy={-r} r="3.5" fill={color[i]} />
              </g>
            ))}
          </g>
          <g fill="var(--secondary)" fontSize="10" textAnchor="middle">
            <text x="39" y="53">
              −90°
            </text>
            <text x="185" y="53">
              90°
            </text>
          </g>
        </svg>
        <small>
          {p.azimuth}° · {p.elevation}° · {p.distance.toFixed(2)} m
        </small>
      </div>
    )
  }
  return null
}

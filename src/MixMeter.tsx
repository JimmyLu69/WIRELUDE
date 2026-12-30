import { useEffect, useState } from 'react'
import { readMixMeter } from './effects-mix.ts'
import { translate as tr } from './i18n'

// Detector gain in dB, before manual output trim and wet/dry blend.
export function MixMeter({ id, bands }: { id: string; bands: number }) {
  const [levels, update] = useState<number[] | undefined>(undefined)
  useEffect(() => {
    const timer = window.setInterval(() => update(readMixMeter(id)), 60)
    return () => window.clearInterval(timer)
  }, [id])
  return (
    <div style={{ display: 'grid', gap: 6, marginBlock: 8 }}>
      {(bands === 1 ? ['Dynamic EQ'] : ['Low', 'Mid', 'High']).map((name, i) => {
        const v = levels?.[i] ?? 0
        const width = Math.min(50, (Math.abs(v) / 24) * 50)
        return (
          <div
            key={name}
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto minmax(32px,1fr) 68px',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <small>{tr(name)}</small>
            <div
              role="meter"
              aria-label={tr(name)}
              aria-valuemin={-80}
              aria-valuemax={18}
              aria-valuenow={+v.toFixed(2)}
              style={{
                height: 7,
                borderRadius: 3,
                background: 'var(--fill)',
                position: 'relative',
                overflow: 'hidden',
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  left: '50%',
                  width: 1,
                  height: '100%',
                  background: 'var(--secondary)',
                }}
              />
              <span
                style={{
                  position: 'absolute',
                  left: (v < 0 ? 50 - width : 50) + '%',
                  width: width + '%',
                  height: '100%',
                  background: v > 0 ? 'var(--mint)' : 'var(--blue)',
                }}
              />
            </div>
            <small dir="ltr" style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {levels ? (v > 0 ? '+' : '') + v.toFixed(1) + ' dB' : '—'}
            </small>
          </div>
        )
      })}
    </div>
  )
}

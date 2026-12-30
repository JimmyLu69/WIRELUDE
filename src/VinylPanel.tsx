import { useEffect, useState } from 'react'
import type { ToolProps } from './PatchTools.tsx'
import { decks, lockVinyl } from './vinyl.ts'

const checks = [
  [1000, '1×'],
  [500, '½×'],
  [1250, '1.25×'],
  [-1000, 'Reverse'],
  [0, 'Stop platter'],
] as const

export function VinylPanel({ node, playing, set }: Pick<ToolProps, 'node' | 'playing' | 'set'>) {
  const [, tick] = useState(0)
  const [test, choose] = useState<number | null>(null)
  const p = node.params
  const dvs = p.deck >= 3
  const controlled = p.deck === 4
  const active = playing && !node.bypass && !!p.deck
  const deck = active ? decks.get(node.id) : undefined
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => tick((n) => n + 1), 90)
    return () => window.clearInterval(timer)
  }, [active])
  // Test data stays in the selected live inspector. Never serialize it or
  // send it into a second graph, a recording, or an offline bounce.
  useEffect(() => {
    if (!active || !dvs) choose(null)
    else deck?.setTest(test)
  }, [deck, active, dvs, test])
  useEffect(() => () => deck?.setTest(null), [deck])

  const lock = deck?.test === test ? lockVinyl(p, deck) : undefined
  const capture = () => {
    const current = decks.get(node.id)
    if (current?.test !== test) return
    const params = lockVinyl(p, current)
    if (params) set({ params }, 'Lock deck reference')
  }
  const learn = () => set({ params: { ...p, deck: 3 } }, 'Learn DVS reference')
  const status = !deck
    ? node.bypass
      ? 'Bypassed'
      : 'Press Play to measure speed'
    : deck.signal
      ? (deck.speed < 0 ? 'Reverse' : 'Forward') + ' · ' + deck.speed.toFixed(1) + ' Hz'
      : Math.max(deck.left, deck.right) > 0.005
        ? 'Check stereo phase and level'
        : 'Stopped · no signal'
  return (
    <div className="pt-box">
      <b>{dvs ? 'DVS · 1 kHz timecode' : 'Stereo speed'}</b>
      {!dvs && (
        <button type="button" onClick={learn}>
          Use DVS timecode
        </button>
      )}
      {p.deck === 0 ? (
        <small>
          Legacy CV follows signal level. Choose DVS to calibrate a stereo deck or test it without hardware.
        </small>
      ) : (
        <>
          <small role="status">{status}</small>
          {deck && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', alignItems: 'center', gap: 5 }}>
                {(['left', 'right'] as const).map((channel) => (
                  <label key={channel} style={{ display: 'contents' }}>
                    {channel === 'left' ? 'L' : 'R'}
                    <meter
                      aria-label={'Vinyl ' + channel + ' level'}
                      min={0}
                      max={1}
                      value={Math.min(1, deck[channel])}
                      style={{ width: '100%', accentColor: 'var(--blue)' }}
                    />
                  </label>
                ))}
              </div>
              <b style={{ fontVariantNumeric: 'tabular-nums' }}>
                {deck.ratio.toFixed(4)}× · {deck.reference.toFixed(2)} Hz ref
              </b>
            </>
          )}
          {dvs && (
            <label>
              Control
              <input
                type="checkbox"
                checked={controlled}
                disabled={!controlled && !lock}
                onChange={(event) => (event.target.checked ? capture() : learn())}
              />
            </label>
          )}
          <button type="button" disabled={!lock} onClick={capture}>
            {controlled ? 'Recalibrate reference' : 'Lock measured speed'}
          </button>
          <small>
            {dvs
              ? 'Patch stereo timecode into Audio. Let the platter settle, then enable Control. Learn holds 1×. In Control a stopped deck sends 0.0001×.'
              : 'Connect a quadrature tone to Audio. A left-leading tone measures positive in this mode.'}
          </small>
          {dvs && (
            <>
              <b>Test signal</b>
              <small>
                Replaces the live input until you leave this panel. Only the speed signal reaches connected
                controls.
              </small>
              <div className="pt-row" style={{ flexWrap: 'wrap' }}>
                {checks.map(([hz, label]) => (
                  <button
                    key={hz}
                    type="button"
                    aria-pressed={test === hz}
                    disabled={!deck}
                    style={test === hz ? { color: 'var(--blue)', borderColor: 'currentColor' } : undefined}
                    onClick={() => choose(hz)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" disabled={test === null} onClick={() => choose(null)}>
                Use live input
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}

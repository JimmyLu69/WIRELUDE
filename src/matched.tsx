import { useEffect, useState, useRef } from 'react'
import { levelText } from './codec-check.ts'
import { measureMaster } from './space-meter.ts'
import { fingerprint } from './mix-analysis.ts'
import { levels, LoopBank } from './deck.ts'
import { joinLoop, type Engine } from './audio.ts'
export type OpenDeck = (done: () => void) => ReturnType<Engine['openDeck']>
export function MatchedInsert({
  index,
  measure,
  open,
  run,
}: {
  index: number
  measure: (n: number) => Promise<AudioBuffer>
  open: OpenDeck
  run: (fn: () => Promise<void>) => void
}) {
  const [active, select] = useState(-1)
  const [stats, show] = useState<{ meter: string; bands: ReturnType<typeof fingerprint>['bands'] }[]>([])
  const pair = useRef<{ bank: LoopBank; gains: number[] } | undefined>(undefined)
  useEffect(() => () => pair.current?.bank.close(), [])
  async function begin() {
    const io = open(() => {
      select(-1)
      pair.current = undefined
    })
    try {
      await io.ready
      const before = await measure(index)
      if (io.closed) return
      const after = await measure(index + 1)
      if (io.closed) return
      const gains = levels([before, after])
      show([before, after].map((b) => ({ meter: levelText(measureMaster(b)), bands: fingerprint(b).bands })))
      const bank = new LoopBank(io)
      bank.start([joinLoop(before), joinLoop(after)], [gains[0], 0])
      pair.current = { bank, gains }
      select(0)
    } catch (e) {
      io.cancel()
      throw e
    }
  }
  if (active < 0) return <button onClick={() => run(begin)}>A/B · LUFS</button>
  return (
    <>
      {['A', 'B'].map((v, i) => (
        <button
          key={v}
          className={active === i ? 'selected' : ''}
          onClick={() => {
            const x = pair.current
            if (x) {
              x.bank.mix(x.gains.map((g, j) => (i === j ? g : 0)))
              select(i)
            }
          }}
        >
          {v}
        </button>
      ))}
      <button onClick={() => pair.current?.bank.close()}>■</button>
      <div className="wl-match" dir="ltr">
        {stats.map(({ meter, bands }, i) => (
          <small key={i}>
            <b>{'AB'[i]}</b> {meter}
            <span className="wl-energy">
              {bands.map(({ low, high, percent }) => (
                <i
                  key={low}
                  title={low + '–' + high + ' Hz · ' + percent + '%'}
                  style={{ height: 2 + 9 * Math.sqrt(percent) + '%' }}
                />
              ))}
            </span>
          </small>
        ))}
      </div>
    </>
  )
}

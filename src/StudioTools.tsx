import { useEffect, useRef, useState } from 'react'
import { getLanguage, translate } from './i18n.ts'
import { processorNames, type Processor, type Lane } from './production.ts'
import { Minus, ArrowUp, Plus } from 'lucide-react'
export const word = (s: string, cn?: string) => (cn && getLanguage() === 'zh-Hans' ? cn : translate(s))
export const title = (s: string) => word(s[0].toUpperCase() + s.slice(1))
export function Numeric({
  name,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  save,
}: {
  name: string
  value: number
  min?: number
  max?: number
  step?: number
  save: (n: number) => void
}) {
  const [draft, set] = useState(String(value))
  useEffect(() => set(String(value)), [value])
  return (
    <label>
      {name}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={() => {
          const n = step === 1 ? Math.round(Number(draft)) : Number(draft)
          if (!draft || !Number.isFinite(n) || n > max || n < min || n === value) set(String(value))
          else save(n)
        }}
      />
    </label>
  )
}
export function RackTools({
  chain,
  lanes,
  save,
}: {
  chain: Processor[]
  lanes: Lane[]
  save: (c: Processor[]) => void
}) {
  const [kind, set] = useState<Processor['kind']>('equalizer')
  const names = [
    '频谱均衡',
    '共振抑制',
    '瞬态塑形',
    '频段侧链',
    '动态饱和',
    '吉他音箱',
    '频谱冻结',
    '自适应混响',
    '相位对齐',
    '压缩',
    '母带',
  ]
  const caption = (n: Processor['kind']) => word(title(n), names[processorNames.indexOf(n)])
  return (
    <div className="wl-rack">
      <div className="wl-row">
        <select aria-label={word('Effect')} value={kind} onChange={(e) => set(e.target.value as typeof kind)}>
          {processorNames.map((k) => (
            <option key={k} value={k}>
              {caption(k)}
            </option>
          ))}
        </select>
        <button onClick={() => save([...chain, { kind, amount: kind === 'phase' ? 1 : 0.45 }])}>
          <Plus size={13} />
          {word('Add')}
        </button>
      </div>
      {chain.map((fx, i) => {
        const change = (fields: Partial<Processor>) =>
          save(chain.map((x, k) => (i === k ? { ...x, ...fields } : x)))
        return (
          <div className="wl-strip" key={i + fx.kind}>
            <div className="wl-row">
              <button
                className={fx.bypass ? '' : 'selected'}
                aria-pressed={!fx.bypass}
                onClick={() => change({ bypass: !fx.bypass })}
              >
                {caption(fx.kind)}
              </button>
              <button
                title={word('Move up')}
                disabled={!i}
                onClick={() => {
                  const a = chain.slice()
                  a.splice(i, 1)
                  a.splice(i - 1, 0, fx)
                  save(a)
                }}
              >
                <ArrowUp size={13} />
              </button>
              <button title={word('Remove')} onClick={() => save(chain.filter((_, k) => i !== k))}>
                <Minus size={13} />
              </button>
            </div>
            <div className="wl-fields">
              <Numeric name={word('Mix')} value={fx.amount} save={(amount) => change({ amount })} />
              {['equalizer', 'transient', 'saturation', 'amp', 'compressor', 'master'].includes(fx.kind) && (
                <Numeric
                  name={fx.kind === 'compressor' ? word('Threshold') : 'dB'}
                  min={-18}
                  max={18}
                  value={
                    fx.gain ??
                    ({ equalizer: -3, compressor: -15, master: 1 } as Record<string, number>)[fx.kind] ??
                    6
                  }
                  save={(gain) => change({ gain })}
                />
              )}
              {['equalizer', 'amp', 'sidechain'].includes(fx.kind) && (
                <Numeric
                  name="Hz"
                  min={20}
                  max={18000}
                  step={1}
                  value={fx.frequency ?? (fx.kind === 'equalizer' ? 1000 : 130)}
                  save={(frequency) => change({ frequency })}
                />
              )}
              {fx.kind === 'amp' && (
                <Numeric
                  name={word('Mic angle', '话筒偏轴')}
                  value={fx.mic ?? 0.35}
                  save={(mic) => change({ mic })}
                />
              )}
              {fx.kind === 'amp' && (
                <select
                  value={fx.cabinet ?? 'open'}
                  onChange={(e) => change({ cabinet: e.target.value as Processor['cabinet'] })}
                >
                  {['open', 'closed', 'bright'].map((n) => (
                    <option key={n} value={n}>
                      {title(n)}
                    </option>
                  ))}
                </select>
              )}
              {fx.kind === 'freeze' && (
                <Numeric
                  name={word('Hold at (s)', '冻结秒数')}
                  value={fx.at ?? 0.1}
                  max={300}
                  save={(at) => change({ at })}
                />
              )}
              {['sidechain', 'phase', 'compressor'].includes(fx.kind) && (
                <select
                  aria-label={word('Sidechain')}
                  value={fx.key ?? ''}
                  onChange={(e) =>
                    change({ key: e.target.value || undefined, delay: undefined, invert: undefined })
                  }
                >
                  <option value="">{word('Self', '自身')}</option>
                  {lanes.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              )}
              {fx.kind === 'phase' && !fx.key && (
                <>
                  <Numeric
                    name="ms"
                    value={fx.delay ?? 0}
                    min={-50}
                    max={50}
                    save={(delay) => change({ delay })}
                  />
                  <button onClick={() => change({ invert: !fx.invert })}>{fx.invert ? '− Ø' : '+ Ø'}</button>
                </>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
export function TakeRecorder({ done, fail }: { done: (b: Blob) => void; fail: (s: string) => void }) {
  const active = useRef<MediaRecorder | null>(null)
  const [recording, set] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      active.current?.stream.getTracks().forEach((t) => t.stop())
    }
  }, [])
  return (
    <button
      className={recording ? 'danger' : ''}
      onClick={async () => {
        if (active.current) {
          active.current.stop()
          return
        }
        let stream: MediaStream | undefined
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false },
          })
          if (!mounted.current || active.current) {
            stream.getTracks().forEach((t) => t.stop())
            return
          }
          const rec = new MediaRecorder(stream),
            parts: Blob[] = []
          rec.ondataavailable = (e) => parts.push(e.data)
          rec.onstop = () => {
            rec.stream.getTracks().forEach((t) => t.stop())
            active.current = null
            if (mounted.current) {
              set(false)
              done(new Blob(parts, { type: rec.mimeType }))
            }
          }
          rec.start()
          active.current = rec
          set(true)
        } catch (e) {
          stream?.getTracks().forEach((t) => t.stop())
          fail(String(e))
        }
      }}
    >
      {recording ? word('Stop recording') : word('Record take', '录一遍')}
    </button>
  )
}

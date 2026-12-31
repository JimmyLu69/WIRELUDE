import { useState, useEffect } from 'react'
import type { DeskProps } from './Director.tsx'
import { word as w } from './StudioTools.tsx'
import { renderSong } from './song-render.ts'
import { levels, rangeLoop } from './deck.ts'
import { ballot, voteSchema, type Vote } from './preference.ts'
import { measureMaster } from './space-meter.ts'
import { download } from './util.ts'

export function blindPair(a: AudioBuffer, b: AudioBuffer, offset: number) {
  const n = Math.min(12, a.duration, b.duration - offset)
  if (n < 0.5) throw Error('Choose at least half a second of material')
  const pair = [rangeLoop(a, 0, n), rangeLoop(b, offset, offset + n)]
  const gains = levels(pair)
  for (const [j, buf] of pair.entries())
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const x = buf.getChannelData(c)
      for (let i = 0; i < x.length; i++) x[i] *= gains[j]
    }
  const target = measureMaster(pair[0]).integrated
  return { pair, target, swap: crypto.getRandomValues(new Uint8Array(1))[0] & 1 }
}
export function ReferenceTrial({
  p,
  listen,
  run,
  source,
}: Pick<DeskProps, 'p' | 'listen' | 'run'> & { source: AudioBuffer }) {
  const [id, setId] = useState(''),
    [start, seek] = useState(0)
  const [pair, setPair] = useState<ReturnType<typeof blindPair>>()
  useEffect(() => {
    setPair(undefined)
  }, [source, id, p])
  const [heard, mark] = useState(0),
    [reveal, show] = useState(false)
  const [votes, save] = useState<Vote[]>([])
  const [rating, rate] = useState<number[]>(Array(10).fill(0))
  const [listener, identify] = useState(''),
    [piece, label] = useState('')
  const labels = [
    w('Melody', '旋律'),
    w('Groove', '律动'),
    w('Timbre', '音色'),
    w('Space', '空间'),
    w('Expression', '表现力'),
  ]
  const record = (choice: number) => {
    if (!pair || heard !== 3 || reveal || rating.includes(0)) return
    const v = voteSchema.parse({
      id: crypto.randomUUID(),
      at: Date.now(),
      role: 'Performer',
      goal: 'natural',
      original: rating.slice(5 * pair.swap, 5 * pair.swap + 5),
      draft: rating.slice(5 * (1 - pair.swap), 5 * (1 - pair.swap) + 5),
      note: 'Reference vs lane',
      listener: listener || undefined,
      piece: piece || undefined,
      matchLufs: pair.target,
      choice: choice < 0 ? 'tie' : choice === pair.swap ? 'original' : 'draft',
    })
    save([...votes.slice(-499), v])
    show(true)
  }
  return (
    <details className="wl-reading">
      <summary>
        {w('Blind listening', '盲听')} · {w('Reference audio', '参考音频')} / {w('Track', '轨道')}
      </summary>
      <div className="wl-row">
        <select
          aria-label={w('Track', '轨道')}
          value={id}
          onChange={(e) => {
            setId(e.target.value)
            setPair(undefined)
          }}
        >
          <option value="">{w('Master', '主输出')}</option>
          {p.production?.timeline?.lanes.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <label>
          {w('Start', '起点')} (s){' '}
          <input
            type="number"
            min={0}
            max={1200}
            value={start}
            onChange={(e) => {
              seek(Math.max(0, +e.target.value))
              setPair(undefined)
            }}
          />
        </label>
        <button
          onClick={() =>
            run(async () => {
              const b = await renderSong(p, { lane: id || undefined })
              const a = new AudioBuffer({
                sampleRate: source.sampleRate,
                length: Math.min(source.length, Math.ceil(source.sampleRate * 12)),
                numberOfChannels: 2,
              })
              for (let c = 0; c < 2; c++)
                a.getChannelData(c).set(
                  source.getChannelData(Math.min(c, source.numberOfChannels - 1)).subarray(0, a.length),
                )
              setPair(blindPair(a, b, start))
              show(false)
              mark(0)
              rate(Array(10).fill(0))
            })
          }
        >
          {w('Match loudness', '匹配响度')} · A/B
        </button>
      </div>
      {pair && (
        <>
          <small>
            {pair.target.toFixed(1)} LUFS ·{' '}
            {w(
              'Listen to both versions, then rate each from 1 to 5.',
              '先听完两个版本，再分别打 1 到 5 分。',
            )}
          </small>
          {[0, 1].map((i) => (
            <div className="wl-row" key={i}>
              <button
                onClick={() => {
                  listen(pair.pair[i ^ pair.swap])
                  mark((v) => v | (1 << i))
                }}
              >
                {i ? 'B' : 'A'} {heard & (1 << i) ? '✓' : ''}
              </button>
              {labels.map((text, k) => (
                <label key={k}>
                  {text}
                  <select
                    disabled={reveal}
                    value={rating[5 * i + k]}
                    onChange={(e) => {
                      const a = rating.slice()
                      a[5 * i + k] = +e.target.value
                      rate(a)
                    }}
                  >
                    {[0, 1, 2, 3, 4, 5].map((v) => (
                      <option key={v} value={v}>
                        {v || '—'}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ))}
          <div className="wl-row">
            <input
              placeholder={w('Listener ID', '听众代号')}
              value={listener}
              maxLength={48}
              onChange={(e) => identify(e.target.value.replace(/[^a-z0-9_-]/gi, ''))}
            />
            <input
              placeholder={w('Piece ID', '作品代号')}
              value={piece}
              maxLength={48}
              onChange={(e) => label(e.target.value.replace(/[^a-z0-9_-]/gi, ''))}
            />
            {[0, 1, -1].map((i) => (
              <button
                key={i}
                disabled={heard !== 3 || rating.includes(0) || reveal}
                onClick={() => record(i)}
              >
                {i < 0 ? w('Tie', '平局') : i ? 'B' : 'A'}
              </button>
            ))}
            {reveal && (
              <strong>
                {w('Reference', '参考')} · {pair.swap ? 'B' : 'A'}
              </strong>
            )}
          </div>
        </>
      )}
      {!!votes.length && (
        <button
          onClick={() =>
            download(
              new Blob([JSON.stringify(ballot.parse({ schema: 'wirelude-listening/1', votes }))]),
              'reference-votes.json',
            )
          }
        >
          {w('Export', '导出')} · {votes.length}
        </button>
      )}
    </details>
  )
}

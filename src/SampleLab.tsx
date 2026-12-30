import { useEffect, useState, useRef } from 'react'
import { storeSample, decodeSample } from './samples.ts'
import { analyzeBlocks, blockEdges, blocks, remap } from './slices.ts'
import type { PatchNode } from './patchTypes.ts'
import { clamp, steps, msg } from './util.ts'
import { encodeWav } from './audio.ts'
import { referenceFilterDb } from './effects-filters.ts'
import { BeatAnalysis, cutMime, insertSection } from './BeatAnalysis.tsx'

type Props = {
  node: PatchNode
  set: (change: Partial<PatchNode>, label?: string) => void
  notify: (s: string) => void
}
export function SampleLab({ node: n, set, notify }: Props) {
  const [sample, buffer] = useState<AudioBuffer>()
  const [wave, shape] = useState<number[]>([])
  const anchor = useRef(0)
  const [cursor, pick] = useState(0)
  const [zoom, zoomTo] = useState(false)
  const [view, region] = useState([0, 1])
  const p = n.params
  useEffect(() => {
    let active = true
    if (n.sample)
      decodeSample(new OfflineAudioContext(2, 1, 48000), n.sample)
        .then((buf) => {
          if (!active) return
          buffer(buf)
          const data = buf.getChannelData(0)
          shape(
            steps(224).map((i) => {
              let peak = 0
              const end = ((i + 1) * data.length) / 224
              for (
                let j = Math.floor((i * data.length) / 224);
                j < end;
                j += Math.max(1, Math.floor(data.length / 400000))
              )
                peak = Math.max(peak, Math.abs(data[j]))
              return peak
            }),
          )
        })
        .catch((e) => notify(msg(e)))
    return () => {
      active = false
    }
  }, [n.sample, notify])
  if (!sample || !n.sample) return null
  const remix = n.kind === 'beatBloks'
  const pattern = remix ? blocks(n) : []
  const edges = blockEdges(n)
  const change = (params: Record<string, number>) =>
    set(
      {
        params: { ...p, ...params },
        ...(remix && ('start' in params || 'length' in params) ? { pattern: [] } : {}),
      },
      'Trim sample',
    )
  const index = Math.min(cursor, Math.max(0, pattern.length - 1))
  function sequence(next: number[], at = index) {
    if (next.length > 128) return notify('Use up to 128 blocks.')
    pick(Math.max(0, at))
    set({ text: next.join(' ') }, 'Arrange blocks')
  }
  function append(i: number) {
    set({ text: [...(n.text ? pattern : []), i].slice(-128).join(' ') }, 'Add block')
  }
  return (
    <div className="pt-box">
      <small>
        {(sample.duration * p.start).toFixed(2)} –{' '}
        {(sample.duration * Math.min(1, p.start + p.length)).toFixed(2)} s · drag to select
      </small>
      <svg
        className="pt-plot"
        style={{ touchAction: 'none' }}
        viewBox={view[0] * 224 + ' 0 ' + view[1] * 224 + ' 70'}
        preserveAspectRatio="none"
        aria-label="Select source region"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          const r = e.currentTarget.getBoundingClientRect()
          anchor.current = clamp(view[0] + (view[1] * (e.clientX - r.left)) / r.width, 0, 0.999)
        }}
        onPointerUp={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const stop = clamp(view[0] + (view[1] * (e.clientX - r.left)) / r.width, 0, 1)
          change({
            start: Math.min(anchor.current, stop),
            length: Math.max(0.001, Math.abs(stop - anchor.current)),
          })
        }}
      >
        <rect x={p.start * 224} y="0" width={p.length * 224} height="70" fill="var(--tint)" />
        {wave.map((h, i) => (
          <path key={i} d={'M' + i + ' ' + (35 - h * 34) + 'v' + Math.max(1, h * 68)} stroke="var(--blue)" />
        ))}
        {remix &&
          steps(p.count).map((i) => (
            <path
              key={i}
              d={'M' + 224 * (p.start + edges[i] * Math.min(1 - p.start, p.length)) + ' 0v70'}
              stroke="var(--dim)"
            />
          ))}
      </svg>
      <div className="pt-row">
        <button
          onClick={() => {
            region(zoom ? [0, 1] : [p.start, Math.min(p.length, 1 - p.start)])
            zoomTo(!zoom)
          }}
        >
          {zoom ? 'Zoom out' : 'Zoom cut'}
        </button>
        <button disabled={p.bars <= 1} onClick={() => change({ bars: Math.max(1, Math.floor(p.bars / 2)) })}>
          ½ bars
        </button>
        <button disabled={p.bars >= 16} onClick={() => change({ bars: Math.min(16, p.bars * 2) })}>
          2× bars
        </button>
      </div>
      <div className="pt-row">
        <button onClick={() => change({ start: 0, length: 1 })}>Full</button>
        <button onClick={() => change({ speed: clamp(p.speed * 0.5, 0.25, 4) })}>½×</button>
        <button onClick={() => change({ speed: clamp(p.speed * 2, 0.25, 4) })}>2×</button>
        <button
          onClick={async () => {
            try {
              const audio = remap(new OfflineAudioContext(2, 1, 48000), n, sample)
              await storeSample('Cut ' + new Date().toLocaleTimeString(), encodeWav(audio))
              notify('Saved the edited source to the sample library, before speed or tempo changes.')
            } catch (e) {
              notify(msg(e))
            }
          }}
        >
          Save cut
        </button>
      </div>
      {remix && (
        <>
          <BeatAnalysis
            key={n.sample + '-' + p.start + '-' + p.length + '-' + p.bars + '-' + p.meter}
            node={n}
            sample={sample}
            index={index}
            pick={pick}
            set={set}
            notify={notify}
          />
          <div className="pt-row">
            <button
              onClick={() => {
                try {
                  const pattern = analyzeBlocks(n, sample)
                  set({ pattern, text: '', params: { ...p, count: pattern.length } }, 'Slice on attacks')
                } catch (e) {
                  notify(msg(e))
                }
              }}
            >
              Find attacks
            </button>
            <button onClick={() => set({ pattern: [] }, 'Use equal regions')}>Equal cuts</button>
          </div>
          <div className="pt-slices">
            {steps(p.count).map((i) => (
              <button key={i} onClick={(e) => append((i + 1) * (e.shiftKey ? -1 : 1))}>
                {i + 1}
              </button>
            ))}
          </div>
          <small>Shift-click a slice to reverse it.</small>
          <div style={{ display: 'flex', gap: 4, overflow: 'auto', paddingBottom: 3 }}>
            {pattern.map((block, i) => (
              <button
                key={i}
                aria-label={'Remix position ' + (i + 1)}
                aria-pressed={index === i}
                style={{ flex: 'none', color: index === i ? 'var(--mint)' : 'inherit' }}
                onClick={() => pick(i)}
                draggable
                onDragStart={(e) => {
                  e.stopPropagation()
                  e.dataTransfer.setData('text/x-wirelude-slice', String(i))
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  const cut = e.dataTransfer.getData(cutMime)
                  if (cut) {
                    try {
                      insertSection(n, JSON.parse(cut), i, set, pick)
                    } catch (err) {
                      notify(msg(err))
                    }
                    return
                  }
                  const raw = e.dataTransfer.getData('text/x-wirelude-slice')
                  if (!/^\d+$/.test(raw) || +raw >= pattern.length) return
                  const moved = pattern.slice()
                  moved.splice(i, 0, ...moved.splice(+raw, 1))
                  sequence(moved, i)
                }}
              >
                {block || '–'}
              </button>
            ))}
          </div>
          <div className="pt-row">
            <button onClick={() => sequence(pattern.map((b, i) => (index === i ? -b : b)))}>Flip</button>
            <button
              onClick={() =>
                sequence([...pattern.slice(0, index), pattern[index], ...pattern.slice(index)], index + 1)
              }
            >
              Copy
            </button>
            <button
              onClick={() =>
                sequence(pattern.length > 1 ? pattern.filter((_, i) => index !== i) : [0], index - 1)
              }
            >
              Remove
            </button>
          </div>
          <small>Drag a remix block to reorder. The selected block can be reversed, copied or removed.</small>
          <textarea
            rows={3}
            key={n.text}
            aria-label="Remix blocks"
            defaultValue={pattern.join(' ')}
            onBlur={(e) => {
              if (e.target.value !== pattern.join(' ')) set({ text: e.target.value })
            }}
          />
          <div className="pt-row">
            <button onClick={() => append(0)}>Rest</button>
            <button onClick={() => set({ text: pattern.slice(0, -1).join(' ') })}>Back</button>
            <button onClick={() => set({ text: '' })}>Reset</button>
          </div>
        </>
      )}
    </div>
  )
}

export function FilterResponse({ node }: { node: PatchNode }) {
  const [curve, set] = useState('')
  useEffect(() => {
    const p = node.params
    const ctx = new OfflineAudioContext(2, 1, 48000)
    const f = Float32Array.from({ length: 224 }, (_, i) => 20 * 1000 ** (i / 223))
    const db = new Float32Array(f.length)
    const mag = new Float32Array(f.length),
      phase = new Float32Array(f.length)
    function band(type: BiquadFilterType, frequency: number, q: number, gain = 0) {
      const node = ctx.createBiquadFilter()
      node.type = type
      node.frequency.value = frequency
      node.Q.value = q
      node.gain.value = gain
      node.getFrequencyResponse(f, mag, phase)
      mag.forEach((v, i) => (db[i] += 20 * Math.log10(Math.max(0.00001, v))))
    }
    if (p.mode && ['basicEq', 'biquad', 'butterworth'].includes(node.kind)) {
      f.forEach((hz, i) => (db[i] = referenceFilterDb(node, hz, ctx.sampleRate)))
    } else if (node.kind === 'biquad')
      band(
        (
          ['lowpass', 'highpass', 'bandpass', 'notch', 'peaking', 'lowshelf', 'highshelf', 'allpass'] as const
        )[p.type],
        p.frequency,
        p.q,
        p.gain,
      )
    else if (node.kind === 'butterworth')
      for (const q of [0.5411961, 1.306563])
        band(p.type ? 'highpass' : 'lowpass', p.cutoff, 20 * Math.log10(q))
    else if (node.kind === 'eq')
      for (const k of ['Low', 'Mid', 'High']) band('peaking', p[k + 'Freq'], p[k + 'Q'], p[k + 'Gain'])
    else {
      band('lowshelf', 185, 0.8, p.low)
      band('peaking', 1050, 0.8, p.mid)
      band('highshelf', 5400, 0.8, p.high)
    }
    set([...db].map((v, i) => i + ',' + clamp(32 - v * 1.5, 0, 95)).join(' '))
  }, [node])
  return (
    <div className="pt-box">
      <b>Filter response</b>
      <svg className="pt-plot" viewBox="0 0 224 96">
        <path d="M0 32H224 M75 0V96 M150 0V96" stroke="var(--rail)" />
        <polyline points={curve} stroke="var(--blue)" strokeWidth={1.6} fill="none" />
      </svg>
      <div className="pt-row">
        <small>20 Hz</small>
        <small>200</small>
        <small>2k</small>
        <small>20k</small>
      </div>
    </div>
  )
}

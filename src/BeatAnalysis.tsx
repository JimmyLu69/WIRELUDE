import { useEffect, useMemo, useRef, useState } from 'react'
import type { PatchNode } from './patchTypes.ts'
import {
  beatAnalysis,
  arrangement,
  firstSaved,
  savedCuts,
  saveCut,
  waveform,
  layers,
  type Cut,
  type Layer,
} from './beatAnalysis.ts'
import { blocks, blockEdges, remap } from './slices.ts'
import { storeSample } from './samples.ts'
import { encodeWav } from './audio.ts'
import { cutAudio } from './media-kit.ts'
import { msg } from './util.ts'

type Props = {
  node: PatchNode
  sample: AudioBuffer
  index: number
  pick: (i: number) => void
  notify: (message: string) => void
  set: (v: Partial<PatchNode>, label?: string) => void
}
export const cutMime = 'text/x-wirelude-section'
const seconds = (n: number) => n.toFixed(3)
const palette = ['var(--lead)', 'var(--pad)', 'var(--blue)', 'var(--drums)', 'var(--warning)']
export function insertSection(node: PatchNode, cut: Cut, at: number, set: Props['set'], pick: Props['pick']) {
  const { id, slots } = saveCut(node, cut)
  const row = blocks(node)
  if (row.length >= 128) throw Error('Use up to 128 blocks.')
  const i = Math.min(at, row.length)
  row.splice(i, 0, id)
  set({ slots, text: row.join(' ') }, 'Insert source region')
  pick(i)
}

function Wave({ source, region }: { source: AudioBuffer; region: Cut }) {
  const peaks = useMemo(() => waveform(source, region), [source, region.start, region.end])
  return (
    <svg
      viewBox="0 0 300 50"
      preserveAspectRatio="none"
      style={{ width: '100%', height: '100%', display: 'block' }}
      aria-hidden="true"
    >
      <path
        d={peaks.map((x, i) => 'M' + i + ' ' + (25 - 24 * x) + 'v' + Math.max(0.5, 48 * x)).join(' ')}
        stroke="var(--pad)"
      />
    </svg>
  )
}
export function BeatAnalysis({ node, sample, notify, set, index, pick }: Props) {
  const p = node.params
  const meter = p.meter ?? 4
  const analysis = useMemo(
    () => beatAnalysis(sample, p.start, p.length, p.bars, meter),
    [sample, p.start, p.length, p.bars, meter],
  )
  const source = { start: p.start, end: Math.min(1, p.start + p.length) }
  const [view, zoom] = useState<Cut>()
  const [selected, select] = useState<{ cut: Cut; label: string }>()
  const [playing, show] = useState('')
  const cursor = useRef<HTMLSpanElement>(null)
  const timer = useRef(0)
  const held = useRef<{ ctx: AudioContext; src: AudioBufferSourceNode } | undefined>(undefined)
  const visible = view ?? source
  const span = visible.end - visible.start
  const active = selected?.cut ?? analysis.Beats[0]
  const label = selected?.label ?? 'Beat 1'
  const sections = savedCuts(node)
  const order = blocks(node)
  const plan = arrangement(node, sample, order, blockEdges(node))
  function stop() {
    window.cancelAnimationFrame(timer.current)
    const prev = held.current
    held.current = undefined
    if (prev) {
      prev.src.onended = null
      prev.src.disconnect()
      void prev.ctx.close()
    }
    show('')
  }
  useEffect(() => () => stop(), [sample, node.text, p.reverse])
  async function preview(kind: 'Region' | 'Remix', from = 0) {
    stop()
    try {
      const ctx = new AudioContext()
      const src = ctx.createBufferSource()
      held.current = { ctx, src }
      const region = kind === 'Region'
      src.buffer = region ? sample : remap(ctx, node, sample)
      const at = region ? active.start * sample.duration : from * src.buffer.duration
      const length = region ? (active.end - active.start) * sample.duration : src.buffer.duration - at
      const amp = ctx.createGain()
      amp.gain.value = 0
      src.connect(amp).connect(ctx.destination)
      show(kind)
      await ctx.resume()
      if (held.current?.src !== src) return
      const t = ctx.currentTime
      const fade = Math.min(0.005, length / 3)
      amp.gain.setValueAtTime(0, t)
      amp.gain.linearRampToValueAtTime(Math.min(0.35, p.level), t + fade)
      amp.gain.setValueAtTime(Math.min(0.35, p.level), t + length - fade)
      amp.gain.linearRampToValueAtTime(0, t + length)
      src.onended = stop
      src.start(t, at, length)
      function advance() {
        if (!cursor.current || held.current?.src !== src) return
        const x = (at + ctx.currentTime - t) / src.buffer!.duration
        const pos = region ? (x - visible.start) / span : x
        cursor.current.style.left = 100 * Math.max(0, Math.min(1, pos)) + '%'
        timer.current = window.requestAnimationFrame(advance)
      }
      timer.current = window.requestAnimationFrame(advance)
    } catch (e) {
      stop()
      notify(msg(e))
    }
  }
  function choose(cut: Cut, label: string, extend = false) {
    stop()
    select({
      cut: extend ? { start: Math.min(active.start, cut.start), end: Math.max(active.end, cut.end) } : cut,
      label: extend ? 'Range' : label,
    })
  }
  function insert(at: number) {
    try {
      insertSection(node, active, at, set, pick)
    } catch (e) {
      notify(msg(e))
    }
  }
  function lane(key: Layer, i: number) {
    const cuts = analysis[key]
    return (
      <div
        key={key}
        style={{ display: 'grid', gridTemplateColumns: '55px minmax(0,1fr)', alignItems: 'center', gap: 4 }}
      >
        <small style={{ color: palette[i] }}>{key}</small>
        <div
          role="group"
          aria-label={key}
          style={{ height: 22, position: 'relative', overflow: 'hidden', background: 'var(--fill)' }}
        >
          {cuts.map((cut, j) => {
            if (cut.start >= visible.end || cut.end <= visible.start) return null
            const l = Math.max(0, (cut.start - visible.start) / span)
            const w = Math.min(1, (cut.end - visible.start) / span) - l
            const name = key.slice(0, -1) + ' ' + (j + 1)
            const on = Math.abs(cut.start - active.start) < 1e-7 && Math.abs(cut.end - active.end) < 1e-7
            return (
              <button
                key={j}
                title={name + ' · ' + seconds((cut.end - cut.start) * sample.duration) + ' s'}
                aria-label={name}
                aria-pressed={on}
                style={{
                  position: 'absolute',
                  left: 100 * l + '%',
                  width: 100 * w + '%',
                  top: 0,
                  height: '100%',
                  borderRadius: 0,
                  border: 0,
                  borderRight: '1px solid var(--panel)',
                  padding: 0,
                  minWidth: 0,
                  minHeight: 0,
                  overflow: 'hidden',
                  fontSize: 10,
                  background:
                    'color-mix(in srgb,' + palette[i] + ' ' + (on ? 42 : j % 2 ? 19 : 9) + '%,transparent)',
                  color: 'var(--ink)',
                }}
                onClick={(e) => choose(cut, name, e.shiftKey)}
                draggable
                onDragStart={(e) => {
                  e.stopPropagation()
                  e.dataTransfer.setData(cutMime, JSON.stringify(cut))
                }}
              >
                {w > 0.09 ? j + 1 : ''}
              </button>
            )
          })}
        </div>
      </div>
    )
  }
  const at = (t: number) => Math.max(0, Math.min(1, (t - visible.start) / span))
  const playhead = (
    <span
      ref={cursor}
      aria-hidden="true"
      style={{
        position: 'absolute',
        pointerEvents: 'none',
        top: 0,
        bottom: 0,
        width: 2,
        background: 'var(--ink)',
      }}
    />
  )
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Source map</b>
        <small>
          {p.bars} bars · {meter} beats/bar
        </small>
      </div>
      <small>
        Set Bars to the length of the source. Beats snap to nearby attacks. Shift-click to extend a range.
      </small>
      <div style={{ display: 'grid', gap: 2 }}>
        <div style={{ marginLeft: 59, height: 50, position: 'relative', background: 'var(--fill)' }}>
          <Wave source={sample} region={visible} />
          <div
            style={{
              position: 'absolute',
              insetBlock: 0,
              left: at(active.start) * 100 + '%',
              width: (at(active.end) - at(active.start)) * 100 + '%',
              background: 'var(--tint)',
            }}
          />
          {playing === 'Region' && playhead}
        </div>
        {layers.map(lane)}
      </div>
      <div className="pt-row">
        <b>Remix · {seconds(plan.frames / sample.sampleRate)} s</b>
        <button onClick={() => (playing ? stop() : void preview('Remix'))}>
          {playing ? 'Stop audio' : 'Hear remix'}
        </button>
      </div>
      <div
        role="group"
        aria-label="Remix waveform"
        style={{ position: 'relative', display: 'flex', height: 54, overflow: 'hidden' }}
      >
        {(p.reverse ? [...plan.pieces].reverse() : plan.pieces).map(({ start, end, size, index: id }, i) => {
          const pos = p.reverse ? order.length - i - 1 : i
          return (
            <button
              key={i}
              aria-label={'Hear from block ' + (pos + 1)}
              aria-pressed={pos === index}
              draggable
              onDragStart={(e) => {
                e.stopPropagation()
                e.dataTransfer.setData('text/x-wirelude-slice', String(pos))
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                const cut = e.dataTransfer.getData(cutMime)
                const raw = e.dataTransfer.getData('text/x-wirelude-slice')
                if (cut) {
                  const r = e.currentTarget.getBoundingClientRect()
                  const after = e.clientX > r.left + r.width / 2 !== !!p.reverse
                  try {
                    insertSection(node, JSON.parse(cut), pos + Number(after), set, pick)
                  } catch (err) {
                    notify(msg(err))
                  }
                } else if (/^\d+$/.test(raw) && +raw < order.length) {
                  const next = order.slice()
                  next.splice(pos, 0, ...next.splice(+raw, 1))
                  set({ text: next.join(' ') }, 'Move remix region')
                  pick(pos)
                }
              }}
              onClick={() => {
                pick(pos)
                const part = plan.pieces[pos]
                void preview('Remix', (p.reverse ? plan.frames - part.at - part.size : part.at) / plan.frames)
              }}
              style={{
                background: pos === index ? 'var(--tint)' : 'var(--fill)',
                flex: size,
                minWidth: 0,
                borderRadius: 0,
                padding: 0,
                border: 0,
                borderRight: '1px solid var(--line)',
                transform: id < 0 !== !!p.reverse ? 'scaleX(-1)' : undefined,
              }}
            >
              {!!id && (
                <Wave source={sample} region={{ start: start / sample.length, end: end / sample.length }} />
              )}
            </button>
          )
        })}
        {playing === 'Remix' && playhead}
      </div>
      <small>
        {plan.scaled
          ? 'Long remix compressed to fit the memory limit.'
          : plan.native
            ? 'Original region lengths.'
            : 'Equal slots, synced to Bars.'}{' '}
        Drag regions onto this waveform. Drag blocks to reorder, or click a block to listen from there.
      </small>
      <div className="pt-row">
        <b>{label}</b>
        <small>
          {seconds(active.start * sample.duration)}–{seconds(active.end * sample.duration)} s
        </small>
        <button onClick={() => zoom(view ? undefined : active)}>{view ? 'Show all' : 'Focus'}</button>
      </div>
      <div className="pt-row">
        <select
          aria-label="Select exact source region"
          value=""
          onChange={(e) => {
            const [layer, i] = e.target.value.split('-')
            const cut = analysis[layer as Layer][+i]
            choose(cut, layer.slice(0, -1) + ' ' + (+i + 1))
            zoom(undefined)
          }}
        >
          <option disabled value="">
            Pick by time
          </option>
          {layers.map((key) => (
            <optgroup key={key} label={key}>
              {analysis[key].map((c, i) => (
                <option key={i} value={key + '-' + i}>
                  {key.slice(0, -1)} {i + 1} · {seconds(c.start * sample.duration)} s
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button
          onClick={() => {
            try {
              const { id, slots } = saveCut(node, active)
              set({ slots, text: String(id) }, 'Start remix from region')
              pick(0)
            } catch (e) {
              notify(msg(e))
            }
          }}
        >
          Start remix
        </button>
      </div>
      <div className="pt-row">
        <button onClick={() => (playing ? stop() : void preview('Region'))}>
          {playing ? 'Stop preview' : 'Hear region'}
        </button>
        <button onClick={() => insert(index)}>Insert</button>
        <button onClick={() => insert(order.length)}>Append</button>
      </div>
      <div className="pt-row">
        <button
          onClick={() => {
            try {
              const { slots, id } = saveCut(node, active)
              set({ slots }, 'Pin region')
              notify('Pinned region ' + id)
            } catch (e) {
              notify(msg(e))
            }
          }}
        >
          Pin region
        </button>
        <button
          onClick={async () => {
            try {
              const buf = cutAudio(
                new OfflineAudioContext(2, 1, sample.sampleRate),
                sample,
                active.start,
                active.end - active.start,
              )
              await storeSample(
                label + ' · ' + seconds(active.start * sample.duration) + ' s',
                encodeWav(buf),
              )
              notify('Region saved to the sample library.')
            } catch (e) {
              notify(msg(e))
            }
          }}
        >
          Save region
        </button>
      </div>
      {sections.length > 0 && (
        <div className="pt-slices">
          {sections.map((c, i) => (
            <button
              key={i}
              aria-label={'Pinned region ' + (firstSaved + i)}
              title={seconds((c.end - c.start) * sample.duration) + ' s'}
              draggable
              onDragStart={(e) => {
                e.stopPropagation()
                e.dataTransfer.setData(cutMime, JSON.stringify(c))
              }}
              onClick={() => {
                choose(c, 'Region ' + (i + firstSaved))
                zoom(c.start < source.start || c.end > source.end ? c : undefined)
              }}
            >
              {firstSaved + i}
            </button>
          ))}
        </div>
      )}
      {sections.some((_, i) => !order.some((x) => Math.abs(x) === i + firstSaved)) && (
        <button
          onClick={() => {
            const keep = new Map<number, number>()
            const items = node.slots![0].filter((_, i) => {
              if (!order.some((x) => Math.abs(x) === i + firstSaved)) return false
              keep.set(i + firstSaved, keep.size + firstSaved)
              return true
            })
            const text = order.map((x) => Math.sign(x) * (keep.get(Math.abs(x)) ?? Math.abs(x))).join(' ')
            set(
              { slots: [items.map((n, pitch) => ({ ...n, pitch })), ...node.slots!.slice(1)], text },
              'Clear unused source regions',
            )
          }}
        >
          Clear unused pins
        </button>
      )}
    </div>
  )
}

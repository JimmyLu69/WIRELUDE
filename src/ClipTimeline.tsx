import { translate as tr } from './i18n'
import { useEffect, useRef, useState, type PointerEvent as Pointer } from 'react'
import { createPortal } from 'react-dom'
import type { AudioClip as Clip, PatchNode } from './patchTypes.ts'
import { decodeSample, listSamples, storeSample, type Sample } from './samples.ts'
import { clamp } from './events-kit.ts'

type Props = {
  node: PatchNode
  set: (change: Partial<PatchNode>, reason?: string) => void
  span: number
}
type Mode = 'move' | 'left' | 'right' | 'place'
type Gesture = {
  pointer: number
  mode: Mode
  index: number
  base: Clip[]
  initial: Clip
  result: Clip
  x: number
  y: number
  t: number
  moved: boolean
}
const minimum = 0.125
const lanes = Array.from({ length: 8 }, (_, i) => i)
const trim = (value: number) => +value.toFixed(5)
const pct = (value: number) => 100 * value + '%'
const track = (index: number, beats: boolean) => (beats ? (index % 2 ? 'B · ' : 'A · ') : '') + index
const fileName = (library: Sample[], id: string) =>
  library.find((s) => s.id === id)?.name ?? 'Missing · ' + id.slice(0, 8)
const clipAt = (sample: string, step: number, lane: number, length: number): Clip => ({
  step,
  lane,
  length,
  sample,
  level: 1,
  offset: 0,
  portion: 1,
})

function position(e: Pointer<HTMLDivElement>, span: number) {
  const rect = e.currentTarget.getBoundingClientRect()
  return {
    t: clamp(((e.clientX - rect.left) / rect.width) * span, 0, span),
    lane: clamp(Math.floor(((e.clientY - rect.top) / rect.height) * 8), 0, 7),
  }
}
function projectDrag(drag: Gesture, at: number, lane: number, span: number, snap: number) {
  const quant = (s: number) => trim(Math.round(s / snap) * snap)
  const clip = drag.initial,
    end = clip.step + clip.length
  const min = minimum
  if (drag.mode === 'place') {
    const step = clamp(Math.min(clip.step, quant(at)), 0, span - min)
    return { ...clip, step, length: trim(clamp(Math.abs(quant(at) - clip.step), min, span - step)) }
  }
  const delta = at - drag.t
  if (drag.mode === 'left') {
    const step = clamp(quant(clip.step + delta), Math.max(0, end - 6144), Math.min(end - min, span - min))
    return { ...clip, step, length: trim(end - step) }
  }
  if (drag.mode === 'right')
    return {
      ...clip,
      length: trim(clamp(quant(end + delta) - clip.step, min, Math.max(min, span - clip.step))),
    }
  return { ...clip, lane, step: clamp(quant(clip.step + delta), 0, Math.max(0, span - clip.length)) }
}

const waveforms = new Map<string, number[]>()
async function peaks(id: string) {
  if (waveforms.has(id)) return
  const buf = await decodeSample(new OfflineAudioContext(2, 1, 48000), id)
  const channel = buf.getChannelData(0)
  const stride = channel.length / 192
  const values = Array.from({ length: 192 }, (_, i) => {
    let peak = 0
    for (
      let j = Math.floor(i * stride);
      j < Math.min(channel.length, (i + 1) * stride);
      j += Math.max(1, Math.floor(stride / 96))
    )
      peak = Math.max(peak, Math.abs(channel[j]))
    return Math.min(1, peak)
  })
  if (waveforms.size >= 192) waveforms.delete(waveforms.keys().next().value!)
  waveforms.set(id, values)
}
function Wave({ clip }: { clip: Clip }) {
  const samples = waveforms.get(clip.sample)
  if (!samples) return null
  const end = Math.min(1, clip.portion + clip.offset)
  const path = Array.from({ length: 96 }, (_, i) => {
    const x = (i + 0.5) / 96
    const at = clip.offset + (end - clip.offset) * (clip.reverse ? 1 - x : x)
    const v = Math.max(0.02, samples[Math.min(samples.length - 1, Math.floor(at * samples.length))])
    return 'M' + i + ' ' + (1 - v) + 'v' + v * 2
  }).join('')
  return (
    <svg aria-hidden viewBox="0 0 96 2" preserveAspectRatio="none">
      <path d={path} fill="none" stroke="currentColor" strokeWidth=".78" />
    </svg>
  )
}

type NumberFieldProps = {
  label: string
  min: number
  max: number
  step: number
  value: number
  onFinish: (v: number) => void
}
function Field({ label, min, max, step, value, onFinish }: NumberFieldProps) {
  return (
    <label>
      {tr(label)}
      <input
        key={value}
        aria-label={tr(label)}
        type="number"
        min={min}
        max={max}
        step={step}
        defaultValue={value}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.preventDefault()
            e.currentTarget.value = String(value)
            e.currentTarget.blur()
          }
        }}
        onBlur={(e) => {
          const raw = e.target.valueAsNumber
          const next = Number.isFinite(raw) ? clamp(raw, min, max) : value
          e.target.value = String(next)
          if (next !== value) onFinish(next)
        }}
      />
    </label>
  )
}

export function ClipTimeline(props: Props) {
  const { node } = props
  const [open, show] = useState(false)
  if (node.kind !== 'beats' && node.kind !== 'sampleCanvas') return null
  const total = node.clips?.length ?? 0
  return (
    <div className="pt-box">
      <button onClick={() => show(true)}>Clip timeline · {total}/64</button>
      <small>
        {total
          ? 'Timeline replaces single-file playback. Remove all clips to restore it.'
          : 'Layer files on eight lanes. The original file stays intact.'}
      </small>
      {open && createPortal(<Timeline key={node.id} {...props} close={() => show(false)} />, document.body)}
    </div>
  )
}
function Timeline({ node, set, span, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const drag = useRef<Gesture | undefined>(undefined)
  const [sample, pick] = useState(node.sample ?? node.clips?.[0]?.sample ?? '')
  const [library, refresh] = useState<Sample[]>([])
  const [selection, select] = useState(0)
  const [preview, draw] = useState<Clip>()
  const [snap, quantize] = useState(1)
  const [zoom, scale] = useState(1)
  const [duration, adjust] = useState(Math.min(16, span))
  const [busy, loading] = useState(false)
  const [error, message] = useState('')
  const [, redraw] = useState(0)
  const clips = node.clips ?? []
  const beats = node.kind === 'beats'
  const active = clamp(selection, 0, Math.max(0, clips.length - 1))
  const chosen = clips[active]
  const source = library.some((s) => s.id === sample) ? sample : library[0]?.id
  const samplesUsed = JSON.stringify([...new Set(clips.map((c) => c.sample))])
  const hasSpace = clips.length < 64
  const ready = !!source && hasSpace && !busy
  const view = preview ? [...clips] : clips
  if (preview && drag.current) view[drag.current.index] = preview
  const detail = preview ?? chosen
  const tick = 2 ** Math.ceil(Math.log2(Math.max(0.125, span / (12 * zoom))))
  const marks = Array.from({ length: Math.ceil(span / tick) }, (_, i) => i * tick)
  useEffect(() => {
    const host = dialog.current!
    host.showModal()
    let alive = true
    void listSamples().then((rows) => {
      if (alive) refresh(rows)
    })
    return () => {
      alive = false
      host.close()
    }
  }, [])
  useEffect(() => {
    let alive = true
    void (async () => {
      for (const id of JSON.parse(samplesUsed) as string[]) {
        if (!alive) break
        try {
          await peaks(id)
          if (alive) redraw((v) => v + 1)
        } catch {
          /* A missing file can be reassigned using Replace. */
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [samplesUsed])
  async function upload(files: File[]) {
    if (!files.length) return
    loading(true)
    message('')
    let first = ''
    try {
      for (const file of files) {
        const id = await storeSample(file.name, file)
        if (!first) first = id
      }
    } catch (e) {
      message(e instanceof Error ? e.message : 'Could not import recording.')
    } finally {
      refresh(await listSamples())
      if (first) pick(first)
      loading(false)
    }
  }
  function commit(next: Clip[], index: number, reason: string) {
    select(Math.max(0, index))
    if (JSON.stringify(clips) === JSON.stringify(next)) return
    message('')
    set({ clips: next }, reason)
  }
  function replace(i: number, change: Partial<Clip>) {
    commit(
      clips.map((c, j) => (i === j ? { ...c, ...change } : c)),
      i,
      'Edit timeline clip',
    )
  }
  function remove() {
    if (chosen)
      commit(
        clips.filter((_, i) => i !== active),
        active - 1,
        'Remove timeline clip',
      )
  }
  function append(duplicate = false) {
    if (!hasSpace || (!duplicate && !source) || (!chosen && duplicate)) return
    const base = (chosen?.step ?? 0) + (chosen?.length ?? 0)
    const lane = chosen?.lane ?? 0
    const length = duplicate ? chosen.length : duration
    const inside = base + length <= span
    const place = { step: inside ? base : 0, lane: !inside && chosen ? (lane + 1) % 8 : lane }
    const item = duplicate
      ? { ...chosen, ...place }
      : clipAt(source!, place.step, place.lane, Math.min(span, length))
    commit([...clips, item], clips.length, duplicate ? 'Duplicate timeline clip' : 'Place timeline clip')
  }
  function begin(e: Pointer<HTMLDivElement>) {
    if (e.button !== 0 || drag.current) return
    const el = (e.target as Element).closest<HTMLElement>('[data-clip]')
    const mode: Mode = el ? (((e.target as HTMLElement).dataset.handle as Mode) ?? 'move') : 'place'
    if (!el && !ready) {
      message(hasSpace ? 'Import or select an audio file first.' : 'This timeline already has 64 clips.')
      return
    }
    const point = position(e, span)
    const step = clamp(trim(Math.round(point.t / snap) * snap), 0, span - Math.min(span, snap))
    const index = el ? Number(el.dataset.clip) : clips.length
    const initial = el ? clips[index] : clipAt(source!, step, point.lane, Math.min(duration, span - step))
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      pointer: e.pointerId,
      mode,
      index,
      base: clips,
      initial,
      result: initial,
      t: point.t,
      x: e.clientX,
      y: e.clientY,
      moved: false,
    }
    if (el) select(index)
    draw(initial)
  }
  function move(e: Pointer<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return
    d.moved = true
    const here = position(e, span)
    d.result = projectDrag(d, here.t, here.lane, span, snap)
    draw(d.result)
  }
  function finish(e: Pointer<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    move(e)
    drag.current = undefined
    draw(undefined)
    if (JSON.stringify(d.base) !== JSON.stringify(clips))
      return message('Clips changed during the drag. Try this edit again.')
    if (!d.moved && d.mode !== 'place') return
    const next = clips.slice()
    next[d.index] = d.result
    commit(
      next,
      d.index,
      d.mode === 'place'
        ? 'Place timeline clip'
        : d.mode === 'move'
          ? 'Move timeline clip'
          : 'Stretch timeline clip',
    )
  }

  return (
    <dialog
      ref={dialog}
      className="clip-editor"
      aria-label="Clip timeline"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
        if (e.key === 'Delete') {
          e.preventDefault()
          remove()
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
          e.preventDefault()
          append(true)
        }
      }}
    >
      <style>{styles}</style>
      <header>
        <div>
          <h2>{beats ? 'Beat layers' : 'Sample canvas'}</h2>
          <p>
            {beats
              ? 'Mix blends even lanes (A) with odd lanes (B).'
              : 'Clips on any lane can overlap. Their lengths determine playback speed.'}
          </p>
        </div>
        <button className="ct-primary" onClick={close}>
          Done
        </button>
      </header>
      <div className="ct-toolbar">
        <label className="ct-source">
          Source
          <select
            aria-label="Timeline source"
            value={source ?? ''}
            onChange={(e) => pick(e.target.value)}
            disabled={!library.length}
          >
            {!library.length && <option value="">No recordings yet</option>}
            {library.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label
          className="ct-import"
          tabIndex={busy ? -1 : 0}
          role="button"
          aria-disabled={busy}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              e.currentTarget.querySelector('input')?.click()
            }
          }}
        >
          {busy ? 'Importing…' : 'Import audio'}
          <input
            aria-label="Import timeline audio"
            disabled={busy}
            type="file"
            hidden
            accept="audio/*"
            multiple
            onChange={(e) => {
              void upload(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
        </label>
        <Field
          label="New length"
          min={minimum}
          max={span}
          step={minimum}
          value={duration}
          onFinish={adjust}
        />
        <button disabled={!ready} onClick={() => append()}>
          + Add clip
        </button>
        <label>
          Snap
          <select aria-label="Snap steps" value={snap} onChange={(e) => quantize(+e.target.value)}>
            {[0.125, 0.25, 0.5, 1, 2, 4, 8, 16].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Zoom
          <select aria-label="Timeline zoom" value={zoom} onChange={(e) => scale(+e.target.value)}>
            {[1, 2, 4, 8, 16, 32, 64].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Fit' : n + '×'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="ct-tracks">
        <div className="ct-labels">
          <small>STEP</small>
          {lanes.map((i) => (
            <span key={i} className={beats && i % 2 ? 'ct-b' : ''}>
              {track(i, beats)}
            </span>
          ))}
        </div>
        <div className="ct-window">
          <div style={{ width: pct(zoom) }}>
            <div className="ct-ruler" aria-hidden>
              {marks.map((t) => (
                <span key={t} style={{ left: pct(t / span) }}>
                  {t}
                </span>
              ))}
            </div>
            <div
              className="ct-grid"
              aria-label="Clip lanes"
              onPointerDown={begin}
              onPointerMove={move}
              onPointerUp={finish}
              onLostPointerCapture={() => {
                drag.current = undefined
                draw(undefined)
              }}
            >
              {lanes.map((i) => (
                <div className="ct-bg" key={i} />
              ))}
              {marks.map((t) => (
                <i key={t} style={{ left: pct(t / span) }} />
              ))}
              {view.map((c, i) => {
                const title = fileName(library, c.sample)
                const selected = i === (drag.current?.index ?? active)
                return (
                  <button
                    key={i}
                    data-clip={i}
                    className={'ct-clip ' + (beats && c.lane % 2 ? 'ct-b' : '')}
                    aria-label={'Clip ' + (i + 1) + ' ' + title}
                    aria-pressed={selected}
                    title={title + ' · ' + c.step + ' + ' + c.length + ' steps'}
                    onClick={(e) => {
                      if (!e.detail) select(i)
                    }}
                    style={{ left: pct(c.step / span), width: pct(c.length / span), top: pct(c.lane / 8) }}
                  >
                    <Wave clip={c} />
                    <span>
                      {c.reverse ? '← ' : ''}
                      {title}
                    </span>
                    <i data-handle="left" title="Stretch from start" />
                    <i data-handle="right" title="Stretch from end" />
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="ct-status">
        <span>
          {view.length}/64 clips · {span} steps
        </span>
        <span>
          {preview
            ? 'Lane ' +
              track(preview.lane, beats) +
              ' · ' +
              preview.step +
              ' → ' +
              trim(preview.step + preview.length)
            : 'Click an empty lane to place a file. Drag a block to move it or its edges to stretch.'}
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
      {chosen && detail ? (
        <section>
          <div className="ct-toolbar">
            <label className="ct-source">
              Selected
              <select aria-label="Selected clip" value={active} onChange={(e) => select(+e.target.value)}>
                {clips.map((c, i) => (
                  <option key={i} value={i}>
                    {i + 1} · {fileName(library, c.sample)} · {c.step}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={() => replace(active, { sample: source! })}
              disabled={!source || source === chosen.sample || busy}
            >
              Replace source
            </button>
            <button disabled={!hasSpace} onClick={() => append(true)}>
              Duplicate
            </button>
            <button className="ct-remove" onClick={remove}>
              Remove clip
            </button>
          </div>
          <div className="ct-fields" key={active}>
            <label>
              Lane
              <select
                aria-label="Clip lane"
                value={chosen.lane}
                onChange={(e) => replace(active, { lane: +e.target.value })}
              >
                {lanes.map((i) => (
                  <option key={i} value={i}>
                    {track(i, beats)}
                  </option>
                ))}
              </select>
            </label>
            <Field
              label="Start step"
              value={chosen.step}
              min={0}
              max={6144}
              step={minimum}
              onFinish={(step) => replace(active, { step })}
            />
            <Field
              label="Length"
              value={chosen.length}
              min={minimum}
              max={6144}
              step={minimum}
              onFinish={(length) => replace(active, { length })}
            />
            <Field
              label="Level"
              value={chosen.level}
              min={0}
              max={2}
              step={0.01}
              onFinish={(level) => replace(active, { level })}
            />
            <Field
              label="File in %"
              value={trim(chosen.offset * 100)}
              min={0}
              max={99.9}
              step={0.1}
              onFinish={(v) => replace(active, { offset: trim(v / 100) })}
            />
            <Field
              label="Use %"
              value={trim(chosen.portion * 100)}
              min={0.1}
              max={100}
              step={0.1}
              onFinish={(v) => replace(active, { portion: trim(v / 100) })}
            />
            <label>
              Reverse
              <input
                aria-label="Clip reverse"
                type="checkbox"
                checked={!!chosen.reverse}
                onChange={(e) => replace(active, { reverse: e.target.checked })}
              />
            </label>
          </div>
          <p>
            Using {trim(100 * chosen.offset)}–{trim(100 * Math.min(1, chosen.offset + chosen.portion))}% of
            the source. The original file is unchanged.
            {chosen.step + chosen.length > span
              ? ' Part of this clip is outside the project. Adjust its position or length.'
              : ''}
          </p>
        </section>
      ) : (
        <p>
          {library.length
            ? 'Choose a source, then click or drag on a lane.'
            : 'Import audio to start layering recordings.'}{' '}
          With no clips, single-file playback stays active.
        </p>
      )}
    </dialog>
  )
}

const styles = `
.clip-editor{--edge:var(--line);--pale:var(--secondary);box-sizing:border-box;background:var(--panel);color:var(--ink);padding:20px;width:min(1010px,96vw);max-height:94dvh;overflow:auto;border:1px solid var(--line);border-radius:14px;font:inherit;color-scheme:inherit;box-shadow:var(--shadow)}
.clip-editor::backdrop{background:#0b10194f;backdrop-filter:blur(5px)}
.clip-editor *{box-sizing:border-box}
.clip-editor h2{font-size:19px;margin:0 0 5px;font-weight:550}
.clip-editor header,.ct-toolbar,.ct-status,.ct-fields{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.clip-editor header,.ct-status{justify-content:space-between}
.clip-editor header{margin-bottom:18px;flex-wrap:nowrap}
.clip-editor p,.ct-status{font-size:12px;color:var(--pale);margin:0;line-height:1.45}
.clip-editor p[role=alert]{color:var(--warning);margin-top:10px}
.clip-editor label,.clip-editor .ct-status span:first-child{font-size:11px;color:var(--pale)}
.clip-editor label{display:flex;gap:6px;min-width:0;align-items:center}
.clip-editor button,.clip-editor select,.clip-editor input:not([type=checkbox]),.clip-editor .ct-import{font-family:inherit;color:inherit;background:var(--surface);border:1px solid var(--rail);border-radius:6px;cursor:pointer;padding:7px 10px;min-width:0;min-height:32px;font-size:12px}
.clip-editor input[type=number]{max-width:80px;cursor:text}
.clip-editor input[type=checkbox]{accent-color:var(--mint)}
.clip-editor .ct-source{flex:1;min-width:170px}
.clip-editor .ct-source select{width:100%;text-overflow:ellipsis}
.clip-editor :is(button,.ct-import):hover:not(:disabled){border-color:var(--blue)}
.clip-editor button:disabled{opacity:.4;cursor:default}
.clip-editor button.ct-primary{background:var(--action);color:white;font-weight:650;padding-inline:18px}
.clip-editor button.ct-remove{color:var(--warning)}
.clip-editor .ct-tracks{display:flex;margin-top:14px;background:var(--surface);border-radius:8px;border:1px solid var(--edge);overflow:hidden;--row:clamp(30px,5.25vh,49px)}
.clip-editor .ct-labels{width:54px;flex:none;text-align:center;background:var(--bg)}
.clip-editor .ct-labels span,.clip-editor .ct-labels small{font:11px var(--mono,monospace);color:var(--mint);height:var(--row);display:grid;place-items:center;border-top:1px solid var(--edge)}
.clip-editor .ct-labels span.ct-b{color:var(--lead)}
.clip-editor .ct-labels small,.clip-editor .ct-ruler{height:24px;color:var(--pale);background:var(--panel);border-top:0}
.clip-editor .ct-window{flex:1;overflow-x:auto;overflow-y:hidden}
.clip-editor .ct-ruler,.clip-editor .ct-grid{position:relative;overflow:hidden}
.clip-editor .ct-ruler span{position:absolute;padding:5px 4px;font:11px var(--mono,monospace)}
.clip-editor .ct-grid{touch-action:none;cursor:crosshair;user-select:none}
.clip-editor .ct-bg{height:var(--row);border-top:1px solid var(--line)}
.clip-editor .ct-bg:nth-child(even){background:var(--fill)}
.clip-editor .ct-grid>i{position:absolute;top:0;bottom:0;width:1px;background:var(--line);pointer-events:none}
.clip-editor button.ct-clip{position:absolute;display:block;text-align:left;height:calc(var(--row) - 4px);margin-top:2px;min-height:0;min-width:7px;padding:0;cursor:grab;overflow:hidden;background:var(--tint);color:var(--blue);border-color:var(--blue);touch-action:none;border-radius:4px}
.clip-editor button.ct-clip.ct-b{background:color-mix(in srgb,var(--lead) 12%,var(--surface));color:var(--lead);border-color:var(--lead)}
.clip-editor button.ct-clip[aria-pressed=true]{z-index:2;box-shadow:inset 0 0 0 1px currentColor;border-color:currentColor}
.clip-editor button.ct-clip:active{cursor:grabbing}
.clip-editor .ct-clip svg{position:absolute;left:0;top:2px;width:100%;height:calc(100% - 4px);opacity:.36;pointer-events:none}
.clip-editor .ct-clip span{position:relative;display:block;margin:0 8px;overflow:hidden;text-overflow:ellipsis;font-weight:600;pointer-events:none}
.clip-editor .ct-clip i{position:absolute;top:0;height:100%;width:min(22%,8px);cursor:ew-resize;background:currentColor;opacity:.23}
.clip-editor .ct-clip i:hover{opacity:.7}
.clip-editor .ct-clip [data-handle=left]{left:0}
.clip-editor .ct-clip [data-handle=right]{right:0}
.clip-editor .ct-status{margin:8px 0 15px}
.clip-editor section{border-top:1px solid var(--edge);padding-top:13px}
.clip-editor .ct-fields{margin:14px 0 10px;align-items:start}
.clip-editor .ct-fields label{align-items:start;flex-direction:column;flex:1;min-width:75px}
.clip-editor .ct-fields :is(input[type=number],select){width:100%;max-width:100%;font-family:var(--mono,monospace)}
  @media(max-width:620px){.clip-editor{padding:12px}.clip-editor .ct-toolbar,.clip-editor .ct-status{gap:6px}.clip-editor .ct-source{flex-basis:100%}.clip-editor .ct-ruler span:nth-child(even){display:none}}
`

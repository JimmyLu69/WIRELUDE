import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleDot, Download, X } from 'lucide-react'
import { exportStems, renderStemBuffers, type StemOptions } from './stemExport'
import { latencyPlan } from './effects-latency'
import { translate as tr } from './i18n'
import type { Engine } from './audio'
import { directPatch, outlet, specs } from './patch'
import { performanceIO } from './patchAudio'
import { storeSample } from './samples'
import { download, msg } from './util'
import type { Project } from './types'

type Tap = { id: string; name: string }
export type Stem = Tap & { file: Blob; filename: string; peak: number }
type Take = { stems: Stem[]; seconds: number; rate: number; saved: Set<string> }
const latest = new WeakMap<Engine, Take>()
const maxTaps = 8
const secondsLimit = (rate: number, count: number) =>
  Math.floor(Math.min(300, (Math.min(60, 96 / count) * 1024 * 1024) / (rate * 4)))

function header(rate: number, frames: number, floating = false) {
  const stride = floating ? 8 : 4
  const buf = new ArrayBuffer(44)
  const h = new DataView(buf)
  const tag = (at: number, s: string) => new Uint8Array(buf).set(new TextEncoder().encode(s), at)
  tag(0, 'RIFF')
  h.setUint32(4, frames * stride + 36, true)
  tag(8, 'WAVEfmt ')
  h.setUint32(16, 16, true)
  h.setUint16(20, floating ? 3 : 1, true)
  h.setUint16(22, 2, true)
  h.setUint32(24, rate, true)
  h.setUint32(28, rate * stride, true)
  h.setUint16(32, stride, true)
  h.setUint16(34, stride * 4, true)
  tag(36, 'data')
  h.setUint32(40, frames * stride, true)
  return buf
}

function writer(taps: Tap[], rate: number, floating = false) {
  const parts: ArrayBuffer[][] = taps.map(() => [])
  const peaks = taps.map(() => 0)
  let frames = 0
  return {
    append(channels: Float32Array[], count: number) {
      for (let i = 0; i < taps.length; i++) {
        const wav = new DataView(new ArrayBuffer(count * (floating ? 8 : 4)))
        let peak = peaks[i]
        for (let ch = 0; ch < 2; ch++) {
          const input = channels[i * 2 + ch]
          for (let j = 0; j < count; j++) {
            const v = Number.isFinite(input[j]) ? input[j] : 0
            peak = Math.max(peak, Math.abs(v))
            if (floating) wav.setFloat32(8 * j + 4 * ch, v, true)
            else wav.setInt16(4 * j + 2 * ch, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true)
          }
        }
        peaks[i] = peak
        parts[i].push(wav.buffer)
      }
      frames += count
      return frames / rate
    },
    finish(): Take {
      if (!frames) throw Error('The recording is empty. Start playback before recording.')
      const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-').replace('T', '_')
      const stems = taps.map((tap, i) => ({
        ...tap,
        peak: peaks[i],
        filename: stamp + '_' + (i + 1) + '_' + tap.id + '.wav',
        file: new Blob([header(rate, frames, floating), ...parts[i]], { type: 'audio/wav' }),
      }))
      return { stems, rate, seconds: frames / rate, saved: new Set() }
    },
  }
}

// One processor reads every tap during the same render quantum. Silent inputs still
// occupy their original channel pair. The processor never feeds the taps back to the mix.
const captureProcessor = `
class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.limit = options.processorOptions.limit
    this.channels = options.numberOfInputs * 2
    this.running = false
    this.done = false
    this.reset()
    this.port.onmessage = e => {
      if (e.data === 'start') this.running = true
      if (e.data === 'stop') this.end()
    }
  }
  reset() {
    this.used = 0
    this.data = Array.from({length:this.channels}, () => new Float32Array(4096))
  }
  flush() {
    if (this.used) this.port.postMessage({ channels: this.data, count:this.used }, this.data.map(c => c.buffer))
    this.reset()
  }
  end() {
    if (this.done) return
    this.done = true
    this.flush()
    this.port.postMessage({done:true})
  }
  process(inputs, outputs) {
    if (this.done) return false
    if (!this.running) return true
    const frames = Math.min(outputs[0][0].length, this.limit)
    let i = 0
    while (i < frames) {
      const n = Math.min(frames - i, 4096 - this.used)
      for (let ch = 0; ch < this.channels; ch++) {
        const pair = inputs[ch >> 1]
        const data = pair[ch % 2] || pair[0]
        if (data) this.data[ch].set(data.subarray(i,i+n),this.used)
      }
      this.used += n
      i += n
      if (this.used === 4096) this.flush()
    }
    this.limit -= frames
    if (this.limit === 0) this.end()
    return !this.done
  }
}
registerProcessor('wirelude-capture', Capture)`

const ready = new WeakMap<AudioContext, Promise<void>>()
async function install(ctx: AudioContext) {
  if (!ctx.audioWorklet)
    throw Error('Live recording requires a secure browser context. Use localhost or HTTPS.')
  if (!ready.has(ctx)) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(captureProcessor)
        : URL.createObjectURL(new Blob([captureProcessor], { type: 'text/javascript' }))
    const task = ctx.audioWorklet
      .addModule(url)
      .catch(() => {
        ready.delete(ctx)
        throw Error('Could not load the audio recorder. Try rendering the loop instead.')
      })
      .finally(() => URL.revokeObjectURL(url))
    ready.set(ctx, task)
  }
  await ready.get(ctx)
}

function lookup(taps: Tap[], map: Map<string, AudioNode>) {
  if (!taps.length || taps.length > maxTaps) throw Error('Choose 1–8 outputs.')
  return taps.map((tap) => {
    const node = map.get(tap.id)
    if (!node) throw Error('Output unavailable · ' + tap.name)
    return node
  })
}

export async function recordTaps(taps: Tap[], tick: (seconds: number) => void, floating = false) {
  const sources = lookup(taps, performanceIO.outputs)
  const ctx = sources[0].context as AudioContext
  if (ctx.state !== 'running') throw Error('Press Play to enable recording.')
  await install(ctx)
  const limit = secondsLimit(ctx.sampleRate, taps.length)
  const sink = new AudioWorkletNode(ctx, 'wirelude-capture', {
    numberOfInputs: taps.length,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: 'explicit',
    processorOptions: { limit: ctx.sampleRate * limit },
  })
  const data = writer(taps, ctx.sampleRate, floating)
  let stopping = false
  let timer: number, timeout: number
  let finish: (problem?: string) => void
  function stop() {
    if (stopping) return
    stopping = true
    sink.port.postMessage('stop')
    // Preserve received blocks even if the device is suspended during stop.
    timeout = window.setTimeout(() => finish(), 1800)
  }
  const result = new Promise<Take>((resolve, reject) => {
    const detach = (source: AudioNode) => {
      try {
        source.disconnect(sink)
      } catch {
        /* the graph already disconnected this tap */
      }
    }
    finish = (problem) => {
      stopping = true
      window.clearInterval(timer)
      window.clearTimeout(timeout)
      sources.forEach(detach)
      sink.disconnect()
      sink.port.close()
      try {
        if (problem) throw Error(problem)
        resolve(data.finish())
      } catch (e) {
        reject(e)
      }
    }
    sink.onprocessorerror = () => finish('The recording processor stopped unexpectedly.')
    sink.port.onmessage = ({ data: block }) => {
      if (block.done) finish()
      else tick(data.append(block.channels, block.count))
    }
    try {
      sources.forEach((source, i) => source.connect(sink, 0, i))
      sink.connect(ctx.destination)
      sink.port.postMessage('start')
    } catch (e) {
      finish(msg(e))
      return
    }
    timer = window.setInterval(() => {
      if (stopping) return
      if (ctx.state !== 'running') {
        stop()
        return
      }
      // Slider commits may rebuild the graph while the transport runs.
      for (let i = 0; i < taps.length; i++) {
        const next = performanceIO.outputs.get(taps[i].id)
        if (!next || next.context !== ctx) {
          stop()
          return
        }
        if (next !== sources[i]) {
          detach(sources[i])
          sources[i] = next
          next.connect(sink, 0, i)
        }
      }
    }, 25)
  })
  return { result, stop, limit }
}

export async function renderTaps(project: Project, taps: Tap[]) {
  const rate = 48000
  if (!taps.length || taps.length > maxTaps) throw Error('Choose 1–8 outputs.')
  const {
    rendered,
    taps: positions,
    frames,
  } = await renderStemBuffers(project, {
    rate,
    format: 'f32',
    tracks: false,
    modules: taps,
    tail: 0,
  })
  const data = writer(taps, rate)
  for (let start = 0; start < frames; start += 65536) {
    const count = Math.min(frames - start, 65536)
    data.append(
      positions.flatMap(({ skip }, i) =>
        [0, 1].map((ch) => rendered.getChannelData(2 * i + ch).subarray(skip + start, skip + start + count)),
      ),
      count,
    )
  }
  return data.finish()
}

// Keep store mode for legacy takes. Archive exports may deflate each entry.
export async function stemZip(stems: Pick<Stem, 'filename' | 'file'>[], compress = false) {
  const table = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let bit = 0; bit < 8; bit++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1
    return i
  })
  const parts: BlobPart[] = [],
    directory: BlobPart[] = []
  let offset = 0,
    size = 0
  const now = new Date()
  for (const { filename, file } of stems) {
    const name = new TextEncoder().encode(filename)
    let crc = -1
    for (let start = 0; start < file.size; start += 1048576) {
      const bytes = new Uint8Array(await file.slice(start, start + 1048576).arrayBuffer())
      for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    }
    let payload = file
    if (compress && typeof CompressionStream !== 'undefined') {
      try {
        const zipped = await new Response(
          file.stream().pipeThrough(new CompressionStream('deflate-raw')),
        ).blob()
        if (zipped.size < file.size) payload = zipped
      } catch {
        /* Store original bytes on browsers without raw DEFLATE. */
      }
    }
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true)
    local.setUint16(8, payload === file ? 0 : 8, true)
    local.setUint16(10, (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), true)
    local.setUint16(12, ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), true)
    local.setUint32(14, ~crc, true)
    local.setUint32(18, payload.size, true)
    local.setUint32(22, file.size, true)
    local.setUint16(26, name.length, true)
    parts.push(local.buffer, name, payload)
    const record = new DataView(new ArrayBuffer(46))
    record.setUint32(0, 0x02014b50, true)
    record.setUint16(4, 20, true)
    new Uint8Array(record.buffer).set(new Uint8Array(local.buffer, 4), 6)
    record.setUint32(42, offset, true)
    directory.push(record.buffer, name)
    offset += 30 + name.length + payload.size
    size += 46 + name.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, stems.length, true)
  end.setUint16(10, stems.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' })
}

type Props = { project: Project; engine: Engine; notify: (message: string) => void; playing: boolean }
type Capture = Awaited<ReturnType<typeof recordTaps>>
const fn = (n: number) => String(n).padStart(2, '0')
const clock = (time: number) => fn(Math.floor(time / 60)) + ':' + fn(Math.floor(time % 60))

function Listen({ file, name }: { file: Blob; name: string }) {
  const player = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    player.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return (
    <audio
      aria-label={'Preview ' + name}
      ref={player}
      controls
      preload="metadata"
      style={{ width: '100%', height: 29 }}
    />
  )
}

export function Recorder({ project, engine, notify, playing }: Props) {
  const patch = project.patch ?? directPatch()
  const taps = patch.nodes
    .filter((n) => !n.bypass && (n.kind === 'output' || outlet(n.kind) === 'audio'))
    .map((n) => ({ id: n.id, name: n.name || specs[n.kind].name }))
  const [armed, arm] = useState<string[]>(() => {
    const tracks = patch.nodes.filter((n) => n.kind === 'trackIn').map((n) => n.id)
    return tracks.length ? tracks.slice(0, maxTaps) : taps.slice(0, 1).map((t) => t.id)
  })
  const selected = taps.filter((t) => armed.includes(t.id))
  const [status, setStatus] = useState<'idle' | 'arming' | 'live' | 'stopping' | 'rendering' | 'saving'>(
    'idle',
  )
  const [take, show] = useState<Take | undefined>(() => latest.get(engine))
  const [seconds, tick] = useState(0)
  const [pack, setPack] = useState<Omit<StemOptions, 'modules'> & { include: boolean }>({
    tracks: true,
    include: false,
    rate: 48000,
    format: 'f32',
    tail: 0,
  })
  const plan = latencyPlan(patch, pack.rate)
  const [message, say] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const live = useRef<Capture | null>(null)
  const mounted = useRef(true)
  const busy = status !== 'idle'
  const recording = status === 'live'
  const canRecord = playing && !!project.patch

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      live.current?.stop()
    }
  }, [])
  useEffect(() => {
    if (!canRecord) live.current?.stop()
  }, [canRecord, recording])

  function feedback(text: string) {
    say(text)
    if (!dialog.current?.open) notify(text)
  }
  async function archive() {
    if (busy) return
    setStatus('rendering')
    say('')
    try {
      const result = await exportStems(project, { ...pack, modules: pack.include ? selected : [] })
      setStatus('saving')
      download(await stemZip(result.files, true), 'WIRELUDE-' + pack.rate + '-stems.zip')
      const clipped = result.manifest.stems.filter((s) => s.clipped).map((s) => s.id)
      feedback(
        clipped.length
          ? tr('Clipped') + ' · ' + clipped.join(', ')
          : tr('Project stems') + ' · ' + result.manifest.stems.length + ' WAV',
      )
    } catch (error) {
      feedback(msg(error))
    } finally {
      setStatus('idle')
    }
  }
  async function run(mode: 'live' | 'render') {
    if (busy || !selected.length) return
    say('')
    tick(0)
    try {
      let next: Take
      if (mode === 'live') {
        setStatus('arming')
        const session = await recordTaps(selected, tick)
        live.current = session
        if (!mounted.current) session.stop()
        setStatus('live')
        next = await session.result
      } else {
        setStatus('rendering')
        next = await renderTaps(project, selected)
      }
      latest.set(engine, next)
      show(next)
      feedback(next.stems.length + ' synchronized stems ready. Save this take before recording again.')
    } catch (error) {
      feedback(msg(error))
    } finally {
      live.current = null
      setStatus('idle')
    }
  }
  async function save(stems: Stem[], zip = false) {
    if (busy || !take) return
    setStatus('saving')
    try {
      if (zip) {
        download(await stemZip(stems), 'WIRELUDE-' + stems[0].filename.slice(0, 19) + '.zip')
        return
      }
      for (const stem of stems) {
        if (take.saved.has(stem.id)) continue
        await storeSample(stem.name + ' · ' + stem.filename, stem.file)
        take.saved.add(stem.id)
      }
      feedback('Saved in this browser’s sample library.')
    } catch (error) {
      feedback(msg(error))
    } finally {
      setStatus('idle')
    }
  }

  return (
    <>
      <button
        type="button"
        className={recording ? 'is-red' : ''}
        title="Multitrack recorder"
        aria-label="Multitrack recorder"
        onClick={() => dialog.current?.showModal()}
      >
        <CircleDot />
        {recording ? 'REC ' + clock(seconds) : 'Stems'}
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          aria-label="Multitrack recorder"
          role="dialog"
          style={{
            background: 'var(--panel)',
            color: 'var(--ink)',
            border: '1px solid var(--line)',
            borderRadius: 14,
            padding: 0,
            width: 'min(560px,94vw)',
            maxHeight: '86vh',
            margin: 'auto',
            boxShadow: 'var(--shadow)',
          }}
        >
          <div className="pt" style={{ padding: 20, gap: 12 }}>
            <div className="pt-row">
              <h3>Multitrack recorder</h3>
              <button aria-label="Close recorder" onClick={() => dialog.current?.close()}>
                <X />
              </button>
            </div>
            <p>
              Choose up to eight module outputs. Each tap captures stereo audio before the master limiter.
            </p>
            <div className="pt-row">
              <b>{selected.length} selected</b>
              <button disabled={busy} onClick={() => arm([])}>
                Clear
              </button>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(185px,1fr))',
                gap: 6,
                maxHeight: 180,
                overflow: 'auto',
              }}
            >
              {taps.map((t) => (
                <label
                  key={t.id}
                  title={t.name + ' · ' + t.id}
                  style={{
                    display: 'flex',
                    gap: 7,
                    alignItems: 'center',
                    padding: '7px 9px',
                    background: armed.includes(t.id) ? 'var(--tint)' : 'var(--fill)',
                    borderRadius: 6,
                    overflow: 'hidden',
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={'Record ' + t.id}
                    checked={armed.includes(t.id)}
                    disabled={busy || (selected.length === maxTaps && !armed.includes(t.id))}
                    style={{ accentColor: 'var(--mint)', flexShrink: 0 }}
                    onChange={(e) =>
                      arm(e.target.checked ? [...armed, t.id] : armed.filter((id) => id !== t.id))
                    }
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.name} <small>{t.id}</small>
                  </span>
                </label>
              ))}
            </div>
            <div className="pt-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
              {recording ? (
                <button
                  className="pt-btn is-red"
                  onClick={() => {
                    setStatus('stopping')
                    live.current?.stop()
                  }}
                >
                  ■ Stop recording · {clock(seconds)} / {clock(live.current?.limit ?? 0)}
                </button>
              ) : (
                <button
                  className="pt-btn is-red"
                  aria-label="Record live"
                  disabled={busy || !canRecord || !selected.length}
                  onClick={() => void run('live')}
                >
                  ● Record live
                </button>
              )}
              <button
                className="pt-btn"
                disabled={busy || !selected.length}
                onClick={() => void run('render')}
              >
                Render loop
              </button>
              {busy && !recording && <small>{status}…</small>}
            </div>
            <small>
              {recording
                ? 'You can close this panel to perform. Stopping playback ends the take.'
                : 'Live capture needs an active patch and playback. Render loop starts at bar 1 and excludes live inputs.'}
            </small>
            <details className="pt-box">
              <summary style={{ cursor: 'pointer' }}>{tr('Project stems')} · ZIP</summary>
              <div className="pt-row" style={{ flexWrap: 'wrap' }}>
                <label>
                  <input
                    type="checkbox"
                    checked={pack.tracks}
                    disabled={busy}
                    onChange={(e) => setPack({ ...pack, tracks: e.target.checked })}
                  />{' '}
                  All tracks
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={pack.include}
                    disabled={busy}
                    onChange={(e) => setPack({ ...pack, include: e.target.checked })}
                  />{' '}
                  Selected modules
                </label>
              </div>
              <div className="pt-row" style={{ flexWrap: 'wrap' }}>
                <select
                  aria-label="Sample rate"
                  value={pack.rate}
                  disabled={busy}
                  onChange={(e) => setPack({ ...pack, rate: +e.target.value })}
                >
                  {[44100, 48000, 96000].map((r) => (
                    <option key={r} value={r}>
                      {r / 1000} kHz
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Format"
                  value={pack.format}
                  disabled={busy}
                  onChange={(e) => setPack({ ...pack, format: e.target.value as StemOptions['format'] })}
                >
                  <option value="f32">Float 32</option>
                  <option value="pcm24">PCM 24</option>
                </select>
                <label>
                  {tr('Tail')}{' '}
                  <select
                    aria-label="Tail"
                    value={pack.tail}
                    disabled={busy}
                    onChange={(e) => setPack({ ...pack, tail: +e.target.value })}
                  >
                    {[0, 1, 3, 6].map((t) => (
                      <option key={t} value={t}>
                        {t} s
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <small>
                {tr('Latency compensation')} · {plan.total} ({((1000 * plan.total) / pack.rate).toFixed(2)}{' '}
                ms)
              </small>
              <button
                type="button"
                className="pt-btn"
                disabled={
                  busy ||
                  (!pack.tracks && (!pack.include || !selected.length)) ||
                  (pack.include && !selected.length)
                }
                onClick={() => void archive()}
              >
                <Download /> {tr('Export stems')} · ZIP
              </button>
            </details>
            {message && (
              <p role="status" style={{ color: 'var(--mint)' }}>
                {message}
              </p>
            )}
            {take && (
              <div className="pt-box">
                <div className="pt-row" style={{ flexWrap: 'wrap' }}>
                  <b>
                    {take.seconds.toFixed(2)} s · {take.rate / 1000} kHz · PCM 16
                  </b>
                  <button className="pt-btn" disabled={busy} onClick={() => void save(take.stems, true)}>
                    <Download />
                    WAV ZIP
                  </button>
                  <button
                    className="pt-btn"
                    disabled={busy || take.saved.size === take.stems.length}
                    onClick={() => void save(take.stems)}
                  >
                    Save all to library
                  </button>
                </div>
                {take.stems.map((stem) => (
                  <div className="pt-box" key={stem.id}>
                    <div className="pt-row">
                      <strong>
                        {stem.name} <small>{stem.id}</small>
                      </strong>
                      <small style={stem.peak > 1 ? { color: 'var(--warning)' } : undefined}>
                        {stem.peak > 1
                          ? 'Clipped'
                          : stem.peak
                            ? (20 * Math.log10(stem.peak)).toFixed(1) + ' dBFS'
                            : 'Silent'}
                      </small>
                      <button className="pt-btn" onClick={() => download(stem.file, stem.filename)}>
                        WAV
                      </button>
                      <button
                        className="pt-btn"
                        disabled={busy || take.saved.has(stem.id)}
                        onClick={() => void save([stem])}
                      >
                        {take.saved.has(stem.id) ? 'Saved' : 'Save'}
                      </button>
                    </div>
                    <Listen file={stem.file} name={stem.name} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}

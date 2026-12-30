import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleDot, Download, X } from 'lucide-react'
import { channel, instrument, type Engine } from './audio'
import { songClock } from './songClock'
import { directPatch, outlet, specs, stepsFor } from './patch'
import { buildGraph, performanceIO, prepareGraph } from './patchAudio'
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

function header(rate: number, frames: number) {
  const buf = new ArrayBuffer(44)
  const h = new DataView(buf)
  const tag = (at: number, s: string) => new Uint8Array(buf).set(new TextEncoder().encode(s), at)
  tag(0, 'RIFF')
  h.setUint32(4, frames * 4 + 36, true)
  tag(8, 'WAVEfmt ')
  h.setUint32(16, 16, true)
  h.setUint16(20, 1, true)
  h.setUint16(22, 2, true)
  h.setUint32(24, rate, true)
  h.setUint32(28, rate * 4, true)
  h.setUint16(32, 4, true)
  h.setUint16(34, 16, true)
  tag(36, 'data')
  h.setUint32(40, frames * 4, true)
  return buf
}

function writer(taps: Tap[], rate: number) {
  const parts: ArrayBuffer[][] = taps.map(() => [])
  const peaks = taps.map(() => 0)
  let frames = 0
  return {
    append(channels: Float32Array[], count: number) {
      for (let i = 0; i < taps.length; i++) {
        const wav = new DataView(new ArrayBuffer(count * 4))
        let peak = peaks[i]
        for (let ch = 0; ch < 2; ch++) {
          const input = channels[i * 2 + ch]
          for (let j = 0; j < count; j++) {
            const v = Number.isFinite(input[j]) ? input[j] : 0
            peak = Math.max(peak, Math.abs(v))
            wav.setInt16(4 * j + 2 * ch, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true)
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
        file: new Blob([header(rate, frames), ...parts[i]], { type: 'audio/wav' }),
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
    const url = URL.createObjectURL(new Blob([captureProcessor], { type: 'text/javascript' }))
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

export async function recordTaps(taps: Tap[], tick: (seconds: number) => void) {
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
  const data = writer(taps, ctx.sampleRate)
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
  const p = { ...project, patch: project.patch ?? directPatch() }
  const rate = 48000
  const clock = songClock(p.patch)
  const length = clock?.duration ?? (stepsFor(p.patch) * 15) / p.bpm
  if (!taps.length || taps.length > maxTaps) throw Error('Choose 1–8 outputs.')
  if (length > secondsLimit(rate, taps.length))
    throw Error('This render exceeds the memory budget. Choose fewer taps or a shorter loop.')
  const frames = Math.round(length * rate)
  const count = 2 * taps.length
  const ctx = new OfflineAudioContext(count, frames, rate)
  const samples = await prepareGraph(ctx, p)
  const active = p.patch.nodes.some((node) => node.kind === 'trackIn')
  const buffers = active ? await Promise.all(p.tracks.map((t) => instrument(t, p.bpm, rate, clock))) : []
  const graph = buildGraph(ctx, p, ctx.createGain(), samples, 0, 0, true)
  try {
    const anySolo = p.tracks.some((t) => t.solo)
    buffers.forEach((buf, i) =>
      channel(ctx, graph.tracks[i], buf, 0, 0, undefined, clock).set(p.tracks[i], anySolo),
    )
    const merger = ctx.createChannelMerger(count)
    lookup(taps, graph.outputs).forEach((output, i) => {
      const pair = ctx.createGain()
      pair.channelCountMode = 'explicit'
      pair.channelCount = 2
      const split = ctx.createChannelSplitter(2)
      output.connect(pair).connect(split)
      split.connect(merger, 0, 2 * i)
      split.connect(merger, 1, 2 * i + 1)
    })
    merger.connect(ctx.destination)
    const rendered = await ctx.startRendering()
    const data = writer(taps, rate)
    data.append(
      Array.from({ length: count }, (_, i) => rendered.getChannelData(i)),
      frames,
    )
    return data.finish()
  } finally {
    graph.stop(0)
  }
}

// Store-only ZIP avoids repeated browser download prompts and leaves the WAV data untouched.
export async function stemZip(stems: Stem[]) {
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
    const bytes = new Uint8Array(await file.arrayBuffer())
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true)
    local.setUint16(10, (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), true)
    local.setUint16(12, ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), true)
    local.setUint32(14, ~crc, true)
    local.setUint32(18, file.size, true)
    local.setUint32(22, file.size, true)
    local.setUint16(26, name.length, true)
    parts.push(local.buffer, name, file)
    const record = new DataView(new ArrayBuffer(46))
    record.setUint32(0, 0x02014b50, true)
    record.setUint16(4, 20, true)
    new Uint8Array(record.buffer).set(new Uint8Array(local.buffer, 4), 6)
    record.setUint32(42, offset, true)
    directory.push(record.buffer, name)
    offset += 30 + name.length + file.size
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

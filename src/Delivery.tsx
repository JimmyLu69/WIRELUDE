import { parallelMap } from './deck.ts'
import { codecCheck, levelText, type Codec } from './codec-check.ts'
import { conductor } from './conductor.ts'
import { useState, useEffect } from 'react'
import { word as w } from './StudioTools.tsx'
import { stemZip } from './Recorder.tsx'
import { flac24 } from './flac.ts'
import { wave } from './stemExport.ts'
import { renderMaster } from './audio.ts'
import { renderSong } from './song-render.ts'
import { download } from './util.ts'
import type { Project } from './types.ts'
export function Delivery({
  p,
  master,
  run,
}: {
  p: Project
  master: number
  run: (job: () => Promise<void>) => void
}) {
  const [rate, setRate] = useState(48000),
    [format, setFormat] = useState('flac'),
    [progress, step] = useState('')
  const [codec, selectCodec] = useState<Codec>('Opus')
  const [meter, report] = useState<Awaited<ReturnType<typeof codecCheck>>>()
  useEffect(() => report(undefined), [p, master])
  const timeline = p.production?.timeline
  async function pack(stems: boolean) {
    const encode = (b: AudioBuffer) =>
      format === 'flac' ? flac24(b) : wave(b, 0, 0, b.length, format === 'f32' ? 'f32' : 'pcm24')
    const ext = format === 'flac' ? '.flac' : '.wav'
    try {
      if (!stems) {
        step('…')
        const { file } = encode(await renderMaster(p, master, undefined, rate))
        download(file, p.name + '-' + rate + ext)
      } else if (timeline) {
        const bytes = conductor(timeline, p.bpm).duration * rate * 8
        const limit = Math.min(
          3,
          Math.max(1, Math.floor((128 * 1024 ** 2) / (bytes * 3))),
          Math.max(1, (navigator.hardwareConcurrency || 2) - 1),
        )
        let done = 0
        const rendered = await parallelMap(
          timeline.lanes,
          async (lane, index) => {
            const b = await renderSong(p, { lane: lane.id, rate })
            const { file, peak, clipped } = encode(b)
            if (clipped && format !== 'f32')
              throw Error(
                lane.name +
                  ' · ' +
                  clipped +
                  ' ' +
                  w('overloads. Use Float 32.', '处超限，请改用 32 位浮点。'),
              )
            const filename = String(index + 1).padStart(2, '0') + '-' + lane.id + ext
            const track = {
              id: lane.id,
              name: lane.name,
              group: lane.parent,
              send: lane.send,
              filename,
              peak,
              clipped,
              frames: b.length,
              source: lane.source,
            }
            step(++done + ' / ' + timeline.lanes.length)
            return { track, file }
          },
          limit,
        )
        const files = rendered.map((x) => ({ filename: x.track.filename, file: x.file }))
        const tracks = rendered.map((x) => x.track)
        files.push({
          filename: 'manifest.json',
          file: new Blob([
            JSON.stringify(
              {
                tracks,
                rate,
                format,
                bpm: p.bpm,
                changes: timeline.changes,
                position: 'post-fader / before parent and master',
              },
              null,
              2,
            ),
          ]),
        })
        download(await stemZip(files), p.name + '-tracks.zip')
      }
    } finally {
      step('')
    }
  }
  return (
    <div className="wl-row">
      <h3>{w('Export', '导出')}</h3>
      <select value={format} onChange={(e) => setFormat(e.target.value)}>
        {['flac', 'pcm24', 'f32'].map((k, i) => (
          <option key={k} value={k}>
            {['FLAC 24', 'WAV 24', 'WAV Float 32'][i]}
          </option>
        ))}
      </select>
      <select value={rate} onChange={(e) => setRate(+e.target.value)}>
        {[44100, 48000, 96000].map((hz) => (
          <option key={hz} value={hz}>
            {hz + ' Hz'}
          </option>
        ))}
      </select>
      <button onClick={() => run(() => pack(false))}>{w('Master')}</button>
      {timeline && (
        <button onClick={() => run(() => pack(true))}>{w('Timeline stems', '时间线分轨')} · ZIP</button>
      )}
      <select
        aria-label="Codec"
        value={codec}
        onChange={(e) => {
          selectCodec(e.target.value as Codec)
          report(undefined)
        }}
      >
        {(['Opus', 'MP3', 'AAC'] as const).map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
      <button
        onClick={() =>
          run(async () => {
            report(undefined)
            step(codec + '…')
            try {
              report(await codecCheck(await renderMaster(p, master, undefined, 48000), codec))
            } finally {
              step('')
            }
          })
        }
      >
        {w('Check codec', '检查编码')} · {codec}
      </button>
      {meter && (
        <small role="status">
          {meter.seconds.toFixed(1)} s · {meter.codec} {meter.kbps} kbps · {levelText(meter.before)} →{' '}
          {levelText(meter.after)} {meter.after.truePeak >= 0 ? '⚠ ' + w('Overload', '过载') : ''}
        </small>
      )}
      <small>{progress}</small>
    </div>
  )
}

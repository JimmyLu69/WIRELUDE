import { useState } from 'react'
import { TakeRecorder, word as w } from './StudioTools.tsx'
import type { DeskProps } from './Director.tsx'
import { transcribeVoice, harmonize, humStyles, withMelody } from './hum.ts'
import { makeMidi } from './midi.ts'
import type { Note } from './types.ts'
import { renderSong } from './song-render.ts'
import { download } from './util.ts'
export function Hum({ p, run, listen, stage }: DeskProps) {
  const [line, set] = useState<Note[]>([]),
    [error, fail] = useState('')
  const info = line.length ? harmonize(line) : undefined
  function load(file: Blob) {
    run(async () => {
      fail('')
      if (file.size > 40e6) throw Error('Use a shorter recording')
      const c = new OfflineAudioContext(1, 1, 24000)
      const b = await c.decodeAudioData(await file.arrayBuffer())
      const data = b.getChannelData(0).subarray(0, Math.round((b.sampleRate * 128 * 15) / p.bpm))
      set(transcribeVoice(data, b.sampleRate, p.bpm))
    })
  }
  return (
    <details className="wl-duet wl-deck">
      <summary>{w('Hum to arrangement', '哼唱编曲')} · MIDI</summary>
      <p>
        {w(
          'Sing one melody at the project tempo. The first eight bars stay editable. A timeline receives new lanes. A pattern receives replacement notes in a draft.',
          '按工程速度哼唱单声部，取前八小节。时间线新增轨道，基础模式在草稿中替换音符。',
        )}
      </p>
      <div className="wl-row">
        <TakeRecorder done={load} fail={fail} />
        <label className="wl-file">
          {w('Import audio', '导入音频')}
          <input
            hidden
            type="file"
            accept="audio/*"
            aria-label="Hum audio"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) load(f)
              e.target.value = ''
            }}
          />
        </label>
        {error && <small>{error}</small>}
        {info && (
          <>
            <b>
              {info.key} · {info.chords.map((c) => c.name).join('  /  ')}
            </b>
            <button
              onClick={() =>
                download(new Blob([makeMidi(line, p.bpm)], { type: 'audio/midi' }), 'Phrase.mid')
              }
            >
              MIDI ↓
            </button>
          </>
        )}
      </div>
      {info && (
        <>
          <div className="wl-row">
            {line.map((n, j) => (
              <label key={j}>
                {n.step}
                <input
                  type="number"
                  aria-label={'Pitch ' + j}
                  min="24"
                  max="96"
                  value={n.pitch}
                  onChange={(e) =>
                    set(
                      line.with(j, { ...n, pitch: Math.round(Math.min(96, Math.max(24, +e.target.value))) }),
                    )
                  }
                />
              </label>
            ))}
          </div>
          {humStyles.map((style, i) => (
            <div className="wl-row" key={style}>
              <strong>{style}</strong>
              <button
                onClick={() => run(async () => listen(await renderSong(withMelody(p, line, i).project)))}
              >
                {w('Listen')}
              </button>
              <button onClick={() => run(() => stage(withMelody(p, line, i).edits, style))}>
                {w('Review', '审阅')}
              </button>
            </div>
          ))}
        </>
      )}
    </details>
  )
}

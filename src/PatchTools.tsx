import { translate as tr } from './i18n'
import { useState, useRef, useEffect, useMemo } from 'react'
import { performanceIO as io, stopInput } from './patchAudio.ts'
import { specs, noteStream, stepsFor, outlet } from './patch.ts'
import { storeSample, listSamples, decodeSample, type Sample } from './samples.ts'
import { SpacePanel } from './SpacePanel.tsx'
import { MixMeter } from './MixMeter.tsx'
import { InstrumentLab } from './InstrumentLab.tsx'
import { irError, validImpulse } from './effects-space.ts'
import { ThresholdCapture } from './ThresholdCapture.tsx'
import { Controllers } from './Controllers.tsx'
import { ExtraPanel } from './ExtraPanel.tsx'
import { SequencerPanel } from './SequencerPanel.tsx'
import { StrumControl } from './StrumControl.tsx'
import './sequencer.css'
import { extraSampleKinds } from './extra-events.ts'
import { SampleLab, FilterResponse } from './SampleLab.tsx'
import { ClipTimeline } from './ClipTimeline.tsx'
import { SamplePads } from './SamplePads.tsx'
import { sampleKinds } from './voices.ts'
import { PythonModule, ScriptMonitor } from './PythonModule.tsx'
import { SequenceTools } from './SequenceTools.tsx'
import { PerformanceTools } from './PerformanceTools.tsx'
import { LoopTools } from './LoopTools.tsx'
import { MediaTools } from './MediaTools.tsx'
import { ControlStudio } from './ControlStudio.tsx'
import { PadGrid } from './PadGrid.tsx'
import { MidiControls, MidiKeys, useMidiRouter } from './MidiHub.tsx'
import { TouchPad } from './TouchPad.tsx'
import { FormulaPanel } from './FormulaPanel.tsx'
import { eventMonitor, eventTextExamples } from './events.ts'
import { detectEvents } from './detection.ts'
import { harmonicNode } from './harmony.ts'
import { makeMidi, readMidi } from './midi.ts'
import { clamp, steps, msg, download, noteName } from './util.ts'
import type { Engine } from './audio.ts'
import type { Project, Note } from './types.ts'
import type { PatchNode, Patch } from './patchTypes.ts'

export function Scope({ node }: { node: PatchNode }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!
    const signal = getComputedStyle(ctx.canvas).color
    const a = new Float32Array(1024),
      b = new Float32Array(1024),
      s = new Uint8Array(512)
    let raf = 0
    function tick() {
      raf = requestAnimationFrame(tick)
      const meter = io.meters.get(node.id)
      ctx.clearRect(0, 0, 320, 100)
      ctx.fillStyle = '#252a2f'
      ctx.fillRect(0, 50, 320, 1)
      if (!meter) return
      const [l, r] = meter
      l.getFloatTimeDomainData(a)
      ctx.lineWidth = 2
      ctx.strokeStyle = ctx.fillStyle = signal
      if (node.kind === 'spectrum') {
        l.getByteFrequencyData(s)
        for (let i = 0; i < 64; i++) {
          const from = Math.floor(2 ** ((i * 9) / 64)) - 1
          const to = Math.floor(2 ** (((i + 1) * 9) / 64))
          const h = Math.max(...s.slice(from, to)) / 2.55
          ctx.fillRect(i * 5, 100 - h, 4, h)
        }
      } else if (node.kind === 'audioMeter') {
        const peak = a.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
          rms = Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length)
        ctx.font = '19px monospace'
        ;[peak, rms].forEach((v, i) => {
          const db = 20 * Math.log10(Math.max(0.0001, v))
          ctx.fillStyle = v > 1 ? '#ff9064' : signal
          ctx.fillText((i ? 'RMS  ' : 'Peak ') + db.toFixed(1) + ' dB', 4, 21 + 49 * i)
          ctx.fillRect(4, 27 + 49 * i, clamp(db + 64, 0, 64) * 4.8, 11)
        })
      } else {
        r?.getFloatTimeDomainData(b)
        ctx.beginPath()
        for (let i = 0; i < a.length; i++)
          ctx.lineTo(r ? 160 + a[i] * 90 : (i * 320) / a.length, 50 - (r ? b[i] : a[i]) * 87)
        ctx.stroke()
      }
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [node.id, node.kind])
  return <canvas className="patch-scope" ref={ref} width={320} height={100} />
}

export type ToolProps = {
  node: PatchNode
  patch: Patch
  project: Project
  playing: boolean
  engine: Engine
  set: (change: Partial<PatchNode>, label?: string) => void
  save: (p: Patch, label: string, bpm?: number, key?: string) => void
  notify: (m: string) => void
  restart: () => void
}
export function PatternEditor({
  node,
  set,
  span,
  notify,
}: {
  node: PatchNode
  set: ToolProps['set']
  span: number
  notify: ToolProps['notify']
}) {
  const [octave, oct] = useState(5),
    [page, go] = useState(0),
    [length, gate] = useState(1),
    [velocity, vel] = useState(0.8)
  const pattern = node.pattern ?? []
  const start = Math.min(page * 16, Math.floor((span - 1) / 16) * 16)
  const pitchBase = octave * 12
  function change(pattern: Note[]) {
    set({ pattern }, 'Edit note grid')
  }
  return (
    <div className="pt-pattern">
      <div className="pt-row">
        <button onClick={() => oct(octave - 1)} disabled={!octave}>
          −
        </button>
        {noteName(pitchBase)}
        <button disabled={octave === 10} onClick={() => oct(octave + 1)}>
          +
        </button>
        <button disabled={!start} onClick={() => go(start / 16 - 1)}>
          ‹
        </button>
        {start + 1}–{Math.min(span, start + 16)}
        <button disabled={start + 16 >= span} onClick={() => go(start / 16 + 1)}>
          ›
        </button>
      </div>
      <div className="pt-roll">
        {steps(12).map((i) => {
          const pitch = pitchBase + 11 - i
          return (
            <div key={i}>
              <small>{noteName(pitch)}</small>
              {steps(16).map((j) => {
                const step = start + j,
                  n = pattern.find((e) => Math.floor(e.step) === step && Math.round(e.pitch) === pitch)
                return (
                  <button
                    key={j}
                    className={n ? 'lit' : ''}
                    disabled={step >= span || pitch > 127}
                    title={noteName(pitch) + ' · ' + (step + 1)}
                    style={n ? { opacity: 0.3 + n.velocity * 0.7 } : undefined}
                    onClick={() =>
                      change(
                        n ? pattern.filter((e) => e !== n) : [...pattern, { pitch, step, length, velocity }],
                      )
                    }
                  />
                )
              })}
            </div>
          )
        })}
      </div>
      <label>
        Gate · {length} steps
        <input
          type="range"
          min={0.25}
          max={16}
          step={0.25}
          value={length}
          onChange={(e) => gate(+e.target.value)}
        />
      </label>
      <label>
        Velocity · {Math.round(velocity * 100)}
        <input
          type="range"
          min={0.01}
          max={1}
          step={0.01}
          value={velocity}
          onChange={(e) => vel(+e.target.value)}
        />
      </label>
      <div className="pt-row">
        <label className="pt-btn">
          Load MIDI
          <input
            type="file"
            hidden
            accept=".mid,.midi"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f)
                try {
                  if (f.size > 2e6) throw Error('MIDI file too large')
                  const notes = readMidi(new Uint8Array(await f.arrayBuffer()), span)
                  change(notes)
                  oct(Math.floor(notes[0].pitch / 12))
                  go(Math.floor(notes[0].step / 16))
                } catch (err) {
                  notify(msg(err))
                }
            }}
          />
        </label>
        <button
          onClick={() => change(pattern.map((n) => ({ ...n, step: Math.min(span - 1, Math.round(n.step)) })))}
        >
          Quantize
        </button>
        <button onClick={() => change([])}>Clear</button>
      </div>
    </div>
  )
}
const sampleNodes: readonly string[] = [
  ...sampleKinds.filter((k) => k !== 'instrumentBank'),
  ...extraSampleKinds,
  'sampleFinder',
  'beatBloks',
  'convolutionRoom',
]
function Recorder({ node, notify, set, playing }: ToolProps) {
  const selection = useRef(0)
  useEffect(
    () => () => {
      selection.current++
    },
    [node.id],
  )
  const [auto, setAuto] = useState(false)
  const [samples, refresh] = useState<Sample[]>([]),
    [rec, setRec] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const accepts = sampleNodes.includes(node.kind)
  const [query, search] = useState('')
  useEffect(() => {
    void listSamples().then(refresh)
    return () => {
      if (recorder.current?.state === 'recording') recorder.current.stop()
    }
  }, [])
  const [captured, take] = useState<Sample>()
  async function choose(sample: string | undefined, reason: string, request = ++selection.current) {
    try {
      if (node.kind === 'convolutionRoom' && sample) {
        const buffer = await decodeSample(new OfflineAudioContext(2, 1, 48000), sample)
        if (!validImpulse(buffer)) throw Error(tr(irError))
      }
      if (node.kind !== 'convolutionRoom' || selection.current === request) set({ sample }, reason)
    } catch (e) {
      if (selection.current === request) notify(msg(e))
    }
  }
  async function load(name: string, file: Blob) {
    const request = ++selection.current
    try {
      const sample = await storeSample(name, file)
      if (accepts) await choose(sample, 'Assign sample', request)
      else {
        take({ id: sample, name, blob: file })
        notify('Take stored in this browser’s sample library')
      }
      refresh(await listSamples())
    } catch (e) {
      notify(msg(e))
    }
  }
  function record() {
    if (rec) {
      recorder.current?.stop()
      return
    }
    try {
      const out = io.outputs.get(node.id)
      if (!out) throw Error('Press Play to enable this tap')
      const dest = (out.context as AudioContext).createMediaStreamDestination()
      out.connect(dest)
      const media = new MediaRecorder(dest.stream)
      const chunks: Blob[] = []
      media.ondataavailable = (e) => chunks.push(e.data)
      media.onstop = () => {
        try {
          out.disconnect(dest)
        } catch {
          /* graph has changed */
        }
        dest.stream.getTracks().forEach((t) => t.stop())
        setRec(false)
        void load('Take ' + new Date().toLocaleTimeString(), new Blob(chunks, { type: media.mimeType }))
      }
      media.start()
      recorder.current = media
      setRec(true)
    } catch (e) {
      notify(msg(e))
    }
  }
  return (
    <div className="pt-box">
      <b>{accepts ? 'Sample library' : 'Record this output'}</b>
      {accepts ? (
        <>
          <input
            aria-label="Search samples"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="Search samples"
          />
          <select
            aria-label="Sample library"
            value={node.sample ?? ''}
            onChange={(e) => void choose(e.target.value || undefined, 'Choose sample')}
          >
            <option value="">No sample</option>
            {samples
              .filter((s) => s.name.toLowerCase().includes(query.toLowerCase()) || node.sample === s.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
          <label className="pt-btn">
            Import audio
            <input
              hidden
              type="file"
              accept="audio/*"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void load(f.name, f)
                e.target.value = ''
              }}
            />
          </label>
          <small>Stored in this browser. Share as HTML to include the audio.</small>
        </>
      ) : (
        <>
          <button className={rec ? 'is-red' : ''} onClick={record} disabled={auto}>
            {rec ? '■ Finish take' : '● Record signal'}
          </button>
          {captured && (
            <button onClick={() => download(captured.blob, captured.name.replaceAll(':', '-') + '.webm')}>
              Download take
            </button>
          )}
          <small>Takes appear in the Sampler library. Keep this module selected while recording.</small>
          {node.kind === 'sampleCapturer' && (
            <ThresholdCapture
              id={node.id}
              enabled={!rec && !node.bypass}
              playing={playing}
              active={setAuto}
              notify={notify}
            />
          )}
        </>
      )}
    </div>
  )
}

export function ModuleTools(props: ToolProps) {
  const { node, project, patch, playing, engine, notify, set, restart } = props
  const spec = specs[node.kind]
  const [mic, setMic] = useState(!!io.input?.active)
  useEffect(() => {
    const check = () => setMic(!!io.input?.active)
    window.addEventListener('inputchange', check)
    return () => window.removeEventListener('inputchange', check)
  }, [])
  const router = useMidiRouter(engine)
  const [lane, selectLane] = useState('')
  const span = stepsFor(patch)
  const [monitor, display] = useState('')
  const events = useMemo(() => {
    try {
      return noteStream({ ...project, patch }).get(node.id) ?? []
    } catch {
      return []
    }
  }, [project, patch, node.id])
  useEffect(() => {
    const update = () => display(eventMonitor(node.kind, events, engine.getStep()))
    update()
    const timer = window.setInterval(update, 90)
    return () => window.clearInterval(timer)
  }, [engine, node.kind, events])
  function play(pitch: number, velocity = 0.8, length = 2) {
    if (!playing) {
      notify('Press Play before performing.')
      return
    }
    const note = { pitch, step: 0, length, velocity }
    engine.trigger(node.id, note)
  }
  const points = node.automation?.[lane] ?? []
  const param = spec.params[lane]
  const [pos, position] = useState(0),
    [val, value] = useState(0)
  return (
    <>
      {node.kind === 'input' && (
        <button
          className={mic ? 'is-red' : ''}
          onClick={async () => {
            try {
              if (io.input?.active) stopInput()
              else {
                io.input = await navigator.mediaDevices.getUserMedia({
                  audio: {
                    channelCount: { ideal: 2 },
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                  },
                })
                io.input.getAudioTracks()[0]?.addEventListener('ended', stopInput, { once: true })
                window.dispatchEvent(new Event('inputchange'))
              }
              setMic(!!io.input?.active)
              if (playing) restart()
            } catch (e) {
              notify(msg(e))
            }
          }}
        >
          {mic ? 'Disable input' : 'Enable microphone'}
        </button>
      )}
      {['push2Control', 'grid', 'dotSequencer'].includes(node.kind) && (
        <PadGrid node={node} set={set} play={play} />
      )}
      {node.kind === 'script' && <PythonModule {...props} />}
      {node.kind === 'scriptStatus' && (
        <ScriptMonitor
          ids={patch.nodes.filter((n) => n.kind === 'script').map((n) => n.id)}
          engine={engine}
        />
      )}
      {['sampleFinder', 'beatBloks'].includes(node.kind) && (
        <SampleLab key={node.sample} {...{ node, set, notify }} />
      )}
      {['eq', 'basicEq', 'biquad', 'butterworth'].includes(node.kind) && <FilterResponse node={node} />}
      <SpacePanel node={node} />
      {['dynamicEq', 'bandCompressor'].includes(node.kind) && (
        <MixMeter key={node.id} id={node.id} bands={node.kind === 'dynamicEq' ? 1 : 3} />
      )}
      {(node.kind === 'acoustic' || node.kind === 'instrumentBank') && (
        <InstrumentLab key={node.id} {...{ node, set, span, engine, notify }} />
      )}
      <Controllers {...{ node, set, play }} />
      <ExtraPanel {...props} />
      {!node.rings?.length && <SequencerPanel key={node.id} {...props} />}
      <SequenceTools key={'sq-' + node.id} {...props} />
      <PerformanceTools {...props} events={events} />
      <LoopTools {...props} />
      <MediaTools {...props} />
      <ControlStudio key={'ctrl-' + node.id} {...props} />
      {node.kind === 'noteStrummer' && <StrumControl key={node.id} {...props} />}
      {node.kind === 'ramper' && (
        <button disabled={node.bypass} onClick={() => play(60, 1, 0.125)}>
          Restart sweep
        </button>
      )}
      <TouchPad node={node} set={set} />
      {['waveShaper', 'expression'].includes(node.kind) && <FormulaPanel node={node} set={set} />}
      {node.kind === 'noteCreator' && (
        <button onClick={() => play(node.params.pitch, node.params.velocity, node.params.duration)}>
          Play note
        </button>
      )}
      {node.kind === 'pulseButton' && (
        <button onClick={() => play(60, node.params.velocity)}>Fire pulse</button>
      )}
      {['noteSinger', 'audioToPulse'].includes(node.kind) && (
        <p>
          Patch an audio input for live tracking. Use Analyze audio for patterns included in offline renders.
        </p>
      )}
      {node.kind === 'scriptStatus' && (
        <p>
          {events.length
            ? events.length +
              ' events · pitches ' +
              Math.min(...events.map((e) => e.pitch)) +
              '–' +
              Math.max(...events.map((e) => e.pitch))
            : 'No valid script events'}
        </p>
      )}
      {monitor &&
        ![
          'scaleDetect',
          'gridNoteDisplayer',
          'modulationVisualizer',
          'chordDisplayer',
          'noteStream',
        ].includes(node.kind) && (
          <pre style={{ whiteSpace: 'pre-wrap', color: 'var(--mint)' }}>{monitor}</pre>
        )}
      {(node.kind === 'sampleCapturer' || node.kind === 'input' || sampleNodes.includes(node.kind)) && (
        <Recorder {...props} />
      )}
      {['beats', 'sampleCanvas'].includes(node.kind) && (
        <ClipTimeline key={node.sample} {...{ node, set, span }} />
      )}
      {['samplerGrid', 'drumPlayer'].includes(node.kind) && (
        <SamplePads key={node.sample} {...{ node, set, play }} />
      )}
      {node.kind !== 'noteExpression' &&
        !node.stages?.length &&
        (Object.hasOwn(eventTextExamples, node.kind) || node.kind === 'label' || node.kind === 'comment') && (
          <textarea
            aria-label="Module text"
            key={node.text}
            rows={4}
            defaultValue={node.text ?? eventTextExamples[node.kind]}
            onBlur={(e) => {
              if (e.target.value !== node.text) set({ text: e.target.value }, 'Edit ' + spec.name)
            }}
          />
        )}
      {node.kind === 'liveKeys' && <MidiKeys {...{ router, node, playing, notify, restart }} />}
      {['audioToPulse', 'noteSinger'].includes(node.kind) && (
        <label className="pt-btn">
          Analyze audio
          <input
            type="file"
            hidden
            accept="audio/*"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              try {
                if (f.size > 64000000) throw Error('Use a clip under 64 MB')
                const ctx = new OfflineAudioContext(1, 1, 22050)
                const buf = await ctx.decodeAudioData(await f.arrayBuffer())
                const pattern = detectEvents(
                  node.kind,
                  buf
                    .getChannelData(0)
                    .subarray(0, Math.min(120, (span * 15) / project.bpm) * buf.sampleRate),
                  buf.sampleRate,
                  project.bpm,
                  harmonicNode(node, patch).params,
                  patch.tuning,
                ).filter((n) => n.step < span)
                if (!pattern.length) throw Error('No events detected')
                set({ pattern }, 'Extract ' + pattern.length + ' events')
              } catch (e) {
                notify(msg(e))
              }
            }}
          />
        </label>
      )}
      {[
        'liveKeys',
        'noteGrid',
        'noteLooper',
        'playSequencer',
        'eventCanvas',
        'audioToPulse',
        'noteSinger',
      ].includes(node.kind) && <PatternEditor node={node} set={set} span={span} notify={notify} />}
      {outlet(node.kind) === 'events' && (
        <div className="pt-box">
          <div className="pt-row">
            <b>{events.length} events</b>
            <button
              disabled={!events.length}
              onClick={() =>
                download(
                  new Blob([makeMidi(events, project.bpm, patch.beats, patch.beatUnit)], {
                    type: 'audio/midi',
                  }),
                  node.id + '.mid',
                )
              }
            >
              Export MIDI
            </button>
          </div>
          <svg className="pt-plot" viewBox="0 0 230 55">
            {events.slice(0, 1024).map((n, i) => (
              <rect
                key={i}
                x={(n.step / span) * 230}
                y={50 - (n.pitch % 60) * 0.8}
                width={Math.max(1, (n.length / span) * 230)}
                height="2.3"
                fill="var(--lead)"
                opacity={0.2 + 0.8 * n.velocity}
              />
            ))}
          </svg>
          <small>
            {events
              .slice(0, 9)
              .map((e) => noteName(Math.round(e.pitch)))
              .join(' · ')}
          </small>
        </div>
      )}
      {!!spec.modulatable?.length && (
        <div className="pt-box">
          <b>Automation</b>
          <select
            aria-label="Automation lane"
            value={lane}
            onChange={(e) => {
              selectLane(e.target.value)
              value(node.params[e.target.value] ?? 0)
            }}
          >
            <option value="">Choose parameter</option>
            {spec.modulatable.map((k) => (
              <option value={k} key={k}>
                {tr(spec.params[k].label)} · {node.automation?.[k]?.length ?? 0}
              </option>
            ))}
          </select>
          {param && (
            <>
              <svg
                className="pt-plot"
                viewBox="0 0 230 60"
                onPointerDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  position(clamp(Math.round(((e.clientX - rect.left) / rect.width) * span), 0, span - 1))
                  value(
                    clamp(
                      param.min +
                        Math.round(
                          ((1 - (e.clientY - rect.top) / rect.height) * (param.max - param.min)) / param.step,
                        ) *
                          param.step,
                      param.min,
                      param.max,
                    ),
                  )
                }}
              >
                <polyline
                  fill="none"
                  stroke="var(--blue)"
                  points={points
                    .map(
                      (p) =>
                        (p.step / span) * 230 +
                        ',' +
                        (60 - ((p.value - param.min) * 60) / (param.max - param.min)),
                    )
                    .join(' ')}
                />
                <circle
                  cx={(pos / span) * 230}
                  cy={60 - ((val - param.min) * 60) / (param.max - param.min)}
                  r="3"
                  fill="var(--ink)"
                />
              </svg>
              <div className="pt-row">
                Step
                <input
                  type="number"
                  aria-label="Automation time"
                  max={span - 1}
                  min={0}
                  value={pos}
                  onChange={(e) => position(clamp(+e.target.value, 0, span - 1))}
                />
                Value
                <input
                  type="number"
                  aria-label="Automation value"
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  value={Number(val.toFixed(5))}
                  onChange={(e) => value(clamp(+e.target.value, param.min, param.max))}
                />
              </div>
              <div className="pt-row">
                <button
                  onClick={() =>
                    set(
                      {
                        automation: {
                          ...node.automation,
                          [lane]: [...points.filter((p) => p.step !== pos), { step: pos, value: val }].sort(
                            (a, b) => a.step - b.step,
                          ),
                        },
                      },
                      'Write automation',
                    )
                  }
                >
                  Set point
                </button>
                <button
                  onClick={() =>
                    set({ automation: { ...node.automation, [lane]: points.filter((p) => p.step !== pos) } })
                  }
                >
                  Remove
                </button>
                <button onClick={() => set({ automation: { ...node.automation, [lane]: [] } })}>Clear</button>
              </div>
              <small>{points.map((p) => p.step + ' → ' + Number(p.value.toFixed(3))).join(' · ')}</small>
            </>
          )}
        </div>
      )}
      <MidiControls {...{ router, node, playing, notify, restart }} />
    </>
  )
}

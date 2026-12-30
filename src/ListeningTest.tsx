import { useEffect, useRef, useState } from 'react'
import { Download, Headphones, Pause, Play, RotateCcw } from 'lucide-react'
import { exportWav, type Engine } from './audio'
import type { Project } from './types.ts'
import { createEffect, effectSpecs, prepareEffects } from './effects'
import { translate as tr, moduleTitle } from './i18n'
import { makeNode } from './patch'
import { factorySounds, type Sound } from './sounds'
import { soundPreview } from './soundPreview'
import { voiceSpecs } from './voices'
import './ListeningTest.css'

const rate = 48000
const modes = ['Sound presets', 'Audio files', 'Dry / processed'] as const
const refs = ['A', 'B', 'X'] as const
type Reference = 'A' | 'B'
type Source = Reference | 'X'
type Entry = Sound & { kind: string }
type Stimulus = { buffer: AudioBuffer; name: string; offset: number; metadata?: Record<string, unknown> }
type Session = {
  a: Stimulus
  b: Stimulus
  draws: Reference[]
  responses: Reference[]
  gains: [number, number]
  frames: number
  started: string
  finished?: string
  bpm: number
}
const presets = (kinds: string[]) => kinds.flatMap((kind) => factorySounds(kind).map((s) => ({ ...s, kind })))
const voiceOptions = () =>
  presets(Object.keys(voiceSpecs).sort((a, b) => Number(b === 'acoustic') - Number(a === 'acoustic')))
const effectOptions = () => presets(Object.keys(effectSpecs))
const nodeFor = (s: Entry) => makeNode(s.kind, 'abx', 0, 0, s.set)
const symbol = (): Reference => (crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'A' : 'B')
const stamp = (s: number) => Math.floor(s / 60) + ':' + (s % 60).toFixed(1).padStart(4, '0')

// Upper tail of the exact B(n, 1/2) distribution for a preselected trial count.
// n <= 24 keeps every coefficient and their sum exactly representable.
function result(session: Session) {
  const n = session.draws.length
  const trials = session.draws.map((x, i) => ({
    x,
    answer: session.responses[i],
    correct: x === session.responses[i],
  }))
  const hits = trials.filter((t) => t.correct).length
  let sum = 0,
    term = 1
  for (let k = 0; k <= n; k++) {
    if (k >= hits) sum += term
    term = (term * (n - k)) / (k + 1)
  }
  return { trials, hits, total: n, accuracy: hits / n, pOneSided: sum / 2 ** n }
}

function excerpt(buffer: AudioBuffer, offset: number, seconds: number) {
  const first = Math.round(offset * rate)
  const frames = Math.min(buffer.length - first, Math.round(seconds * rate))
  if (frames < rate * 0.1) throw Error('Audio too short')
  const part = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate })
  for (let c = 0; c < 2; c++)
    part
      .getChannelData(c)
      .set(buffer.getChannelData(c % buffer.numberOfChannels).subarray(first, first + frames))
  return part
}

async function decode(file: File, offset: number, seconds: number): Promise<Stimulus> {
  if (!file.size || file.size > 64 * 1024 * 1024) throw Error('Invalid file size')
  const decoder = new OfflineAudioContext(2, 1, rate)
  const source = await decoder.decodeAudioData(await file.arrayBuffer())
  if (source.numberOfChannels > 2) throw Error('Stereo or mono only')
  const buffer = excerpt(source, offset, seconds)
  return {
    buffer,
    name: file.name,
    offset,
    metadata: { channels: source.numberOfChannels, sourceSeconds: source.duration, bytes: file.size },
  }
}
async function renderProject(
  project: Project,
  master: number,
  offset: number,
  seconds: number,
): Promise<Stimulus> {
  const snapshot = structuredClone(project)
  if (
    snapshot.patch?.nodes.some(
      (n) => !n.bypass && (n.kind === 'input' || (n.kind === 'vinylControl' && n.params.deck)),
    )
  )
    throw Error('Live input')
  const wav = await exportWav(snapshot, master)
  const source = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await wav.arrayBuffer())
  return {
    buffer: excerpt(source, offset, seconds),
    name: snapshot.name,
    offset,
    metadata: { source: 'project', sourceSeconds: source.duration, master },
  }
}
async function processFile(dry: Stimulus, sound: Entry, bpm: number): Promise<Stimulus> {
  const ctx = new OfflineAudioContext(2, dry.buffer.length, rate)
  await prepareEffects(ctx)
  const fx = createEffect(ctx, nodeFor(sound), bpm)
  if (!fx?.input || !fx.output) throw Error('Unavailable effect')
  try {
    const source = ctx.createBufferSource()
    source.buffer = dry.buffer
    source.connect(fx.input)
    fx.output.connect(ctx.destination)
    source.start()
    return {
      buffer: await ctx.startRendering(),
      name: dry.name + ' · ' + sound.name,
      offset: dry.offset,
      metadata: { kind: sound.kind, preset: sound.name, params: sound.set },
    }
  } finally {
    fx.dispose?.()
  }
}
async function instrument(s: Entry, bpm: number, pitch: number): Promise<Stimulus> {
  const buffer = await soundPreview(nodeFor(s), bpm, false, rate, pitch)
  return { buffer, name: s.name, offset: 0, metadata: { kind: s.kind, pitch, params: s.set } }
}
function measure(stimulus: Stimulus, n: number) {
  let power = 0,
    peak = 0
  for (let c = 0; c < stimulus.buffer.numberOfChannels; c++) {
    const data = stimulus.buffer.getChannelData(c)
    for (let i = 0; i < n; i++) {
      peak = Math.max(peak, Math.abs(data[i]))
      power += data[i] * data[i]
    }
  }
  const rms = Math.sqrt(power / (n * stimulus.buffer.numberOfChannels))
  if (!Number.isFinite(rms) || rms < 1e-7) throw Error('Invalid signal')
  return { rms, peak }
}
function calibrate(a: Stimulus, b: Stimulus, matched: boolean): { frames: number; gains: [number, number] } {
  const frames = Math.min(a.buffer.length, b.buffer.length)
  const first = measure(a, frames),
    second = measure(b, frames)
  const target = Math.min(0.075, (0.55 * first.rms) / first.peak, (0.55 * second.rms) / second.peak)
  const trim = Math.min(1, 0.55 / Math.max(first.peak, second.peak))
  return { frames, gains: matched ? [target / first.rms, target / second.rms] : [trim, trim] }
}

// All three buttons follow exactly this path, including X→matching reference.
// Never put the answer, names, waveform, independent lengths or levels in the DOM.
function playBuffer(test: Session, which: Source, at: number) {
  const id = which === 'X' ? test.draws[test.responses.length] : which
  const source = id === 'A' ? test.a : test.b
  const gain = test.gains[id === 'A' ? 0 : 1]
  const first = Math.min(test.frames - 1, Math.max(0, Math.round(at * rate)))
  const length = test.frames - first
  const clip = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate })
  for (let c = 0; c < 2; c++) {
    const input = source.buffer.getChannelData(c % source.buffer.numberOfChannels)
    const out = clip.getChannelData(c)
    for (let i = 0; i < length; i++)
      out[i] = input[first + i] * gain * Math.min(1, i / 192, (length - i - 1) / 192)
  }
  return clip
}

export function ListeningTest({
  engine,
  bpm,
  project,
  master = 0.8,
}: {
  engine: Engine
  bpm: number
  project?: Project
  master?: number
}) {
  const [voices] = useState(voiceOptions)
  const [effects] = useState(effectOptions)
  const [mode, chooseMode] = useState(0)
  const [useProject, toggleProject] = useState(false)
  const fromProject = mode === 2 && useProject && !!project
  const [preset, pick] = useState([0, 1, 0])
  const [pitch, tune] = useState(57)
  const [files, upload] = useState<Array<File | undefined>>([])
  const [offsets, setOffsets] = useState([0, 0])
  const [seconds, setSeconds] = useState(12)
  const [rounds, count] = useState(12)
  const [matched, match] = useState(true)
  const [busy, prepare] = useState(false)
  const [error, warn] = useState(false)
  const [stage, show] = useState<'setup' | 'test' | 'results'>('setup')
  const [trial, advance] = useState(0)
  const [source, select] = useState<Source>('A')
  const [playing, setPlaying] = useState(false)
  const [position, display] = useState(0)
  const [heard, mark] = useState<Source[]>([])
  const session = useRef<Session | undefined>(undefined)
  const ticket = useRef(0)
  const current = useRef<{ cancel: () => void; start: number; source: Source; heard?: boolean } | undefined>(
    undefined,
  )
  const elapsed = useRef(0)
  const resumeAfterSeek = useRef(false)
  const focus = useRef<HTMLDivElement>(null)
  const test = session.current
  const duration = (test?.frames ?? 0) / rate
  const ready =
    mode === 0
      ? voices.length > 1
      : (fromProject || !!files[0]) && (mode === 1 ? !!files[1] : effects.length > 0)
  function cursor() {
    const run = current.current
    return Math.min(duration, run ? Math.max(0, (performance.now() - run.start) / 1000) : elapsed.current)
  }
  function pause(reset = false) {
    const time = reset ? 0 : cursor()
    const run = current.current
    current.current = undefined
    run?.cancel()
    elapsed.current = time
    display(time)
    setPlaying(false)
  }
  useEffect(() => {
    const abortSeek = (e: KeyboardEvent) => {
      if (e.key === 'F8') resumeAfterSeek.current = false
    }
    window.addEventListener('keydown', abortSeek)
    return () => {
      window.removeEventListener('keydown', abortSeek)
      ticket.current++
      const run = current.current
      current.current = undefined
      run?.cancel()
    }
  }, [])
  useEffect(() => {
    if (stage !== 'setup') focus.current?.focus()
  }, [stage, trial])
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      const run = current.current
      if (!run) return
      const time = cursor()
      display(time)
      if (time - elapsed.current >= 0.05 && !run.heard) {
        run.heard = true
        mark((prev) => (prev.includes(run.source) ? prev : [...prev, run.source]))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, duration])
  async function start() {
    const id = ++ticket.current
    warn(false)
    prepare(true)
    try {
      const first =
        mode === 0
          ? await instrument(voices[preset[0]], bpm, pitch)
          : fromProject
            ? await renderProject(project, master, offsets[0], seconds)
            : await decode(files[0]!, offsets[0], seconds)
      if (id !== ticket.current) return
      const second =
        mode === 0
          ? await instrument(voices[preset[1]], bpm, pitch)
          : mode === 1
            ? await decode(files[1]!, offsets[1], seconds)
            : await processFile(first, effects[preset[2]], bpm)
      if (id !== ticket.current) return
      const [a, b] = symbol() === 'A' ? [first, second] : [second, first]
      session.current = {
        a,
        b,
        ...calibrate(a, b, matched),
        bpm,
        draws: Array.from({ length: rounds }, symbol),
        responses: [],
        started: new Date().toISOString(),
      }
      mark([])
      advance(0)
      show('test')
    } catch {
      if (id === ticket.current) warn(true)
    } finally {
      if (id === ticket.current) prepare(false)
    }
  }
  function play(which: Source, from = cursor()) {
    if (!test || stage !== 'test') return
    const at = from >= duration - 0.05 ? 0 : from
    pause()
    warn(false)
    select(which)
    try {
      const clip = playBuffer(test, which, at)
      const run = { cancel: () => {}, source: which, start: performance.now() - at * 1000 }
      current.current = run
      elapsed.current = at
      display(at)
      setPlaying(true)
      run.cancel = engine.audition(
        async () => clip,
        (e) => {
          if (current.current !== run) return
          const t = cursor()
          current.current = undefined
          elapsed.current = t >= duration - 0.05 ? 0 : t
          display(elapsed.current)
          setPlaying(false)
          if (e) warn(true)
        },
      )
    } catch {
      pause()
      warn(true)
    }
  }
  function seek(t: number) {
    if (current.current) play(source, t)
    else {
      elapsed.current = t
      display(t)
    }
  }
  function answer(choice: Reference) {
    if (!test || test.responses.length !== trial || !refs.every((x) => heard.includes(x))) return
    pause(true)
    test.responses.push(choice)
    select('X')
    mark((h) => h.filter((x) => x !== 'X'))
    if (test.responses.length === rounds) {
      test.finished = new Date().toISOString()
      show('results')
    } else advance(test.responses.length)
  }
  function reset() {
    ticket.current++
    pause(true)
    warn(false)
    prepare(false)
    select('A')
    session.current = undefined
    show('setup')
  }
  function save() {
    if (!test || stage !== 'results' || test.responses.length !== rounds) return
    const describe = (s: Stimulus, gain: number) => ({
      name: s.name,
      offsetSeconds: s.offset,
      gain,
      ...s.metadata,
    })
    const data = {
      format: 'WIRELUDE ABX 1',
      started: test.started,
      finished: test.finished,
      mode: modes[mode],
      sampleRate: rate,
      frames: test.frames,
      bpm: test.bpm,
      matchedRMS: matched,
      A: describe(test.a, test.gains[0]),
      B: describe(test.b, test.gains[1]),
      ...result(test),
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'Wirelude-ABX-' + test.started.slice(0, 10) + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const picker = (id: number, options: Entry[], title: string) => (
    <label className="abx-field">
      {title}
      <select
        value={preset[id]}
        onChange={(e) => {
          const next = [...preset]
          next[id] = +e.target.value
          pick(next)
        }}
      >
        {options.map((s, i) => (
          <option key={s.kind + i} value={i}>
            {moduleTitle((voiceSpecs[s.kind] ?? effectSpecs[s.kind]).name)} · {s.name}
          </option>
        ))}
      </select>
    </label>
  )
  const file = (i: number) => (
    <div className="abx-file">
      {fromProject ? (
        <div className="abx-field">
          <bdi>{project.name}</bdi>
        </div>
      ) : (
        <label className="abx-field">
          {tr('Audio file')} {i + 1}
          <input
            type="file"
            accept="audio/*"
            onChange={(e) => {
              const next = [...files]
              next[i] = e.target.files?.[0]
              upload(next)
              warn(false)
            }}
          />
          {files[i] && <bdi>{files[i]!.name}</bdi>}
        </label>
      )}
      <label className="abx-field">
        {tr('Start')} (s)
        <input
          type="number"
          min={0}
          max={86400}
          step={0.01}
          value={offsets[i]}
          onChange={(e) => {
            const next = [...offsets]
            next[i] = Math.min(86400, Math.max(0, +e.target.value))
            setOffsets(next)
          }}
        />
      </label>
    </div>
  )
  const summary = test && stage === 'results' ? result(test) : undefined
  return (
    <div
      className="abx"
      ref={focus}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (stage !== 'test' || e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.nativeEvent.isComposing)
          return
        const key = e.key.toUpperCase()
        if (key === 'A' || key === 'B' || key === 'X') {
          e.preventDefault()
          play(key)
        }
        if (key === ' ' && e.target === focus.current) {
          e.preventDefault()
          if (playing) pause()
          else play(source)
        }
      }}
    >
      {stage === 'setup' && (
        <>
          <p>{tr('Listen to A, B and X. Decide which one matches X.')}</p>
          <fieldset disabled={busy}>
            <div className="abx-modes">
              {modes.map((modeName, i) => (
                <button
                  type="button"
                  key={modeName}
                  aria-pressed={mode === i}
                  onClick={() => {
                    chooseMode(i)
                    warn(false)
                  }}
                >
                  {tr(modeName)}
                </button>
              ))}
            </div>
            {mode === 0 ? (
              <div className="abx-pair">
                {picker(0, voices, tr('Instrument') + ' 1')}
                {picker(1, voices, tr('Instrument') + ' 2')}
              </div>
            ) : (
              <>
                {mode === 2 && project && (
                  <button
                    type="button"
                    className={fromProject ? 'primary' : ''}
                    aria-pressed={fromProject}
                    onClick={() => {
                      toggleProject(!fromProject)
                      warn(false)
                    }}
                  >
                    {tr('Use current project')}
                  </button>
                )}
                {file(0)}
                {mode === 1 ? file(1) : picker(2, effects, tr('Sound preset'))}
                {!fromProject && <small>{tr('Local only. Mono or stereo, up to 64 MB per file.')}</small>}
              </>
            )}
            <div className="abx-options">
              {mode === 0 ? (
                <label>
                  {tr('Pitch')}{' '}
                  <select value={pitch} onChange={(e) => tune(+e.target.value)}>
                    {[33, 45, 57, 69, 81].map((n) => (
                      <option key={n} value={n}>
                        {'A' + (n - 21) / 12}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>
                  {tr('Length')}{' '}
                  <select value={seconds} onChange={(e) => setSeconds(+e.target.value)}>
                    {[2, 5, 12, 20, 30].map((n) => (
                      <option key={n} value={n}>
                        {n} s
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {tr('Trials')}{' '}
                <select value={rounds} onChange={(e) => count(+e.target.value)}>
                  {[5, 8, 12, 16, 20, 24].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                <input type="checkbox" checked={matched} onChange={(e) => match(e.target.checked)} />
                {tr('Match level')} (RMS)
              </label>
            </div>
          </fieldset>
          <div className="abx-actions">
            {busy ? (
              <button onClick={reset}>{tr('Cancel')}</button>
            ) : (
              <small>{tr('Source names stay hidden until the last answer.')}</small>
            )}
            <button className="primary" disabled={!ready || busy} onClick={() => void start()}>
              <Headphones size={14} />
              {busy ? tr('Preparing audio…') : tr('Start test')}
            </button>
          </div>
        </>
      )}
      {test && stage === 'test' && (
        <>
          <div className="abx-round" aria-live="polite">
            <strong>
              {tr('Trial')} {trial + 1} / {rounds}
            </strong>
            <progress max={rounds} value={trial} aria-label={tr('Trials')} />
          </div>
          <div className="abx-console">
            <div className="abx-refs" dir="ltr">
              {refs.map((k) => (
                <button
                  aria-label={k}
                  key={k}
                  aria-current={source === k || undefined}
                  aria-pressed={playing && source === k}
                  onClick={() => play(k)}
                >
                  <strong>{k}</strong>
                  <Play size={13} fill="currentColor" />
                </button>
              ))}
            </div>
            <div className="abx-transport" dir="ltr">
              <button aria-label={tr('Restart')} onClick={() => play(source, 0)}>
                <RotateCcw size={15} />
              </button>
              <button
                aria-label={tr(playing ? 'Pause' : 'Play')}
                onClick={() => (playing ? pause() : play(source))}
              >
                {playing ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <input
                type="range"
                min={0}
                max={duration}
                step="0.001"
                aria-label={tr('Position')}
                value={position}
                onPointerDown={(e) => {
                  resumeAfterSeek.current = !!current.current
                  e.currentTarget.setPointerCapture(e.pointerId)
                  pause()
                }}
                onPointerCancel={() => {
                  resumeAfterSeek.current = false
                }}
                onPointerUp={(e) => {
                  if (resumeAfterSeek.current) play(source, +e.currentTarget.value)
                  resumeAfterSeek.current = false
                }}
                onChange={(e) => seek(+e.target.value)}
              />
              <span>
                {stamp(position)} / {stamp(duration)}
              </span>
            </div>
          </div>
          <small>{tr('Use A, B or X to switch at the same position.')}</small>
          <div className="abx-decision">
            <strong>{tr('Which matches X?')}</strong>
            <div>
              {(['A', 'B'] as const).map((k) => (
                <button
                  disabled={error || !refs.every((x) => heard.includes(x))}
                  key={k}
                  onClick={() => answer(k)}
                  dir="ltr"
                >
                  X = {k}
                </button>
              ))}
            </div>
          </div>
          <div className="abx-actions">
            <small>
              {!heard.includes('A') || !heard.includes('B')
                ? tr('Listen to A, B and X. Decide which one matches X.')
                : !heard.includes('X')
                  ? tr('Listen to X first.')
                  : null}
            </small>
            <button onClick={reset}>{tr('End test')}</button>
          </div>
        </>
      )}
      {summary && test && (
        <>
          <div className="abx-score" aria-live="polite">
            <span>
              <strong>
                {summary.hits} / {summary.total}
              </strong>
              {tr('Correct')}
            </span>
            <span>
              <strong>{+(100 * summary.accuracy).toFixed(1)}%</strong>
              {tr('Accuracy')}
            </span>
            <span>
              <strong dir="ltr">{summary.pOneSided.toPrecision(5)}</strong>
              {tr('One-sided p')}
            </span>
          </div>
          <p>
            {tr(
              'p is the chance of this many correct answers or more by guessing. It does not measure preference.',
            )}
          </p>
          <div className="abx-reveal">
            {[test.a, test.b].map((s, i) => (
              <div key={i}>
                <b>{i ? 'B' : 'A'}</b>
                <bdi>{s.name}</bdi>
                <span dir="ltr">{(20 * Math.log10(test.gains[i])).toFixed(1)} dB</span>
              </div>
            ))}
          </div>
          <details>
            <summary>{tr('Trial details')}</summary>
            <table>
              <thead>
                <tr>
                  <th>{tr('Trial')}</th>
                  <th>X</th>
                  <th>{tr('Answer')}</th>
                  <th>{tr('Correct')}</th>
                </tr>
              </thead>
              <tbody>
                {summary.trials.map((t, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{t.x}</td>
                    <td>{t.answer}</td>
                    <td>{t.correct ? '✓' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <div className="abx-actions">
            <button onClick={reset}>{tr('New test')}</button>
            <button className="primary" onClick={save}>
              <Download size={14} />
              {tr('Export JSON')}
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert">
          {fromProject
            ? tr('Offline audio only, up to 5 minutes. Check permissions, start time and level.')
            : tr('Cannot play this audio. Check the file, start time and signal level.')}
        </p>
      )}
    </div>
  )
}

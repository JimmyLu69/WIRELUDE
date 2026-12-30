import { useState, useRef, useEffect, useMemo } from 'react'
import type { AudioClip, PatchNode, Patch } from './patchTypes.ts'
import type { Note, Project } from './types.ts'
import { decodeSample, storeSample, listSamples, type Sample } from './samples.ts'
import {
  conductor,
  cues,
  cutAudio,
  detectRoot,
  takeAudio,
  hoveredCue,
  livePlayers,
  type Cue,
} from './media-kit.ts'
import { clamp, words } from './events-kit.ts'
import { editPlan, leaderFor, quarterNotes, retainedAudio } from './extra-events.ts'
import { makeNode } from './patch.ts'
import { detectorLevels } from './liveDetection.ts'
import { recordTaps } from './Recorder.tsx'
import { encodeWav } from './audio.ts'
import { noteName, msg, download } from './util.ts'

type Props = {
  node: PatchNode
  project: Project
  patch: Patch
  playing: boolean
  engine: { trigger(id: string, note: Note): unknown }
  set: (change: Partial<PatchNode>, label?: string) => void
  save: (p: Patch, label: string) => void
  notify: (s: string) => void
}
const studio = () => new OfflineAudioContext(2, 1, 48000)
const titles = 'ABCDEFGH'.split('')
const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
const time = (n: number) => Number(n.toFixed(4))
const row = { display: 'grid', gridTemplateColumns: 'repeat(4,minmax(0,1fr))', gap: 4 }
function change({ node, set }: Props, fields: Record<string, number>, label: string) {
  set({ params: { ...node.params, ...fields } }, label)
}
function strike({ node, playing, engine, notify }: Props, pitch: number, length = 4) {
  if (!playing) return notify('Press Play before auditioning a slice.')
  engine.trigger(node.id, { pitch, length, velocity: 0.85, step: 0 })
}
function Reading({ node }: { node: PatchNode }) {
  const [read, set] = useState(detectorLevels.get(node.id))
  useEffect(() => {
    const timer = window.setInterval(() => {
      const latest = detectorLevels.get(node.id)
      set(latest ? { ...latest } : undefined)
    }, 66)
    return () => window.clearInterval(timer)
  }, [node.id])
  const pitch = read?.pitch
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Input peak</b>
        <span>
          {read
            ? node.kind === 'noteSinger'
              ? pitch != null
                ? noteName(pitch)
                : 'No pitch'
              : read.armed
                ? 'Armed'
                : 'Release'
            : 'No live input'}
        </span>
      </div>
      <meter
        aria-label="Detector peak"
        min="0"
        max="1"
        value={Math.min(1, read?.peak ?? 0)}
        style={{ width: '100%' }}
      />
      {read?.bands && (
        <svg viewBox="0 0 240 58" role="img" aria-label="Pitch filter bank">
          {read.bands.map((bin, i, list) => {
            const w = 240 / list.length,
              h = Math.max(1, 54 * Math.min(1, Math.sqrt(bin.peak)))
            return (
              <rect
                key={i}
                x={i * w}
                width={w - 1}
                height={h}
                y={56 - h}
                fill={
                  bin.pitch + 12 * node.params.octave + node.params.transpose === pitch
                    ? 'var(--mint)'
                    : 'var(--lead)'
                }
              >
                <title>{noteName(bin.pitch) + ' · ' + bin.peak.toFixed(3)}</title>
              </rect>
            )
          })}
        </svg>
      )}
      {node.kind === 'audioToPulse' && (
        <small>
          Threshold 0 detects attacks automatically. A positive value waits for the level to fall below it
          before rearming.
        </small>
      )}
    </div>
  )
}
function RecordInput(props: Props) {
  const { node, playing, patch, set, notify } = props
  const [busy, arm] = useState(false),
    [append, join] = useState(false),
    [elapsed, tick] = useState(0)
  const [tap, select] = useState('')
  const stop = useRef<(() => void) | undefined>(undefined)
  const live = useRef(true)
  const player = node.kind === 'samplePlayer'
  const options = patch.cables.filter((c) => c.to === node.id && c.port === 'audio' && !c.tap)
  const source = options.find((c) => c.from === tap)?.from ?? options[0]?.from
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      stop.current?.()
    }
  }, [])
  useEffect(() => {
    if (!playing) stop.current?.()
  }, [playing])
  async function record() {
    if (busy) {
      stop.current?.()
      return
    }
    if (!playing || !source) return notify('Connect one audio output and press Play.')
    arm(true)
    tick(0)
    try {
      const capture = await recordTaps([{ id: source, name: 'Sampler input' }], (seconds) => {
        if (live.current) tick(seconds)
      })
      stop.current = capture.stop
      if (!live.current) capture.stop()
      const { stems } = await capture.result
      if (!live.current) return
      const ctx = studio()
      const buffer = await ctx.decodeAudioData(await stems[0].file.arrayBuffer())
      const previous = player && append && node.sample ? await decodeSample(ctx, node.sample) : undefined
      const { audio, split } = takeAudio(ctx, buffer, node.params.threshold ?? 0, previous)
      const params = { ...node.params, start: 0, length: 1 }
      let text = node.text
      if (player) {
        Object.assign(params, { cues: split ? 2 : 1 })
        text = split
          ? JSON.stringify([
              { start: 0, length: split },
              { start: split, length: 1 - split },
            ])
          : ''
      } else if (node.params.tune) {
        try {
          Object.assign(params, { root: detectRoot(audio) })
        } catch {
          notify('No stable pitch found. Kept the existing root.')
        }
      }
      const sample = await storeSample('Take ' + new Date().toLocaleTimeString(), encodeWav(audio))
      if (live.current) set({ params, text, sample }, 'Use recorded take')
    } catch (e) {
      if (live.current) notify(msg(e))
    } finally {
      stop.current = undefined
      if (live.current) arm(false)
    }
  }
  return (
    <div className="pt-box">
      <b>Record from patch</b>
      {source ? (
        <select
          aria-label="Record source"
          value={source}
          onChange={(e) => select(e.target.value)}
          disabled={busy}
        >
          {options.map((c) => (
            <option value={c.from} key={c.from}>
              {patch.nodes.find((n) => n.id === c.from)?.name ?? c.from}
            </option>
          ))}
        </select>
      ) : (
        <small>Connect an audio output to Audio. For a named tap, place a Gain in between.</small>
      )}
      {player && node.sample && (
        <label>
          Append as second cue
          <input
            aria-label="Append recording"
            type="checkbox"
            checked={append}
            disabled={busy}
            onChange={(e) => join(e.target.checked)}
          />
        </label>
      )}
      <button onClick={() => void record()} disabled={!busy && (!playing || !source)}>
        {busy ? 'Finish take · ' + elapsed.toFixed(1) + ' s' : 'Record input'}
      </button>
      {busy && <small>Keep this panel open. Finish before changing playback or editing the patch.</small>}
    </div>
  )
}

type FieldProps = {
  name: string
  value: number
  min: number
  max: number
  step?: number
  save: (value: number) => void
}
function NumberField({ name, value, min, max, save, step = 0.001 }: FieldProps) {
  return (
    <label>
      {name}
      <input
        aria-label={name}
        key={value}
        type="number"
        defaultValue={time(value)}
        min={min}
        max={max}
        step={step}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const next = clamp(e.currentTarget.valueAsNumber, min, max)
          if (!Number.isFinite(next)) {
            e.currentTarget.value = String(value)
            return
          }
          e.currentTarget.value = String(next)
          if (!same(next, time(value))) save(next)
        }}
      />
    </label>
  )
}

function SourceTools(props: Props) {
  const { node, set, notify, project, patch } = props
  const p = node.params
  const sampler = node.kind === 'sampler',
    producer = node.kind === 'producer'
  const [index, select] = useState(0)
  const points = cues(node)
  const selected = clamp(index, 0, points.length - 1)
  const cue = points[selected]
  const [source, load] = useState<AudioBuffer>()
  useEffect(() => {
    let current = true
    load(undefined)
    if (node.sample)
      void decodeSample(studio(), node.sample)
        .then((buf) => {
          if (current) load(buf)
        })
        .catch((e) => notify(msg(e)))
    return () => {
      current = false
    }
  }, [node.sample])
  if (!node.sample || !source) return null
  function edit(fields: Partial<Cue>) {
    set(
      { text: JSON.stringify(points.map((c, i) => (i === selected ? { ...c, ...fields } : c))) },
      'Edit cue',
    )
  }
  async function extract(downloadOnly = false, which = selected) {
    if (!source) return
    try {
      const ctx = studio()
      const audio = producer
        ? retainedAudio(ctx, source, editPlan(node, patch, source.duration, project.bpm))
        : cutAudio(
            ctx,
            source,
            sampler ? p.start : points[which].start,
            sampler ? p.length : points[which].length,
            !!p.reverse,
          )
      if (audio.length * 4 + 44 > 64 * 1024 * 1024) throw Error('Choose a shorter cut, under 64 MiB.')
      const wav = encodeWav(audio)
      const label =
        (producer ? 'Bars' : sampler ? 'Region' : 'Cue ' + (which + 1)) + '-' + Date.now() + '.wav'
      if (downloadOnly) download(wav, label)
      else {
        await storeSample(label, wav)
        notify('Saved ' + label + ' in the local sample library.')
      }
    } catch (e) {
      notify(msg(e))
    }
  }
  const cueStart = cue.start * source.duration,
    cueLength = cue.length * source.duration
  const first = p.first ?? 60
  return (
    <div className="pt-box">
      {sampler ? (
        <div className="pt-row">
          <button
            onClick={() => {
              try {
                change(props, { root: detectRoot(source) }, 'Detect sample pitch')
              } catch (e) {
                notify(msg(e))
              }
            }}
          >
            Detect root
          </button>
          <button onClick={() => strike(props, p.root)}>Play root</button>
        </div>
      ) : producer ? (
        <div className="pt-row">
          <button
            disabled={p.bars <= 1}
            onClick={() => change(props, { bars: Math.ceil(p.bars / 2) }, 'Halve bars')}
          >
            ½ bars
          </button>
          <button
            disabled={p.bars >= 32}
            onClick={() => change(props, { bars: Math.min(32, p.bars * 2) }, 'Double bars')}
          >
            2× bars
          </button>
          <button onClick={() => change(props, { speed: 1, fit: 1 }, 'Fit selected bars')}>Fit bars</button>
        </div>
      ) : (
        <>
          <WaveScrub
            {...props}
            source={source}
            points={points}
            grab={(i) => void extract(false, i)}
            select={select}
          />
          <div className="pt-row">
            <b>Auto slice</b>
            <button onClick={() => set({ text: '', params: { ...p, cues: 1 } }, 'Reset cues')}>Reset</button>
          </div>
          <div style={row}>
            {[4, 8, 16, 32].map((n) => (
              <button
                key={n}
                aria-label={'Slice into ' + n + ' cues'}
                onClick={() => {
                  set({ params: { ...p, cues: n, mode: 1 }, text: '' }, 'Slice sample')
                  select(0)
                }}
              >
                {n}
              </button>
            ))}
          </div>
          <div style={row}>
            {points.map((_, i) => (
              <button
                key={i}
                aria-label={'Cue ' + (i + 1)}
                aria-pressed={selected === i}
                style={{ color: selected === i ? 'var(--mint)' : 'inherit' }}
                onClick={() => {
                  select(i)
                  if (props.playing) strike(props, first + i)
                }}
              >
                {noteName(first + i)}
              </button>
            ))}
          </div>
          <NumberField
            name="Cue in (s)"
            value={cueStart}
            min={0}
            max={source.duration * 0.999999}
            save={(v) => edit({ start: v / source.duration })}
          />
          <NumberField
            name="Cue duration (s)"
            value={cueLength}
            min={source.duration * 0.000001}
            max={source.duration - cueStart}
            save={(v) => edit({ length: v / source.duration })}
          />
          <NumberField
            name="Cue speed"
            value={cue.speed}
            min={0.05}
            max={4}
            step={0.05}
            save={(v) => edit({ speed: v })}
          />
          <label>
            Stop with note
            <input type="checkbox" checked={cue.gate} onChange={(e) => edit({ gate: e.target.checked })} />
          </label>
          <button onClick={() => strike(props, first + selected)}>Play cue {selected + 1}</button>
        </>
      )}
      <div className="pt-row">
        <button onClick={() => void extract()}>Save cut</button>
        <button onClick={() => void extract(true)}>Export WAV</button>
      </div>
      <small>Source audio before tempo or speed changes. Original recording stays untouched.</small>
    </div>
  )
}

function WaveScrub({
  source,
  points,
  node,
  grab,
  select,
  notify,
  playing,
  engine,
}: Props & {
  source: AudioBuffer
  points: Cue[]
  grab: (i: number) => void
  select: (i: number) => void
}) {
  const [position, move] = useState(0)
  const hovered = hoveredCue(points, position)
  const wave = useMemo(() => {
    const samples = source.getChannelData(0)
    return Array.from({ length: 256 }, (_, i) => {
      let peak = 0
      for (
        let j = Math.floor((i * samples.length) / 256);
        j < ((i + 1) * samples.length) / 256;
        j += Math.max(1, Math.floor(samples.length / 65536))
      )
        peak = Math.max(peak, Math.abs(samples[j]))
      return 'M' + i + ' ' + (30 - peak * 29) + 'v' + 58 * peak
    }).join('')
  }, [source])
  function seek(value: number, warn = false) {
    const play = livePlayers.get(node.id)
    if (play) play('seek', value)
    else if (warn) notify('Press Play before scrubbing the waveform.')
  }
  return (
    <>
      <svg
        viewBox="0 0 256 60"
        preserveAspectRatio="none"
        aria-label="Scrub waveform"
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={position}
        style={{
          width: '100%',
          height: 70,
          display: 'block',
          background: 'var(--fill)',
          cursor: 'crosshair',
          touchAction: 'none',
        }}
        onKeyDown={(e) => {
          if (['ArrowRight', 'ArrowLeft'].includes(e.key)) {
            e.preventDefault()
            const v = clamp(position + (e.key === 'ArrowRight' ? 0.01 : -0.01), 0, 1)
            move(v)
            seek(v, true)
          }
        }}
        onPointerDown={(e) => {
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          const rect = e.currentTarget.getBoundingClientRect(),
            v = clamp((e.clientX - rect.left) / rect.width, 0, 1)
          move(v)
          seek(v, true)
        }}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect(),
            v = clamp((e.clientX - rect.left) / rect.width, 0, 1)
          move(v)
          if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(v)
        }}
      >
        <path d={wave} stroke="var(--secondary)" />
        {points.map((pt, i) => (
          <rect
            key={i}
            x={pt.start * 256}
            width={pt.length * 256}
            height={60}
            fill={hovered === i ? 'var(--tint)' : 'transparent'}
            stroke="var(--blue)"
          />
        ))}
        <line x1={position * 256} x2={position * 256} y2="60" stroke="var(--drums)" />
      </svg>
      <div className="pt-row">
        <small>{(position * source.duration).toFixed(2)} s</small>
        {hovered >= 0 && (
          <>
            <button
              onClick={() => {
                select(hovered)
                if (playing)
                  engine.trigger(node.id, {
                    pitch: (node.params.first ?? 60) + hovered,
                    length: 4,
                    velocity: 1,
                    step: 0,
                  })
                else notify('Press Play before auditioning a slice.')
              }}
            >
              Play #{hovered + 1}
            </button>
            <button onClick={() => grab(hovered)}>Grab #{hovered + 1}</button>
          </>
        )}
      </div>
      <details>
        <summary>OSC wheel</summary>
        <small style={{ overflowWrap: 'anywhere' }}>
          Local studio · press Play and run{' '}
          <code>python scripts/native.py osc-listen 12345 --sample-player {node.id}</code>. Send /wheel/z
          (touch), /wheel/x (position), /Fader/x (0–1). Live only.
        </small>
      </details>
    </>
  )
}

function Slots(props: Props) {
  const { node, patch, set, notify } = props
  const [lib, load] = useState<Sample[]>([])
  const [tab, choose] = useState(0)
  const [track, source] = useState('')
  const deck = node.kind === 'audioClipLauncher'
  const leader = node.kind === 'controllingSong'
  const [busy, working] = useState(false)
  const active = deck ? node.params.slot : (leaderFor(node, patch)?.params.scene ?? 0)
  useEffect(() => {
    let current = true
    void listSamples().then((rows) => {
      if (current) load(rows)
    })
    return () => {
      current = false
    }
  }, [node.sample])
  const selected = lib.find((f) => f.id === track)?.id ?? node.sample ?? lib[0]?.id
  const clip = node.clips?.find((c) => c.lane === tab)
  const stored = deck ? clip?.sample : node.pads?.[tab]
  const bar = quarterNotes(patch) * 4
  function assign(id: string | undefined, fields?: Partial<AudioClip>) {
    if (deck) {
      const clips = (node.clips ?? []).filter((c) => c.lane !== tab)
      if (id)
        clips.push({
          level: 1,
          step: 0,
          length: bar,
          offset: 0,
          portion: 1,
          ...clip,
          ...fields,
          lane: tab,
          sample: id,
        })
      set({ clips }, 'Assign audio slot')
    } else {
      const pads = { ...node.pads }
      if (id) pads[tab] = id
      else delete pads[tab]
      set({ pads }, 'Assign stem set')
    }
  }
  const patchRows = patch.nodes.filter(
    (n) => ['controllingSong', 'followingSong'].includes(n.kind) && n.params.group === node.params.group,
  )
  const available = titles.map((_, i) => i + 1).filter((s) => patchRows.some((n) => n.pads?.[s - 1]))
  const filled = (i: number) => (deck ? node.clips?.some((c) => c.lane === i) : node.pads?.[i])
  async function midi(file: File) {
    try {
      if (file.size > 2e6) throw Error('Choose a MIDI file under 2 MB.')
      const { sourceBpm, changes } = conductor(new Uint8Array(await file.arrayBuffer()))
      change(props, { sourceBpm }, 'Read MIDI source tempo')
      notify(sourceBpm + ' BPM · ' + changes + ' tempo events. Using the first tempo.')
    } catch (e) {
      notify(msg(e))
    }
  }
  return (
    <div className="pt-box">
      <b>{deck ? 'Audio slots' : 'Stem library'}</b>
      <div style={row}>
        {titles.map((letter, i) => (
          <button
            key={letter}
            aria-label={'Edit slot ' + letter}
            aria-pressed={tab === i}
            style={{
              color: active === i + 1 ? 'var(--mint)' : 'inherit',
              outline: tab === i ? '1px solid var(--secondary)' : 'none',
            }}
            onClick={() => choose(i)}
          >
            {letter}
            {filled(i) ? ' •' : ''}
          </button>
        ))}
      </div>
      <small style={{ overflowWrap: 'anywhere' }}>
        {titles[tab]} · {stored ? (lib.find((f) => f.id === stored)?.name ?? 'Missing recording') : 'Empty'}
      </small>
      <select
        aria-label="Choose slot recording"
        disabled={!lib.length}
        value={selected ?? ''}
        onChange={(e) => source(e.target.value)}
      >
        {!lib.length && <option value="">Import a file below</option>}
        {lib.map((s) => (
          <option value={s.id} key={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <div className="pt-row">
        <button disabled={!selected || busy} onClick={() => assign(selected)}>
          Assign {titles[tab]}
        </button>
        <button disabled={!stored || busy} onClick={() => assign(undefined)}>
          Clear
        </button>
      </div>
      {deck && clip && (
        <>
          <NumberField
            name="Clip bars"
            min={1}
            max={64}
            value={clip.length / bar}
            step={1}
            save={(v) => assign(stored, { length: Math.round(v) * bar })}
          />
          <NumberField
            name="Clip level"
            min={0}
            max={2}
            value={clip.level}
            step={0.05}
            save={(v) => assign(stored, { level: v })}
          />
        </>
      )}
      {deck ? (
        <div className="pt-row">
          <button disabled={!stored} onClick={() => change(props, { slot: tab + 1 }, 'Launch audio clip')}>
            Launch {titles[tab]}
          </button>
          <button onClick={() => change(props, { slot: 0 }, 'Stop audio clip')}>Stop clip</button>
        </div>
      ) : leader ? (
        <>
          <div className="pt-row">
            <button
              disabled={!available.includes(tab + 1)}
              onClick={() => change(props, { scene: tab + 1 }, 'Switch stem set')}
            >
              Use {titles[tab]}
            </button>
            <button
              disabled={!available.length}
              onClick={() =>
                change(
                  props,
                  { scene: available[(available.indexOf(active) + 1) % available.length] },
                  'Next stem set',
                )
              }
            >
              Next
            </button>
            <button
              disabled={available.length < 2}
              onClick={() => {
                const choices = available.filter((v) => v !== active)
                change(
                  props,
                  { scene: choices[Math.floor(Math.random() * choices.length)] },
                  'Shuffle stem set',
                )
              }}
            >
              Shuffle
            </button>
          </div>
          <label className="pt-btn">
            Read MIDI tempo
            <input
              hidden
              type="file"
              accept=".mid,.midi"
              aria-label="Read stem tempo"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void midi(f)
              }}
            />
          </label>
        </>
      ) : null}
      <label className="pt-btn">
        {busy ? 'Importing…' : 'Import to slot ' + titles[tab]}
        <input
          type="file"
          aria-label="Import slot recording"
          accept="audio/*"
          hidden
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            working(true)
            try {
              const id = await storeSample(file.name, file)
              load(await listSamples())
              source(id)
              assign(id)
            } catch (e) {
              notify(msg(e))
            } finally {
              working(false)
            }
          }}
        />
      </label>
      <small>
        {deck
          ? 'One clip loops at a time. Set its duration in whole project bars.'
          : 'All members follow the leader’s Stem set. An empty slot is silent. File restores the original single recording.'}
      </small>
    </div>
  )
}

function Harmony(props: Props) {
  const { node, set } = props
  const [degree, select] = useState(1)
  const [inv, invert] = useState(0)
  const p = node.params
  const lines = (node.text ?? '').split(/\r?\n/)
  const section = words(lines[p.section] ?? '')
  const index = section.length ? (p.position - 1) % section.length : 0
  function write(next: string[], pos: number) {
    while (lines.length <= p.section) lines.push('')
    lines[p.section] = next.join(' ')
    const text = lines.join('\n')
    if (text.length > 8192) return props.notify('Shorten the progression before adding a chord.')
    set({ text, params: { ...p, position: clamp(pos + 1, 1, 128) } }, 'Edit chord progression')
  }
  const token = String(degree) + (inv ? '/' + inv : '')
  return (
    <div className="pt-box">
      <div style={row}>
        {titles.slice(0, 4).map((label, i) => (
          <button
            key={label}
            aria-pressed={i === p.section}
            onClick={() => change(props, { section: i, position: 1 }, 'Change chord section')}
          >
            {label}
          </button>
        ))}
      </div>
      <label>
        Degree
        <select aria-label="Insert degree" value={degree} onChange={(e) => select(+e.target.value)}>
          {[1, 2, 3, 4, 5, 6, 7].map((d) => (
            <option value={d} key={d}>
              {d}
            </option>
          ))}
        </select>
      </label>
      <label>
        Inversion
        <select aria-label="Insert inversion" value={inv} onChange={(e) => invert(+e.target.value)}>
          {[0, 1, 2].map((d) => (
            <option value={d} key={d}>
              {d}
            </option>
          ))}
        </select>
      </label>
      <div className="pt-row">
        <button disabled={section.length >= 128} onClick={() => write([...section, token], section.length)}>
          Add chord
        </button>
        <button
          disabled={!section.length}
          onClick={() =>
            write(
              section.map((s, i) => (i === index ? token : s)),
              index,
            )
          }
        >
          Set
        </button>
        <button
          disabled={!section.length}
          onClick={() =>
            write(
              section.filter((_, i) => i !== index),
              index - 1,
            )
          }
        >
          Remove
        </button>
      </div>
      <button
        onClick={() => {
          const next = Array.from({ length: Math.max(4, Math.min(16, section.length)) }, () =>
            String(1 + Math.floor(Math.random() * 7)),
          )
          write(next, 0)
        }}
      >
        Randomize this section
      </button>
      <small>Chord number selects the position to edit. Hold chord repeats only that position.</small>
    </div>
  )
}
export function MediaTools(props: Props) {
  const { node, patch, save } = props
  switch (node.kind) {
    case 'sampler':
    case 'samplePlayer':
      return (
        <>
          <RecordInput key={node.id} {...props} />
          <SourceTools key={node.sample} {...props} />
        </>
      )
    case 'producer':
      return <SourceTools key={node.sample} {...props} />
    case 'audioToPulse':
    case 'noteSinger':
      return <Reading node={node} />
    case 'sampleFinder':
    case 'beatBloks':
      return (
        <button onClick={() => strike(props, 60, 16)}>
          Audition {node.kind === 'beatBloks' ? 'first block' : 'selection'}
        </button>
      )
    case 'debugAudioSource':
      return (
        <small>
          DC produces a constant on the left channel only. Route to a meter and keep DC away from speakers.
        </small>
      )
    case 'chaosEngine':
      return <Harmony key={node.id} {...props} />
    case 'controllingSong':
    case 'followingSong':
    case 'audioClipLauncher':
      return <Slots key={node.id} {...props} />
    case 'clipLauncher':
      return (
        <div className="pt-box">
          <b>Launch event section</b>
          <div style={row}>
            {titles.map((label, i) => (
              <button
                key={label}
                aria-label={'Launch event section ' + label}
                aria-pressed={node.params.scene === i}
                style={{ color: node.params.scene === i ? 'var(--mint)' : 'inherit' }}
                onClick={() => change(props, { scene: i }, 'Launch event section')}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            disabled={patch.nodes.length >= 128}
            onClick={() => {
              const id = 'clip' + crypto.randomUUID().split('-')[0]
              const next = makeNode('audioClipLauncher', id, Math.min(99000, node.x + 260), node.y)
              save({ ...patch, nodes: [...patch.nodes, next] }, 'Add audio clip launcher')
            }}
          >
            + Add audio launcher
          </button>
          <small>This node launches note sections. Add an audio launcher for synchronized recordings.</small>
        </div>
      )
    default:
      return null
  }
}

import { useEffect, useRef, useState } from 'react'
import { noteStream, specs, stepsFor } from './patch.ts'
import type { ToolProps } from './PatchTools.tsx'
import { streamId } from './taps.ts'
import { degrees } from './harmony.ts'
import { download } from './util.ts'
import {
  installPython,
  resetPython,
  scopes,
  scriptAlerts,
  scriptLogs,
  scriptRunning,
  callScript,
  compilePython,
  hasStagedPython,
  keepStagedPython,
} from './scriptHost.ts'

const starter = `# Time is measured in sixteenth notes.
# inputs contains events wired to this script.
for n in inputs:
    play(n["step"], n["pitch"], n["length"], n["velocity"])
if not inputs:
    for i in range(0, steps, 4):
        play(i, 60, 1, .65)`

export function scriptContext(project: ToolProps['project'], node: ToolProps['node']) {
  const patch = project.patch!
  const streams = noteStream(project)
  const sources = (port: string) => patch.cables.filter((c) => c.to === node.id && c.port === port)
  const collect = (port: string) =>
    sources(port)
      .flatMap((c) => streams.get(streamId(c)) ?? [])
      .sort((a, b) => a.step - b.step)
      .slice(0, 4096)
  const grids = Object.fromEntries(
    patch.nodes
      .filter((n) => ['grid', 'eventCanvas', 'noteGrid'].includes(n.kind))
      .map((n) => [
        n.id,
        { kind: n.kind, cols: (n.params.pages ?? 1) * 8, root: 60, cells: n.pattern ?? [] },
      ]),
  )
  const sequences = Object.fromEntries(
    patch.nodes
      .filter((n) => ['noteSequencer', 'drumSequencer'].includes(n.kind))
      .map((n) => [n.id, { kind: n.kind, text: n.text ?? '' }]),
  )
  const controls = Object.fromEntries(patch.nodes.map((n) => [n.id, n.params]))
  const ranges = Object.fromEntries(
    patch.nodes.map((n) => [
      n.id,
      Object.fromEntries(Object.entries(specs[n.kind].params).map(([k, p]) => [k, [p.min, p.max, p.step]])),
    ]),
  )
  const cc = patch.nodes.flatMap((n) =>
    Object.entries(n.cc ?? {}).map(([key, controller]) => [
      n.id,
      key,
      controller,
      patch.cables.filter((c) => c.from === node.id && c.to === n.id).map((c) => Number(c.tap ?? 0)),
    ]),
  )
  return {
    id: node.id,
    grids,
    sequences,
    controls,
    ranges,
    cc,
    interval: node.params.interval ?? 4,
    bar: ((patch.beats ?? 4) * 16) / (patch.beatUnit ?? 4),
    pulses: sources('side').length ? collect('side') : null,
    bpm: project.bpm,
    steps: stepsFor(patch),
    inputs: collect('events'),
    tracks: project.tracks,
    root: patch.harmony?.root ?? 0,
    scale: degrees(patch.harmony?.mode ?? 'Chromatic'),
    tuning: patch.tuning ?? 440,
  }
}

export function PythonModule({ project, node, set, save, engine }: ToolProps) {
  const [code, edit] = useState(node.text ?? starter)
  const [busy, working] = useState(false)
  const [log, write] = useState('')
  const worker = useRef<Worker | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const latest = useRef(project)
  latest.current = project
  const timer = useRef<number>(0)
  const local = location.protocol !== 'file:'
  function stop() {
    clearTimeout(timer.current)
    worker.current?.terminate()
    worker.current = null
    working(false)
  }
  useEffect(() => {
    edit(node.text ?? starter)
    write('')
    working(false)
    return () => {
      clearTimeout(timer.current)
      worker.current?.terminate()
      worker.current = null
    }
  }, [node.id])
  function run(listen = false) {
    if (!project.patch || busy || !local) return
    const patch = project.patch
    resetPython(node.id)
    try {
      const context = scriptContext(project, node)
      const py = new Worker('/runtime/python-worker.mjs', { type: 'module' })
      worker.current = py
      working(true)
      write('Starting Python locally…')
      py.onmessage = ({ data }) => {
        if (worker.current !== py) return
        clearTimeout(timer.current)
        working(false)
        worker.current = null
        try {
          if (data.error) throw Error(String(data.error))
          if (latest.current !== project && JSON.stringify(latest.current) !== JSON.stringify(project))
            throw Error('The project changed while Python ran. Run again to use the latest version.')
          const result = compilePython(patch, node, code, data)
          const d = result.data
          const live = listen && !d.stopped && !node.bypass
          scopes.set(node.id, d.scope)
          if (live) installPython(node.id, py, code, result.patch, engine, project.bpm)
          else py.terminate()
          save(result.patch, 'Run Python script')
          const count = d.events.length + d.slots.reduce((total, lane) => total + lane.length, 0)
          write(
            [
              ...d.log,
              count + ' events compiled · ' + d.cues.length + ' parameter changes',
              live ? 'Listening to live events' : '',
            ].join('\n'),
          )
        } catch (e) {
          py.terminate()
          resetPython(node.id)
          write(String(e).slice(-1600))
        }
      }
      py.onerror = (e) => {
        if (worker.current !== py) return
        stop()
        write(e.message || 'Could not load local runtime')
      }
      timer.current = window.setTimeout(() => {
        stop()
        write('Script stopped after 30 seconds')
      }, 30000)
      py.postMessage({ code, ...context })
    } catch (e) {
      stop()
      write(String(e))
    }
  }

  function selection() {
    const area = editor.current!
    if (!scriptRunning(node.id)) return write('Start Run + listen before testing a selection.')
    const block = area.value.slice(area.selectionStart, area.selectionEnd)
    if (!block.trim()) return write('Select Python statements in the editor first.')
    callScript(node.id, '_block', [block], engine.getStep())
    write('Selection sent to the live interpreter. Run the full script to save a new pattern.')
  }

  return (
    <div className="pt-box">
      <details>
        <summary>Python scripting reference</summary>
        <p>
          Time uses sixteenths for play(step, pitch, length=1, velocity=.8), pulse(step, strength=1) and
          control(id,key,value,step). Read bpm, steps, inputs, tracks and now. Inputs are dictionaries with
          step, pitch, length and velocity. math, random and json are preloaded.
        </p>
        <p>
          me.play_note(pitch, velocity, length, pan, output_index) uses measures and MIDI velocities from 0 to
          127. Output 0 is the main jack, 1–4 are extra taps. Use me.schedule_note(delay, …),
          me.note_msg(pitch, velocity) or me.schedule_note_msg(delay, pitch, velocity). Velocity zero releases
          a note. me.schedule_call(delay, function, *args) also accepts "function(2)" with literals.
        </p>
        <p>
          bespoke.get_measure_time(), get_step(16), time_until_subdivision(4), count_per_measure(8),
          get_scale(), tone_to_pitch(i), name_to_pitch("C4"), pitch_to_freq(69) and get_modules() use this
          patch’s meter, tuning and scale. Use print() or me.output(value) to inspect values.
        </p>
        <p>
          Read me.a through me.d, define on_slider(key, value) or use me.get("id~key"), me.set("id~key",
          value), me.adjust("id~key", delta) and me.schedule_set(delay, "id~key", value).
          me.send_cc(controller, value) drives local 7-bit CC mappings.
        </p>
        <p>
          grid.get(id).set(x,y,value), .get(x,y), .clear(), .add_listener(me) work on grid cells.
          notecanvas.get(id).add_note(measure, pitch, velocity, length) edits Note grid or Event canvas.
          notesequencer.get(id).set_pitch(step,pitch,velocity,length) uses step lengths.
          drumsequencer.get(id).set(step,pitch,velocity) rounds to nine accents.
        </p>
        <p>
          Use on_note(pitch, velocity) and on_pulse() for note and side inputs. Without side input, Pulse
          steps clocks the pattern. Run + listen enables live input, on_grid_button(x,y,velocity,id) and
          optionally on_midi(type,control,value,channel) with MIDI status nibble 8–14, data bytes and channel
          1–16. Start transport to hear live output. Live edits to grids and sequencers stay staged until you
          keep them.
        </p>
        <p>
          Run compiles up to 4096 events in 30 seconds. Ctrl/⌘ + Enter runs the script. Shift + Enter runs
          selected statements in a listening worker. Reset clears held notes and queued callbacks. Reopening a
          project only plays saved events.
        </p>
      </details>
      <textarea
        aria-label="Python code"
        ref={editor}
        spellCheck={false}
        rows={12}
        readOnly={busy}
        maxLength={8192}
        value={code}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (!local || busy || e.key !== 'Enter' || e.nativeEvent.isComposing || e.repeat) return
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            e.preventDefault()
            e.stopPropagation()
            if (e.shiftKey) selection()
            else run()
          }
        }}
      />
      <small>
        {local
          ? 'Run only code you trust. Run + listen enables live callbacks on this page.'
          : 'Open the local studio to run Python. Saved events will play here.'}
      </small>
      <div className="pt-row">
        <button
          disabled={!local}
          onClick={
            busy
              ? () => {
                  stop()
                  write('Run cancelled')
                }
              : () => run()
          }
        >
          {busy ? 'Cancel' : 'Run Python'}
        </button>
        <button onClick={() => set({ text: code }, 'Save Python source')} disabled={busy}>
          Save code
        </button>
      </div>
      {local && (
        <div className="pt-row">
          <button disabled={busy || node.bypass} onClick={() => run(true)}>
            Run + listen
          </button>
          <button disabled={busy} onClick={selection}>
            Run selection
          </button>
        </div>
      )}
      <div className="pt-row">
        <input
          ref={file}
          hidden
          type="file"
          accept=".py,text/x-python"
          aria-label="Python source file"
          onChange={async (event) => {
            const source = event.target.files?.[0]
            event.target.value = ''
            if (!source) return
            try {
              if (source.size > 32768) throw Error('Maximum 8192 characters')
              const text = await source.text()
              if (text.length > 8192) throw Error('Maximum 8192 characters')
              edit(text)
              write('Source loaded. Review it before running.')
            } catch (e) {
              write(String(e))
            }
          }}
        />
        <button disabled={busy} onClick={() => file.current?.click()}>
          Open .py
        </button>
        <button onClick={() => download(new Blob([code], { type: 'text/plain' }), node.id + '.py')}>
          Save .py
        </button>
      </div>
      {local && <ScriptMonitor ids={[node.id]} engine={engine} patch={project.patch} save={save} />}
      {log && (
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, color: 'var(--blue)' }}>
          {log}
        </pre>
      )}
    </div>
  )
}
export function ScriptMonitor({
  ids,
  engine,
  patch,
  save,
}: {
  ids: string[]
  engine: ToolProps['engine']
  patch?: ToolProps['patch']
  save?: ToolProps['save']
}) {
  const [, render] = useState(0)
  useEffect(() => {
    const t = setInterval(() => render((v) => v + 1), 200)
    return () => clearInterval(t)
  }, [])
  return (
    <>
      {ids
        .filter((id) => scriptRunning(id) || scopes.has(id) || scriptAlerts.has(id))
        .map((id) => (
          <div key={id} className="pt-box">
            <b>
              {id} · {scriptRunning(id) ? 'Live Python' : 'Last run'}
            </b>
            <code
              aria-label="Python variables"
              style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 220, overflow: 'auto' }}
            >
              {scriptAlerts.get(id) ??
                Object.entries(scopes.get(id) ?? {})
                  .map(([k, v]) => k + ' = ' + v)
                  .join('\n')}
            </code>
            {scriptLogs.has(id) && (
              <code style={{ whiteSpace: 'pre-wrap' }} aria-label="Python live output">
                {scriptLogs.get(id)}
              </code>
            )}
            {scriptRunning(id) && (
              <button onClick={() => callScript(id, 'on_pulse', [], engine.getStep())}>
                Fire Python pulse
              </button>
            )}
            {patch && save && hasStagedPython(id) && (
              <button
                onClick={() => {
                  try {
                    const next = keepStagedPython(id, patch)
                    if (next) save(next, 'Keep Python grid and sequencer changes')
                  } catch (e) {
                    scriptAlerts.set(id, String(e))
                  }
                }}
              >
                Keep live edits
              </button>
            )}
            <button
              onClick={() => {
                resetPython(id)
                render((v) => v + 1)
              }}
            >
              Reset Python
            </button>
          </div>
        ))}
    </>
  )
}

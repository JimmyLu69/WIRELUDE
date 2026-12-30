import { useEffect, useRef, useState } from 'react'
import { noteStream, patchSchema, stepsFor } from './patch.ts'
import type { ToolProps } from './PatchTools.tsx'
import { streamId } from './taps.ts'
import { installPython, resetPython, scopes, scriptAlerts, scriptRunning, callScript } from './scriptHost.ts'

const starter = `# Time is measured in sixteenth notes.
# inputs contains events wired to this script.
for n in inputs:
    play(n["step"], n["pitch"], n["length"], n["velocity"])
if not inputs:
    for i in range(0, steps, 4):
        play(i, 60, 1, .65)`
export function PythonModule({ project, node, set, save, engine }: ToolProps) {
  const [code, edit] = useState(node.text ?? starter)
  const [busy, working] = useState(false)
  const [log, write] = useState('')
  const worker = useRef<Worker | null>(null)
  const timer = useRef<number>(0)
  const local = location.protocol !== 'file:'
  function stop() {
    clearTimeout(timer.current)
    worker.current?.terminate()
    worker.current = null
    working(false)
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      worker.current?.terminate()
    },
    [],
  )
  function run(listen = false) {
    if (!project.patch) return
    const patch = project.patch
    resetPython(node.id)
    try {
      const streams = noteStream(project)
      const inputs = project.patch.cables
        .filter((c) => c.to === node.id && c.port === 'events')
        .flatMap((c) => streams.get(streamId(c)) ?? [])
      const pulses = patch.cables.filter((c) => c.to === node.id && c.port === 'side')
      const grids = Object.fromEntries(
        patch.nodes
          .filter((n) => n.kind === 'grid')
          .map((n) => [n.id, { cols: (n.params.pages ?? 1) * 8, root: 60, cells: n.pattern ?? [] }]),
      )
      const py = new Worker('/runtime/python-worker.mjs', { type: 'module' })
      worker.current = py
      working(true)
      write('Starting Python locally…')
      py.onmessage = ({ data }) => {
        clearTimeout(timer.current)
        working(false)
        worker.current = null
        try {
          if (data.error) throw Error(data.error)
          function merge(d: typeof data) {
            return patchSchema.parse({
              ...patch,
              nodes: patch.nodes.map((m) =>
                m.id === node.id
                  ? { ...node, text: code, pattern: d.events, cues: d.cues }
                  : m.kind === 'grid' && Object.hasOwn(d.grids, m.id)
                    ? { ...m, pattern: d.grids[m.id] }
                    : m,
              ),
            })
          }
          const validated = merge(data)
          const result = validated.nodes.find((n) => n.id === node.id)!
          if (!result.pattern) throw Error('Expected a list of events')
          scopes.set(node.id, data.scope)
          if (listen)
            installPython(node.id, py, code, (d) => {
              const checked = merge(d).nodes.find((n) => n.id === node.id)!
              if (!engine.getBpm()) return
              for (const e of checked.pattern ?? []) engine.trigger(node.id, e)
              for (const c of checked.cues ?? []) engine.setParam(c.target, c.key, c.value)
            })
          else py.terminate()
          save(validated, 'Run Python script')
          write(
            [
              ...(data.log ?? []),
              result.pattern.length + ' events compiled',
              listen ? 'Listening to live events' : '',
            ].join('\n'),
          )
        } catch (e) {
          py.terminate()
          write(String(e).slice(-1600))
        }
      }
      py.onerror = (e) => {
        stop()
        write(e.message || 'Could not load local runtime')
      }
      timer.current = window.setTimeout(() => {
        stop()
        write('Script stopped after 30 seconds')
      }, 30000)
      py.postMessage({
        code,
        grids,
        interval: node.params.interval ?? 4,
        bar: ((patch.beats ?? 4) * 16) / (patch.beatUnit ?? 4),
        pulses: pulses.length ? pulses.flatMap((c) => streams.get(streamId(c)) ?? []) : null,
        bpm: project.bpm,
        steps: stepsFor(project.patch),
        inputs,
        tracks: project.tracks,
      })
    } catch (e) {
      stop()
      write(String(e))
    }
  }
  return (
    <div className="pt-box">
      <details>
        <summary>Python scripting reference</summary>
        <p>
          Times use sixteenth-note steps. Calling play(step, pitch, length=1, velocity=.8) writes one MIDI
          note to the outgoing pattern. Pitch runs from 0 to 127. Use pulse(step, strength=1) for a clock
          event.
        </p>
        <p>
          Read bpm, steps, inputs and tracks. Inputs are dictionaries with step, pitch, length, velocity and
          optional expression values. tracks[0]['notes'] contains the drum track. math, random and json are
          preloaded.
        </p>
        <p>
          Define on_note(pitch, velocity) for incoming notes or on_pulse() for the side input or interval
          clock. Velocity ranges from 0 to 127. Use me.play_note(60, 96, .125) for an eighth measure. Use
          grid('id').get(x,y), .set(x,y,value), .clear(), or control('moduleId','key',value,step).
        </p>
        <p>
          Run + listen keeps this worker alive for incoming played notes and on_grid_button(x,y,velocity,id).
          Compiled grid edits are saved with the pattern. Inspect variables or end the worker with Script
          monitor. Reopening a project never restarts a worker.
        </p>
        <p>
          Run compiles at most 4096 events in 30 seconds. Use print() to inspect intermediate values. Commit a
          new take by running again.
        </p>
      </details>
      <textarea
        aria-label="Python code"
        spellCheck={false}
        rows={12}
        maxLength={8192}
        value={code}
        onChange={(e) => edit(e.target.value)}
      />
      <small>
        {local
          ? 'Run only code you trust. Run + listen enables live callbacks on this page.'
          : 'Open the local studio to run Python. Saved events will play here.'}
      </small>
      <div className="pt-row">
        <button disabled={!local} onClick={busy ? stop : () => run()}>
          {busy ? 'Cancel' : 'Run Python'}
        </button>
        <button onClick={() => set({ text: code }, 'Save Python source')} disabled={busy}>
          Save code
        </button>
      </div>
      {local && (
        <button disabled={busy} onClick={() => run(true)}>
          Run + listen
        </button>
      )}
      {local && <ScriptMonitor ids={[node.id]} engine={engine} />}
      {log && (
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, color: 'var(--blue)' }}>
          {log}
        </pre>
      )}
    </div>
  )
}
export function ScriptMonitor({ ids, engine }: { ids: string[]; engine: ToolProps['engine'] }) {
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
            {scriptRunning(id) && (
              <button onClick={() => callScript(id, 'on_pulse', [], Math.floor(engine.getStep()))}>
                Fire Python pulse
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

import { translate as tr } from './i18n'
import { useState } from 'react'
import type { Project } from './types.ts'
import type { Patch, PatchNode } from './patchTypes.ts'
import {
  isLoop,
  loopAction,
  loopWav,
  loopLinks,
  rewriteRoutes,
  rewriteSends,
  type SendChoice,
} from './effects-loop-control.ts'
import { loopTempo, retimeLoop, type LoopTempo } from './effects-sync.ts'
import { storeSample } from './samples.ts'
import { download, msg } from './util.ts'

type Props = {
  node: PatchNode
  patch: Patch
  project?: Project
  playing: boolean
  set: (change: Partial<PatchNode>, label?: string) => void
  save: (p: Patch, label: string, bpm?: number, key?: string) => void
  notify: (message: string) => void
}
export function LoopTools(props: Props) {
  if (props.node.kind === 'autoTalent' && props.project) {
    const match = /^([a-g])([#b♯♭]?)\s*(.*)$/i.exec(props.project.key)
    if (!match) return null
    const root =
      ('C D EF G A B'.indexOf(match[1].toUpperCase()) +
        (['#', '♯'].includes(match[2]) ? 1 : ['b', '♭'].includes(match[2]) ? -1 : 0) +
        12) %
      12
    const scale = /^(m$|min)/i.test(match[3]) ? 2 : 1
    return (
      <button
        type="button"
        onClick={() =>
          props.set({ params: { ...props.node.params, root, scale, note: -1 } }, 'Tune to project key')
        }
      >
        Use project key · {props.project.key}
      </button>
    )
  }
  if (!isLoop(props.node.kind)) return null
  return <Controls key={props.node.id + '-' + props.node.text + '-' + props.playing} {...props} />
}

async function saveNode(n: PatchNode, plan?: LoopTempo) {
  const bank = n.kind === 'loopStorer'
  const takes = await Promise.all(
    Array.from({ length: bank ? 16 : 1 }, (_, slot) => loopAction(n.id, 'snapshot', { slot })),
  )
  const saved: Record<string, string> = {}
  for (const [index, take] of takes.entries()) {
    if (!take.audio) continue
    const label = (n.name || n.id) + (bank ? ' ' + 'ABCDEFGHIJKLMNOP'[index] : '')
    const audio = plan ? await retimeLoop(take.audio, plan) : take.audio
    saved[index] = await storeSample(label + '.wav', loopWav(audio))
  }
  if (!Object.keys(saved).length) return { ...n, pads: undefined, sample: undefined }
  return {
    ...n,
    ...(bank ? { pads: saved } : { sample: saved[0] }),
    params: { ...n.params, mode: n.kind === 'looperRecorder' ? 2 : n.kind === 'looperRewriter' ? 1 : 0 },
  }
}

function Controls({ node, patch, project, playing, set, save, notify }: Props) {
  const bank = node.kind === 'loopStorer',
    loop = node.kind === 'looper'
  const rewrite = node.kind === 'looperRewriter'
  const links = loopLinks(node.text)
  const linked = links.targets
  const [sendMode, chooseSend] = useState(links.choices)
  const [targets, select] = useState<string[]>(
    linked.filter((id) => patch.nodes.some((n) => n.id === id && n.kind === 'looper')),
  )
  const [busy, wait] = useState(false)
  const [free, record] = useState(false)
  const [status, show] = useState('')
  const [tempo, suggest] = useState<number>()
  const [recorded, setRecorded] = useState<number>()
  const [requested, setRequested] = useState<number>()
  const base = recorded ?? tempo ?? project?.bpm ?? 120
  const desired = requested ?? project?.bpm ?? 120
  const snap = loopTempo(base, desired, project?.key ?? '')
  const raw = loopTempo(base, desired, project?.key ?? '', false)
  const choices = patch.nodes.filter((n) => n.kind === 'looper' && n.id !== node.id && !n.bypass)
  const target = targets[0]
  const sends = rewrite ? rewriteSends(patch) : []
  const routes = rewrite ? rewriteRoutes(patch, targets, sendMode) : []
  const text = [
    targets.join(','),
    ...sends.filter((s) => sendMode[s.id]).map((s) => s.id + ':' + sendMode[s.id]),
  ].join('|')
  const changed = text !== (node.text || '')
  function saveBefore() {
    const nodes = patch.nodes.map((n) => {
      if (n.id === node.id) return { ...n, text }
      const route = routes.find((r) => r.id === n.id)
      return route ? { ...n, params: { ...n.params, level: route.before } } : n
    })
    save({ ...patch, nodes }, 'Set sends before rewrite')
  }
  async function storeLoops(plan?: LoopTempo, levels?: Record<string, number>) {
    const resample = new Set([node.id, ...targets])
    return Promise.all(
      patch.nodes.map(async (n) => {
        if (n.bypass) return n
        if (n.kind === 'send' && levels?.[n.id] != null)
          return { ...n, params: { ...n.params, level: levels[n.id] } }
        if (!isLoop(n.kind)) return n
        const updated = await saveNode(n, resample.has(n.id) ? plan : undefined)
        return n.id === node.id && !loop ? { ...updated, text } : updated
      }),
    )
  }
  async function run(action: string, bars?: number, plan?: LoopTempo) {
    wait(true)
    try {
      if (action === 'save' || action === 'sync' || plan) {
        const nodes = await storeLoops(plan)
        if (plan) {
          if (!nodes.some((n) => !n.bypass && (n.id === node.id || targets.includes(n.id)) && n.sample))
            throw Error('No recording here yet.')
          save({ ...patch, nodes }, 'Resample recorded loops', plan.bpm, plan.key)
        } else {
          save({ ...patch, nodes }, 'Save recorded loops', action === 'sync' ? (bars ?? tempo) : undefined)
        }
        show('Loop recordings saved in this project.')
      } else {
        const monitor = action === 'before' || action === 'after'
        const switching = rewrite && routes.length > 0 && ['match', 'finish', 'commit'].includes(action)
        if (switching && node.params.quantize && action !== 'finish')
          show('Waiting for the next capture boundary…')
        const result = await loopAction(node.id, monitor ? 'monitor' : action, {
          target,
          targets: loop ? [] : targets,
          bars,
          routes,
          before: action === 'before',
          wait: switching,
        })
        if (action === 'snapshot') {
          if (!result.audio) throw Error('No recording here yet.')
          download(loopWav(result.audio), (node.name || node.id) + '.wav')
        }
        if (action === 'begin' || action === 'finish' || action === 'cancel') record(action === 'begin')
        if (action === 'begin') {
          suggest(undefined)
          setRecorded(undefined)
        }
        if (action === 'finish' && result.seconds) {
          const bar = ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4)
          const previous = project?.bpm ?? 120
          const candidates = [1, 2, 4, 8]
            .map((b) => Math.round((bar * b * 60) / result.seconds!))
            .filter((t) => t >= 60 && t <= 180)
          suggest(candidates.sort((a, b) => Math.abs(a - previous) - Math.abs(b - previous))[0])
        }
        if (action === 'bake' || action === 'shift')
          set(
            {
              params: { ...node.params, [action === 'bake' ? 'level' : 'offset']: action === 'bake' ? 1 : 0 },
            },
            'Apply loop ' + action,
          )
        if (switching && result.sends && Object.keys(result.sends).length) {
          const nodes = await storeLoops(undefined, result.sends)
          save({ ...patch, nodes }, 'Rewrite loops and switch sends')
          show(result.message + ' · Saved loops and sends together.')
        } else show(result.message)
      }
    } catch (error) {
      notify(msg(error))
      show(msg(error))
    } finally {
      wait(false)
    }
  }
  function action(name: string, label: string, needsTarget = false) {
    return (
      <button
        type="button"
        disabled={!playing || busy || (needsTarget && !target)}
        onClick={() => void run(name)}
      >
        {tr(label)}
      </button>
    )
  }
  return (
    <>
      <small>
        {playing
          ? 'Save before stopping or rewiring. Unstored takes live only in this playback.'
          : 'Press Play to capture or edit loops.'}
      </small>
      {choices.length > 0 && (
        <>
          <small>{loop ? 'Destination' : bank ? 'Linked loop' : 'Capture targets'}</small>
          {choices.map((n) => (
            <label key={n.id}>
              {n.name || n.id}
              <input
                type="checkbox"
                disabled={busy}
                checked={targets.includes(n.id)}
                onChange={(e) =>
                  select(
                    !e.target.checked
                      ? targets.filter((id) => id !== n.id)
                      : loop || bank
                        ? [n.id]
                        : [...targets, n.id],
                  )
                }
              />
            </label>
          ))}
          {!loop && changed && !playing && (
            <button type="button" onClick={() => set({ text }, 'Link loops')}>
              Save links
            </button>
          )}
          {!loop && changed && playing && (
            <small>Buttons use your selection now. Save the project loops for automated links.</small>
          )}
        </>
      )}
      {rewrite && (
        <div className="pt-box">
          <b>Rewrite sends</b>
          <small>
            Direct sends open when their loop is rewritten. Choose a before or after route for every rewrite.
            Switching saves all takes and send levels together.
          </small>
          {sends.map((s) => {
            const direct = patch.cables.some(
              (c) => c.to === s.id && c.port === 'audio' && targets.includes(c.from),
            )
            const label = s.name ? s.name + ' · ' + s.id : s.id
            return (
              <label key={s.id}>
                {label}
                <select
                  disabled={busy}
                  aria-label={'Rewrite send ' + s.id}
                  value={sendMode[s.id] || 'auto'}
                  onChange={(e) => {
                    const next = { ...sendMode }
                    if (e.target.value === 'auto') delete next[s.id]
                    else next[s.id] = e.target.value as SendChoice
                    chooseSend(next)
                  }}
                >
                  <option value="auto">
                    {direct ? 'Direct · ' + s.params.level + ' → 1' : 'Auto · unchanged'}
                  </option>
                  <option value="before">Before only · 1 → 0</option>
                  <option value="after">After only · 0 → 1</option>
                  <option value="keep">Keep level</option>
                </select>
              </label>
            )
          })}
          {!sends.length && <small>Connect a Loop capture to an active Send with a manual level.</small>}
          {sends.length > 0 && (
            <small>Preview levels during playback. Automation and level CV sends are excluded.</small>
          )}
          {!playing && routes.length > 0 && target && (
            <button type="button" onClick={saveBefore}>
              Save before levels &amp; links
            </button>
          )}
          {playing && routes.length > 0 && (
            <div className="pt-row">
              {action('before', 'Hear before', true)}
              {action('after', 'Hear after', true)}
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
        {loop ? (
          <>
            {action('next', 'Capture next')}
            {action('extend', 'Double length')}
            {action('bake', 'Bake level')}
            {action('shift', 'Apply offset')}
            {action('copy', 'Copy', true)}
            {action('swap', 'Swap', true)}
            {action('merge', 'Merge', true)}
          </>
        ) : bank ? (
          <>
            {action('store', 'Store linked', true)}
            {action('recall', 'Recall to linked', true)}
          </>
        ) : (
          <>
            {node.kind === 'looperRewriter' && action('match', 'Rewrite at target length', true)}
            {[1, 2, 4, 8].map((b) => (
              <button key={b} type="button" disabled={!playing || busy} onClick={() => void run('commit', b)}>
                Last {b} {b === 1 ? 'bar' : 'bars'}
              </button>
            ))}
            {free ? (
              <>
                {action('finish', 'Finish take')}
                {action('cancel', 'Cancel')}
              </>
            ) : (
              action('begin', 'Free take')
            )}
          </>
        )}
        {!bank && action('fit', loop ? 'Fit to beats' : 'Fit linked to beats')}
        {action('clear', 'Clear')}
        {action('undo', 'Undo loop')}
        {action('snapshot', 'WAV')}
      </div>
      <button type="button" disabled={!playing || busy} onClick={() => void run('save')}>
        {busy ? 'Working…' : 'Save all loops to project'}
      </button>
      {tempo && (
        <button type="button" disabled={!playing || busy} onClick={() => void run('sync')}>
          Save loops &amp; set {tempo} BPM
        </button>
      )}
      {node.kind === 'looperRecorder' &&
        project &&
        playing &&
        [0.5, 2].map((factor) => {
          const next = Math.round(project.bpm * factor)
          return next >= 60 && next <= 180 ? (
            <button type="button" key={factor} disabled={busy} onClick={() => void run('sync', next)}>
              Save loops &amp; set {factor}× tempo · {next} BPM
            </button>
          ) : null
        })}
      {node.kind === 'looperRecorder' && project && playing && (
        <details>
          <summary>Resample loops</summary>
          <small>
            Save all loops. Only this recorder and its selected targets change speed. Other notes keep their
            pitches.
          </small>
          <label>
            Recorded BPM
            <input
              type="number"
              min={60}
              max={180}
              step={1}
              value={base || ''}
              onChange={(e) => setRecorded(Number(e.target.value))}
            />
          </label>
          <label>
            Target BPM
            <input
              type="number"
              min={60}
              max={180}
              step={1}
              value={desired || ''}
              onChange={(e) => setRequested(Number(e.target.value))}
            />
          </label>
          {snap && raw ? (
            <>
              <button
                type="button"
                disabled={busy || free}
                onClick={() => void run('resample', undefined, raw)}
              >
                Resample at {desired} BPM · keep key label
              </button>
              <small>
                Snap to pitch · {snap.steps > 0 ? '+' : ''}
                {snap.steps} st · {snap.bpm} BPM · {snap.key || 'Set a valid project key first'}
              </small>
              <button
                type="button"
                disabled={busy || free || !snap.key}
                onClick={() => void run('retune', undefined, snap)}
              >
                Resample &amp; set key
              </button>
            </>
          ) : (
            <small>Enter whole numbers from 60 to 180 BPM.</small>
          )}
        </details>
      )}
      {!playing && (
        <label className="pt-btn">
          Load audio {bank ? '→ ' + 'ABCDEFGHIJKLMNOP'[node.params.slot] : ''}
          <input
            type="file"
            accept="audio/*"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              try {
                if (file.size > 64 * 1024 * 1024) throw Error('Use audio under 64 MiB.')
                const probe = new OfflineAudioContext(2, 1, 48000)
                const b = await probe.decodeAudioData(await file.arrayBuffer())
                if (b.duration > 96 || b.duration < 0.005)
                  throw Error('Use a loop between 5 ms and 96 seconds.')
                const id = await storeSample(file.name, file)
                set(bank ? { pads: { ...node.pads, [node.params.slot]: id } } : { sample: id }, 'Load loop')
              } catch (e) {
                notify(msg(e))
              }
            }}
          />
        </label>
      )}
      {(node.sample || node.pads) && (
        <button
          type="button"
          onClick={() => set({ sample: undefined, pads: undefined }, 'Detach saved take')}
        >
          Detach saved take
        </button>
      )}
      {status && <small role="status">{status}</small>}
    </>
  )
}

import { translate as tr } from './i18n'
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { Engine } from './audio'
import { isGridPort } from './controllers.ts'
import { notifyScriptMidi } from './scriptHost.ts'
import { midiOrigin, withOrigin, type Origin } from './performanceRuntime.ts'
import { directPatch, specs } from './patch'
import { performanceIO as io } from './patchAudio'
import type { PatchNode, ParamSpec, Patch } from './patchTypes'
import type { Edit, Note, Project, Session } from './types'
import { clamp, msg, noteName, type Send } from './util'

type HubProps = {
  engine: Engine
  project: Project
  sessionRef: { current: Session }
  inFlight: { current: boolean }
  playing: boolean
  preview: boolean
  connected: boolean
  send: Send
  notify: (message: string) => void
}
type Mapping = 'cc' | 'cc14'
type Target = { id: string; kind: string; key: string; mode: Mapping }
type Pending = Target & { controller: number; initial: number; value: number }
type ChangePatch = (patch: Patch) => Patch | undefined
type Take = { id: string; notes: Note[]; saving: boolean }
type Held = {
  note: Note
  at: number
  bpm: number
  take?: Take
  release?: () => void
  sustained?: boolean
  origin?: Origin
}
type Expression = Pick<Note, 'wheel' | 'pressure' | 'bend'>
type Channel = Expression & { cc: Map<number, number> }
const keys = 'awsedftgyhujkolp;'

export function scaleCC(p: ParamSpec, raw: number, fine: boolean) {
  const scaled = ((p.max - p.min) * raw) / (fine ? 16383 : 127)
  const stepped = fine && p.step < 1 && !p.options ? scaled : Math.round(scaled / p.step) * p.step
  return clamp(Number((p.min + stepped).toFixed(8)), p.min, p.max)
}

// One router belongs to the studio's Engine. Inspectors subscribe to it, but navigating
// away from an inspector never disconnects a keyboard or drops an unfinished take.
export class MidiRouter {
  props?: HubProps
  focus = ''
  input = ''
  learn?: Target
  take?: Take
  private held = new Map<string, Held>()
  private channels = new Map<string, Channel>()
  private pending = new Map<string, Pending>()
  private jobs: { label: string; change: ChangePatch; done?: (ok: boolean) => void }[] = []
  private timer?: ReturnType<typeof setTimeout>
  private burstStart?: number
  private writing = false
  private listeners = new Set<() => void>()
  private version = 0
  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
    }
  }
  snapshot = () => this.version
  refresh = () => {
    this.version++
    this.listeners.forEach((f) => f())
  }

  update(props: HubProps) {
    if (this.props?.playing && !props.playing) this.releaseAll()
    this.props = props
    if (
      !props.preview &&
      this.take &&
      !this.take.saving &&
      !props.sessionRef.current.project.patch?.nodes.some(
        (n) => n.id === this.take?.id && n.kind === 'liveKeys',
      )
    ) {
      this.discardTake()
      props.notify('Overdub stopped because the MIDI controller was removed.')
    }
  }
  close() {
    this.releaseAll()
    clearTimeout(this.timer)
    this.jobs = []
    this.burstStart = undefined
    this.pending.clear()
    this.channels.clear()
    this.props = undefined
  }
  listen(access: MIDIAccess) {
    const current = new Map<MIDIInput, (e: MIDIMessageEvent) => void>()
    const sync = () => {
      const connected = new Set(
        Array.from(access.inputs.values()).filter((port) => port.state === 'connected'),
      )
      for (const [port, listener] of current)
        if (!connected.has(port)) {
          port.removeEventListener('midimessage', listener)
          current.delete(port)
          this.releaseAll('midi:' + port.id + ':')
          for (const key of this.channels.keys())
            if (key.startsWith('midi:' + port.id + ':')) this.channels.delete(key)
        }
      for (const port of connected)
        if (!current.has(port)) {
          const listener = (e: MIDIMessageEvent) => {
            if (!e.data || (this.input && this.input !== port.id)) return
            // A dedicated grid owns its attacks. Still release pre-existing held keys.
            if (e.data[0] >> 4 === 9 && e.data[2] && isGridPort(port.id)) return
            // Leave Push's dedicated User Port to PadGrid unless explicitly selected here.
            if (
              !this.input &&
              /push/i.test(port.name ?? '') &&
              /user|port\s*2|midiin2/i.test(port.name ?? '')
            )
              return
            this.receive(e.data, port.id, e.timeStamp)
          }
          port.addEventListener('midimessage', listener)
          current.set(port, listener)
        }
      if (io.destination?.state === 'disconnected') io.destination = undefined
      this.refresh()
    }
    sync()
    access.addEventListener('statechange', sync)
    return () => {
      access.removeEventListener('statechange', sync)
      for (const [port, listener] of current) port.removeEventListener('midimessage', listener)
      this.releaseAll('midi:')
      this.channels.clear()
    }
  }

  press(key: string, pitch: number, velocity: number, at: number, expression: Expression = {}) {
    const ctx = this.props
    if (!ctx?.playing || pitch < 0 || pitch > 127) return
    const nodes = ctx.project.patch?.nodes.filter((n) => n.kind === 'liveKeys')
    const dest = nodes?.find((n) => n.id === this.focus) ?? nodes?.find((n) => !n.bypass)
    if (!dest || dest.bypass) return
    this.lift(key, at)
    const event = { step: 0, pitch, velocity, length: 2, ...expression }
    const release = ctx.engine.trigger(dest.id, event)
    const take = this.take?.id === dest.id && !this.take.saving ? this.take : undefined
    const note = { ...event, step: ctx.engine.getStep() }
    if (take && take.notes.length + (dest.pattern?.length ?? 0) < 4096) {
      take.notes.push(note)
      this.refresh()
    }
    this.held.set(key, { note, take, at, bpm: ctx.project.bpm, release, origin: midiOrigin() })
  }
  lift(key: string, at: number) {
    const held = this.held.get(key)
    if (!held) return
    this.held.delete(key)
    held.origin?.onLift?.forEach((fn) => fn())
    held.release?.()
    // Event timestamps share the DOM high-resolution clock and don't wrap at bar 1.
    if (held.take) held.note.length = clamp(((at - held.at) * held.bpm) / 15000, 0.001, 4096)
  }
  releaseAll(prefix = '', at = performance.now()) {
    for (const key of this.held.keys()) if (key.startsWith(prefix)) this.lift(key, at)
  }
  changeInput(id: string) {
    this.releaseAll('midi:')
    this.channels.clear()
    this.input = id
    this.refresh()
  }
  discardTake() {
    if (this.take?.saving) return
    this.releaseAll()
    this.take = undefined
    this.refresh()
  }
  overdub(id: string) {
    const take = this.take
    if (!take) {
      this.take = { id, notes: [], saving: false }
      this.focus = id
    } else if (take.id === id && !take.saving) {
      this.releaseAll()
      if (!take.notes.length) this.take = undefined
      else {
        take.saving = true
        this.enqueue(
          'Overdub keys',
          (patch) => {
            const node = patch.nodes.find((n) => n.id === id && n.kind === 'liveKeys')
            if (!node || (node.pattern?.length ?? 0) + take.notes.length > 4096) return
            return {
              ...patch,
              nodes: patch.nodes.map((n) =>
                n !== node
                  ? n
                  : { ...n, pattern: [...(n.pattern ?? []), ...take.notes].sort((a, b) => a.step - b.step) },
              ),
            }
          },
          (ok) => {
            take.saving = false
            if (ok) this.take = undefined
            this.refresh()
          },
        )
      }
    }
    this.refresh()
  }

  receive(data: Uint8Array, device: string, at: number) {
    const ctx = this.props
    if (!ctx || data.length < 2) return
    const [status, a, b] = data
    const type = status >> 4
    if (type >= 8 && type <= 14 && a <= 127 && (type === 12 || type === 13 || b <= 127))
      notifyScriptMidi(type, a, b ?? 0, (status & 15) + 1)
    if (type < 8 || type > 14 || type === 12 || a > 127 || (type !== 13 && (data.length < 3 || b > 127)))
      return
    const address = 'midi:' + device + ':' + (status & 15) + ':'
    const state: Channel = this.channels.get(address) ?? { cc: new Map() }
    this.channels.set(address, state)
    const origin: Origin = {
      address,
      channel: status & 15,
      key: type === 10 || type === 9 ? a : undefined,
      changes: {},
    }
    const express = (field: keyof Expression, v: number) => {
      if (type !== 10) state[field] = v
      for (const held of this.held.values())
        if (held.origin?.address === address && (type !== 10 || held.origin.key === a))
          held.origin.changes[field] = v
      withOrigin(origin, () => {
        if (field === 'pressure') ctx.engine.expression(v)
        if (field === 'bend') ctx.engine.expression(undefined, undefined, v)
        if (field === 'wheel') ctx.engine.expression(undefined, v)
      })
    }
    if (type === 8 || (type === 9 && !b)) {
      const held = this.held.get(address + a)
      if (held && (state.cc.get(64) ?? 0) >= 64) held.sustained = true
      else this.lift(address + a, at)
      return
    }
    if (type === 9) {
      const { cc, ...expression } = state
      return withOrigin(origin, () => this.press(address + a, a, b / 127, at, expression))
    }
    if (type === 13 || type === 10) {
      express('pressure', (type === 13 ? a : b) / 127)
      return
    }
    if (type === 14) {
      express('bend', ((b << 7) + a - 8192) / 4096)
      return
    }
    if (type !== 11) return
    if (a === 120 || a === 123) {
      this.releaseAll(address, at)
      state.cc.delete(64)
    }
    if (a === 64 && b < 64)
      for (const [id, h] of this.held) if (h.sustained && id.startsWith(address)) this.lift(id, at)
    if (a === 1 || a === 74) express('wheel', b / 127)
    state.cc.set(a, b)
    if (this.learn) {
      const { id, kind, mode, key } = this.learn
      if (mode === 'cc14' && a >= 64) return
      const controller = mode === 'cc14' ? a % 32 : a
      this.startLearn()
      this.enqueue('Learn MIDI ' + (mode === 'cc14' ? '14-bit ' : '') + 'CC ' + controller, (patch) => {
        const target = patch.nodes.find((n) => n.id === id && n.kind === kind)
        if (!target) return
        const maps = { cc: { ...target.cc }, cc14: { ...target.cc14 } }
        delete maps.cc[key]
        delete maps.cc14[key]
        maps[mode][key] = controller
        return { ...patch, nodes: patch.nodes.map((n) => (n === target ? { ...n, ...maps } : n)) }
      })
      return
    }
    const s = ctx.sessionRef.current
    if (!ctx.connected || ctx.preview || s.draft || !s.project.patch) return
    let changed = false
    for (const node of s.project.patch.nodes) {
      if (node.bypass) continue
      for (const mode of ['cc', 'cc14'] as const) {
        for (const [key, controller] of Object.entries(node[mode] ?? {})) {
          const fine = mode === 'cc14'
          if (controller !== a && !(fine && controller + 32 === a)) continue
          const msb = state.cc.get(controller)
          if (msb === undefined) continue
          const raw = fine ? msb * 128 + (state.cc.get(controller + 32) ?? 0) : msb
          const spec = specs[node.kind]?.params[key]
          if (!spec) continue
          const value = scaleCC(spec, raw, fine)
          const id = node.id + ':' + key
          if (this.pending.get(id)?.value === value) continue
          changed = true
          ctx.engine.setParam(node.id, key, value)
          this.pending.set(id, {
            id: node.id,
            key,
            kind: node.kind,
            initial: node.params[key],
            mode,
            controller,
            value,
          })
        }
      }
    }
    if (changed) this.schedule(130)
  }

  startLearn(target?: Target) {
    this.learn = target
    this.refresh()
  }
  clearBindings(id: string) {
    this.startLearn()
    this.enqueue('Clear MIDI bindings', (patch) => ({
      ...patch,
      nodes: patch.nodes.map((n) => (n.id === id ? { ...n, cc: {}, cc14: {} } : n)),
    }))
  }
  private enqueue(label: string, change: ChangePatch, done?: (ok: boolean) => void) {
    this.jobs.push({ label, change, done })
    this.schedule(0)
  }
  private schedule(ms: number) {
    clearTimeout(this.timer)
    if (ms === 130) {
      // Bound latency for long gestures, including controls without an AudioParam.
      const now = performance.now()
      this.burstStart ??= now
      ms = this.jobs.length ? 0 : Math.max(0, Math.min(ms, 400 - (now - this.burstStart)))
    }
    this.timer = setTimeout(() => void this.flush(), ms)
  }
  // Coalesce gesture bursts while the audio graph receives every sample. Read the
  // current session at commit time, and never overwrite a new mapping or a hand edit.
  async flush() {
    const ctx = this.props
    if (!ctx || this.writing) return
    clearTimeout(this.timer)
    if (ctx.inFlight.current) {
      this.schedule(30)
      return
    }
    const s = ctx.sessionRef.current
    if (!ctx.connected || s.revision < 0 || ctx.preview || s.draft) {
      this.pending.clear()
      this.burstStart = undefined
      if (this.jobs.length) ctx.notify('Finish the draft and connect the studio before editing MIDI.')
      for (const job of this.jobs.splice(0)) job.done?.(false)
      return
    }
    this.writing = true
    const job = this.jobs.shift()
    try {
      if (job) {
        const next = job.change(s.project.patch ?? directPatch())
        if (!next) ctx.notify('The target is missing or the note limit was reached.')
        const result =
          next &&
          (await ctx.send(
            { type: 'apply', edits: [{ op: 'patch', value: next }], label: job.label },
            s.revision,
          ))
        job.done?.(!!result)
      } else {
        const batch = this.pending
        this.pending = new Map()
        this.burstStart = undefined
        const sets = new Map<string, Record<string, number>>()
        for (const entry of batch.values()) {
          const n = s.project.patch?.nodes.find((n) => n.id === entry.id && n.kind === entry.kind)
          if (!n || n.bypass || n[entry.mode]?.[entry.key] !== entry.controller) continue
          if (n.params[entry.key] !== entry.initial || n.params[entry.key] === entry.value) continue
          const set = sets.get(n.id) ?? {}
          set[entry.key] = entry.value
          sets.set(n.id, set)
        }
        const edits: Edit[] = Array.from(sets, ([id, set]) => ({ op: 'module', id, set }))
        if (!edits.length) return
        const next = await ctx.send({ type: 'apply', edits, label: 'MIDI controller' }, s.revision)
        if (next)
          for (const [key, entry] of this.pending) {
            const sent = batch.get(key)
            if (sent && sent.initial === entry.initial && sets.get(entry.id)?.[entry.key] === sent.value) {
              entry.initial = sent.value
              ctx.engine.setParam(entry.id, entry.key, entry.value)
            }
          }
      }
    } catch (e) {
      job?.done?.(false)
      ctx.notify(msg(e))
    } finally {
      this.writing = false
      if (this.jobs.length || this.pending.size) this.schedule(this.jobs.length ? 0 : 130)
    }
  }
}

const routers = new WeakMap<Engine, MidiRouter>()
export function useMidiRouter(engine: Engine) {
  let router = routers.get(engine)
  if (!router) {
    router = new MidiRouter()
    routers.set(engine, router)
  }
  useSyncExternalStore(router.subscribe, router.snapshot)
  return router
}

export function MidiHub(props: HubProps) {
  const router = useMidiRouter(props.engine)
  const access = io.midi
  useLayoutEffect(() => {
    router.update(props)
  })
  useEffect(() => () => router.close(), [router])
  useEffect(() => (access ? router.listen(access) : undefined), [router, access])
  return null
}

type Panel = {
  router: MidiRouter
  node: PatchNode
  playing: boolean
  restart: () => void
  notify: (msg: string) => void
}

export function MidiKeys({ router, node, playing, notify }: Panel) {
  const [octave, oct] = useState(5)
  const take = router.take?.id === node.id ? router.take : undefined
  useLayoutEffect(() => {
    router.focus = node.id
  }, [router, node.id])
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.repeat ||
        e.key.length !== 1 ||
        /INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName) ||
        document.querySelector('[role="dialog"][open]')
      )
        return
      const i = keys.indexOf(e.key.toLowerCase())
      if (i < 0 || octave * 12 + i > 127) return
      e.preventDefault()
      if (!playing) notify('Press Play before performing.')
      else router.press('keys:' + (e.code || e.key), octave * 12 + i, 0.8, e.timeStamp)
    }
    const up = (e: KeyboardEvent) => router.lift('keys:' + (e.code || e.key), e.timeStamp)
    const release = () => {
      router.releaseAll('keys:')
      router.releaseAll('touch:')
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
      release()
    }
  }, [router, octave, playing, notify])
  return (
    <div className="pt-box" data-midi-keys>
      <div className="pt-row">
        <button disabled={octave === 0} onClick={() => oct(octave - 1)}>
          −
        </button>
        {noteName(octave * 12)}
        <button disabled={octave === 10} onClick={() => oct(octave + 1)}>
          +
        </button>
        <button
          className={take ? 'is-red' : ''}
          disabled={!!take?.saving || (!!router.take && !take)}
          onClick={() => router.overdub(node.id)}
        >
          {take ? 'Keep ' + take.notes.length : '● Overdub'}
        </button>
        {take && (
          <button disabled={take.saving} onClick={() => router.discardTake()}>
            Discard
          </button>
        )}
      </div>
      {router.take && !take && <small>Recording on {router.take.id}. Return there to save.</small>}
      <div className="pt-keys">
        {keys
          .slice(0, 13)
          .split('')
          .map((key, i) => (
            <button
              key={i}
              className={[1, 3, 6, 8, 10].includes(i) ? 'black' : ''}
              disabled={octave * 12 + i > 127}
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                if (!playing) {
                  notify('Press Play before performing.')
                  return
                }
                e.currentTarget.setPointerCapture(e.pointerId)
                router.press('touch:' + e.pointerId, octave * 12 + i, 0.8, e.timeStamp)
              }}
              onPointerUp={(e) => router.lift('touch:' + e.pointerId, e.timeStamp)}
              onLostPointerCapture={(e) => router.lift('touch:' + e.pointerId, e.timeStamp)}
            >
              {key.toUpperCase()}
            </button>
          ))}
      </div>
    </div>
  )
}

export function MidiControls({ router, node, notify, playing, restart }: Panel) {
  const access = io.midi
  const spec = specs[node.kind]
  const [selected, choose] = useState(Object.keys(spec.params)[0] ?? '')
  const [mode, setMode] = useState<Mapping>('cc')
  const learning = router.learn?.id === node.id
  useEffect(() => {
    return () => {
      if (router.learn?.id === node.id) router.startLearn()
    }
  }, [router, node.id, node.kind])
  async function enable() {
    try {
      if (!navigator.requestMIDIAccess) throw Error('Web MIDI is unavailable in this browser')
      io.midi = await navigator.requestMIDIAccess()
      router.refresh()
    } catch (e) {
      notify(msg(e))
    }
  }
  const output = spec.group === 'Hardware' || node.kind === 'midiOutput'
  if (!selected && !output && node.kind !== 'push2Control') return null
  return (
    <div className="pt-box">
      {!access ? (
        <button onClick={enable}>Enable Web MIDI</button>
      ) : (
        <>
          <small>
            {access.inputs.size} MIDI inputs · {access.outputs.size} outputs
          </small>
          <select
            aria-label="Studio MIDI input"
            value={router.input}
            onChange={(e) => router.changeInput(e.target.value)}
          >
            <option value="">All inputs except Push User</option>
            <option value="off">Studio MIDI input off</option>
            {Array.from(access.inputs.values(), (port) => (
              <option key={port.id} value={port.id}>
                {port.name}
              </option>
            ))}
          </select>
          {output && (
            <select
              aria-label="MIDI output"
              value={io.destination?.id ?? ''}
              onChange={(e) => {
                io.destination = access.outputs.get(e.target.value)
                router.refresh()
                if (playing) restart()
              }}
            >
              <option value="">MIDI output off</option>
              {Array.from(access.outputs.values(), (port) => (
                <option key={port.id} value={port.id}>
                  {port.name}
                </option>
              ))}
            </select>
          )}
          {selected && (
            <>
              <select
                aria-label="MIDI target"
                value={selected}
                onChange={(e) => {
                  router.startLearn()
                  choose(e.target.value)
                }}
              >
                {Object.entries(spec.params).map(([key, p]) => {
                  const coarse = node.cc?.[key],
                    fine = node.cc14?.[key]
                  const binding =
                    fine !== undefined
                      ? ' · CC ' + fine + '/' + (fine + 32)
                      : coarse !== undefined
                        ? ' · CC ' + coarse
                        : ''
                  return (
                    <option value={key} key={key}>
                      {tr(p.label)}
                      {binding}
                    </option>
                  )
                })}
              </select>
              <select
                aria-label="MIDI resolution"
                value={mode}
                onChange={(e) => {
                  router.startLearn()
                  setMode(e.target.value as Mapping)
                }}
              >
                <option value="cc">7-bit · single CC</option>
                <option value="cc14">14-bit · CC pair</option>
              </select>
              <div className="pt-row">
                <button
                  onClick={() =>
                    router.startLearn(
                      learning ? undefined : { id: node.id, kind: node.kind, key: selected, mode },
                    )
                  }
                >
                  {learning ? 'Listening…' : 'Learn CC'}
                </button>
                <button onClick={() => router.clearBindings(node.id)}>Clear CCs</button>
              </div>
              {learning && (
                <small>
                  {mode === 'cc14' ? 'Move a paired control (CC 0–31 and 32–63).' : 'Move a controller.'}{' '}
                  Click again to cancel.
                </small>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}

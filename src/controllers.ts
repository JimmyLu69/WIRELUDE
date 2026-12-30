import { amount, clamp, option, value } from './events-kit'
import type { ModuleSpec, PatchNode, Patch, Unit } from './patchTypes'
import type { Note } from './types'

const group = 'Controllers'
const channel = value('Channel · 0 = all', 0, 16, 0)
const smooth = value('Smoothing', 0, 350, 25, 1, 'ms')
export const controllerSpecs: Record<string, ModuleSpec> = {
  psMove: {
    name: 'Gamepad / PS Move',
    group,
    inputs: [],
    description:
      'Turn a gamepad axis, button or movement speed into modulation. PS Move needs a driver that exposes axes or buttons through the Gamepad API.',
    params: {
      source: option('Read', ['Axis', 'Button', 'Axis speed']),
      index: value('Axis / button', 0, 63, 0),
      dead: value('Dead zone', 0, 0.8, 0.08, 0.01),
      invert: option('Invert', ['No', 'Yes']),
      smooth,
    },
  },
  controlTactileFeedback: {
    name: 'Tactile feedback',
    group,
    inputs: ['events', 'control'],
    description:
      'Pulse a connected gamepad on notes or upward control crossings. Velocity scales both rumble motors.',
    params: {
      strong: amount('Low motor', 0.5),
      weak: amount('High motor', 0.3),
      duration: value('Pulse length', 10, 500, 75, 1, 'ms'),
      threshold: value('CV threshold', 0.01, 1, 0.5, 0.01),
    },
  },
  comboGrid: {
    name: 'Combo grid',
    group,
    inputs: [],
    description:
      'Join up to four 8 × 8 MIDI pad grids. Perform across panels or use each column as a step. The first panel starts at the lower left.',
    params: {
      layout: option('Tile panels', ['Across', 'Up', '2 × 2']),
      base: value('Root pitch', 0, 127, 36),
      row: value('Row interval', 0, 16, 5),
      channel,
    },
  },
  kompleteKontrol: {
    name: 'Komplete Kontrol · MIDI',
    group,
    inputs: [],
    description:
      'Use a bank of eight consecutive MIDI-mode CC knobs as a modulation source. Choose one knob per cable source. Key notes use the studio MIDI input.',
    params: {
      first: value('First CC', 0, 120, 14),
      knob: value('Knob', 1, 8, 1),
      channel,
      format: option('Encoder', ['Absolute', 'Relative · 1 / 127']),
      bipolar: option('Range', ['0 … 1', '−1 … 1']),
      smooth,
    },
  },
}
export function controllerOutlet(kind: string): 'control' | 'events' | undefined {
  if (kind === 'psMove' || kind === 'kompleteKontrol') return 'control'
  if (kind === 'comboGrid') return 'events'
}

type Params = PatchNode['params']
export type Panel = { port: MIDIInput; first: number; stride: number; flip: boolean }
export type Hit = { x: number; y: number; velocity: number }
type Session = {
  node: PatchNode
  disconnect: () => void
  name: string
  value: number
  gamepad?: Gamepad
  center?: number
  panels?: Panel[]
  held?: Set<string>
  knobs?: number[]
  lastCC?: number
  lastPulse?: number
  error?: string
}
// Hardware permissions live only in this page. Patch data cannot address or enable a device.
const active = new Map<string, Session>()
const outputs = new Map<string, Set<(val: number) => void>>()
const monitors = new Map<string, Set<() => void>>()
const gridListeners = new Map<string, (hit: Hit) => void>()
let perform: ((id: string, note: Note) => void) | undefined
export function controllerSession(id: string) {
  return active.get(id)
}
export function isGridPort(id: string) {
  for (const s of active.values()) if (!s.node.bypass && s.panels?.some((p) => p.port.id === id)) return true
  return false
}
export function watchGrid(id: string, fn: (hit: Hit) => void) {
  gridListeners.set(id, fn)
  return () => {
    if (gridListeners.get(id) === fn) gridListeners.delete(id)
  }
}
function signal(s: Session, v: number) {
  const next = s.node.bypass || !Number.isFinite(v) ? 0 : clamp(v, -1, 1)
  if (s.value === next) return
  s.value = next
  outputs.get(s.node.id)?.forEach((f) => f(next))
}
export function disconnectController(id: string) {
  const s = active.get(id)
  if (!s) return
  active.delete(id)
  signal(s, 0)
  s.disconnect()
}
export function reconcileControllers(patch?: Patch, play?: typeof perform) {
  perform = play
  for (const [id, s] of active) {
    const node = patch?.nodes.find((n) => n.id === id && n.kind === s.node.kind)
    if (!node) {
      disconnectController(id)
      continue
    }
    const prev = s.node.params
    s.node = node
    if (node.bypass) {
      signal(s, 0)
      s.held?.clear()
    }
    if (s.knobs) {
      if (
        node.params.first !== prev.first ||
        node.params.channel !== prev.channel ||
        node.params.format !== prev.format
      ) {
        s.knobs.fill(0)
        s.lastCC = undefined
      }
      emitKnob(s)
    }
  }
}

// Gamepad API arrays may contain empty slots after device removal.
// https://developer.mozilla.org/en-US/docs/Web/API/Navigator/getGamepads
export function listPads() {
  if (!navigator.getGamepads) throw Error('Gamepad API unavailable in this browser.')
  return Array.from(navigator.getGamepads()).filter((v): v is Gamepad => !!v?.connected)
}
export function readPad(p: Params, pad: Gamepad, center = 0, previous?: number, dt = 0) {
  const button = p.source === 1
  const raw = button ? pad.buttons[p.index]?.value : pad.axes[p.index]
  if (!Number.isFinite(raw)) return 0
  let v = button ? raw : clamp(raw - center, -1, 1)
  if (p.source === 2)
    v = previous === undefined || dt <= 0 || dt > 150 ? 0 : clamp((Math.abs(raw - previous) * 100) / dt, 0, 1)
  const normalized = (Math.sign(v) * Math.max(0, Math.abs(v) - p.dead)) / (1 - p.dead)
  return clamp(p.invert ? -normalized : normalized, -1, 1)
}
export function canRumble(pad: Gamepad) {
  return !!pad.vibrationActuator?.playEffect
}
// A later playEffect preempts an earlier one. Schedule onsets separately instead
// of dispatching all events in the audio scheduler's look-ahead window at once.
// https://developer.mozilla.org/en-US/docs/Web/API/GamepadHapticActuator/playEffect
export async function rumble(pad: Gamepad, p: Params, velocity: number) {
  if (!pad.connected || !canRumble(pad)) throw Error('Dual rumble is unavailable on this device.')
  const v = clamp(velocity, 0, 1)
  return pad.vibrationActuator.playEffect('dual-rumble', {
    startDelay: 0,
    duration: clamp(p.duration, 10, 500),
    strongMagnitude: clamp(p.strong * v, 0, 1),
    weakMagnitude: clamp(p.weak * v, 0, 1),
  })
}
function stopPulse(s: Session) {
  if (s.node.kind !== 'controlTactileFeedback') return
  try {
    void s.gamepad?.vibrationActuator?.reset?.().catch(() => {})
  } catch {
    /* Unplugged. */
  }
}
function pulse(s: Session, velocity: number) {
  const time = performance.now()
  if (
    !s.gamepad ||
    s.node.bypass ||
    velocity <= 0 ||
    time - (s.lastPulse ?? -Infinity) < 25 ||
    (typeof document !== 'undefined' && document.hidden)
  )
    return
  s.lastPulse = time
  void rumble(s.gamepad, s.node.params, velocity).catch((e) => {
    s.error = String(e)
  })
}
export function connectPad(node: PatchNode, pad: Gamepad) {
  if (!pad.connected) throw Error('Gamepad disconnected.')
  if (node.kind === 'controlTactileFeedback') {
    if (!canRumble(pad)) throw Error('This device does not expose dual rumble.')
  } else if (node.kind !== 'psMove') throw Error('Choose a gamepad module.')
  disconnectController(node.id)
  let frame = 0,
    previous: number | undefined,
    last = 0,
    index = node.params.index
  const unplug = (e: GamepadEvent) => {
    if (e.gamepad.index === pad.index) disconnectController(node.id)
  }
  const s: Session = {
    node,
    value: 0,
    name: pad.id,
    gamepad: pad,
    disconnect() {
      cancelAnimationFrame(frame)
      window.removeEventListener('gamepaddisconnected', unplug)
      stopPulse(s)
    },
  }
  const tick = (at: number) => {
    if (active.get(node.id) !== s) return
    let device: Gamepad | null = null
    try {
      device = navigator.getGamepads()[pad.index]
    } catch {
      /* Browser permission lost. */
    }
    if (!device?.connected || device.id !== pad.id) {
      disconnectController(node.id)
      return
    }
    s.gamepad = device
    if (s.node.kind === 'psMove') {
      const p = s.node.params
      if (p.index !== index) {
        index = p.index
        previous = undefined
        s.center = 0
      }
      signal(s, readPad(p, device, s.center, previous, at - last))
      previous = device.axes[index]
      last = at
    } else if (!s.node.bypass) monitors.get(node.id)?.forEach((f) => f())
    frame = requestAnimationFrame(tick)
  }
  active.set(node.id, s)
  window.addEventListener('gamepaddisconnected', unplug)
  frame = requestAnimationFrame(tick)
}

// Upper and lower origins, contiguous MIDI notes, and decimal row strides.
export function gridHit(data: Uint8Array, slot: number, panel: Panel, p: Params): Hit | undefined {
  const [status, key, v] = data,
    type = status >> 4
  if (
    data.length !== 3 ||
    (type !== 8 && type !== 9) ||
    key > 127 ||
    v > 127 ||
    (p.channel && p.channel !== (status & 15) + 1)
  )
    return
  const offset = key - panel.first
  const col = offset % panel.stride,
    row = Math.floor(offset / panel.stride)
  if (offset < 0 || col >= 8 || row >= 8) return
  const width = [4, 1, 2][p.layout]
  return {
    x: (slot % width) * 8 + col,
    y: Math.floor(slot / width) * 8 + (panel.flip ? 7 - row : row),
    velocity: type === 8 ? 0 : v / 127,
  }
}
export function gridPitch(h: Hit, p: Params) {
  return p.base + h.x + h.y * p.row
}

function trackMidi(
  s: Session,
  access: MIDIAccess,
  ports: MIDIInput[],
  receive: (data: Uint8Array, index: number) => void,
) {
  const callbacks = ports.map((port, index) => {
    const fn = (e: MIDIMessageEvent) => {
      if (!s.node.bypass && e.data && port.state === 'connected') receive(e.data, index)
    }
    port.addEventListener('midimessage', fn)
    return fn
  })
  const changed = () => {
    if (ports.some((p) => p.state !== 'connected' || access.inputs.get(p.id) !== p))
      disconnectController(s.node.id)
  }
  access.addEventListener('statechange', changed)
  s.disconnect = () => {
    ports.forEach((p, i) => p.removeEventListener('midimessage', callbacks[i]))
    access.removeEventListener('statechange', changed)
  }
  active.set(s.node.id, s)
}
export function connectGrid(node: PatchNode, access: MIDIAccess, panels: Panel[]) {
  if (
    node.kind !== 'comboGrid' ||
    panels.length < 2 ||
    panels.length > 4 ||
    new Set(panels.map(({ port }) => port.id)).size !== panels.length
  )
    throw Error('Select two to four different MIDI grid inputs.')
  for (const { port, first, stride } of panels) {
    if (port.state !== 'connected' || access.inputs.get(port.id) !== port)
      throw Error('A grid is disconnected.')
    if (
      !Number.isInteger(first) ||
      !Number.isInteger(stride) ||
      first < 0 ||
      stride < 8 ||
      first + 7 * stride + 7 > 127
    )
      throw Error('Each panel must fit eight rows of eight MIDI notes in 0–127.')
    for (const s of active.values())
      if (s.node.id !== node.id && s.panels?.some((p) => p.port.id === port.id))
        throw Error('This input is already assigned to another grid.')
  }
  disconnectController(node.id)
  const held = new Set<string>()
  const s: Session = {
    node,
    name: panels.map((p) => p.port.name).join(' + '),
    panels,
    held,
    value: 0,
    disconnect() {},
  }
  trackMidi(
    s,
    access,
    panels.map((p) => p.port),
    (data, i) => {
      const hit = gridHit(data, i, panels[i], s.node.params)
      if (!hit) return
      const key = hit.x + ',' + hit.y
      if (!hit.velocity) {
        held.delete(key)
        return
      }
      held.add(key)
      const listener = gridListeners.get(node.id)
      if (listener) {
        listener(hit)
        return
      }
      const pitch = gridPitch(hit, s.node.params)
      if (pitch <= 127) perform?.(node.id, { pitch, velocity: hit.velocity, step: 0, length: 2 })
    },
  )
}

// MIDI mode on NI keyboards exposes user-configurable CC assignments. The
// first CC is a template setting, not a claim about every model's factory map.
// https://docs.native-instruments.com/ni-tech-manuals/komplete-kontrol-manual/en/automation-and-midi-control
function emitKnob(s: Session) {
  const p = s.node.params,
    val = s.knobs![p.knob - 1]
  signal(s, p.bipolar ? 2 * val - 1 : val)
}
export function connectKontrol(node: PatchNode, access: MIDIAccess, port: MIDIInput) {
  if (node.kind !== 'kompleteKontrol' || port.state !== 'connected' || access.inputs.get(port.id) !== port)
    throw Error('Select a connected keyboard MIDI port.')
  disconnectController(node.id)
  const knobs = Array<number>(8).fill(0)
  const s: Session = { node, name: port.name ?? 'MIDI keyboard', knobs, value: 0, disconnect() {} }
  trackMidi(s, access, [port], (data) => {
    const [status, cc, v] = data,
      p = s.node.params
    if (
      data.length !== 3 ||
      status >> 4 !== 11 ||
      cc > 127 ||
      v > 127 ||
      (p.channel && p.channel !== (status & 15) + 1)
    )
      return
    s.lastCC = cc
    const i = cc - p.first
    if (i < 0 || i > 7) return
    const delta = v >= 64 ? v - 128 : v
    knobs[i] = p.format ? clamp(knobs[i] + delta / 127, 0, 1) : v / 127
    emitKnob(s)
  })
}

function register<T>(map: Map<string, Set<T>>, id: string, f: T) {
  const list = map.get(id) ?? new Set<T>()
  map.set(id, list)
  list.add(f)
  return () => {
    list.delete(f)
    if (!list.size) map.delete(id)
  }
}
export function createController(ctx: BaseAudioContext, node: PatchNode): Unit | undefined {
  if (!Object.hasOwn(controllerSpecs, node.kind)) return
  if (node.kind === 'comboGrid' || node.bypass) return {}
  const { id, params: p } = node
  const offline = 'startRendering' in ctx
  if (node.kind === 'controlTactileFeedback') {
    if (offline) return {}
    const input = ctx.createAnalyser()
    input.fftSize = 128
    const data = new Float32Array(input.fftSize)
    const queue = new Set<ReturnType<typeof setTimeout>>()
    let above = false,
      closed = false
    const unregister = register(monitors, id, () => {
      input.getFloatTimeDomainData(data)
      const level = data[data.length - 1]
      const s = active.get(id)
      if (!above && level >= p.threshold && s) {
        above = true
        pulse(s, level)
      }
      if (level < p.threshold * 0.85) above = false
    })
    return {
      input,
      trigger(time, _duration, _pitch, velocity) {
        const s = active.get(id)
        if (closed || s?.node.kind !== node.kind || queue.size >= 64 || !Number.isFinite(time)) return
        const timer = setTimeout(
          () => {
            queue.delete(timer)
            if (!closed && active.get(id) === s && ctx.state === 'running') pulse(s, velocity)
          },
          Math.max(0, (time - ctx.currentTime) * 1000),
        )
        queue.add(timer)
      },
      dispose() {
        closed = true
        unregister()
        for (const timer of queue) clearTimeout(timer)
        queue.clear()
        const s = active.get(id)
        if (s) stopPulse(s)
      },
    }
  }
  const out = ctx.createConstantSource()
  out.offset.value = offline ? 0 : (active.get(id)?.value ?? 0)
  out.start()
  const unbind = offline
    ? undefined
    : register(outputs, id, (v: number) => {
        out.offset.setTargetAtTime(v, ctx.currentTime, Math.max(0.001, p.smooth / 1000))
      })
  return {
    output: out,
    dispose() {
      unbind?.()
      out.stop()
    },
  }
}

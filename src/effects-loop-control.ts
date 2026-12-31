import type { Patch, PatchNode, Unit } from './patchTypes.ts'
export type EffectGraph = { byId?: Map<string, AudioBuffer>; start?: number; offset?: number; patch?: Patch }
export const isLoop = (kind: string) =>
  ['looper', 'looperRecorder', 'looperRewriter', 'loopStorer'].includes(kind)
export type LoopSnapshot = { rate: number; left: Float32Array; right: Float32Array }
export type SendChoice = 'before' | 'after' | 'keep'
export type RewriteRoute = { id: string; before: number; after: number; targets?: string[] }
export function loopLinks(text = '') {
  const [ids, ...pairs] = text.split('|')
  const choices: Record<string, SendChoice> = {}
  for (const pair of pairs) {
    const [id, value] = pair.split(':')
    if (/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(id) && ['before', 'after', 'keep'].includes(value))
      choices[id] = value as SendChoice
  }
  return {
    targets: ids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    choices,
  }
}
export function rewriteSends(patch: Patch) {
  return patch.nodes.filter(
    (n) =>
      n.kind === 'send' &&
      !n.bypass &&
      !n.automation?.level?.length &&
      !patch.cables.some((c) => c.to === n.id && c.port === '@level'),
  )
}
export function rewriteRoutes(patch: Patch, targets: string[], choices: Record<string, SendChoice>) {
  const routes: RewriteRoute[] = []
  for (const n of rewriteSends(patch)) {
    const choice = choices[n.id]
    if (choice === 'keep') continue
    if (choice)
      routes.push({ id: n.id, before: choice === 'before' ? 1 : 0, after: choice === 'after' ? 1 : 0 })
    else {
      const direct = patch.cables.filter(
        (c) => c.port === 'audio' && c.to === n.id && targets.includes(c.from),
      )
      if (direct.length)
        routes.push({ id: n.id, before: n.params.level, after: 1, targets: direct.map((c) => c.from) })
    }
  }
  return routes
}
export type LoopResponse = {
  message: string
  audio?: LoopSnapshot
  slot?: number
  frames?: number
  seconds?: number
  sends?: Record<string, number>
}
type Pending = { resolve: (r: LoopResponse) => void; reject: (err: Error) => void; timer: number }
type Session = { port: MessagePort; pending: Map<number, Pending> }
const sessions = new WeakMap<BaseAudioContext, Map<string, Session>>()
const live = new Map<string, Session>()
const graphs = new WeakMap<Patch, number>()
let nextGraph = 0,
  token = 0

// Keep the original gain and panner. The small control signal tracks level edits
// until the next successful rewrite. It runs in offline graphs as well.
export function connectRewriteSends(ctx: BaseAudioContext, patch: Patch, units: Map<string, Unit>) {
  const graph = graphs.get(patch)
  if (!graph || !patch.nodes.some((n) => n.kind === 'looperRewriter' && !n.bypass)) return
  for (const n of rewriteSends(patch)) {
    const unit = units.get(n.id)
    if (!unit?.params?.level) continue
    const control = new AudioWorkletNode(ctx, 'wirelude-rewrite-send', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { graph, id: n.id, createdAtFrame: Math.round(ctx.currentTime * ctx.sampleRate) },
      parameterData: { level: n.params.level },
    })
    const gain = unit.params.level
    gain.value = 0
    control.connect(gain)
    unit.params.level = control.parameters.get('level')!
    const dispose = unit.dispose
    unit.dispose = () => {
      control.port.postMessage('stop')
      control.port.close()
      control.disconnect()
      dispose?.()
    }
  }
}
export function loopOptions(n: PatchNode, graph: EffectGraph, bpm: number) {
  const { patch, byId, start = 0, offset = 0 } = graph
  if (patch && !graphs.has(patch)) graphs.set(patch, ++nextGraph)
  function get(id?: string) {
    const buffer = id && byId?.get(id)
    if (!buffer) return undefined
    if (buffer.duration > 96) throw Error('Loop samples must be 96 seconds or shorter.')
    return {
      left: buffer.getChannelData(0),
      right: buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0),
      rate: buffer.sampleRate,
    }
  }
  const links = loopLinks(n.text)
  return {
    id: n.id,
    start,
    offsetSeconds: (offset * 15) / bpm,
    graph: patch ? graphs.get(patch) : 0,
    beatsPerBar: ((patch?.beats ?? 4) * 4) / (patch?.beatUnit ?? 4),
    targets: links.targets.filter((s) => s !== n.id),
    routes:
      n.kind === 'looperRewriter' && patch?.nodes ? rewriteRoutes(patch, links.targets, links.choices) : [],
    seeds: !isLoop(n.kind)
      ? []
      : n.kind === 'loopStorer'
        ? Array.from({ length: 16 }, (_, i) => get(n.pads?.[String(i)]))
        : [get(n.sample)],
  }
}
export function attachLoop(ctx: BaseAudioContext, n: PatchNode, kernel: AudioWorkletNode) {
  const session: Session = { port: kernel.port, pending: new Map() }
  if (!sessions.has(ctx)) sessions.set(ctx, new Map())
  const registry = sessions.get(ctx)!
  registry.set(n.id, session)
  if (!('startRendering' in ctx)) live.set(n.id, session)
  kernel.port.onmessage = ({ data }) => {
    const p = session.pending.get(data.token)
    if (!p) return
    session.pending.delete(data.token)
    clearTimeout(p.timer)
    if (data.error) p.reject(Error(data.error))
    else p.resolve(data)
  }
  // Recorder and bank controllers must keep ticking even without an audible output cable.
  const tap = ctx.createGain()
  tap.gain.value = 0
  kernel.connect(tap).connect(ctx.destination)
  return () => {
    tap.disconnect()
    if (live.get(n.id) === session) live.delete(n.id)
    if (registry.get(n.id) === session) registry.delete(n.id)
    for (const p of session.pending.values()) {
      clearTimeout(p.timer)
      p.reject(Error('Loop stopped.'))
    }
    session.pending.clear()
  }
}
export function loopAction(
  id: string,
  action: string,
  args: {
    target?: string
    slot?: number
    bars?: number
    targets?: string[]
    all?: boolean
    frames?: number
    routes?: RewriteRoute[]
    before?: boolean
    wait?: boolean
  } = {},
  ctx?: BaseAudioContext,
): Promise<LoopResponse> {
  const session = (ctx ? sessions.get(ctx) : live)?.get(id)
  if (!session) return Promise.reject(Error('Play the patch and turn off bypass first.'))
  return new Promise((resolve, reject) => {
    const key = ++token
    const timer = window.setTimeout(
      () => {
        session.pending.delete(key)
        reject(Error('No loop reply. Check playback.'))
      },
      args.wait ? 30000 : 4000,
    )
    session.pending.set(key, { resolve, reject, timer })
    session.port.postMessage({ token: key, action, ...args })
  })
}
export function loopWav(audio: LoopSnapshot): Blob {
  const len = audio.left.length
  const bytes = new DataView(new ArrayBuffer(44 + 4 * len))
  function text(at: number, s: string) {
    for (let i = 0; i < s.length; i++) bytes.setUint8(at + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  bytes.setUint32(4, 36 + len * 4, true)
  text(8, 'WAVEfmt ')
  bytes.setUint32(16, 16, true)
  bytes.setUint16(20, 1, true)
  bytes.setUint16(22, 2, true)
  bytes.setUint32(24, audio.rate, true)
  bytes.setUint32(28, audio.rate * 4, true)
  bytes.setUint16(32, 4, true)
  bytes.setUint16(34, 16, true)
  text(36, 'data')
  bytes.setUint32(40, 4 * len, true)
  for (let i = 0; i < len; i++) {
    bytes.setInt16(44 + i * 4, Math.round(Math.max(-1, Math.min(1, audio.left[i])) * 32767), true)
    bytes.setInt16(46 + i * 4, Math.round(Math.max(-1, Math.min(1, audio.right[i])) * 32767), true)
  }
  return new Blob([bytes.buffer], { type: 'audio/wav' })
}

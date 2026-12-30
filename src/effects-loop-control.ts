import type { Patch, PatchNode } from './patchTypes.ts'
export type EffectGraph = { byId?: Map<string, AudioBuffer>; start?: number; offset?: number; patch?: Patch }
export const isLoop = (kind: string) =>
  ['looper', 'looperRecorder', 'looperRewriter', 'loopStorer'].includes(kind)
export type LoopSnapshot = { rate: number; left: Float32Array; right: Float32Array }
export type LoopResponse = {
  message: string
  audio?: LoopSnapshot
  slot?: number
  frames?: number
  seconds?: number
}
type Pending = { resolve: (r: LoopResponse) => void; reject: (err: Error) => void; timer: number }
type Session = { port: MessagePort; pending: Map<number, Pending> }
const sessions = new WeakMap<BaseAudioContext, Map<string, Session>>()
const live = new Map<string, Session>()
const graphs = new WeakMap<Patch, number>()
let nextGraph = 0,
  token = 0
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
  return {
    id: n.id,
    start,
    offsetSeconds: (offset * 15) / bpm,
    graph: patch ? graphs.get(patch) : 0,
    beatsPerBar: ((patch?.beats ?? 4) * 4) / (patch?.beatUnit ?? 4),
    targets: (n.text ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== n.id),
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
  } = {},
  ctx?: BaseAudioContext,
): Promise<LoopResponse> {
  const session = (ctx ? sessions.get(ctx) : live)?.get(id)
  if (!session) return Promise.reject(Error('Play the patch and turn off bypass first.'))
  return new Promise((resolve, reject) => {
    const key = ++token
    const timer = window.setTimeout(() => {
      session.pending.delete(key)
      reject(Error('No loop reply. Check playback.'))
    }, 4000)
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

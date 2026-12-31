import { frameTrackerSource } from './output-safety.ts'
import type { ModuleSpec, PatchNode, Unit } from './patchTypes.ts'

export const pluginSpec: ModuleSpec = {
  name: 'VST3 bridge',
  group: 'Effects',
  inputs: ['audio', 'events'],
  modulatable: ['send', 'level'],
  description:
    'Route audio to a local effect or notes to a local instrument. Start playback and pair below. Record the return before exporting.',
  params: {
    send: { label: 'Send', min: 0, max: 2, step: 0.01, initial: 1 },
    level: { label: 'Return', min: 0, max: 2, step: 0.01, initial: 1 },
    compensation: { label: 'Latency compensation', min: 0, max: 32768, step: 1, initial: 0, unit: 'samples' },
  },
}

// The worklet doesn't request or transmit samples until the user authorizes
// a connection. Bound both the render-thread queue and outstanding messages.
const processor = String.raw`
${frameTrackerSource}
class LocalEffect extends AudioWorkletProcessor {
  constructor({processorOptions}){
    super()
    this.clock=frameTracker(sampleRate,processorOptions.createdAtFrame)
    this.enabled=false
    this.done=false
    this.port.onmessage=({data})=>{
      if(data==='stop'){this.done=true;return}
      if(data==='off'){this.enabled=false;this.queue=[];return}
      if(data==='on'||data==='instrument'){
        this.instrument=data==='instrument'
        this.pending=0
        this.enabled=true;this.queue=[];this.playing=false;this.at=0;this.credit=12
        this.block=new Float32Array(1024)
        return
      }
      if(this.enabled&&data instanceof ArrayBuffer){
        this.credit++
        this.queue.push(new Float32Array(data))
        if(this.queue.length>8)this.pending-=this.queue.splice(1,this.queue.length-6).length
      }
    }
  }
  process(inputs,outputs){
    if(this.done)return false
    const frame=this.clock.observe(currentFrame,outputs[0][0].length)
    if(!this.enabled)return true
    const l=inputs[0][0],r=inputs[0][1]||l
    const out=outputs[0]
    for(let i=0;i<out[0].length;i++){
      if(!this.at&&!this.playing&&this.queue.length>=3){
        this.playing=true
        this.port.postMessage({latency:this.pending*512})
      }
      const k=this.at*2
      if(this.playing){
        out[0][i]=this.queue[0][k];out[1][i]=this.queue[0][k+1]
      }
      this.block[k]=l?l[i]:0;this.block[k+1]=r?r[i]:0
      this.at++
      if(this.at===512){
        this.at=0
        if(this.credit>0){
          this.credit--
          this.pending++
          if(this.instrument) this.port.postMessage(frame+i+1-512)
          else {
            this.port.postMessage(this.block.buffer,[this.block.buffer])
            this.block=new Float32Array(1024)
          }
        }
        if(this.playing){this.pending--;this.queue.shift();if(!this.queue.length)this.playing=false}
      }
    }
    return true
  }
}
registerProcessor('wirelude-effect-return',LocalEffect)
`

const prepared = new WeakMap<BaseAudioContext, Promise<void>>()
export function preparePlugin(ctx: BaseAudioContext): Promise<void> {
  if ('startRendering' in ctx || !ctx.audioWorklet) return Promise.resolve()
  let task = prepared.get(ctx)
  if (!task) {
    const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
    task = ctx.audioWorklet
      .addModule(url)
      .catch((error: unknown) => {
        prepared.delete(ctx)
        throw error
      })
      .finally(() => URL.revokeObjectURL(url))
    prepared.set(ctx, task)
  }
  return task
}

type MidiEvent = [at: number, status: number, pitch: number, velocity: number]
type Session = {
  effect: AudioWorkletNode
  ws?: WebSocket
  active: boolean
  instrument: boolean
  notes: MidiEvent[]
  message: string
  controls: Map<string, number>
  latency?: number
}
const running = new Map<string, Session>()
const observers = new Set<() => void>()
const notify = () => observers.forEach((update) => update())
export function watchPlugin(update: () => void) {
  observers.add(update)
  return () => {
    observers.delete(update)
  }
}
export const pluginStatus = (id: string) => {
  const session = running.get(id)
  return {
    available: !!session,
    connected: !!session?.ws,
    controls: session ? Array.from(session.controls.entries()) : [],
    latency: session?.latency,
    message: session?.message ?? 'Press Play first. Turn off bypass to enable pairing.',
  }
}
export const isStudio = () =>
  location.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(location.hostname)

function close(session: Session, message: string) {
  const socket = session.ws
  session.ws = undefined
  session.active = false
  session.instrument = false
  session.notes = []
  session.controls.clear()
  session.latency = undefined
  session.message = message
  session.effect.port.postMessage('off')
  socket?.close()
  notify()
}
export function disconnectPlugin(id: string) {
  const session = running.get(id)
  if (session) close(session, 'Disconnected · return silent')
}

export function setPluginControl(id: string, key: string, value: number) {
  const session = running.get(id)
  if (!session?.active || !session.controls.has(key) || !Number.isFinite(value) || value < 0 || value > 1)
    return
  if (session.ws?.readyState === WebSocket.OPEN && session.ws.bufferedAmount < 65536)
    session.ws.send(JSON.stringify({ control: key, value }))
}

export function connectPlugin(id: string, code: string) {
  if (!isStudio()) throw Error('Open the local WIRELUDE studio to use VST3.')
  const session = running.get(id)
  if (!session) throw Error('Press Play before connecting.')
  const match = /^(\d{1,5})\.([a-zA-Z0-9_-]{32})$/.exec(code.trim())
  if (!match || +match[1] < 1 || +match[1] > 65535)
    throw Error('Paste the pairing code printed by scripts/plugin.py.')
  if (session.ws) throw Error('Disconnect the existing plugin first.')
  const ws = new WebSocket('ws://127.0.0.1:' + Number(match[1]) + '/audio')
  session.ws = ws
  session.message = 'Connecting to local plugin…'
  ws.binaryType = 'arraybuffer'
  notify()
  const timeout = window.setTimeout(() => {
    if (session.ws === ws && !session.active) close(session, 'No reply · check the bridge and port')
  }, 5500)
  ws.onopen = () => {
    if (session.ws === ws)
      ws.send(JSON.stringify({ token: match[2], rate: session.effect.context.sampleRate }))
  }
  ws.onmessage = ({ data }) => {
    if (session.ws !== ws) return
    if (!session.active) {
      try {
        const hello = JSON.parse(data)
        if (!hello.ready || hello.frames !== 512 || typeof hello.effect !== 'string') throw Error()
        for (const [key, v] of Object.entries(hello.controls ?? {})) {
          if (
            !key ||
            key.length > 96 ||
            session.controls.size >= 24 ||
            typeof v !== 'number' ||
            !(v >= 0 && v <= 1)
          )
            throw Error()
          session.controls.set(key, v)
        }
        window.clearTimeout(timeout)
        session.active = true
        session.instrument = hello.instrument === true
        session.message = (session.instrument ? 'Instrument · ' : 'Connected · ') + hello.effect.slice(0, 80)
        session.effect.port.postMessage(session.instrument ? 'instrument' : 'on')
        notify()
      } catch {
        close(session, 'Unexpected bridge response')
      }
    } else if (typeof data === 'string' && data.length < 1024) {
      try {
        const { control, value } = JSON.parse(data)
        if (!session.controls.has(control) || typeof value !== 'number' || !(value >= 0 && value <= 1))
          throw Error()
        session.controls.set(control, value)
        notify()
      } catch {
        close(session, 'Unexpected bridge response')
      }
    } else if (data instanceof ArrayBuffer && data.byteLength === 4096) {
      session.effect.port.postMessage(data, [data])
    } else close(session, 'Unexpected audio format')
  }
  ws.onclose = ({ reason }) => {
    window.clearTimeout(timeout)
    if (session.ws === ws) close(session, reason || 'Connection closed · check Python and the studio port')
  }
}

export function createPlugin(ctx: BaseAudioContext, node: PatchNode): Unit {
  if ('startRendering' in ctx)
    throw Error(
      'Live VST3 cannot render offline. Record the return, replace the module with its sample, or explicitly bypass it before exporting.',
    )
  if (!ctx.audioWorklet) throw Error('The VST3 bridge requires AudioWorklet in a local browser.')
  const effect = new AudioWorkletNode(ctx, 'wirelude-effect-return', {
    processorOptions: { createdAtFrame: Math.round(ctx.currentTime * ctx.sampleRate) },
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })
  const input = ctx.createGain(),
    output = ctx.createGain()
  input.gain.value = node.params.send
  output.gain.value = node.params.level
  input.connect(effect).connect(output)
  disconnectPlugin(node.id)
  const session: Session = {
    effect,
    active: false,
    instrument: false,
    notes: [],
    message: 'Ready to pair · return silent',
    controls: new Map(),
  }
  running.set(node.id, session)
  notify()
  effect.port.onmessage = ({ data }) => {
    if (!session.active || session.ws?.readyState !== WebSocket.OPEN) return
    if (data?.latency) {
      session.latency = data.latency
      notify()
      return
    }
    if (session.instrument) {
      if (typeof data !== 'number') return
      const messages: MidiEvent[] = []
      while (messages.length < 128 && session.notes.length && session.notes[0][0] < data + 512) {
        const [at, status, pitch, velocity] = session.notes.shift()!
        messages.push([Math.max(0, at - data), status, pitch, velocity])
      }
      session.ws.send(JSON.stringify(messages))
    } else if (data instanceof ArrayBuffer) session.ws.send(data)
  }
  effect.onprocessorerror = () => close(session, 'Processor stopped · restart playback')
  function press(t: number, pitch: number, velocity: number, channel = 0) {
    if (!session.active || !session.instrument || session.notes.length > 8190) return () => {}
    const ws = session.ws
    const note = Math.max(0, Math.min(127, Math.round(pitch)))
    const start = Math.round(t * ctx.sampleRate)
    function insert(event: MidiEvent) {
      let i = session.notes.length
      while (i > 0 && session.notes[i - 1][0] > event[0]) i--
      session.notes.splice(i, 0, event)
    }
    insert([start, 144 + channel, note, Math.max(1, Math.min(127, Math.round(velocity * 127)))])
    let sent = false
    return (time = ctx.currentTime) => {
      if (sent || !session.active || ws !== session.ws) return
      sent = true
      insert([Math.max(start + 1, Math.round(time * ctx.sampleRate)), 128 + channel, note, 0])
    }
  }
  return {
    input,
    output,
    trigger(t, d, p, v, n) {
      press(t, p, v, n?.voice)(t + d)
    },
    perform(n) {
      return press(ctx.currentTime, n.pitch, n.velocity, n.voice)
    },
    params: { send: input.gain, level: output.gain },
    dispose() {
      if (running.get(node.id) === session) running.delete(node.id)
      close(session, 'Stopped')
      effect.port.postMessage('stop')
      effect.port.close()
      input.disconnect()
      effect.disconnect()
      output.disconnect()
    },
  }
}

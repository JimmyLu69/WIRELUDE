import type { PatchNode, Unit } from './patchTypes.ts'
const installed = new WeakMap<BaseAudioContext, Promise<void>>()
const code = `
class SpeedReader extends AudioWorkletProcessor{
  constructor({processorOptions:p}){
    super()
    this.freq=p.reference;this.smooth=1-Math.exp(-1/(sampleRate*p.time));this.phase=0;this.speed=0;this.last=0;this.signal=false;this.learn=p.deck===1;this.frames=0
    this.port.onmessage=({data})=>{if(data==='stop')this.done=true;if(data==='capture'&&Math.abs(this.last)>80)this.freq=Math.abs(this.last)}
  }
  process(inputs,outputs){
    if(this.done)return false
    const [l,r]=inputs[0],out=outputs[0][0]
    for(let i=0;i<out.length;i++){
      const a=l?.[i]||0,b=r?.[i]||0
      const active=a*a+b*b>0.00001
      const phase=Math.atan2(b,a)
      const d=phase-this.phase
      const hz=active&&this.signal?Math.atan2(Math.sin(d),Math.cos(d))*sampleRate/(2*Math.PI):0
      this.phase=phase;this.signal=active
      this.speed+=this.smooth*(hz-this.speed)
      this.last=this.speed
      if(this.learn&&Math.abs(this.speed)>80)this.freq=Math.abs(this.speed)
      out[i]=Math.abs(this.speed)<1?.0001:Math.max(-8,Math.min(8,this.speed/this.freq))
    }
    if((this.frames+=out.length)>sampleRate/10){this.frames=0;this.port.postMessage([this.freq,this.speed])}
    return true
  }
}
registerProcessor('wirelude-vinyl',SpeedReader)`
export function prepareVinyl(ctx: BaseAudioContext) {
  if (!installed.has(ctx)) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)
        : URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    installed.set(
      ctx,
      ctx.audioWorklet
        .addModule(url)
        .catch((e) => {
          installed.delete(ctx)
          throw e
        })
        .finally(() => URL.revokeObjectURL(url)),
    )
  }
  return installed.get(ctx)!
}
export const decks = new Map<string, { reference: number; speed: number }>()
export function vinylUnit(ctx: BaseAudioContext, n: PatchNode, offline: boolean): Unit {
  const reader = new AudioWorkletNode(ctx, 'wirelude-vinyl', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: 'explicit',
    outputChannelCount: [1],
    processorOptions: n.params,
  })
  const output = ctx.createGain()
  output.gain.value = n.params.depth
  reader.connect(output)
  const data = { reference: n.params.reference, speed: 0 }
  if (!offline) {
    decks.set(n.id, data)
    reader.port.onmessage = (e) => {
      ;[data.reference, data.speed] = e.data
    }
  }
  return {
    input: reader,
    output,
    params: { depth: output.gain },
    dispose() {
      if (decks.get(n.id) === data) decks.delete(n.id)
      reader.port.postMessage('stop')
      reader.port.close()
      reader.disconnect()
    },
  }
}

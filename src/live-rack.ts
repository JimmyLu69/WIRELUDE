import { createFrameTracker } from './output-safety.ts'
import { clockStage } from './stage-clock.ts'
import { makeStage, stageKinds } from './stage-dsp.ts'
import { makeSpace, rooms } from './studio-dsp.ts'
import { coefficients, kernelModule, kernelKinds, createKernelPool } from './kernel.ts'
import { curveValue, type Conductor } from './conductor.ts'
import type { Lane, Processor } from './production.ts'

export const realtime = (p: Processor) =>
  kernelKinds.includes(p.kind) || rooms.includes(p.kind) || stageKinds.includes(p.kind)
export const autoPrint = new WeakSet<Lane>()
export function splitInserts(l: Lane) {
  if (!l.frozen && l.moves?.some((m) => m.kind === 'insert')) {
    const end = Math.max(
      l.chain.findLastIndex((f) => !f.bypass && !realtime(f)) + 1,
      ...l.moves.map((m) => (m.slot ?? -1) + 1),
    )
    return { print: l.chain.slice(0, end), live: l.chain.slice(end).filter(realtime) }
  }
  if (autoPrint.has(l)) return { print: l.chain.filter((f) => !f.bypass), live: [] }
  if (l.frozen) return { print: [], live: [] }
  const at = l.chain.findLastIndex((f) => !f.bypass && !realtime(f)) + 1
  return { print: l.chain.slice(0, at).filter((f) => !f.bypass), live: l.chain.slice(at).filter(realtime) }
}
function automation(points: Lane['automation'] | undefined, step: number, fallback: number) {
  if (!points?.length) return fallback
  let i = 0,
    j = points.length
  while (i < j) {
    const m = (i + j) >>> 1
    if (points[m].step <= step) i = m + 1
    else j = m
  }
  const a = points[i - 1],
    b = points[i]
  return a && b
    ? a.value + (b.value - a.value) * curveValue((step - a.step) / (b.step - a.step), a.bend)
    : (a ?? b).value
}
function controls(l: Lane, vca: Lane | undefined, clock: Conductor) {
  const dynamic =
    l.automation.length || l.panAutomation?.length || l.sendAutomation?.length || vca?.automation.length
  const n = dynamic ? Math.ceil(clock.duration * 200) : 1
  // Beyond the last point automation holds. Keep the original 200 Hz grid
  // and store its constant tail only once, even on twenty-minute projects.
  const last = Math.max(
    l.automation.at(-1)?.step ?? 0,
    l.panAutomation?.at(-1)?.step ?? 0,
    l.sendAutomation?.at(-1)?.step ?? 0,
    vca?.automation.at(-1)?.step ?? 0,
  )
  const end = dynamic
    ? Math.min(n, Math.ceil((clock.at(Math.min(clock.span, last)) * n) / clock.duration))
    : 0
  const f = new Float32Array((end + 2) * 3)
  for (let i = 0; i <= end; i++) {
    const step = i === n ? clock.span : clock.step((i * clock.duration) / n)
    const vol =
      l.volume *
      automation(l.automation, step, 1) *
      (vca?.mute ? 0 : (vca?.volume ?? 1) * automation(vca?.automation, step, 1))
    const pan = automation(l.panAutomation, step, l.pan)
    f[i * 3] = vol * Math.sqrt(1 - pan)
    f[i * 3 + 1] = vol * Math.sqrt(1 + pan)
    f[i * 3 + 2] = automation(l.sendAutomation, step, l.sendGain ?? 0.25)
  }
  f.copyWithin((end + 1) * 3, end * 3, end * 3 + 3)
  return { f, divisions: n, last: end }
}
// Two fixed banks let us change a live insert without a discontinuity or
// allocating backing stores in process(). Timing is in render frames.
const source = `
const __name = (f) => f
const frameTracker=(${createFrameTracker.toString()})
const borrow=(${createKernelPool.toString()})()
const stageFactory=${makeStage.toString()}
const roomFactory=${makeSpace.toString()}
let stripe=0
class WLStrip extends AudioWorkletProcessor{
 constructor({processorOptions:{mod,createdAtFrame}}){
 super()
 this.clock=frameTracker(sampleRate,createdAtFrame)
 this.banks=[]
 for(let i=0;i<2;i++){
 const w=borrow(mod)
 this.banks.push({w,rooms:[],l:w.io.subarray(0,128),r:w.io.subarray(128,256),io:w.io,params:w.args,n:0})
 }
 this.bank=0;this.active=false;this.left=this.right=this.send=0;this.fade=0;this.ms=Math.ceil(sampleRate*.008)
 this.peak=0;this.elapsed=0;this.count=0;this.bad=0;this.hot='';this.hotTime=0
 this.time=typeof performance!=='undefined'&&performance.now?()=>performance.now():()=>Date.now()
 this.stripe=(stripe++*53)&255
 this.hist=new Uint16Array(257);this.eco=false;this.at=0;this.pending=null;this.f=null
 this.port.onmessage=({data})=>{if(data.stop){this.dead=true;for(const b of this.banks)b.w.release()}else if(data.eco!==undefined)this.eco=data.eco;else{
 if(data.fx!==this.prepared){
  this.prepared=data.fx
  this.rooms=data.rooms.map(item=>({at:item.at,external:!!item.fx.key,render:(item.stage?stageFactory:roomFactory)(sampleRate,item.fx,item.seed),kind:item.fx.kind}))
 }
 data.rooms=this.rooms
 this.pending=data
 this.port.postMessage({loaded:data.serial})
 }}
 }
 load(d){
 if(d.params&&d.fx!==this.fx){this.fx=d.fx;
 const b=this.banks[1-this.bank]
 b.w.reset();b.params.set(d.params);b.n=d.params.length/16;b.rooms=d.rooms
 if(d.states)for(let i=0;i<d.states.length;i++)if(d.states[i])b.w.restore(i,d.states[i])
 this.fade=this.ms
 }
 this.f=d.f;this.frames=d.frames;this.at=d.at;this.step=d.divisions/d.frames;this.last=d.last;this.aux=d.aux
 if(!this.active){
   this.active=true
   if(!d.f)this.left=this.right=this.send=1
   else{
    const j=Math.min(d.last,Math.floor((((d.frame-d.at)%d.frames+d.frames)%d.frames)*this.step))*3
    this.left=d.f[j];this.right=d.f[j+1];this.send=d.f[j+2]
   }
   if(this.fade){this.bank=1-this.bank;this.fade=0}
 }
 }
 fill(b,inL,inR,keyL,keyR,n,frame){
 const v=b.io
 if(inL){v.set(inL);v.set(inR,128)}else v.fill(0,0,256)
 if(keyL){v.set(keyL,256);v.set(keyR,384)}else v.fill(0,256)
 let start=0
 for(let idx=0;idx<b.rooms.length;idx++){
 const room=b.rooms[idx]
 if(room.at>start)b.w.run(n,room.at,+this.eco,start)
 const stamp=this.count%16===0?this.time():-1
 room.render(b.l,b.r,n,room.external?keyL:undefined,room.external?keyR:undefined,(frame-this.at)/sampleRate)
 if(stamp>=0){const duration=this.time()-stamp;if(duration>this.hotTime){this.hotTime=duration;this.hot=room.kind}}
 start=room.at+1
 }
 if(b.n>start)b.w.run(n,b.n,+this.eco,start)
 }
 process(inputs,outputs){
 const l=outputs[0][0],r=outputs[0][1],n=l.length
 const input=inputs[0],key=inputs[1]
 if(this.dead||n>128)return false
 const frame=this.clock.observe(currentFrame,n)
 if(this.pending&&frame+n>this.pending.frame&&!this.fade){this.load(this.pending);this.pending=null}
 if(!this.active)return true
 const begin=this.time()
 const b=this.banks[this.bank],next=this.banks[1-this.bank]
 this.fill(b,input[0],input[1]||input[0],key[0],key[1]||key[0],n,frame)
 if(this.fade)this.fill(next,input[0],input[1]||input[0],key[0],key[1]||key[0],n,frame)
 const f=this.f,changing=this.fade>0
 let tick=f?((frame-this.at)%this.frames+this.frames)%this.frames:0
 const step=this.step,aux=outputs.length>1&&this.aux
 const hold=f&&tick*step>=this.last&&tick+n<=this.frames
 const end=this.last*3
 const settled=hold&&Math.abs(this.left-f[end])+Math.abs(this.right-f[end+1])+(aux?Math.abs(this.send-f[end+2]):0)<1e-9
 if(settled){this.left=f[end];this.right=f[end+1];this.send=f[end+2]}
 // A static stereo strip only needs gain and the nonfinite guard.
 if((settled||!f)&&!changing&&!aux){
 const left=this.left,right=this.right
 for(let i=0;i<n;i++){
 l[i]=b.l[i]*left
 r[i]=b.r[i]*right
 if(!Number.isFinite(l[i])||!Number.isFinite(r[i])){l[i]=r[i]=0;this.bad++}
 }
 }else for(let i=0;i<n;i++){
 if(f&&!settled){
 const x=Math.min(tick*step,this.last), k=x|0,j=k*3,q=x-k
 if(++tick>=this.frames)tick=0
 this.left+=.01*(f[j]+(f[j+3]-f[j])*q-this.left)
 this.right+=.01*(f[j+1]+(f[j+4]-f[j+1])*q-this.right)
 if(aux)this.send+=.01*(f[j+2]+(f[j+5]-f[j+2])*q-this.send)
 }
 const a=changing?this.fade/this.ms:1
 l[i]=(changing?b.l[i]*a+next.l[i]*(1-a):b.l[i])*this.left
 r[i]=(changing?b.r[i]*a+next.r[i]*(1-a):b.r[i])*this.right
 if(!Number.isFinite(l[i])||!Number.isFinite(r[i])){l[i]=r[i]=0;this.bad++}
 if(aux){outputs[1][0][i]=l[i]*this.send;outputs[1][1][i]=r[i]*this.send}
 if(this.fade>0&&!--this.fade)this.bank=1-this.bank
 }
 const ms=Math.max(0,this.time()-begin)
 this.peak=Math.max(this.peak,ms);this.elapsed+=ms
 this.hist[Math.min(256,Math.ceil(ms*64))]++
 if(++this.count>=32 && ((frame/128)&255)===this.stripe){
 let sum=0,p95=0,p99=0
 for(let i=0;i<257;i++){
   const prev=sum;sum+=this.hist[i];this.hist[i]=0
   if(prev<this.count*.95&&sum>=this.count*.95)p95=i/64
   if(prev<this.count*.99&&sum>=this.count*.99)p99=i/64
 }
 this.port.postMessage({blocks:this.count,mean:this.elapsed/this.count,p95,p99,peak:this.peak,invalid:this.bad,stage:this.hot,stageMs:this.hotTime})
 this.count=this.peak=this.elapsed=this.bad=this.hotTime=0;this.hot=''
 }
 return true
 }
}
registerProcessor('wirelude-rack',WLStrip)`
const prepared = new WeakMap<AudioContext, Promise<void>>()
export function prepareRack(c: AudioContext) {
  if (!prepared.has(c)) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
        : URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    prepared.set(
      c,
      c.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)),
    )
  }
  return prepared.get(c)!
}
export class LiveRack {
  node: AudioWorkletNode
  private serial = 0
  private loaded = 0
  private waiters = new Set<() => void>()
  async configured() {
    if (this.loaded === this.serial) return
    await new Promise<void>((resolve, reject) => {
      const id = this.serial
      const ready = () => {
        if (this.loaded >= id) {
          clearTimeout(t)
          this.waiters.delete(ready)
          resolve()
        }
      }
      const t = setTimeout(() => {
        this.waiters.delete(ready)
        reject(Error('AudioWorklet rack did not acknowledge its settings'))
      }, 3000)
      this.waiters.add(ready)
    })
  }
  timing = { mean: 0, p95: 0, p99: 0, peak: 0, invalid: 0, stage: '', stageMs: 0, blocks: 0 }
  private last = ''
  private lastFx = ''
  private outstanding: Float32Array | undefined
  constructor(
    private c: AudioContext,
    master = false,
  ) {
    this.node = new AudioWorkletNode(c, 'wirelude-rack', {
      numberOfInputs: 2,
      numberOfOutputs: master ? 1 : 2,
      channelCount: 2,
      channelCountMode: 'explicit',
      outputChannelCount: master ? [2] : [2, 2],
      processorOptions: { mod: kernelModule(), createdAtFrame: Math.round(c.currentTime * c.sampleRate) },
    })
    this.node.port.onmessage = ({ data }) => {
      if (data.loaded) {
        this.loaded = data.loaded
        for (const done of this.waiters) done()
        return
      }
      this.timing = {
        ...data,
        invalid: this.timing.invalid + data.invalid,
        blocks: this.timing.blocks + data.blocks,
        stage: data.stage || this.lastFxKinds,
      }
    }
  }
  private lastFxKinds = ''
  private remember(chain: Processor[]) {
    this.lastFxKinds = chain
      .filter((f) => !f.bypass)
      .map((f) => f.kind)
      .join(' + ')
  }
  set(
    chain: Processor[],
    clock: Conductor,
    time: number,
    offset: number,
    l?: Lane,
    vca?: Lane,
    states?: import('./stage-dsp.ts').SeekStates,
  ) {
    const seeds = chain.map((f) => states?.get(f))
    this.remember(chain)
    chain = chain.map((f) => clockStage(f, clock))
    const fx = JSON.stringify(chain)
    const sig = JSON.stringify([
      fx,
      clock.signature,
      l?.volume,
      l?.pan,
      l?.sendGain,
      l?.send,
      l?.automation,
      l?.panAutomation,
      l?.sendAutomation,
      vca?.volume,
      vca?.automation,
      vca?.mute,
    ])
    if (sig === this.last) return
    this.last = sig
    if (this.lastFx !== fx) {
      this.outstanding = coefficients(chain, this.c.sampleRate)
      this.lastFx = fx
    }
    const frame = Math.round(time * this.c.sampleRate)
    this.node.port.postMessage({
      serial: ++this.serial,
      params: this.outstanding,
      states: states ? seeds.map((s) => s?.kernel) : undefined,
      fx,
      rooms: chain.flatMap((f, at) =>
        (rooms.includes(f.kind) || stageKinds.includes(f.kind)) && !f.bypass && f.amount
          ? [{ at, fx: f, seed: seeds[at], stage: stageKinds.includes(f.kind) }]
          : [],
      ),
      frame,
      at: frame - Math.round(offset * this.c.sampleRate),
      frames: Math.round(clock.duration * this.c.sampleRate),
      aux: !!l?.send,
      ...(l ? controls(l, vca, clock) : { f: null, divisions: 1, last: 0 }),
    })
  }
  dispose() {
    this.node.port.postMessage({ stop: true })
    this.node.disconnect()
    this.node.port.close()
  }
}

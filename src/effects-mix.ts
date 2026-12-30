import type { ModuleSpec, ParamSpec } from './patchTypes.ts'

function n(label: string, min: number, max: number, initial: number, step = 0.1, unit?: string): ParamSpec {
  return { label, min, max, initial, step, unit }
}
function menu(label: string, options: string[]) {
  return { ...n(label, 0, options.length - 1, 0, 1), options }
}
const dynamics = {
  sidechain: menu('Sidechain', ['Off', 'On']),
  knee: n('Knee', 0, 24, 6, 0.1, 'dB'),
  lookahead: n('Lookahead', 0, 20, 0, 0.1, 'ms'),
  mix: n('Wet', 0, 1, 1, 0.01),
}
function spec(name: string, description: string, params: Record<string, ParamSpec>): ModuleSpec {
  return {
    name,
    description,
    group: 'Dynamics',
    inputs: ['audio', 'side'],
    params,
    modulatable: Object.keys(params).filter((k) => k !== 'lookahead' && !params[k].options),
  }
}
function range(key: string, label: string, threshold: number, attack: number, release: number) {
  return {
    [key + 'Threshold']: n(label + ' threshold', -80, 0, threshold, 0.1, 'dB'),
    [key + 'Ratio']: n(label + ' ratio', 1, 30, 2, 0.1),
    [key + 'Attack']: n(label + ' attack', 0.1, 200, attack, 0.1, 'ms'),
    [key + 'Release']: n(label + ' release', 5, 1500, release, 1, 'ms'),
    [key + 'Gain']: n(label + ' trim', -24, 18, 0, 0.1, 'dB'),
  }
}

export const mixSpecs: Record<string, ModuleSpec> = {
  dynamicEq: spec('Dynamic EQ', 'Control one frequency band with the input or a sidechain.', {
    frequency: n('Frequency', 20, 20000, 3600, 1, 'Hz'),
    q: n('Q', 0.15, 16, 1.7, 0.01),
    gain: n('Gain', -18, 18, 0, 0.1, 'dB'),
    range: n('Range', -24, 18, -6, 0.1, 'dB'),
    threshold: n('Threshold', -80, 0, -28, 0.1, 'dB'),
    ratio: n('Ratio', 1, 30, 3, 0.1),
    attack: n('Attack', 0.1, 200, 4, 0.1, 'ms'),
    release: n('Release', 5, 1500, 110, 1, 'ms'),
    listen: menu('Listen', ['Off', 'On']),
    ...dynamics,
  }),
  bandCompressor: spec(
    'Three-band compressor',
    'Split at two crossovers and compress each band independently.',
    {
      lowCut: n('Low crossover', 40, 850, 180, 1, 'Hz'),
      highCut: n('High crossover', 900, 16000, 3100, 1, 'Hz'),
      solo: menu('Solo', ['Off', 'Low', 'Mid', 'High']),
      ...range('low', 'Low', -22, 26, 210),
      ...range('mid', 'Mid', -20, 13, 140),
      ...range('high', 'High', -26, 3, 80),
      ...dynamics,
    },
  ),
}

const observations = new Map<string, { values?: number[] }>()
export const readMixMeter = (id: string) => observations.get(id)?.values
export function attachMix(id: string, kernel: AudioWorkletNode) {
  const slot: { values?: number[] } = {}
  observations.set(id, slot)
  kernel.port.onmessage = ({ data }) => {
    slot.values = data
  }
  return () => {
    if (observations.get(id) === slot) observations.delete(id)
    kernel.port.onmessage = null
  }
}

// Topology-preserving state variable sections. A fourth-order Linkwitz-Riley
// split is the fourth-order low-pass plus its all-pass complement. Matching
// the low branch to the second crossover keeps all three outputs coherent.
export const mixWorklet = String.raw`
class MixSV {
  constructor(){ this.s1=this.s2=0 }
  step(x,g,k){
    const v=(this.s1+g*(x-this.s2))/(1+g*(g+k))
    this.low=this.s2+g*v
    this.s1=2*v-this.s1
    this.s2=2*this.low-this.s2
    return k*v
  }
}
class MixThree {
  constructor(){
    this.first=new MixSV(); this.low2=new MixSV();this.align=new MixSV()
    this.second=new MixSV();this.mid2=new MixSV()
  }
  split(x,lo,hi){
    const k=Math.SQRT2
    const all=x-2*this.first.step(x,lo,k)
    this.low2.step(this.first.low,lo,k)
    const l=this.low2.low
    this.l=l-2*this.align.step(l,hi,k)
    const rest=all-l
    const high=rest-2*this.second.step(rest,hi,k)
    this.mid2.step(this.second.low,hi,k)
    this.m=this.mid2.low
    this.h=high-this.m
  }
}
class MixDynamics {
  constructor(){ this.power=this.env=0; this.trim=null }
  update(p,key){
    this.threshold=key?p[key+'Threshold']:p.threshold
    this.slope=1-1/(key?p[key+'Ratio']:p.ratio)
    this.attack=1-Math.exp(-1000/(sr*(key?p[key+'Attack']:p.attack)))
    this.release=1-Math.exp(-1000/(sr*(key?p[key+'Release']:p.release)))
    this.trimTo=key?p[key+'Gain']:p.gain
    this.trim??=this.trimTo
    this.knee=p.knee
    this.range=key?-96:p.range
    this.glue=1-Math.exp(-1000/(sr*3))
    this.average=1-Math.exp(-1000/(sr*1.5))
  }
  level(x,y){
    // Use the louder channel power, never a cancelling mono sum.
    this.power+=this.average*(Math.max(x*x,y*y)-this.power)
    const d=10*Math.log10(this.power+1e-20)-this.threshold
    const k=this.knee
    const over=k>0&&Math.abs(d)<k*.5?(d+k*.5)**2/(2*k):Math.max(0,d)
    const threshold=Math.min(over*this.slope,Math.abs(this.range))*Math.sign(this.range)
    this.env+=(Math.abs(threshold)>Math.abs(this.env)?this.attack:this.release)*(threshold-this.env)
    this.trim+=this.glue*(this.trimTo-this.trim)
    return 10**((this.env+this.trim)/20)
  }
}
class MixKernel extends SignalKernel {
  constructor(o) {
    super(o)
    this.eq=this.kind==='dynamicEq'
    this.samples=o.processorOptions.liveMix?0:-Infinity
    const Filter=this.eq?MixSV:MixThree
    this.a=new Filter();this.b=new Filter()
    this.c=new Filter();this.d=new Filter()
    this.low=new MixDynamics();this.mid=new MixDynamics();this.high=new MixDynamics()
    const size=1+Math.round(sr*this.p.lookahead/1000)
    this.left=new Float32Array(size);this.right=new Float32Array(size)
    this.i=0
  }
  process(inputs,outputs,params){
    if(this.done)return false
    const p=this.p
    for(const key of this.keys)p[key]=params[key][0]
    const [l,r=l]=inputs[0]
    const [s,t=s]=p.sidechain?inputs[1]:inputs[0]
    const [L,R]=outputs[0]
    const {a,b,c,d,left,right,low,mid,high}=this
    const freq=f=>Math.tan(Math.PI*Math.min(f/sr,.47))
    const lo=freq(this.eq?p.frequency:p.lowCut)
    const hi=this.eq?1/p.q:freq(p.highCut)
    low.update(p,this.eq?'':'low')
    if(!this.eq){mid.update(p,'mid');high.update(p,'high')}
    for(let i=0;i<L.length;i++){
      const u=s?s[i]:0,v=t?t[i]:0
      left[this.i]=l?l[i]:0
      right[this.i]=r?r[i]:0
      if(++this.i===left.length)this.i=0
      const x=left[this.i],y=right[this.i]
      if(this.eq){
        const dl=c.step(u,lo,hi),dr=d.step(v,lo,hi)
        const gain=low.level(dl,dr)
        // A gain-dependent damping factor yields reciprocal bell curves.
        const k=hi/Math.sqrt(gain)
        const f=a.step(x,lo,k),g=b.step(y,lo,k)
        L[i]=p.listen?dl:x+p.mix*(gain-1)*f
        R[i]=p.listen?dr:y+p.mix*(gain-1)*g
      }else{
        a.split(x,lo,hi);b.split(y,lo,hi)
        c.split(u,lo,hi);d.split(v,lo,hi)
        const gl=1+p.mix*(low.level(c.l,d.l)-1)
        const gm=1+p.mix*(mid.level(c.m,d.m)-1)
        const gh=1+p.mix*(high.level(c.h,d.h)-1)
        const al=p.solo&&p.solo!==1?0:gl
        const am=p.solo&&p.solo!==2?0:gm
        const ah=p.solo&&p.solo!==3?0:gh
        L[i]=a.l*al+a.m*am+a.h*ah
        R[i]=b.l*al+b.m*am+b.h*ah
      }
    }
    this.samples+=L.length
    if(this.samples>sr/20){
      this.samples=0
      this.port.postMessage(this.eq?[low.env]:[low.env,mid.env,high.env])
    }
    return true
  }
}
`

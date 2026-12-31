import type { ModuleSpec, ParamSpec } from './patchTypes.ts'

const slider = (
  label: string,
  min: number,
  max: number,
  initial: number,
  step = 0.01,
  unit?: string,
): ParamSpec => ({ label, min, max, initial, step, unit })
const menu = (label: string, options: string[], initial = 0): ParamSpec => ({
  ...slider(label, 0, options.length - 1, initial, 1),
  options,
})
export const tapeSpec: ModuleSpec = {
  name: 'Analog tape',
  group: 'Effects',
  description:
    'Shape dynamics with tape hysteresis, tube or transistor saturation. Filtered oversampling reduces aliasing.',
  inputs: ['audio'],
  params: {
    circuit: menu('Circuit', ['Tape', 'Tube', 'Transistor']),
    oversampling: menu('Oversampling', ['1×', '2×', '4×', '8×'], 2),
    drive: slider('Drive', -12, 30, 4, 0.1, 'dB'),
    bias: slider('Bias', -1, 1, 0),
    hysteresis: slider('Hysteresis', 0, 1, 0.38),
    bump: slider('Head bump', 0, 8, 1.4, 0.1, 'dB'),
    cutoff: slider('High cut', 1200, 20000, 17000, 1, 'Hz'),
    wow: slider('Wow', 0, 1.2, 0, 0.001, '%'),
    flutter: slider('Flutter', 0, 0.6, 0, 0.001, '%'),
    hiss: slider('Hiss', -120, -36, -120, 0.1, 'dB'),
    level: slider('Level', 0, 2, 0.86),
    mix: slider('Wet', 0, 1, 1),
  },
  modulatable: ['drive', 'bias', 'hysteresis', 'bump', 'cutoff', 'wow', 'flutter', 'hiss', 'level', 'mix'],
}

// The interpolation and decimation kernels share a Blackman-windowed sinc.
// Half its coefficients vanish. Each polyphase arm stores one sample per
// incoming pair and uses symmetry to avoid evaluating the same weight twice.
export const tapeWorklet = String.raw`
class TapeHalfband {
  constructor(d) {
    this.d = d
    this.cursor = 0
    this.mask = 2*d-1
    this.history = new Float64Array(2*d)
    this.even = new Float64Array(2*d)
    this.odd = new Float64Array(2*d)
    this.coef = new Float64Array(d)
    let sum = 0
    for (let i=0; i<d; i++) {
      const offset = 2*i + 1 - 2*d
      const phase = Math.PI * offset / (2*d)
      const w = .42 + .5*Math.cos(phase) + .08*Math.cos(2*phase)
      const a = Math.PI * offset / 2
      sum += 2*(this.coef[i] = w*Math.sin(a)/a)
    }
    for (let i=0; i<d; i++) this.coef[i] /= sum
    this.out = new Float64Array(128*64/d)
  }
  up(src,n) {
    const {d,mask,history,coef,out}=this
    let k=this.cursor
    for(let i=0; i<n; i++){
      history[k]=src[i]
      let sum=0
      for(let j=0; j<d; j++) sum+=coef[j]*(history[(k-j)&mask]+history[(k+1+j)&mask])
      out[2*i]=history[(k-d)&mask]
      out[2*i+1]=sum
      k=(k+1)&mask
    }
    // The same cursor advances in down(), once both arms have been read.
    return out
  }
  down(dest,n) {
    const {d,mask,even,odd,coef,out}=this
    let k=this.cursor
    for(let i=0; i<n; i++){
      even[k]=out[2*i]
      let sum=even[(k-d)&mask]
      for(let j=0; j<d; j++) sum+=coef[j]*(odd[(k-1-j)&mask]+odd[(k+j)&mask])
      odd[k]=out[2*i+1]
      dest[i]=sum*.5
      k=(k+1)&mask
    }
    this.cursor=k
  }
}
class TapeChannel {
  constructor(seed) {
    this.seed=seed
    this.stages=[new TapeHalfband(32),new TapeHalfband(16),new TapeHalfband(8)]
    this.block=new Float64Array(128)
    const size=2**Math.ceil(Math.log2(sampleRate*.008+128))
    this.dry=new Float32Array(size)
    this.wet=new Float32Array(size)
    this.mask=size-1
    this.pos=0
    this.dc=this.field=this.flux=this.white=0
    this.lp1=this.lp2=this.eq1=this.eq2=0
  }
  curve(x,circuit){
    // The tube knees differ in the two polarities, while the transistor
    // remains nearly linear up to the sharper, symmetric clipping knee.
    if(circuit===1) return x/Math.sqrt(1+x*x*(x>0?.62:1.85))
    if(circuit===2) return x/Math.sqrt(Math.sqrt(1+x*x*x*x))
    return Math.tanh(x)
  }
  read(ring,k,delay){
    const i=delay|0
    const f=delay-i
    if(!f)return ring[(k-i)&this.mask]
    const pos=k-i
    if(i===0)return ring[pos]+f*(ring[(pos-1)&this.mask]-ring[pos])
    const a=ring[(pos+1)&this.mask],b=ring[pos&this.mask]
    const c=ring[(pos-1)&this.mask],d=ring[(pos-2)&this.mask]
    return b+.5*f*(c-a+f*(2*a-5*b+4*c-d+f*(3*(b-c)+d-a)))
  }
  render(src,dest,offset,n,p){
    const {order,circuit,factor,delay,dcRate,leak,glide}=p
    const {stages,block,wet,dry,mask}=this
    for(let i=0;i<n;i++)block[i]=src?src[i+offset]:0
    let x=block
    for(let j=0;j<order;j++)x=stages[j].up(x,n<<j)
    let field=this.field, flux=this.flux
    let drive=p.drive,bias=p.bias,memory=p.memory
    const rate=p.rate
    let floor=this.curve(bias,circuit)
    for(let i=0;i<n*factor;i++){
      if(p.moving){
        drive+=(p.nextDrive-drive)*rate
        bias+=(p.nextBias-bias)*rate
        memory+=(p.nextMemory-memory)*rate
        if(p.bias!==p.nextBias)floor=this.curve(bias,circuit)
      }
      const h=x[i]*drive
      let y=this.curve(h+bias,circuit)-floor
      if(circuit===0) {
        // A rate-independent magnetisation branch driven by field travel.
        // The small time term lets remanence dissipate when motion stops.
        const k=leak+Math.abs(h-field)*2.8
        flux+=(y-flux)*(k*(1+.5*k)/(1+k+.5*k*k))
        field=h
        y+=memory*(flux-y)
      }
      x[i]=y
    }
    this.field=field;this.flux=flux
    for(let j=order-1;j>=0;j--)stages[j].down(j?stages[j-1].out:block,n<<j)
    let k=this.pos
    let level=p.level,mix=p.mix,hiss=p.hiss
    const {b0,b1,b2,a1,a2,f0,f1,f2}=p
    for(let i=0;i<n;i++){
      const t=i+offset
      let y=block[i]
      this.dc+=dcRate*(y-this.dc)
      y-=this.dc
      const boosted=y*b0+this.eq1
      this.eq1=b1*y-a1*boosted+this.eq2
      this.eq2=b2*y-a2*boosted
      const filtered=f0*boosted+this.lp1
      this.lp1=2*f0*boosted-f1*filtered+this.lp2
      this.lp2=f0*boosted-f2*filtered
      dry[k]=src?src[t]:0
      wet[k]=p.open?boosted:filtered
      const clean=this.read(dry,k,delay+p.centre[i])
      let colour=this.read(wet,k,p.drift[i])
      level+=glide*(p.nextLevel-level)
      mix+=glide*(p.nextMix-mix)
      hiss+=glide*(p.nextHiss-hiss)
      if(hiss>1e-10){
        this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0
        const white=this.seed/2147483648-1
        colour+=(white-this.white)*hiss*1.224744871
        this.white=white
      }
      dest[t]=clean+(colour*level-clean)*mix
      k=(k+1)&mask
    }
    this.pos=k
    if(this===p.right){
      p.level=level;p.mix=mix;p.hiss=hiss
      p.drive=drive;p.bias=bias;p.memory=memory
    }
  }
}
class TapeKernel extends AudioWorkletProcessor {
  constructor({processorOptions:options}){
    super()
    this.running=true
    this.port.onmessage=e=>{if(e.data==='stop')this.running=false}
    this.left=new TapeChannel(531251)
    this.right=new TapeChannel(9753491)
    this.drift=new Float64Array(128)
    this.centre=new Float64Array(128)
    // A live graph is normally created a few milliseconds before its start.
    // Do not spend that preroll advancing the capstan or noise generators.
    this.clock=frameTracker(sampleRate,options.createdAtFrame)
    this.startFrame=Math.round((options.start||0)*sampleRate)
    this.time=Math.round((options.offsetSeconds||0)*sampleRate)
    this.dcRate=1-Math.exp(-2*Math.PI*9/sampleRate)
    this.glide=1-Math.exp(-1/(sampleRate*.003))
    this.spin=1-Math.exp(-1/(sampleRate*.08))
  }
  process(inputs,outputs,p){
    if(!this.running)return false
    const o=outputs[0],l=inputs[0][0],r=inputs[0][1]||l
    const order=this.order=Math.round(p.oversampling[0])
    this.factor=1<<order
    // Lengths 129, 65 and 33 in each direction, at 2x, 4x and 8x.
    this.delay=order===3?84:order===2?80:order===1?64:0
    this.circuit=Math.round(p.circuit[0])
    this.leak=1/(sampleRate*this.factor*.002)
    this.rate=1-Math.exp(-1/(sampleRate*this.factor*.003))
    this.nextDrive=10**(p.drive[0]/20)
    this.nextBias=p.bias[0]*.8
    this.nextMemory=p.hysteresis[0]*.74
    this.nextLevel=p.level[0]/Math.sqrt(this.nextDrive)
    this.nextMix=p.mix[0]
    this.nextHiss=p.hiss[0]<=-120?0:10**(p.hiss[0]/20)
    this.drive??=this.nextDrive
    this.bias??=this.nextBias
    this.memory??=this.nextMemory
    this.level??=this.nextLevel
    this.mix??=this.nextMix
    this.hiss??=this.nextHiss
    this.moving=Math.abs(this.drive-this.nextDrive)+Math.abs(this.bias-this.nextBias)+Math.abs(this.memory-this.nextMemory)>1e-8
    const angle=2*Math.PI*73/sampleRate
    const alpha=Math.sin(angle)/1.6,A=10**(p.bump[0]/40)
    const inv=1/(1+alpha/A)
    this.b0=(1+alpha*A)*inv
    this.a1=this.b1=-2*Math.cos(angle)*inv
    this.b2=(1-alpha*A)*inv
    this.a2=(1-alpha/A)*inv
    this.open=p.cutoff[0]>=19999
    const z=Math.tan(Math.PI*Math.min(.46,p.cutoff[0]/sampleRate))
    const norm=1/(1+Math.SQRT2*z+z*z)
    this.f0=z*z*norm
    this.f1=2*(z*z-1)*norm
    this.f2=(1-Math.SQRT2*z+z*z)*norm
    const wow=p.wow[0]*.01*sampleRate/(Math.PI*2*.63)
    const flutter=p.flutter[0]*.01*sampleRate/(Math.PI*2*6.2)
    this.wow??=wow
    this.flutter??=flutter
    const frame=this.clock.observe(currentFrame,o[0].length)
    for(let offset=Math.max(0,this.startFrame-frame);offset<o[0].length;offset+=128){
      const n=Math.min(128,o[0].length-offset)
      for(let i=0;i<n;i++){
        this.wow+=this.spin*(wow-this.wow)
        this.flutter+=this.spin*(flutter-this.flutter)
        const a=this.wow,b=this.flutter
        const t=this.time++*2*Math.PI/sampleRate
        const centre=a+b
        this.centre[i]=centre
        this.drift[i]=centre>1e-8?centre+a*(.8*Math.sin(t*.63)+.1*Math.sin(t*1.23))+b*(.8*Math.sin(t*6.2)+.1*Math.sin(t*11.71)):0
      }
      this.left.render(l,o[0],offset,n,this)
      this.right.render(r,o[1],offset,n,this)
    }
    return true
  }
}
`

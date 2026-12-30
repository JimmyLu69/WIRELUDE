import { meterWorklet } from './space-meter.ts'

export const spaceWorklet =
  meterWorklet +
  String.raw`
// Two independently delayed virtual emitters feed each ear. Head diffraction
// follows the path around a sphere. Reflections take longer routes through
// the same delay lines and have lower bandwidth than the direct wave.
class EarPath {
  constructor(sign) {
    this.sign = sign
    this.history = new Float32Array(Math.ceil(sr * 0.105) + 4)
    this.k = 0
    this.low = this.air = this.return = 0
    this.slew = 1 - Math.exp(-1 / (0.016 * sr))
    this.wall = 1 - Math.exp(-tau * 3100 / sr)
    this.initial = true
  }
  steer(angle, p) {
    const angleRad = angle * tau / 360
    const tilt = p.elevation * tau / 360
    const lateral = Math.sin(angleRad) * Math.cos(tilt)
    const far = Math.max(0, -lateral * this.sign)
    const back = Math.max(0,-Math.cos(angleRad) * Math.cos(tilt))
    const path = 0.0875 * (lateral + Math.asin(lateral))
    this.timeTarget = Math.max(1, (p.distance - this.sign * path * 0.5 * p.head) * sr / 343)
    this.airTarget = 1 - Math.exp(-tau * 19500 / (sr * (1 + p.distance * p.air * 0.19 +
      (3.1 * back + 1.3 * Math.max(0,-Math.sin(tilt))) * p.head)))
    this.shadowTarget = 1 - Math.exp(-tau * (1350 + 4000 * (1-far)) / sr)
    this.amountTarget = far * p.head * 0.95
    this.gainTarget = (1 + 0.26 * this.sign * lateral * p.head) * p.level * 0.5 / Math.max(1,p.distance)
    this.roomTarget = p.room * this.gainTarget
    if (this.initial) {
      this.initial = false
      this.time = this.timeTarget
      this.pole = this.airTarget
      this.shadow = this.shadowTarget
      this.amount = this.amountTarget
      this.gain = this.gainTarget
      this.room = this.roomTarget
    }
  }
  step(x) {
    const s = this.slew
    this.time += s * (this.timeTarget - this.time)
    this.pole += s * (this.airTarget - this.pole)
    this.shadow += s * (this.shadowTarget - this.shadow)
    this.amount += s * (this.amountTarget - this.amount)
    this.gain += s * (this.gainTarget - this.gain)
    this.room += s * (this.roomTarget - this.room)
    const a = this.history
    a[this.k] = x
    const t = this.k - this.time
    const direct = read(a,t)
    const bounce = read(a,t - sr * (0.0087 + this.sign * 0.0014)) * 0.42
      + read(a,t - sr * (0.0161 - this.sign * 0.0022)) * 0.31
      - read(a,t - sr * (0.0298 + this.sign * 0.0019)) * 0.22
    this.k = (this.k + 1) % a.length
    this.air += this.pole * (direct - this.air)
    this.low += this.shadow * (this.air - this.low)
    this.return += this.wall * (bounce - this.return)
    return (this.air + this.amount * (this.low - this.air)) * this.gain + this.room * this.return
  }
}
class SpaceKernel extends SignalKernel {
  constructor(o){
    super(o)
    this.ll=new EarPath(-1)
    this.lr=new EarPath(1)
    this.rl=new EarPath(-1)
    this.rr=new EarPath(1)
  }
  render(l,r,L,R,p){
    this.ll.steer(p.azimuth-p.spread*0.5,p)
    this.lr.steer(p.azimuth-p.spread*0.5,p)
    this.rl.steer(p.azimuth+p.spread*0.5,p)
    this.rr.steer(p.azimuth+p.spread*0.5,p)
    for(let i=0;i<L.length;i++){
      const a=l[i], b=r[i]
      L[i]=this.ll.step(a)+this.rl.step(b)
      R[i]=this.lr.step(a)+this.rr.step(b)
    }
  }
}

class MasterKernel extends SignalKernel {
  constructor(o) {
    super(o)
    this.look = Math.round(this.p.lookahead * sr / 1000)
    // Eight samples for interpolation plus eight for the left half of
    // the reconstruction kernel. Latency stays fixed while the node runs.
    this.delay = this.look + 16
    this.a = new Float32Array(this.delay + 1)
    this.b = new Float32Array(this.delay + 1)
    this.history = new Float64Array(this.look).fill(1)
    this.sum = this.look
    this.gain = 1
    this.peak = makeSpacePeak()
    this.meter = makeSpaceMeter(sr, makeSpacePeak())
    this.reduction = 0
    this.k = this.index = this.f = this.frame = 0
    this.lowL = this.lowR = this.highL = this.highR = this.sub = this.env = 0
    this.bassPole = 1 - Math.exp(-tau * 160 / sr)
    this.treblePole = 1 - Math.exp(-tau * 5200 / sr)
    this.attack = 1 - Math.exp(-1 / (0.015 * sr))
    this.release = 1 - Math.exp(-1 / (0.17 * sr))
    this.times = new Float64Array(this.delay+2)
    this.queue = new Float64Array(this.delay+2)
    this.head = this.tail = 0
  }
  // Sliding maximum in amortized O(1). A peak stays in the queue long
  // enough to constrain every sample in its interpolation support.
  maximum(value) {
    const q=this.queue,n=q.length, t=this.times
    while(this.head!==this.tail && t[this.head]<this.frame-this.delay)
      this.head=(this.head+1)%n
    while(this.head!==this.tail && q[(this.tail+n-1)%n]<=value)
      this.tail=(this.tail+n-1)%n
    q[this.tail]=value
    t[this.tail]=this.frame++
    this.tail=(this.tail+1)%n
    return q[this.head]
  }
  render(l,r,L,R,p) {
    const gain = Math.pow(10,p.input/20)
    const bass = Math.pow(10,p.bass/20)-1
    const treble = Math.pow(10,p.treble/20)-1
    const release = 1 - Math.exp(-1000/(p.release*sr))
    const ceiling = Math.pow(10,p.ceiling/20)
    const mono = 1 - Math.exp(-tau*p.mono/sr)
    for(let i=0;i<L.length;i++){
      const x=l[i], y=r[i]
      this.lowL += this.bassPole * (x-this.lowL)
      this.lowR += this.bassPole * (y-this.lowR)
      this.highL += this.treblePole * (x-this.highL)
      this.highR += this.treblePole * (y-this.highR)
      const u=(x+this.lowL*bass+(x-this.highL)*treble)*gain
      const v=(y+this.lowR*bass+(y-this.highR)*treble)*gain
      const mid=(u+v)*0.5,side=(u-v)*0.5
      this.sub += mono*(side-this.sub)
      if(!mono)this.sub=0
      const image=(side-this.sub)*p.width
      const a=mid+image,b=mid-image
      const energy=(a*a+b*b)*0.5
      this.env += (energy>this.env?this.attack:this.release)*(energy-this.env)
      const comp=p.glue && this.env>0.016 ? Math.pow(0.016/this.env,p.glue*0.3) : 1
      this.a[this.k]=a*comp
      this.b[this.k]=b*comp
      const peak=this.maximum(this.peak(this.a[this.k],this.b[this.k]))
      const target=Math.min(1,ceiling*0.999/Math.max(1e-12,peak))
      this.gain=target<this.gain ? target : this.gain+release*(target-this.gain)
      // The boxcar of conservative gain commands creates a linear attack
      // before each transient without any channel-dependent gain motion.
      this.sum += this.gain-this.history[this.index]
      this.history[this.index]=this.gain
      this.index=(this.index+1)%this.look
      this.k=(this.k+1)%this.a.length
      const g=clamp(this.sum/this.look,0,1)
      L[i]=clamp(this.a[this.k]*g,-ceiling,ceiling)
      R[i]=clamp(this.b[this.k]*g,-ceiling,ceiling)
      this.reduction=Math.max(this.reduction,1-g)
      if(this.meter.push(L[i],R[i])){
        this.port.postMessage({...this.meter.read(),reduction:-20*Math.log10(Math.max(1e-9,1-this.reduction)),latency:this.delay*1000/sr})
        this.reduction=0
      }
    }
  }
}
`

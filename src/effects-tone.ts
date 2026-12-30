// Alternate response curves use the same patch controls and the same worklet
// host as the other effects. Classic nodes continue using their original paths.
export const toneWorklet = String.raw`
class ToneKernel extends AudioWorkletProcessor {
 constructor({processorOptions:p}){
   super()
   this.kind=p.kind
   this.running=true
   this.port.onmessage=e=>{if(e.data==='stop')this.running=false}
   this.envelope=0
   this.write=0
   this.bpm=p.bpm
   this.delay=-1
   this.peak=new Float64Array(2)
   this.hp=new Float64Array(4)
   this.decay=Math.fround(Math.pow(.5,Math.fround(10/sampleRate)))
   this.lp=new Float64Array(2)
   const fc=Math.tan(Math.PI*10/sampleRate)
   this.a=1/(1+Math.SQRT2*fc+fc*fc)
   this.b=2*(fc*fc-1)*this.a
   this.c=(1-Math.SQRT2*fc+fc*fc)*this.a
   if(p.kind!=='distortion'){
     const size=Math.ceil(sampleRate*(p.kind==='delay'?4:.05))+3
     this.l=new Float32Array(size)
     this.r=new Float32Array(size)
   }
 }
 transfer(x,shape){
   switch(shape){
     case 0:return Math.tanh(x)
     case 1:return Math.sin(x)
     case 2:return Math.min(1,Math.max(-1,x))
     case 3:return Math.abs(x)>1?Math.sign(x)*.66666:x*(1-x*x/3)
     case 4:{
       if(x>=.320018)return .630035
       if(x>=-.08905)return x*(3.9375-6.153*x)
       if(x< -1)return -.9818
       const v=-x-.032847
       return .01-.75*(1-Math.pow(1-v,12)+.333*v)
     }
     case 5:return 1-Math.abs((Math.min(100,Math.max(-100,x))+101)%4-2)
     default:return Math.asin(Math.max(-1,Math.min(1,x)))
   }
 }
 distort(ch,src,dest,p){
   const k=ch*2, hp=this.hp
   const centered=p.center[0]>.5
   let peak=this.peak[ch]
   // Track the block peak after the optional input high pass, independently per side.
   for(let i=0;i<dest.length;i++){
     let x=src?src[i]:0
     if(centered){
       const z=x*this.a
       x=z+hp[k]
       hp[k]=hp[k+1]-2*z-this.b*x
       hp[k+1]=z-this.c*x
     }
     dest[i]=x
     peak=Math.abs(x)>=peak?Math.abs(x):Math.fround(peak*this.decay)
   }
   this.peak[ch]=peak<1.192093e-7?0:peak
   const scale=p.clip[0]**3, shape=Math.round(p.shape[0])
   const drive=p.drive[0]/scale, offset=p.bias[0]+p.fuzz[0]*this.peak[ch]
   const gain=p.level[0]*scale
   // Remove the static bias floor so silent cables stay silent. Fuzz
   // follows input peaks and is intentionally part of the transfer.
   const floor=this.transfer(p.bias[0]*drive,shape)
   const weight=shape===4||shape===5?.5:1
   for(let i=0;i<dest.length;i++){
     const original=src?src[i]:0
     const y=(this.transfer((dest[i]*weight+offset)*drive,shape)-floor)*gain
     dest[i]=original+(y-original)*p.mix[0]
   }
 }
 compress(l,r,o,p){
   const amount=1-1/p.ratio[0], threshold=p.threshold[0], drive=p.drive[0]
   const gain=p.makeup[0]*drive*(p.autoGain[0]?10**(-threshold*amount/40):1)
   const attack=Math.exp(-1/(sampleRate*p.attack[0]))
   const release=Math.exp(-1/(sampleRate*p.release[0]))
   const ahead=Math.min(Math.floor(.05*sampleRate)-2,Math.floor(p.lookahead[0]*sampleRate/1000))
   const knee=p.knee[0]
   for(let i=0;i<o[0].length;i++){
     const x=l?l[i]:0,y=r?r[i]:0
     const db=20*Math.log10(Math.max(Math.abs(x),Math.abs(y))*drive+1e-25)-threshold
     const over=knee>0&&Math.abs(db)<knee*.5?(db+knee*.5)**2/(2*knee):Math.max(0,db)
     const coeff=over>this.envelope?attack:release
     this.envelope=over+(this.envelope-over)*coeff
     const g=1+p.mix[0]*(gain*10**(-amount*this.envelope/20)-1)
     this.l[this.write]=x;this.r[this.write]=y
     let t=this.write-ahead
     if(t<0)t+=this.l.length
     o[0][i]=g*this.l[t];o[1][i]=g*this.r[t]
     if(++this.write===this.l.length)this.write=0
   }
 }
 echo(l,r,o,p){
   const sync=[0,.125,.25,1/3,.5,.75,1,2,4][p.sync[0]]
   const size=this.l.length
   const target=Math.max(1,Math.min(size-2,Math.fround(sampleRate*Math.fround(sync?sync*60000/this.bpm+.1:p.time[0]*1000)/1000)))
   const mix=p.mix[0],direct=p.direct[0],fb=p.feedback[0]*(p.invert[0]?-1:1)
   const accept=p.accept[0], repeat=p.repeat[0],cross=p.cross[0]
   const coeff=p.tone[0]>=19999?1:1-Math.exp(-2*Math.PI*p.tone[0]/sampleRate)
   if(this.delay<0)this.delay=target
   const slew=1-Math.exp(-1/(sampleRate*.004))
   for(let i=0;i<o[0].length;i++){
     this.delay+=slew*(target-this.delay)
     const d=Math.floor(this.delay), weight=this.delay-d
     const j=(this.write+size-d)%size,k=j===0?size-1:j-1
     const x=l?l[i]:0,y=r?r[i]:0
     const left=this.l[j]+(this.l[k]-this.l[j])*weight
     const right=this.r[j]+(this.r[k]-this.r[j])*weight
     this.lp[0]+=(left-this.lp[0])*coeff
     this.lp[1]+=(right-this.lp[1])*coeff
     const a=fb*this.lp[0],b=fb*this.lp[1]
     this.l[this.write]=(accept?x:0)+(repeat||!accept?(cross?b:a):0)
     this.r[this.write]=(accept?y:0)+(repeat||!accept?(cross?a:b):0)
     if(++this.write===size)this.write=0
     o[0][i]=x+mix*(a+(direct-1)*x)
     o[1][i]=y+mix*(b+(direct-1)*y)
   }
 }
 process(inputs,outputs,p){
   if(!this.running)return false
   const o=outputs[0],l=inputs[0][0],r=inputs[0][1]||l
   if(this.kind==='distortion'){
     this.distort(0,l,o[0],p)
     this.distort(1,r,o[1],p)
   }else if(this.kind==='compressor')this.compress(l,r,o,p)
   else this.echo(l,r,o,p)
   return true
 }
}
`

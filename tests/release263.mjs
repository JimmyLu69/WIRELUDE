import { build } from 'esbuild'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const common = `
import {acousticTakes,prepareAcoustic,acousticInfo} from './src/voices-acoustic.ts'
import {acousticTrace} from './src/players.ts'
import {demoProject} from './src/demo.ts'
import {initialSong,makeLane,makeClip,acousticBand} from './src/production.ts'
import {validateProject,applyEdits} from './src/core.ts'
import {directorPlan,branchSet,previewPlan,auditPlan} from './src/arrange.ts'
import {changes,noteView} from './src/cherry.ts'
import {auditionPlan,listenScore} from './src/ear.ts'
import {scoreMap} from './src/score-map.ts'
import {renderSong} from './src/song-render.ts'
import {renderPlayer,phrased} from './src/players.ts'
import {isolated} from './src/isolated.ts'
import {region} from './src/voices-regions.ts'
import {combineBanks,coverage,expressive} from './src/sample-layers.ts'
import {zoneSelector} from './src/zone-select.ts'
import {checkBar} from './src/spot-check.ts'
import {soloMove,printCheck,inspectInserts,compensate,ducking} from './src/fx-review.ts'
import {streamSong,LiveSong} from './src/live-song.ts'
import {StemStream} from './src/stream.ts'
import {processEffect} from './src/production-fx.ts'
import {blindPair} from './src/ReferenceTrial.tsx'
import {measureMaster} from './src/space-meter.ts'
const mk=(bars=16)=>{const p=demoProject();p.bpm=120;if(bars)p.production={master:[],timeline:initialSong(p,bars)};return validateProject(p)}
const R=48000, dt=.125
const rms=(b,a=0,z=b.duration)=>{let e=0,n=0;for(let k=0;k<b.numberOfChannels;k++){const s=b.getChannelData(k);for(let i=Math.round(a*b.sampleRate);i<Math.min(s.length,Math.round(z*b.sampleRate));i++){e+=s[i]**2;n++}}return Math.sqrt(e/(n||1))}
const diff=(a,b,offset=0,start=0,end=b.duration)=>{let x=0,e=0,peak=0;for(let c=0;c<2;c++){let s=a.getChannelData(c),t=b.getChannelData(c); for(let i=Math.round(start*b.sampleRate);i<Math.min(t.length,Math.round(end*b.sampleRate));i++){let d=s[offset+i]-t[i];peak=Math.max(peak,Math.abs(d));x+=d*d;e+=s[offset+i]**2}}return {peak,residualDB:10*Math.log10(Math.max(x/Math.max(e,1e-12),1e-12))}}
const clip=(at,len,notes)=>({...makeClip(at,len),localNotes:true,notes})
const lane=(type,clips)=>({...makeLane(type),room:0,clips})
const given=(bars,lanes,master=[])=>{const p=mk(bars);p.production={timeline:{lanes,bars},master};return validateProject(p)}
const n=(step,pitch=69,length=4,velocity=.72)=>({pitch,step,length,velocity})
const results={}
const test=async(k,fn)=>{try{results[k]=await fn()}catch(e){results[k]={error:e.message,source:e.stack?.slice(0,250)}}}
window.runChecks=async()=>{
await test('articulations',async()=>{
 const ctx=new OfflineAudioContext(2,1,44100)
 let zones=0,min=1
 const banks=[]
 for (const [k,[source,style]] of [['violin','staccato'],['violin','pizzicato'],['strings','pizzicato'],['strings','spiccato'],['cello','spiccato'],['cello','tremolo'],['winds','staccato']].entries()) {
  const index=k+10, data=await prepareAcoustic(ctx,index)
  for(const set of data.values())for(const zone of set){
   const e=rms(zone.buffer,0,.22);zones++
   min=Math.min(min,e)
  }
  const p=acousticInfo(index).keys[3], l={...lane(source,[]),human:0,style}
  const notes=[n(0,p,3,.3),n(4,p,3,.65),n(8,p,3,.94)]
  const b=await renderPlayer(l,notes,dt,2*R,R)
  const rows=acousticTrace(notes,l,dt)
  const id=acousticTakes(index,p,.2,0)[0].id
  banks.push({id,layers:acousticInfo(index).layers,match:rows.length===3&&rows.every(row=>row.attack[0].id===id),rms:notes.map(e=>rms(b,e.step*dt,e.step*dt+.3))})
 }
 return {zones,min,banks}
})
{

const bank=await isolated('guqin')
const flat={...bank,zones:bank.zones.filter(z=>z.order===1).map(z=>({...z,cycle:1}))}
const start=18, end=21, len=R*3
for (const [key,lib] of [['alternating',bank],['firstTakeOnly',flat]])await test(key,async()=>{
 const make=(lib)=>({...lane('guqin',[clip(0,192,[n(0,55),n(146,55),n(156,55)])]),bank:lib,human:0})
 const main=make(lib)
 const p=given(120,[main,...['guitar','violin','cello'].map(t=>lane(t,[clip(0,16,[n(0)])]))])
 const out=await renderSong(given(12,[main]))
 const c=new OfflineAudioContext(2,len,R)
 const live=new LiveSong(c,c.destination)
 try{
 const info=await live.sync(p,()=>144,()=>true)
 const playback=await c.startRendering()
 const trim=Math.round(info.start*R), offset=R*start-trim
 const ref=await renderSong(given(12,[make(flat)]))
 return {streamed:streamSong(p),read:live.stats,startStep:info.step,startSec:info.start,ref:rms(out,18.2,20.7),actual:rms(playback,.2+info.start,2.7+info.start),difference:diff(out,playback,offset,.2+info.start,2.7+info.start),firstOnly:diff(ref,playback,offset,.2+info.start,.8+info.start)}
 }finally{live.stop(c.currentTime)}
})
for(const kind of ['oxide','valve','transformer','tapeDeck']){
 await test('default-'+kind,async()=>{
 const c=lane('violin',[clip(0,16,[n(0,69,14,.85)])])
 c.pan=-1
 const data=[]
 for (const xt of [undefined,0,.1]){
 const f={kind,amount:.45,...(xt===undefined?{}:{crosstalk:xt})}
 const q=given(1,[c],[f])
 const buf=await renderSong(q)
 const [l,r]=[0,1].map(k=>{const a=buf.getChannelData(k);return Math.sqrt(a.reduce((s,x)=>s+x*x,0)/a.length)})
 data.push({param:xt??'omitted',l,r,db:r===0?null:20*Math.log10(r/l)})
 }
 return data
 })
}

}
{

for(const s of ['Mute the lead in bar 2','Protect bar 2, lower lead by 6 dB in bar 1']){
 await test(s,async()=>{
 const v=lane('violin',[clip(0,32,[n(0,72,5),n(12,69,17),n(19,76,5)])])
 v.from='lead'
 const q=given(2,[v])
 const orig=await renderSong(q)
 const branches=branchSet([],q,0,'QA','trial',s)
 const rv=await renderSong(branches.tree[1].project)
 const rows=noteView(q,changes(q,branches.tree[1].project))
 const r={events:rows.map(t=>[t.step,t.pitch,t.detail]),reported:auditPlan(q,branches.plan,rows),original:rms(orig,2.1,3.4),draft:rms(rv,2.1,3.4),residual:diff(orig,rv,0,2.1,3.4)}
 try{const t=await auditionPlan(q,s);r.score=t.map(f=>[f.evidence.compliance,f.verified.protectedChanges]);r.silent=t.map(f=>f.report.coverage.silentBars)}
 catch(e){r.error=e.message}
 return r
 })
}

}
{

const guqin=await isolated('guqin'), a=await isolated('dizi'), b=await isolated('flutter'), bank=combineBanks(a,b,'instruments',88)
const events=[n(0,55),n(146,55),n(156,55)]
await test('coverage',async()=>{
 const l={...lane('dizi',[]),human:0,bank}
 return [.35,.94].map(vel=>{
 const notes=[70,74,79].map((key,i)=>n(i*8,key,4,vel))
 const info=coverage(bank,notes),picks=phrased(notes,l,dt).map(h=>({key:h.pitch,v:Math.round(h.v*127),actualRoot:zoneSelector(bank.zones)(h.pitch,Math.round(h.v*127)).sustain.map(z=>z.root)}))
 return {vel,declared:info,picks}
 })
})
await test('roundRobin',async()=>{
 const control={...lane('guqin',[clip(0,192,events)]),human:0,bank:guqin}
 const long=given(120,[control,...['guitar','violin','cello'].map(t=>lane(t,[clip(0,16,[n(0)])]))])
 const one=given(12,[control])
 const full=await renderSong(one,{lane:control.id,rawLane:true})
 const slice=await renderSong(given(120,[control]),{lane:control.id,rawLane:true,window:{start:R*18,frames:R*3}})
 const monoRR={...guqin,zones:guqin.zones.filter(z=>z.order===1).map(z=>({...z,cycle:1}))}
 const compare=async(g)=>{const ref=await renderSong(given(12,[{...control,bank:g}]),{lane:control.id,rawLane:true})
 const sub=await renderSong(given(120,[{...control,bank:g}]),{lane:control.id,rawLane:true,window:{start:R*18,frames:R*3}})
 return diff(ref,sub,18*R,.2,2.8)}
 return {streamed:streamSong(long),full:rms(full,18.2,20.8),window:rms(slice,.2,2.8),difference:diff(full,slice,18*R,.2,2.8),singleTakeControl:await compare(monoRR),zone:guqin.zones.filter(z=>z.root===55).map(z=>[z.order,z.cycle]),renderSteps:events.map(n=>n.step)}
})
await test('instruments',async()=>{
 const lower={name:'split',zones:[{...region('low'),velHi:64},{...region('high'),velLo:65}]}
 const c=combineBanks(lower,{name:'strong',zones:[region('hard')]},'instruments',82)
 return {zones:c.zones.map(z=>[z.sample,z.velLo,z.velHi]),levels:[41,42,43].map(v=>[v,[...zoneSelector(c.zones)(60,v).levels].map(([z,g])=>[z.sample,g])])}
})
await test('reattack',async()=>{
 const l={...lane('dizi',[]),human:0,bank:a,doubleTongue:true}
 const notes=[{...n(0,72,8,.65),expression:[{at:0,bend:4,pressure:.5,tone:.5},{at:3,bend:0,pressure:.5,tone:.5}]}]
 const strokes=phrased(notes,l,dt)
 const b=await renderPlayer(l,notes,dt,R*1.1,R)
 const plain=await renderPlayer(l,[n(0,72,8,.65)],dt,R*1.1,R)
 const pitch=(x,s)=>{let best=-10,lag=0;const v=x.getChannelData(0),i0=Math.round(s*R);for(let j=66;j<=105;j++){let aa=0,bb=0,ab=0;for(let i=i0-1200;i<i0+1200;i++){aa+=v[i]*v[i];bb+=v[i+j]*v[i+j];ab+=v[i]*v[i+j]}const k=ab/Math.sqrt(aa*bb);if(k>best){lag=j;best=k}}return R/lag}
 return {notes:strokes.map(x=>[x.t,x.expression.map(v=>v.bend)]),relativeCents:[.10,.28,.59,.77].map(s=>[s,Math.round(1200*Math.log2(pitch(b,s)/pitch(plain,s)))])}
})
}
{

const library=await isolated('dizi')
const z=library.zones.find(z=>z.root===72)
const low={name:'two layers',zones:[{...z,velHi:64},{...z,velLo:65}]},high={name:'strong',zones:[{...z}]}
const split=combineBanks(low,high,'layerproof',82)
await test('layerproof',async()=>{
 const values=[]
 for(const v of [40,41,42,43,44]){
 const at=async bank=>{const l={...lane('dizi',[clip(0,16,[n(0,72,5,v/127)])]),bank};return rms(await renderSong(given(1,[l])),.05,.45)}
 const ref=await at(high),out=await at(split)
 values.push({v,ref,out,relativeDB:20*Math.log10(out/ref)})
 }
 return values
})
await test('missingVelocity',async()=>{
 const bank={name:'soft-only',zones:[{...z,velHi:64}]}
 const notes=[n(0,72,5,.95)]
 const l={...lane('dizi',[clip(0,16,notes)]),bank}
 return {status:coverage(bank,notes),velocity:Math.round(127*phrased(notes,l,dt)[0].v),loud:rms(await renderSong(given(1,[l]))),soft:rms(await renderSong(given(1,[{...l,clips:[clip(0,16,[n(0,72,5,.3)])]}])))}
})
}
await test('bar',async()=>{
 const a=await isolated('guqin')
 const control={...lane('guqin',[clip(0,192,[n(0,55),n(146,55),n(156,55),n(164,53)])]),human:0,bank:a}
 const project=given(120,[control])
 return Promise.all([10,11,10,1].map(i=>checkBar(project,control.id,i)))
})
await test('impulse',async()=>{
 const v=lane('violin',[clip(0,16,[n(0)])])
 const p=given(1,[v],[{kind:'hall',amount:.6,space:'studio',micAngle:.6,micDistance:.85}])
 const original=given(1,[v],[{kind:'hall',amount:.6,space:'studio'}])
 const before=await renderSong(original)
 const after=await renderSong(p)
 const q=await inspectInserts(p, {id:'master',i:0})
 return {check:await printCheck(p,after),delta:diff(before,after),bands:q.preview?.bands.length??(await inspectInserts(p,q.list[0])).preview?.bands.length}
})
await test('target',async()=>{
 const p=mk(2)
 const data=[]
 for(const s of ['Pan the lead to the left in bar 1','第1小节给军鼓加混响','只给第2小节的贝斯加一点饱和']){
  const q=branchSet([],p,0,'QA','test',s).tree[1].project
  const readings=[]
  const orig=await renderSong(p)
  const b=await renderSong(q,{onMove:e=>readings.push(e)})
  const solo=await soloMove(q,p.production.timeline.lanes[0].id,0)
  const second=s.includes('第2')
  const untouched=diff(orig,b,0,second?0:2,second?2:4)
  data.push({reading:readings[0],solo:rms(solo),untouched,changed:diff(orig,b).peak})
 }
 return data
})
await test('echo',async()=>{
 const a=lane('piano',[clip(0,64,mk(4).tracks[2].notes.filter(n=>n.step<64))])
 const b=lane('cello',[clip(0,64,[])])
 const q=given(4,[a,b])
 const r=await auditionPlan(q,'保留钢琴的主题旋律，第二遍由大提琴回应')
 return r.map(t=>({saved:t.evidence.quality.melody.themes[0]?.retained,changes:t.verified.protectedChanges,flags:t.evidence.quality.performance.flags}))
})

await test('slot',async()=>{
 const l={...lane('cello',[clip(0,32,[n(0,56,13),n(16,55,12)])]),chain:[{kind:'valve',amount:.12,gain:12},{kind:'vca',amount:.22}]}
 const q=given(2,[l])
 const edited=branchSet([],q,0,'QA','test','Cello slot 1 wet 85% in bar 2').tree[1].project
 const orig=await renderSong(q)
 const rows=[]
 const result=await renderSong(edited,{onMove:e=>rows.push(e)})
 return {measure:rows[0],before:diff(orig,result,0,0,2),after:diff(orig,result,0,2,4),proof:await printCheck(edited,result)}
})
await test('reuse',async()=>{
 const ctx=new OfflineAudioContext(2,R,R)
 const live=new LiveSong(ctx,ctx.destination)
 const l=lane('guitar',[clip(0,16,[n(0,62)]),clip(1000,16,[n(0,65)])])
 const p=given(128,[l])
 try{
 await live.sync(p,()=>0,()=>true,.9)
 const q=structuredClone(p)
 q.production.timeline.lanes[0].clips[1].notes[0].pitch=64
 await live.sync(q,()=>0,()=>true,.9)
 const same=live.stats.reused
 q.production.timeline.lanes[0].clips[0].notes[0].pitch=61
 await live.sync(q,()=>0,()=>true,.9)
 return {same,unaffected:live.stats.reused-same,stats:live.stats}
 }finally{live.stop(1)}
})

;return results}`
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})
try {
  const res = await build({
    stdin: { resolveDir: process.cwd(), contents: common },
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const page = await browser.newPage({ locale: 'en-US', offline: true })
  await page.goto(pathToFileURL('dist/Wirelude.html').href + '#production')
  await page.addScriptTag({ content: res.outputFiles[0].text })
  const r = await page.evaluate(() => window.runChecks())
  for (const [key, x] of Object.entries(r)) assert(!x.error, key + ' ' + x.error + ' ' + x.source)
  console.log(
    'Recordings',
    r.articulations,
    'RR',
    r.alternating.difference,
    'tongue',
    r.reattack.relativeCents,
  )
  console.log(
    'Window',
    r.bar.map((x) => [x.residual, x.first, x.worst, x.peak, x.origin[0]?.sample]),
    'IR',
    r.impulse,
    'Moves',
    r.target.map((x) => x.reading),
    'Theme',
    r.echo,
  )
  assert(r.bar.every((x) => x.pass && x.origin[0]?.sample.includes('#')))
  assert(r.impulse.check.pass && r.impulse.delta.peak > 0.0001 && r.impulse.bands === 8)
  assert(
    r.target.every(
      (x) =>
        x.reading.passed &&
        x.untouched.peak < 0.00001 &&
        x.untouched.residualDB < -100 &&
        x.changed > 0.0001 &&
        x.solo > 0.00001,
    ),
  )
  assert(r.echo.length > 0 && r.echo.every((x) => x.saved === 100 && x.changes === 0))
  console.log('Slot', r.slot, 'Reuse', r.reuse)
  assert(
    r.slot.proof.pass && r.slot.before.peak < 0.00001 && r.slot.after.peak > 0.001 && r.slot.measure.passed,
  )
  assert(r.reuse.same === 2 && r.reuse.unaffected === 1)
  assert.equal(r.articulations.zones, 317)
  assert(r.articulations.min > 0.001)
  assert(r.articulations.banks.every((b) => b.match && b.layers >= 2 && b.rms.every((x) => x > 0.0001)))
  assert(r.alternating.streamed && r.alternating.ref > 0.001 && r.alternating.firstOnly.peak > 0.005)
  for (const x of [r.alternating, r.firstTakeOnly, r.roundRobin]) assert(x.difference.residualDB < -80)
  for (const kind of ['oxide', 'transformer', 'valve']) {
    const [base, off, on] = r['default-' + kind]
    assert.equal(base.r, 0)
    assert.equal(off.r, 0)
    assert(on.r > 0)
  }
  const silent = r['Mute the lead in bar 2']
  assert(silent.original > 0.01 && silent.draft === 0 && silent.score.length > 0)
  assert(r['Protect bar 2, lower lead by 6 dB in bar 1'].residual.peak < 0.000001)
  assert(r.layerproof.every((x) => Math.abs(x.relativeDB) < 0.001))
  assert(
    r.missingVelocity.status.unassigned === 1 && r.missingVelocity.soft > 0 && r.missingVelocity.loud === 0,
  )
  assert(r.reattack.relativeCents[0][1] > 150 && r.reattack.relativeCents[2][1] === 0)
  assert(r.coverage[1].declared.maxShift >= 2)
} finally {
  await browser.close()
}

// Local-only labelled recordings. Count each distinct recording once in
// top-k statistics. Excerpts and perturbations form a separate stability set.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const file = process.argv[2]
assert(file, 'Pass a local JSON manifest. See docs/2.9.9.md.')
const records = JSON.parse(await readFile(file, 'utf8'))
const single = process.argv.includes('--whole')
assert(Array.isArray(records) && records.length)
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 import { describeReference, planar, blendReferences } from './src/reference-style.ts'
 import { voiceFamily, chooseVoices, leadOptions, backingOptions, sectionalVoice } from './src/reference-voices.ts'
 import { referenceSketch } from './src/reference-sketch.ts'
 import { conductor } from './src/conductor.ts'
 import { audibleLanes, sourceNotes, sourceWindow } from './src/production.ts'
 import { demoProject } from './src/demo.ts'
 import { applyEdits } from './src/core.ts'
 window.audit=async()=>{
  const ctx=new OfflineAudioContext(2,1,24000)
  const audio=await ctx.decodeAudioData(await document.querySelector('input').files[0].arrayBuffer())
  const raw=Array.from({length:Math.min(2,audio.numberOfChannels)},(_,i)=>audio.getChannelData(i))
  const ch=raw.length===1?[raw[0],raw[0]]:raw
  const whole=describeReference(audio)
  return (${single} ? ['whole'] : ['whole','opening','middle','ending','mono','quiet','trim','narrow','swapped','padded','trim1']).map(test=>{
    const mono=test==='mono'?ch[0].map((x,i)=>(x+ch[1][i])/2):null
    const data=test==='narrow'?ch.map(c=>c.map((x,i)=>0.15*x+0.425*(ch[0][i]+ch[1][i]))):
      test==='swapped'?[ch[1],ch[0]]:test==='padded'?ch.map(c=>{const a=new Float32Array(c.length+12000);a.set(c,12000);return a}):
      test==='trim1'?ch.map(c=>c.subarray(24000)):mono?[mono]:test==='quiet'?ch.map(c=>c.map(x=>x*10**(-12/20))):test==='trim'?ch.map(c=>c.subarray(12000)):null
    const measurement=data?describeReference(planar(data,24000)):test==='whole'?whole:describeReference(audio,test,whole.profile)
    const p=blendReferences([{...measurement,id:'local',name:'local',weight:1}])
    const v=chooseVoices(p,p.detail,'balanced',p.rhythm)
    const clocks=(test==='whole'?['balanced','sparse','driving']:['balanced']).map(direction=>{
      const sketch=referenceSketch(p,296,direction,16)
      const project=applyEdits(demoProject(),sketch.edits)
      const song=project.production.timeline,c=conductor(song,project.bpm),m=c.markers[0]
      const played=audibleLanes(song.lanes).flatMap(l=>{
        const onsets=l.clips.flatMap(clip=>{
          const range=sourceWindow(clip,0,Infinity)
          if(!range)return []
          return sourceNotes(project,l,clip)
            .filter(n=>n.step>=range.from && n.step<range.to && n.velocity>0)
            .map(n=>({at:clip.at+(n.step-clip.offset)*clip.stretch,pitch:n.pitch,v:n.velocity}))
        }).sort((a,b)=>a.at-b.at)
        if(!onsets.length)return []
        const bins=Array.from({length:8},(_,i)=>{
          const line=onsets.filter(n=>Math.floor(c.barAt(n.at)*8/song.bars)===i)
          if(!line.length)return null
          return {count:line.length,first:+c.at(line[0].at).toFixed(3),
          velocity:+(line.reduce((s,n)=>s+n.v,0)/line.length).toFixed(3),
          register:[Math.min(...line.map(n=>n.pitch)),Math.max(...line.map(n=>n.pitch))],
          strong:line.filter(n=>Math.abs(n.at-c.markers[c.barAt(n.at)].start)<.16).length}
        })
        return [{role:l.musicalRole==='melody'?'lead':l.name,source:l.source,notes:onsets.length,bins}]
      })
      return {direction, played,duration:c.duration, meter:m.beats+'/'+m.unit, quarter:m.bpm,
          lead:song.lanes.filter(l=>l.musicalRole==='melody').map(l=>l.source),
          same:sketch.bpm===project.bpm}
    })
    return {test,seconds:audio.duration,bpm:p.bpm, meter:p.rhythm.certainty>0.24?p.rhythm.meter:null,confidence:p.confidence, family:voiceFamily(p.detail)??null,
       lead:leadOptions(p,v.lead), backing:backingOptions(p,v.pad),answer:[v.answer],bass:v.bass,drums:v.drums,
       handoffs:Array.from({length:4},(_,k)=>sectionalVoice(p.detail,2*k)??null),
       clocks,tempoConsistent:clocks.every(c=>c.same)}
  })
 }`,
  },
  platform: 'browser',
  format: 'iife',
  bundle: true,
  write: false,
})
const seen = new Set(),
  results = []
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ offline: true })
  await page.route('https://local.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<input type="file">' }),
  )
  await page.goto('https://local.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  for (const r of records) {
    const path = resolve(dirname(file), r.file)
    const key = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
    assert(!seen.has(key) && !results.some((x) => x.id === r.id), 'Duplicate file or ID')
    seen.add(key)
    if (r.work) {
      assert(!seen.has('work/' + r.work), 'Repeated musical work')
      seen.add('work/' + r.work)
    }
    assert(r.id && r.genre && r.lead?.length && Array.isArray(r.lead))
    await page.locator('input').setInputFiles(path)
    const measurements = await page.evaluate(() => window.audit())
    const checks = measurements.map((m) => {
      const pulse = r.bpm == null ? null : m.bpm != null && Math.abs(m.bpm - r.bpm) <= 2
      const meter = r.meter == null ? null : m.meter === r.meter
      const seconds =
        r.bpm && r.meter ? ((r.meter === '6/8' ? 2 : r.meter === '3/4' ? 3 : 4) * 16 * 60) / r.bpm : null
      const arranged = m.clocks.every(
        (c) =>
          (!r.meter || c.meter === r.meter) &&
          (!seconds || Math.abs(c.duration - seconds) / seconds <= Math.max(0.02, 2 / r.bpm)),
      )
      const family = r.family ? m.family === r.family : null
      const role = (key) => (r[key]?.length ? r[key].includes(m[key][0]) : null)
      const directions = Object.fromEntries(
        m.clocks.map((clock) => [
          clock.direction,
          Object.fromEntries(
            [
              ['lead', 'lead'],
              ['backing', 'Harmony'],
              ['answer', 'Response'],
              ['texture', 'Pulse'],
            ].map(([key, name]) => [
              key,
              r[key]?.length ? clock.played.some((l) => l.role === name && r[key].includes(l.source)) : null,
            ]),
          ),
        ]),
      )
      return {
        ...m,
        pulse,
        meterOK: meter,
        familyOK: family,
        lead1: role('lead'),
        backing1: role('backing'),
        answer1: role('answer'),
        performed: directions.balanced,
        directions,
        arranged,
        pass: pulse !== false && meter !== false && family !== false && m.tempoConsistent && arranged,
      }
    })
    const top = (role, n) =>
      r[role]?.length ? checks[0][role].slice(0, n).some((v) => r[role].includes(v)) : null
    results.push({
      id: r.id,
      genre: r.genre,
      work: r.work,
      lineage: r.lineage ?? null,
      hash: key,
      checks,
      lead1: top('lead', 1),
      lead2: top('lead', 2),
      backing1: top('backing', 1),
      backing2: top('backing', 2),
      answer1: top('answer', 1),
      stable: r.stable !== false,
    })
    console.log(
      r.id,
      checks[0].lead,
      checks[0].backing,
      'failed variants',
      checks.filter((x) => !x.pass).map((x) => x.test),
    )
  }
} finally {
  await browser.close()
}
const count = (a) => ({ hits: a.filter(Boolean).length, total: a.filter((v) => v != null).length })
const summary = Object.fromEntries(
  ['lead1', 'lead2', 'backing1', 'backing2', 'answer1'].map((k) => [k, count(results.map((r) => r[k]))]),
)
summary.arranged = count(results.filter((r) => r.stable).flatMap((r) => r.checks.map((m) => m.arranged)))
summary.fixed = count(results.filter((r) => r.stable).flatMap((r) => r.checks.map((x) => x.pass)))
const perturbations = results
  .filter((r) => single || r.stable)
  .flatMap((r) =>
    r.checks.filter((m) =>
      ['whole', 'mono', 'quiet', 'narrow', 'swapped', 'padded', 'trim1'].includes(m.test),
    ),
  )
for (const k of ['lead1', 'backing1', 'answer1', 'pulse', 'meterOK', 'familyOK'])
  summary['variants_' + k] = count(perturbations.map((m) => m[k]))
// Missing labels are unscored. A missing prediction on a labelled example
// is a miss. All joint counts must check the same rendered clock.
const clockMatch = (m) =>
  m.pulse == null || m.meterOK == null ? null : m.pulse && m.meterOK && m.tempoConsistent && m.arranged
const joint = (m, lead, backing) => {
  const clock = clockMatch(m)
  return clock == null || lead == null || backing == null ? null : clock && lead && backing
}
const firstChoice = (m) => joint(m, m.lead1, m.backing1)
summary.combined = count(perturbations.map(firstChoice))
for (const role of ['lead', 'backing', 'texture', 'answer']) {
  summary['played_' + role] = count(perturbations.map((m) => m.performed[role]))
}
summary.scoredPerformance = count(perturbations.map((m) => joint(m, m.performed.lead, m.performed.backing)))
// Report optional roles only where they were labelled. Omitting a reply
// in the sparse arrangement may be deliberate, so show each direction.
const whole = results.map((r) => r.checks[0])
summary.shortRecordings = results.filter((r) => r.checks[0].seconds < 12).map((r) => r.id)
summary.unlabelled = Object.fromEntries(
  ['bpm', 'meter', 'family', 'lead', 'backing', 'answer', 'texture'].map((key) => [
    key,
    records.filter((r) => r[key] == null || r[key].length === 0).length,
  ]),
)
// Repeated exports of the same arrangement are not independent songs.
const lineages = [...new Set(results.map((r) => r.lineage).filter(Boolean))]
summary.lineages = lineages.map((lineage) => {
  const family = results.filter((r) => r.lineage === lineage).map((r) => r.checks[0])
  return {
    lineage,
    combined: count(family.map(firstChoice)),
  }
})
summary.clockAndVoices = { both: 0, clockOnly: 0, voicesOnly: 0, neither: 0 }
for (const m of whole) {
  const clock = clockMatch(m)
  if (clock == null || m.lead1 == null || m.backing1 == null) continue
  const voices = m.performed.lead && m.performed.backing
  summary.clockAndVoices[clock ? (voices ? 'both' : 'clockOnly') : voices ? 'voicesOnly' : 'neither']++
}
summary.directions = Object.fromEntries(
  ['balanced', 'sparse', 'driving'].map((d) => [
    d,
    Object.fromEntries(
      ['lead', 'backing', 'texture', 'answer'].map((k) => [k, count(whole.map((m) => m.directions[d]?.[k]))]),
    ),
  ]),
)
summary.unknown = {
  pulse: whole.filter((m) => m.bpm == null).length,
  meter: whole.filter((m) => !m.meter).length,
}
summary.labelledTiming = count(whole.map(clockMatch))
console.log(summary)
await mkdir('artifacts', { recursive: true })
await writeFile(
  single ? 'artifacts/reference-holdout.json' : 'artifacts/reference-recordings.json',
  JSON.stringify({ summary, results }, null, 2),
)
assert.equal(summary.fixed.hits, summary.fixed.total, 'Fixed tempo, meter, family or project clock mismatch')
if (single) {
  assert(
    records.every((r) => r.lead?.length && r.backing?.length),
    'Provide lead and accompaniment labels for each recording',
  )
  console.log('Exploratory full recordings', summary.combined.total)
  if (process.env.WIRELUDE_FULL_GATE === '1') {
    assert(
      records.every((r) => r.bpm && r.meter && r.work),
      'Missing recording metadata',
    )
    for (const [key, threshold] of [
      ['variants_pulse', 0.75],
      ['played_lead', 0.75],
      ['played_backing', 0.75],
      ['combined', 0.5],
      ['scoredPerformance', 0.5],
    ]) {
      assert(
        summary[key].total === records.length && summary[key].hits >= threshold * records.length,
        key + ' below target',
      )
    }
  }
}
if (process.env.WIRELUDE_VOICE_GATE === '1') {
  assert.equal(
    summary.scoredPerformance.hits,
    summary.scoredPerformance.total,
    'An expected instrument did not play',
  )
  for (const key of ['played_answer', 'played_texture'])
    assert.equal(summary[key].hits, summary[key].total, key + ' mismatch')
  assert(
    summary.combined.total && summary.combined.hits === summary.combined.total,
    'Leading instrument, accompaniment, tempo or meter changed on a labelled variant',
  )
  assert(summary.lead1.total && summary.lead1.hits / summary.lead1.total >= 0.9)
  assert(summary.backing1.total && summary.backing1.hits / summary.backing1.total >= 0.85)
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { gameLayout } from '../src/game-score.ts'
import { branchSet, previewPlan } from '../src/arrange.ts'
import { blendReferences, describeReference, planar } from '../src/reference-style.ts'
import { leadChord, voiceFamily } from '../src/reference-arrange.ts'
import { referenceSketch, styleFile, openStyle, restoreTake } from '../src/reference-sketch.ts'
import { ensembleMatch, passages } from '../src/reference-review.ts'
import { screen } from '../src/reference-selection.ts'
import { peakGrid, motifIndex } from '../src/reference-distance.ts'

function score() {
  const p = demoProject()
  p.production = {
    master: [],
    timeline: {
      bars: 8,
      lanes: p.tracks.map((t) => {
        const lane = makeLane(t.id)
        lane.from = t.id
        lane.clips = [makeClip(0, 128)]
        return lane
      }),
    },
  }
  return validateProject(p)
}
test('Negative instructions never execute the excluded drum or bass action', () => {
  const p = score()
  for (const s of [
    '我不想让鼓更密',
    '我不希望把鼓静音',
    '我不想把贝斯降低2dB',
    '我不想把鼓静音',
    '我不希望把贝斯降低2dB',
    '鼓更密就不好听了',
  ])
    assert.throws(() => branchSet([], p, 0, 'test', 'director', s), /保护|保留/, s)
  for (const s of ['我不想让鼓更密，贝斯降低2dB', '我不想鼓更密，只把贝斯降低2dB']) {
    const plan = previewPlan(p, s)
    assert.equal(plan.length, 1)
    assert.deepEqual(plan[0].parts, ['bass'])
    assert(plan[0].exclude?.includes('drums'))
  }
})
test('Unresolved bar, beat and time limits do not silently expand to the whole project', () => {
  const p = score()
  for (const time of [
    '尾巴',
    '在曲子快结束时',
    '快结束的时候',
    '第二段',
    '后八拍',
    '17s开始',
    '发力前的那一小段',
    '最后四拍',
    '第三段',
    '开头两拍',
    '第一段',
    '前两拍',
    '尾部',
    '快要结束时',
    '倒数3拍',
  ])
    assert.throws(() => previewPlan(p, time + '鼓更密'), /时间范围/, time)
  const [a] = previewPlan(p, '第3到5小节把鼓去掉听听')
  assert.deepEqual([a.firstBar, a.lastBar, a.mixer?.kind], [3, 5, 'mute'])
  for (const guard of ['别动', '不要动']) {
    const s = '前两小节' + guard + '，贝斯降低2dB'
    assert.equal(previewPlan(p, s)[0].firstBar, 3)
    assert(branchSet([], p, 0, 'test', 'director', s).tree.length > 1)
  }
})
test('Selected range counts active or frozen stems, not clips that start later', () => {
  const p = score()
  p.production!.timeline!.lanes = Array.from({ length: 17 }, (_, i) => {
    const l = makeLane('piano')
    l.from = 'lead'
    const c = makeClip(i ? 64 : 0, 16)
    c.localNotes = true
    c.notes = [{ step: 0, length: 3, pitch: 55 + i, velocity: 0.6 }]
    l.clips = [c]
    return l
  })
  validateProject(p)
  assert.equal(gameLayout(p, 1).layers.length, 1)
  assert.throws(() => gameLayout(p), /16/)
})
const hz = 24000
function texture() {
  const a = Float32Array.from(
    { length: hz * 5 },
    (_, i) => 0.25 * Math.sin((i * 2 * Math.PI * 330) / hz) * (1 - 0.6 * ((i % 6000) / 6000)),
  )
  const data = describeReference(planar([a], hz))
  const p = data.profile
  p.bpm = 112
  const d = p.detail!
  d.color = { brilliance: 0.6, hollow: 0.12, decay: 0.2, lowPulse: 0.65 }
  d.phrasing = {
    clarity: 0.85,
    center: 0.48,
    span: 0.38,
    motion: 0.62,
    leaps: 0.27,
    turns: 0.43,
    short: 0.36,
    burst: 0.3,
  }
  d.expression = { vibrato: 0.83, slide: 0.1, separation: 0.14, accent: 0.37, rake: 0.08 }
  d.tone = { body: 0.3, sub: 0.13, width: 0.52 }
  Object.assign(d.palette, { synth: 0.38, bass: 0.74 })
  return { ...data, profile: p, weight: 1, name: 'private.wav', id: 'a' }
}
test('Pinned instruments and performance have separate sources and survive portable replay', () => {
  const a = texture(),
    b = structuredClone(a)
  b.id = 'b'
  b.profile.detail!.expression!.vibrato = 0
  b.profile.detail!.expression!.separation = 0.84
  const target = blendReferences([a, b], { tone: 'a', groove: 'a', mood: 'a', phrasing: 'b' })
  assert.equal(voiceFamily(target.detail!), 'electronic')
  assert.equal(target.detail!.expression!.separation, 0.84)
  const file = styleFile(target, 16, 128)
  assert(!file.includes('private.wav'))
  const t = referenceSketch(openStyle(file).profile, 128, 'balanced', 16)
  assert.deepEqual(t.instruments.slice(0, 4), ['membrane', 'bass', 'lead', 'pad'])
  const project = applyEdits(demoProject(), t.edits)
  const ranges = passages(project, target)
  assert(ranges.length >= 2 && ranges.length <= 3)
  assert.equal(ensembleMatch(target, target).bass, 100)
  assert.equal(ensembleMatch(target, { ...target, detail: undefined }).bass, null)
  const voiced = leadChord([0, 4, 7, 11], [48, 52, 55, 59], 0.25, 0.9)!
  assert.deepEqual(
    voiced.map((n) => n % 12),
    [0, 4, 7, 11],
  )
  assert(voiced.every((n, i) => !i || n > voiced[i - 1]))
})
test('Saved selections replay backing repairs and old lead-only masks remain valid', () => {
  const p = texture().profile
  const masks = { balanced: 2, sparse: 0, driving: 0 }
  const f = openStyle(styleFile(p, 16, 128, { sparse: 130, driving: 131 }, masks))
  assert.equal(f.repairBacking, true)
  for (const flag of [true, undefined]) {
    const saved = { ...f, repairBacking: flag }
    assert.deepEqual(
      restoreTake(saved, 'balanced').phrases,
      referenceSketch(p, 128, 'balanced', 16, 2, !!flag).phrases,
    )
  }
})
test('The same eight onsets are screened in chords, across voices, across short handoffs and inside rolls', () => {
  const s = referenceSketch(texture().profile, 73, 'balanced')
  const song = s.edits.find((e) => e.op === 'production')!.value!.timeline!
  const pitches = [58, 63, 71, 59, 67, 70, 65, 72]
  const guard = motifIndex([pitches])
  guard.grid = peakGrid(
    pitches.flatMap((pitch) => Array.from({ length: 10 }, () => ({ chunk: 0, peaks: [pitch, 52, 48] }))),
    0.025,
    120,
  )
  const events = pitches.map((pitch, i) => ({ pitch: pitch + 3, step: 2 * i, length: 1.2, velocity: 0.7 }))
  function lane(notes: typeof events, melody = false) {
    const l = makeLane('piano', melody ? 'Pulse' : 'Harmony')
    l.from = melody ? 'lead' : 'pad'
    l.musicalRole = melody ? 'melody' : 'accompaniment'
    const c = makeClip(0, 128)
    c.localNotes = true
    c.notes = notes
    l.clips = [c]
    return l
  }
  for (const shift of [0, 0.039, 0.041, 0.08])
    for (const lead of [false, true]) {
      song.lanes = [
        lane(
          events.flatMap((n, i) => [n, { ...n, pitch: i % 2 ? 55 : 85, step: n.step + shift }]),
          lead,
        ),
      ]
      assert(screen(s, [guard]).hits.size > 0)
    }
  for (const cut of [3, 4, 5]) {
    song.lanes = [lane(events.slice(0, cut), true), lane(events.slice(cut))]
    assert(screen(s, [guard]).hits.size > 0)
  }
  song.lanes = [lane(events.slice(0, 3)), lane(events.slice(3, 6)), lane(events.slice(6))]
  assert(screen(s, [guard]).hits.size > 0)
  song.lanes = [lane(events.slice(0, 4), true)]
  assert.equal(screen(s, [guard]).independence, null)
})

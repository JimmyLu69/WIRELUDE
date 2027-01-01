import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProject } from '../src/demo.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { ExportStrips } from '../src/song-render.ts'
import { gameLayout } from '../src/game-score.ts'
import { branchSet, previewPlan } from '../src/arrange.ts'
import { blendReferences, describeReference, planar } from '../src/reference-style.ts'
import { leadChord, voiceFamily } from '../src/reference-arrange.ts'
import { referenceSketch, styleFile, openStyle, restoreTake } from '../src/reference-sketch.ts'
import { ensembleMatch, passages, compareStyles, stemMeters } from '../src/reference-review.ts'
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
  for (const shift of [0.16, 0.239, 0.241, 0.32, 0.44, 0.64]) {
    song.lanes = [lane(events.flatMap((n, i) => [n, { ...n, step: n.step + shift, pitch: i % 2 ? 49 : 84 }]))]
    assert(screen(s, [guard]).hits.size > 0, String(shift))
  }
  for (const name of ['Pulse', 'Harmony', 'arbitrary']) {
    const extra = { ...events[1], step: 82, pitch: 74 }
    song.lanes = [lane([...events.slice(0, 4), extra]), lane([...events.slice(4), extra])]
    song.lanes[0].name = name
    assert(screen(s, [guard]).hits.size > 0, name)
    song.lanes = [events.slice(0, 4), events.slice(4)].map((seq) =>
      lane(seq.flatMap((n) => [n, { ...n, pitch: 43 }])),
    )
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

test('Removing a mute needs an automation target while withdrawing an edit cancels it', () => {
  const p = score()
  for (const s of ['取消贝斯静音', '贝斯取消静音', '撤销鼓静音', '取消貝斯靜音'])
    assert.throws(() => previewPlan(p, s), /existing automation/, s)
  for (const s of ['取消刚才的指令', '鼓静音，取消', '撤销刚才的改动，鼓静音', '取消贝斯静音，算了'])
    assert.throws(() => previewPlan(p, s), /已取消这条指令/, s)
})
test('Corrections, withdrawals and protected ranges cannot create extra edits', () => {
  const p = score()
  for (const text of [
    '我没说要把鼓静音',
    '没必要把鼓静音',
    '暂时无需把鼓静音',
    '暂时无须让鼓更密',
    '可以不把鼓静音吗',
    '不太希望鼓更密',
    '没有必要让鼓更密',
    '鼓更密这个想法取消',
    '我没让你把贝斯降低2dB',
    '暂时不考虑把鼓静音',
    '先不把鼓静音',
    '先不让鼓更密',
    '贝斯先不降低2dB',
    '不建议把鼓静音',
  ]) {
    assert.throws(() => branchSet([], p, 0, 'test', 'director', text), /保护|保留/, text)
  }
  for (const text of [
    '我不是要把鼓静音，我想把贝斯降低2dB',
    '没说让鼓更密，只把贝斯降低2dB',
    '鼓先不静音，贝斯降低2dB',
  ]) {
    const plan = previewPlan(p, text)
    assert.deepEqual(
      plan.map((a) => a.parts),
      [['bass']],
    )
    assert(plan[0].exclude?.includes('drums'))
    assert(branchSet([], p, 0, 'test', 'director', text).tree.length > 1)
  }
  for (const span of ['下半段', '间奏', '前10%的部分', '第1分半开始'])
    assert.throws(() => previewPlan(p, span + '鼓更密'), /时间范围/, span)
  for (const guard of ['保持原样', '别碰'])
    assert.equal(previewPlan(p, '前两小节' + guard + '，贝斯降低2dB')[0].firstBar, 3)
  for (const [ordinal, index] of [
    ['第二', 7],
    ['第三', 6],
  ] as const) {
    const a = previewPlan(p, '倒数' + ordinal + '小节鼓更密')[0]
    assert.deepEqual([a.firstBar, a.lastBar], [index, index])
  }
})
test('Trim note intervals before the layer count, including reverse offsets', () => {
  for (const reverse of [true, false]) {
    const p = score()
    p.production!.timeline!.lanes = Array.from({ length: 17 }, (_, i) => {
      const lane = makeLane('piano')
      const c = makeClip(0, 128)
      c.reverse = reverse
      c.localNotes = true
      c.notes = [{ step: i ? 32 : reverse ? 124 : 0, pitch: 48 + i, length: 1, velocity: 0.7 }]
      lane.from = 'lead'
      lane.clips = [c]
      return lane
    })
    assert.equal(gameLayout(validateProject(p), 1).layers.length, 1)
    assert.throws(() => gameLayout(p), /16/)
  }
})
test('Mono identity, partial blend weights and short performance evidence', () => {
  const a = texture(),
    b = structuredClone(a)
  b.id = 'b'
  b.profile.bpm = 140
  b.profile.detail!.tone!.width = b.profile.width = 0
  b.profile.detail!.palette.bass = 0.2
  b.profile.rhythm!.meter = '6/8'
  a.profile.rhythm!.meter = '4/4'
  assert.equal(voiceFamily(a.profile.detail!), 'electronic')
  a.profile.detail!.tone!.width = a.profile.width = 0
  assert.equal(voiceFamily(a.profile.detail!), 'electronic')
  assert.deepEqual(blendReferences([a, b]), blendReferences([b, a]))
  const blend = blendReferences([
    { ...a, weights: { bass: 0 } },
    { ...b, weights: { bass: 1 } },
  ])
  assert.equal(blend.detail!.palette.bass, 0.2)
  assert.equal(
    blendReferences([a, b], { groove: 'a', tone: 'a', mood: 'a', bass: 'a' }).detail!.palette.bass,
    0.74,
  )
  for (const c of [a, b])
    for (const q of c.profile.detail!.backing!)
      Object.assign(q, {
        swell: c === a ? 0.18 : 0.92,
        lowGate: c === a ? 0.85 : 0.1,
        breath: c === a ? 0.8 : 0.2,
      })
  const other = structuredClone(a.profile)
  other.detail!.backing = b.profile.detail!.backing
  assert(compareStyles(a.profile, other).score < 100)
  const make = (p: typeof other) => referenceSketch(p, 1762, 'balanced', 8)
  assert.notDeepEqual(make(a.profile).phrases, make(other).phrases)
})
test('Overlapping prefixes share a strip and wake waiters if the export closes', async () => {
  const lane = makeLane('piano')
  const cache = new ExportStrips([lane])
  const read = () => cache.read(lane.id, 16, 48000)
  assert.equal(await read(), undefined)
  const waiting = read()
  const buffer = { length: 16 } as AudioBuffer
  cache.store(lane.id, buffer)
  assert.equal(await waiting, buffer)
  assert.equal(await read(), buffer)
  cache.dispose()
  await assert.rejects(read(), /closed/)
  const aborted = new ExportStrips([lane])
  await aborted.read(lane.id, 16, 48000)
  const pending = aborted.read(lane.id, 16, 48000)
  aborted.dispose()
  await assert.rejects(pending, /aborted/)
})
test('Role meters report pre-bus levels without scoring silent parts', () => {
  const m = stemMeters()
  const l = makeLane('piano')
  l.from = 'lead'
  l.musicalRole = 'accompaniment'
  m.onLane(l, {
    length: 3,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array([0.5, -0.5, 0.5]),
  } as unknown as AudioBuffer)
  assert.deepEqual(m.levels(), { drums: null, lead: null, bass: null, harmony: -6 })
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { describeReference, planar, blendReferences, type Reference } from '../src/reference-style.ts'
import { referenceSketch, styleFile, openStyle, directions, songLengths } from '../src/reference-sketch.ts'
import { compareStyles } from '../src/reference-review.ts'
import { sourceNotes } from '../src/production.ts'

// Procedural frequency probes at two step sizes. No score, MIDI or names enter the analyzer.
const probe = (wide: boolean, rate = 24000) => {
  const samples = new Float32Array(rate * 6)
  for (let i = 0; i < samples.length; i++) {
    const phase = (i / rate) * (wide ? 6 : 3)
    const k = Math.floor(phase)
    const f = 220 * 2 ** (((k * (wide ? 7 : 1)) % 13) / 12)
    const t = phase % 1
    const angle = (2 * Math.PI * f * i) / rate
    samples[i] = 0.4 * (Math.sin(angle) + 0.22 * Math.sin(3 * angle)) * Math.min(1, t * 24, (1 - t) * 7)
  }
  return describeReference(planar([samples], rate))
}
const first = probe(false),
  second = probe(true)
const refs: Reference[] = [first, second].map((v, i) => ({
  ...v,
  weight: 1,
  id: String(i),
  name: 'private' + i + '.wav',
}))
test('Audio alone yields unordered phrasing statistics and no source events', () => {
  const a = first.profile.detail!.phrasing!,
    b = second.profile.detail!.phrasing!
  assert.ok(a && b && a.leaps < b.leaps && a.motion < b.motion && a.short < b.short)
  const mixed = blendReferences(refs)
  const json = styleFile({ ...mixed, bpm: 114 }, 8, 230)
  const style = openStyle(json)
  assert(!/private|\.wav|midi|samples|waveform|notes|pitches/.test(json))
  for (const v of Object.values(style.profile.detail!.phrasing!))
    assert(typeof v === 'number' && v >= 0 && v <= 1)
  const bad = JSON.parse(json)
  bad.profile.detail.phrasing.events = [1, 2]
  assert.throws(() => openStyle(JSON.stringify(bad)), /style/)
  const pitch = referenceSketch(style.profile, 230, 'balanced').notes.lead
  assert.deepEqual(pitch, referenceSketch({ ...mixed, bpm: 114 }, 230, 'balanced').notes.lead)
  const intervals = (notes: typeof pitch) => notes.slice(1).map((n, i) => n.pitch - notes[i].pitch)
  assert.notDeepEqual(intervals(pitch), intervals(referenceSketch(style.profile, 761, 'balanced').notes.lead))
  assert.notDeepEqual(intervals(pitch), intervals(referenceSketch(style.profile, 230, 'driving').notes.lead))
})
test('Pinning phrasing changes lead writing independently of the kit and arrangement', () => {
  const a = blendReferences(refs, { tone: '0', mood: '0', groove: '0' })
  const b = blendReferences([...refs].reverse(), { tone: '0', mood: '0', groove: '0', phrasing: '1' })
  assert.deepEqual(b.detail!.phrasing, second.profile.detail!.phrasing)
  assert.deepEqual(b.detail!.color, a.detail!.color)
  const x = referenceSketch(a, 17, 'balanced'),
    y = referenceSketch(b, 17, 'balanced')
  assert.deepEqual(x.instruments, y.instruments)
  assert.deepEqual(x.notes.drums, y.notes.drums)
  assert.deepEqual(x.notes.pad, y.notes.pad)
  assert.notDeepEqual(x.notes.lead, y.notes.lead)
  assert(compareStyles(a, b).components.tone < 100)
  assert.equal(compareStyles(a, a).score, 100)
})
test('All meters, lengths and variants can be edited from a saved descriptor without the source WAV', () => {
  for (const meter of ['3/4', '4/4', '6/8'] as const)
    for (const bars of songLengths)
      for (const direction of directions) {
        const s = blendReferences(refs)
        s.rhythm!.meter = meter
        const seed = bars + direction.length
        const { profile } = openStyle(styleFile({ ...s, bpm: 118 }, bars, seed))
        const take = referenceSketch(profile, seed, direction, bars)
        const project = applyEdits(demoProject(), take.edits)
        const lanes = project.production!.timeline!.lanes
        assert(project.tracks.find((t) => t.id === 'lead')!.notes.length)
        for (const l of lanes)
          for (const c of l.clips) {
            assert.equal(c.samples.length, 0)
            assert(
              sourceNotes(project, l, c).every((n) => n.step >= 0 && n.step + n.length <= c.length + 1e-6),
            )
          }
      }
})
test('An unmetered plucked reference can breathe without a drum or bass pattern', () => {
  const s = structuredClone(first.profile)
  s.bpm = null
  s.confidence = 0
  s.bass = 0.06
  s.activity = 0.11
  s.detail!.palette.drums = 0.3
  Object.assign(s.detail!.color!, { brilliance: 0.71, lowPulse: 0.1, hollow: 0, decay: 0.25 })
  for (const direction of directions) {
    const take = referenceSketch(s, 182, direction, 8)
    assert.equal(take.notes.drums.length, 0)
    assert.equal(take.notes.bass.length, 0)
    assert.ok(take.notes.lead.length > 0)
    assert.equal(take.instruments[2], direction === 'sparse' ? 'harp' : 'guzheng')
  }
})
test('Older style profiles still reopen without new observations', () => {
  const s = structuredClone(second.profile)
  delete s.detail!.color
  delete s.detail!.phrasing
  const restored = openStyle(styleFile({ ...s, bpm: 117 }, 8, 46))
  assert(!restored.profile.detail?.color && !restored.profile.detail?.phrasing)
  assert.deepEqual(
    referenceSketch(restored.profile, 46, 'balanced').notes,
    referenceSketch({ ...s, bpm: 117 }, 46, 'balanced').notes,
  )
})
test('Stationary sine input does not invent a melody measurement', () => {
  const x = Float32Array.from({ length: 96000 }, (_, i) => 0.41 * Math.sin((2 * Math.PI * 440 * i) / 24000))
  const s = describeReference(planar([x], 24000)).profile
  assert.equal(s.detail?.phrasing, undefined)
})

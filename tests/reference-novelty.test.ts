import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { collides, motifIndex } from '../src/reference-distance.ts'
import { conflicts, leadIndex, selectTakes } from '../src/reference-selection.ts'
import { openStyle, referenceSketch, restoreTake, styleFile } from '../src/reference-sketch.ts'
import { describeReference, planar, blendReferences } from '../src/reference-style.ts'
import { compareStyles } from '../src/reference-review.ts'

// Synthetic, independent frequency steps with a louder upper line. The
// second half plays faster over two held partials. No file metadata.
const sr = 24000
const steps = [65, 68, 73, 67, 69, 76, 72, 70, 74, 69, 66, 73]
function passage(offbeat = false) {
  const pcm = new Float32Array(sr * 8)
  for (let i = 0; i < pcm.length; i++) {
    const t = i / sr,
      b = t >= 4,
      phase = b ? (t - 4) * 6 : t * 3
    const pitch = steps[Math.floor(phase) % steps.length] + (b ? 8 : 0)
    const sine = (hz: number) => Math.sin(t * 2 * Math.PI * hz)
    const env = Math.min(1, (phase % 1) * 12, (1 - (phase % 1)) * 12)
    const beat = t % 0.5,
      low = (t + (offbeat ? 0.25 : 0)) % 0.5
    pcm[i] =
      0.31 * env * sine(440 * 2 ** ((pitch - 69) / 12)) +
      (b ? 0.18 * sine(233) + 0.17 * sine(311) : 0) +
      0.27 * sine(91) * Math.exp(-18 * low) +
      0.39 * sine(3600) * Math.exp(-58 * beat)
  }
  return describeReference(planar([pcm], sr))
}
const a = passage(),
  b = passage(true)
test('Repeated and transposed notes and approximate longer contours are screened across keys', () => {
  const source = motifIndex([steps])
  assert(collides(source, motifIndex([steps.flatMap((n) => [n - 7, n - 7])])))
  const close = motifIndex([[64, 68, 72, 65, 66, 72, 69, 68]])
  assert([...close.exact].every((k) => !source.exact.has(k)))
  assert(collides(source, close))
  assert(!collides(source, motifIndex([steps.slice().reverse()])))
  assert(!collides(source, motifIndex([steps.slice(0, 5), steps.slice(5, 10)])))
  assert(a.guard?.exact.size && collides(a.guard, source), 'audio analysis should catch a known line')
})
test('Section estimates follow register, speed, sustained chords and independent bass syncopation', () => {
  assert.equal(a.profile.bpm, 120)
  assert.equal(b.profile.bpm, 120)
  const d = a.profile.detail!,
    lines = d.lines!,
    backing = d.backing!
  assert(lines[6].center > lines[1].center + 0.09)
  assert(lines[6].motion > lines[1].motion)
  assert(backing[6].layers! > backing[1].layers! + 0.18)
  const sync = (s: typeof a) => s.profile.detail!.backing!.reduce((v, x) => v + x.offbeat! / 8, 0)
  assert(sync(b) > sync(a) + 0.3)
  const refs = [a, b].map((m, i) => ({ ...m, id: String(i), name: 'x', weight: 1 }))
  const p = blendReferences(refs, { groove: '0', mood: '0', tone: '0', bass: '1' })
  assert.equal(p.detail!.backing![3].offbeat, b.profile.detail!.backing![3].offbeat)
  assert.equal(p.detail!.backing![3].layers, backing[3].layers)
  assert(compareStyles(p, a.profile).components.rhythm < 100)
})
test('Selecting a new seed excludes every supplied motif and replays each direction with no audio or indexes', () => {
  const style = { ...a.profile, bpm: 120 },
    seed = 220
  const prior = referenceSketch(style, seed, 'balanced', 16)
  const rejected = leadIndex(prior)
  assert(rejected.exact.size)
  const guards = [a.guard!, b.guard!, rejected]
  const takes = selectTakes(style, 16, seed, guards)
  assert.equal(takes.length, 3)
  assert.notEqual(takes[0].seed, seed)
  const json = styleFile(
    style,
    16,
    takes[0].seed,
    { sparse: takes[1].seed, driving: takes[2].seed },
    {
      balanced: takes[0].repairs,
      sparse: takes[1].repairs,
      driving: takes[2].repairs,
    },
  )
  assert(!/guard|exact|contour|waveform|samples|fileName|pitches|notes|midi/.test(json))
  const file = openStyle(json)
  for (const take of takes) {
    assert(!conflicts(take, guards))
    const replay = restoreTake(file, take.direction)
    assert.deepEqual(replay.phrases, take.phrases)
    const project = applyEdits(demoProject(), replay.edits)
    assert(project.production!.timeline!.lanes.every((l) => l.clips.every((c) => !c.samples.length)))
  }
  for (const bad of [{ driving: 2, sparse: -1 }, { sparse: 0, driving: 1, extra: 2 }, { sparse: 1 }]) {
    assert.throws(() => openStyle(JSON.stringify({ ...file, variants: bad })))
  }
  assert.throws(() =>
    openStyle(JSON.stringify({ ...file, profile: { ...style, detail: { ...style.detail, lines: [] } } })),
  )
})
test('An exhausted search cannot silently fall back to a rejected take', () => {
  const style = { ...a.profile, bpm: 120 }
  const guards = Array.from({ length: 18 }, (_, i) =>
    leadIndex(referenceSketch(style, (99 + Math.imul(0x9e3779b9, i)) >>> 0, 'balanced')),
  )
  assert.deepEqual(selectTakes(style, 8, 99, guards), [])
  const partial = selectTakes(style, 8, 99, guards, true)
  assert(partial.length > 0 && partial.every((t) => t.direction !== 'balanced' && !conflicts(t, guards)))
})
test('Dynamic seventh types still affect comping when a reference has a moving lead', () => {
  const style = structuredClone(a.profile)
  const d = style.detail!
  Object.assign(d.harmony, {
    seventh: 1,
    extension: 0,
    major7: 0,
    dominant7: 1,
    minor7: 0,
    rate: 0.55,
    ninth: 0,
    confidence: 0.93,
  })
  const sketch = referenceSketch(style, 420, 'balanced')
  const pad = sketch.notes.pad
  for (const step of [0, 16, 32, 48]) {
    const notes = pad.filter((n) => n.step === step)
    assert.equal(notes.length, 4)
    assert.deepEqual(
      notes.map((n) => (n.pitch - notes[0].pitch) % 12),
      [0, 4, 7, 10],
    )
  }
})

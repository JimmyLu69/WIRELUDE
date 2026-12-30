import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHandler } from '../server/api.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { applyEdits, validateProject } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { addVersion, mergeVersion, type Version } from '../src/versions.ts'
import { designSound } from '../src/design.ts'
import { alignPhase, inspectSignal } from '../src/production-fx.ts'
import { phrased } from '../src/players.ts'
import {
  initialSong,
  makeClip,
  makeLane,
  splitClip,
  compTake,
  productionSamples,
  productionSchema,
  laneOrder,
} from '../src/production.ts'
import { openStore } from '../server/store.ts'
import { versions } from '../server/versions.ts'
const project = () => {
  const p = demoProject()
  p.production = { master: [], timeline: initialSong(p) }
  p.production.timeline!.lanes.push(makeLane('guitar'))
  return validateProject(p)
}
test('Production is additive, validates timeline, tempo, graph references and clip ids', () => {
  const old = demoProject()
  assert.deepEqual(validateProject(old), old)
  const p = project(),
    prod = p.production!,
    t = prod.timeline!
  const a = t.lanes[0],
    b = makeLane('group'),
    c = makeLane('group')
  t.lanes.unshift(b, c)
  a.parent = b.id
  b.send = c.id
  assert.deepEqual(
    laneOrder(t.lanes)
      .filter((x) => x !== t.lanes[3])
      .map((x) => x.id),
    [a.id, b.id, c.id],
  )
  c.parent = b.id
  assert.throws(() => productionSchema.parse(prod), /Circular/)
  delete c.parent
  a.chain.push({ kind: 'sidechain', key: b.id, amount: 0.6 })
  assert.throws(() => productionSchema.parse(prod), /Circular/)
  a.chain[0].key = 'absent'
  assert.throws(() => productionSchema.parse(prod), /Missing/)
  a.chain = []
  a.clips.push(a.clips[0])
  assert.throws(() => validateProject(p), /Duplicate/)
  a.clips.pop()
  t.bars = 100
  assert.throws(() => applyEdits({ ...p, bpm: 120 }, [{ op: 'project', bpm: 60 }]), /minutes/)
  t.bars = 8
  assert.throws(() => validateProject(p), /exceeds/)
})
test('Production locks protect contents, replacement, removal and unlock across batches', () => {
  const p = project(),
    prod = p.production!
  prod.timeline!.lanes[0].locked = true
  const value = structuredClone(prod)
  value.timeline!.lanes[0].locked = false
  const edits = [{ op: 'production', value }]
  assert.throws(() => applyEdits(p, edits), /locks/)
  assert.throws(() => applyEdits(p, [{ op: 'production', value: null }]), /locks|locked/)
  assert.doesNotThrow(() => applyEdits(p, edits, { allowLocks: true }))
  value.timeline!.lanes[0].pan = 0.4
  assert.throws(() => applyEdits(p, edits, { allowLocks: true }), /locked/)
})
test('Slicing preserves forward and reverse offsets. Region comping preserves neighbours and assets', () => {
  const clip = { ...makeClip(4, 20), offset: 2, stretch: 2, samples: ['original', 'alternate'] }
  assert.equal(splitClip(clip, 10)[1].offset, 5)
  assert.equal(splitClip({ ...clip, reverse: true }, 10)[0].offset, 9)
  const cut = compTake(clip, 9, 17, 1)
  assert.deepEqual(
    cut.map((c) => [c.at, c.length, c.take, c.offset]),
    [
      [4, 5, 0, 2],
      [9, 8, 1, 4.5],
      [17, 7, 0, 8.5],
    ],
  )
  assert.equal(new Set(cut.map((c) => c.id)).size, 3)
  assert.throws(() => compTake(clip, 5, 7, 5))
  const p = project(),
    l = p.production!.timeline!.lanes[1]
  l.clips = cut
  l.frozen = 'cached'
  l.releaseSample = 'keys'
  assert.deepEqual([...new Set(productionSamples(p))], ['original', 'alternate', 'cached', 'keys'])
})
test('Sound designer maps Chinese and English instructions and updates one existing voice', () => {
  let p = demoProject()
  for (const [prompt, kind] of [
    ['温暖宽广的长音', 'oscillator'],
    ['bright bell', 'fmSynth'],
    ['dry guitar', 'karplusStrong'],
  ]) {
    p = applyEdits(p, designSound(p, 'lead', prompt))
    assert.equal(p.patch!.nodes.filter((n) => n.id.startsWith('tone_')).length, 3)
    assert.ok(p.patch!.nodes.some((n) => n.kind === kind))
  }
  p.tracks[2].locked = true
  assert.throws(() => designSound(p, 'lead', 'warm'), /locked/)
})
test('Performance phrasing is repeatable and resolves chord strum order', () => {
  const lane = makeLane('guitar')
  lane.style = 'strum'
  const notes = [64, 60, 67].map((pitch) => ({ pitch, step: 0, length: 2, velocity: 0.8 }))
  const a = phrased(notes, lane, 0.125)
  assert.deepEqual(
    a.map((n) => n.t),
    [0, 0.017, 0.034],
  )
  lane.human = 0.7
  const b = phrased(notes, lane, 0.125)
  assert.notDeepEqual(a, b)
  assert.deepEqual(b, phrased(notes, lane, 0.125))
})
test('Phase alignment detects polarity and time offset, diagnostics locate first non-finite or full-scale sample', () => {
  const ref = new Float32Array(5000),
    x = ref.slice()
  ref[30] = 1
  x[110] = -0.55
  const a = alignPhase(ref, x, 8000)
  assert.ok(a.invert && a.correlation > 0.99)
  assert.equal(a.delay, -10)
  x[70] = NaN
  const d = inspectSignal('channel', {
    getChannelData: (n: number) => (n ? ref : x),
    numberOfChannels: 2,
    sampleRate: 8000,
  } as AudioBuffer)
  assert.equal(d.clipped, 1)
  assert.equal(d.invalid, 1)
  assert.equal(d.firstSeconds, 30 / 8000)
})
test('Merge is atomic and accepts edits to independent tracks and independent controls', () => {
  const p = project(),
    a = structuredClone(p),
    b = structuredClone(p)
  a.production!.timeline!.lanes[0].volume = 0.37
  a.production!.timeline!.lanes[1].style = 'pick'
  b.production!.timeline!.lanes[1].pan = -0.3
  let m = mergeVersion(p, a, b)
  assert.deepEqual(m.conflicts, [])
  const out = applyEdits(b, m.edits).production!.timeline!.lanes
  assert.equal(out[0].volume, 0.37)
  assert.equal(out[1].style, 'pick')
  assert.equal(out[1].pan, -0.3)
  b.production!.timeline!.lanes[0].volume = 0.65
  a.bpm = 123
  m = mergeVersion(p, a, b)
  assert.match(m.conflicts.join(), /volume/)
  assert.deepEqual(m.edits, [])
})
test('Clip region edits detach inherited notes, clear to silence and reject out-of-range or protected edits', () => {
  const p = project()
  const lane = p.production!.timeline!.lanes[1]
  lane.from = 'lead'
  const c = makeClip(0, 128)
  lane.clips = [c]
  const e = { op: 'region', lane: lane.id, clip: c.id, from: 0, to: 128, notes: [] }
  const get = (q: typeof p) => q.production!.timeline!.lanes[1].clips[0]
  const empty = get(applyEdits(p, [e]))
  assert.equal(empty.localNotes, true)
  assert.deepEqual(empty.notes, [])
  const cut = get(applyEdits(p, [{ ...e, to: 16 }]))
  assert.deepEqual(
    cut.notes.map((n) => n.step),
    p.tracks[2].notes
      .filter((n) => n.step >= 16)
      .map((n) => n.step)
      .sort((a, b) => a - b),
  )
  assert.throws(
    () => applyEdits(p, [{ ...e, to: 1, notes: [{ pitch: 48, step: 1, velocity: 0.5, length: 1 }] }]),
    /range/,
  )
  lane.locked = true
  assert.throws(() => applyEdits(p, [e]), /unlocked/)
})
test('Parallel CLI proposals are studio-only, tolerate one failed agent, and preserve pending work', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'wl-parallel-'))
  const server = createServer(
    createHandler(d, undefined, {
      async getHarnesses() {
        return {}
      },
      async askHarness({ provider }) {
        if (provider === 'codex') throw Error('offline')
        return { label: 'Test', edits: [{ op: 'track', track: 'bass', set: { volume: 0.35 } }] }
      },
    }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    rmSync(d, { recursive: true, force: true })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('Invalid test port')
  const origin = 'http://127.0.0.1:' + addr.port
  const state = async () => await (await fetch(origin + '/api/session')).json()
  const post = (path: string, body: unknown, studio = false) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(studio ? { 'X-Wirelude': 'studio', origin } : {}) },
      body: JSON.stringify(body),
    })
  await post('action', {
    type: 'propose',
    edits: [{ op: 'track', track: 'bass', set: { volume: 0.55 } }],
    revision: (await state()).revision,
  })
  const s = await state()
  assert.ok(s.draft)
  const input = { revision: s.revision, prompt: 'control', track: 'bass' }
  assert.equal((await post('branches', input)).status, 403)
  const { branches } = await (await post('branches', input, true)).json()
  assert.match(branches[0].error, /offline/)
  assert.equal(branches[1].version.author, 'claude')
  assert.deepEqual(await state(), s)
})
test('Independent agent snapshots persist without revision writes and reject stale saves', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'wl-snap-'))
  t.after(() => rmSync(d, { recursive: true, force: true }))
  const history = versions(d),
    store = openStore(d),
    s = store.read()
  const edit = {
    action: 'save',
    revision: s.revision,
    author: 'A',
    label: 'Test',
    edits: [{ op: 'track', track: 'pad', set: { volume: 0.21 } }],
  }
  const a = history.handle(edit, s) as Version
  const b = history.handle(
    { ...edit, author: 'B', edits: [{ op: 'track', track: 'bass', set: { pan: 0.2 } }] },
    s,
  ) as Version
  assert.equal(a.parent, b.parent)
  assert.equal(store.read().revision, s.revision)
  assert.throws(() => history.handle({ ...edit, revision: s.revision + 1 }, s), /Stale/)
  assert.equal(versions(d).list().length, 3)
  let tree: Version[] = []
  for (let i = 0; i < 80; i++)
    tree = addVersion(tree, s.project, {
      parent: tree.at(-1)?.id,
      revision: i,
      auto: true,
      author: 'A',
      label: 'Test',
    })
  assert.equal(tree.length, 48)
  assert.ok(tree.every((v) => !v.parent || tree.some((u) => u.id === v.parent)))
})

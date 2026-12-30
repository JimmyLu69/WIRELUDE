import assert from 'node:assert/strict'
import test from 'node:test'
import { writeMidi } from 'midi-file'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import { harmonicNode } from '../src/harmony.ts'
import { clickMeter, clickSamples, clickTiming } from '../src/metronome.ts'
import { makeNode, patchSchema } from '../src/patch.ts'
import { selectSong, songClock, sourceMap, stemFile, stemPlan } from '../src/songClock.ts'
import { readPlaylist, readSongMidi } from '../src/songFiles.ts'
import type { Patch } from '../src/patchTypes.ts'

const bytes = Uint8Array.from(
  writeMidi({
    header: { format: 1, numTracks: 2, ticksPerBeat: 480 },
    tracks: [
      [
        { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: 500000 },
        {
          type: 'timeSignature',
          deltaTime: 0,
          numerator: 4,
          denominator: 4,
          metronome: 24,
          thirtyseconds: 8,
        },
        { type: 'keySignature', deltaTime: 0, key: -2, scale: 1 },
        { type: 'setTempo', deltaTime: 1440, microsecondsPerBeat: 400000 },
      ],
      [{ type: 'setTempo', deltaTime: 480, microsecondsPerBeat: 1000000 }],
    ],
  }),
)
function fixture() {
  const leader = makeNode('controllingSong', 'leader', 0, 0, { clock: 1, scene: 1, bars: 1, groupLevel: 0.6 })
  leader.songs = { 1: readSongMidi(bytes, 'Map') }
  const follower = makeNode('followingSong', 'other', 0, 240, { trim: 25 })
  const patch: Patch = { nodes: [leader, follower], bars: 1, cables: [] }
  return { leader, follower, patch }
}

test('MIDI merges PPQ tracks, preserves fractional timing through changes, seeks and wraps', () => {
  const { leader, patch } = fixture()
  const song = leader.songs![1]
  assert.deepEqual(song.tempo, [
    [0, 120],
    [1, 60],
    [3, 150],
  ])
  assert.deepEqual(song.harmony, { root: 7, mode: 'Minor' })
  const clock = songClock(patch)!
  assert.equal(clock.at(4), 0.5)
  assert.equal(clock.at(8), 1.5)
  assert.equal(clock.duration, 2.9)
  assert.equal(clock.bpm(4), 60)
  assert.equal(clock.bpm(12), 150)
  for (const s of [-17, -1, 0, 0.25, 3.95, 4, 5, 7.1, 11, 12, 15, 16, 17, 33, 256])
    assert.ok(Math.abs(clock.step(clock.at(s)) - s) < 1e-9)
  leader.params.speed = 2
  const twice = songClock(patch)!
  assert.equal(twice.duration, 1.45)
  assert.equal(twice.bpm(4), 120)
  assert.equal(twice.at(5), 0.375)
  leader.params.clock = 0
  assert.equal(songClock(patch), undefined)
})

test('Song start, negative pre-roll, trim, squared group volume and file loops follow the same clock', () => {
  const { patch, leader, follower } = fixture()
  leader.params.beatOffset = -1
  assert.equal(sourceMap(leader, patch).start, -0.5)
  leader.params.cue = 2
  assert.equal(sourceMap(leader, patch).start, 0.5)
  leader.params.speed = 0.5
  leader.params.loop = 1
  patch.bars = 3
  const clock = songClock(patch)!
  assert.ok(Math.abs(clock.at(20) - 7.6) < 1e-9)
  const stem = stemPlan(follower, patch, 137, 20)!
  assert.equal(stem.start, 0.525)
  assert.equal(stem.gain, 0.36)
  assert.ok(Math.abs(stem.phase - 1) < 1e-9)
  leader.params.mute = 1
  assert.equal(stemPlan(leader, patch, 137, 20), undefined)
  assert.deepEqual(stemPlan(follower, patch, 137, 20), stem)
  leader.params.play = 0
  assert.equal(stemPlan(follower, patch, 137, 20), undefined)
  assert.equal(songClock(patch), undefined)
  leader.params.play = 1
  leader.params.speed = 0
  assert.equal(stemPlan(follower, patch, 137, 0), undefined)
})

test('Monitor metronome follows the actual mapped beats, including a nonzero seek and stop', () => {
  const { patch } = fixture()
  const meter = clickMeter(133, patch)
  const timing = clickTiming(meter, 48000, 4, 12)
  assert.equal(timing.duration, 2)
  assert.equal(timing.offset, 0.5)
  const signal = new Float32Array(timing.frames)
  clickSamples(signal, 48000, 4, true, meter)
  const attacks = Array.from({ length: 29 }, (_, i) =>
    signal.subarray(i * 4800, (i + 1) * 4800).some((v) => Math.abs(v) > 0.15) ? i : null,
  ).filter((i) => i != null)
  assert.deepEqual(attacks, [0, 5, 15, 25])
})

const files = [
  new File(
    [
      JSON.stringify({
        followsongs: ['other'],
        songs: [
          {
            name: 'First',
            midi: 'data/clock.mid',
            wavs: ['data/one.wav', 'two.wav', 'three.wav'],
            keyroot: 'Eb',
            keytype: 'dorian',
            beatoffset: 1,
          },
          { name: 'Second', midi: 'clock.mid', wavs: ['two.wav'], keyroot: 'X' },
          {
            name: 'Third',
            midi: 'clock.mid',
            wavs: ['three.wav', 'one.wav'],
            keyroot: 'F#',
            keytype: 'minor',
          },
        ],
      }),
    ],
    'list.json',
  ),
  new File([bytes], 'clock.mid'),
  ...['one', 'two', 'three'].map((name) => new File(['test'], name + '.wav')),
]
test('Playlist import binds named stems, routes new followers, and scene changes propagate key, files, offset and meter', async () => {
  const { patch, leader } = fixture()
  patch.nodes.push(makeNode('output', 'out', 220, 0))
  patch.cables.push({ from: 'leader', to: 'out', port: 'audio' })
  let registrations = 0
  const result = await readPlaylist(files, patch, leader, async (f) => {
    registrations++
    return { id: f.name.split('.')[0], duration: 2.9 }
  })
  assert.equal(registrations, 3)
  assert.equal(result.added, 1)
  const first = patchSchema.parse(result.patch)
  assert.equal(first.nodes[0].params.beatOffset, 1)
  assert.equal(first.nodes[0].params.from, 1)
  assert.equal(stemFile(first.nodes[1], first), 'two')
  assert.equal(stemFile(first.nodes[3], first), 'three')
  assert.ok(first.cables.some((c) => c.from === first.nodes[3].id && c.to === 'out'))
  assert.deepEqual(first.harmony, { root: 3, mode: 'Dorian' })
  assert.equal(harmonicNode(makeNode('scale', 'scale', 0, 0), first).params.root, 3)
  const second = selectSong(first, 'leader', 2)
  assert.deepEqual(second.harmony, first.harmony)
  assert.equal(stemFile(second.nodes[1], second), undefined)
  assert.equal(second.nodes[0].params.beatOffset, 0)
  const third = applyEdits({ ...demoProject(), patch: second }, [
    { op: 'module', id: 'leader', set: { scene: 3 } },
  ]).patch!
  assert.deepEqual(third.harmony, { root: 6, mode: 'Minor' })
  assert.equal(stemFile(third.nodes[1], third), 'one')
  assert.equal(first.nodes[0].params.scene, 1)
  assert.equal(patch.nodes.length, 3)
})
test('Playlist rejects missing audio before registration, and patch validation rejects invalid maps', async () => {
  const { leader, patch } = fixture()
  await assert.rejects(
    readPlaylist(files.slice(0, -1), patch, leader, async () => assert.fail('unexpected store')),
    /three.wav/,
  )
  await assert.rejects(
    readPlaylist([...files, files[2]], patch, leader, async () => assert.fail('unexpected store')),
    /one.wav/,
  )
  leader.songs![1].tempo = [
    [0, 120],
    [4, 60],
    [2, 80],
  ]
  assert.throws(() => patchSchema.parse(patch), /Tempo positions/)
  leader.songs![1].tempo = [[0, 0]]
  assert.throws(() => patchSchema.parse(patch))
})

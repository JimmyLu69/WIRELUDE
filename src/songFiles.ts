import { parseMidi } from 'midi-file'
import { z } from 'zod'
import { makeNode } from './patch.ts'
import { modes } from './harmony.ts'
import { selectSong, tempoMap } from './songClock.ts'
import type { Harmony, Patch, PatchNode, StemSong } from './patchTypes.ts'

export function readSongMidi(bytes: Uint8Array, name: string): StemSong {
  if (!bytes.length || bytes.length > 2e6) throw Error('Choose a MIDI file under 2 MB.')
  const { header, tracks } = parseMidi(bytes)
  const ticks = header.ticksPerBeat
  if (!ticks || header.format === 2) throw Error('Use a type 0 or 1 MIDI file with ticks per beat.')
  const changes = new Map<number, number>([[0, 120]])
  let harmony: Harmony | undefined,
    keyTick = Infinity,
    meterTick = Infinity
  let beats = 4,
    beatUnit = 4
  for (const track of tracks) {
    let tick = 0
    for (const event of track) {
      tick += event.deltaTime
      if (event.type === 'setTempo') {
        const bpm = 60e6 / event.microsecondsPerBeat
        if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300 || tick / ticks > 65536)
          throw Error('Use a MIDI tempo map between 30 and 300 BPM within 65536 beats.')
        changes.set(tick / ticks, bpm)
      }
      if (event.type === 'timeSignature' && tick < meterTick) {
        meterTick = tick
        beats = event.numerator
        beatUnit = event.denominator
      }
      if (event.type === 'keySignature' && tick < keyTick) {
        keyTick = tick
        harmony = {
          root: (((event.key * 7 + (event.scale ? 9 : 0)) % 12) + 12) % 12,
          mode: event.scale ? 'Minor' : 'Major',
        }
      }
    }
  }
  if (beats < 1 || beats > 12 || ![2, 4, 8, 16].includes(beatUnit)) throw Error('Unsupported MIDI meter.')
  const tempo = [...changes]
    .sort(([a], [b]) => a - b)
    .filter(([, bpm], i, all) => !i || bpm !== all[i - 1][1])
  if (tempo.length > 4096) throw Error('Use at most 4096 tempo changes per song.')
  return { name: name.slice(0, 96), tempo, beatOffset: 0, beats, beatUnit, ...(harmony && { harmony }) }
}

function songKey(root: string, type: string) {
  if (!root || root.toUpperCase() === 'X') return
  const m = /^([a-g])([#b♯♭]?)$/i.exec(root)
  const mode = modes.find((s) => s.toLowerCase() === type.toLowerCase().replace(/_/g, ' '))
  if (!m || !mode) throw Error('Unsupported song key: ' + root + ' ' + type)
  const alter = m[2] ? ('#♯'.includes(m[2]) ? 1 : -1) : 0
  const pitch = [0, 2, 4, 5, 7, 9, 11]['CDEFGAB'.indexOf(m[1].toUpperCase())]
  return { root: (12 + pitch + alter) % 12, mode }
}

const text = z.string().trim().min(1).max(512)
const playlistSchema = z.object({
  followsongs: z.array(text).max(16).optional(),
  songs: z
    .array(
      z.object({
        name: text.max(96).regex(/^[^\x00-\x1f\x7f]+$/),
        wavs: z.array(text).min(1).max(17),
        midi: z.string().max(512).optional(),
        beatoffset: z.number().finite().min(-10).max(10).default(0),
        keyroot: z.string().trim().default('X'),
        keytype: z.string().trim().default('Major'),
      }),
    )
    .min(1)
    .max(8),
})
function localFile(files: File[], name: string) {
  // Never dereference paths, URLs or the filesystem. Resolve only the explicit file selection.
  const base = name.replaceAll('\\', '/').split('/').at(-1)!.toLowerCase()
  const matches = files.filter((f) => f.name.toLowerCase() === base)
  if (!matches.length) throw Error('Also select ' + base + ' when importing the playlist.')
  if (matches.length > 1) throw Error('Choose one file named ' + base + '.')
  return matches[0]
}

export type StemAsset = { id: string; duration: number }
export async function readPlaylist(
  files: File[],
  patch: Patch,
  leader: PatchNode,
  store: (f: File) => Promise<StemAsset>,
) {
  const lists = files.filter((f) => /\.json$/i.test(f.name))
  if (lists.length !== 1 || lists[0].size > 1e6)
    throw Error('Select one playlist JSON, its MIDI files and the audio recordings together.')
  const parsed = playlistSchema.safeParse(JSON.parse((await lists[0].text()).replace(/^\uFEFF/, '')))
  if (!parsed.success)
    throw Error('Playlist: ' + parsed.error.issues[0].path.join('.') + ' · ' + parsed.error.issues[0].message)
  const list = parsed.data
  const rows = await Promise.all(
    list.songs.map(async (item) => {
      const audio = item.wavs.map((path) => localFile(files, path))
      if (audio.some((f) => !f.size || f.size > 64 * 1024 * 1024))
        throw Error('Choose nonempty recordings up to 64 MiB each.')
      const midi = item.midi && localFile(files, item.midi)
      if (midi && midi.size > 2e6) throw Error('Each MIDI file must be under 2 MB.')
      const song: StemSong = midi
        ? readSongMidi(new Uint8Array(await midi.arrayBuffer()), item.name)
        : {
            name: item.name,
            tempo: [[0, leader.params.sourceBpm]],
            beatOffset: 0,
            beats: patch.beats ?? 4,
            beatUnit: patch.beatUnit ?? 4,
          }
      song.beatOffset = item.beatoffset
      // An explicit X means leave the patch's current key alone, even if the MIDI file declares one.
      song.harmony = songKey(item.keyroot, item.keytype)
      return { song, audio }
    }),
  )
  const group = patch.nodes.filter(
    (n) => n.params.group === leader.params.group && n.kind === 'followingSong',
  )
  const members: PatchNode[] = [leader]
  for (const name of list.followsongs ?? []) {
    const matches = group.filter((n) => n.id === name || n.name === name)
    if (matches.length !== 1 || members.includes(matches[0]))
      throw Error('Choose a unique follower in this group: ' + name)
    members.push(matches[0])
  }
  for (const n of group) if (!members.includes(n)) members.push(n)
  const nodes = [...patch.nodes],
    cables = [...patch.cables]
  const routes = patch.cables.filter((c) => c.from === leader.id && !c.tap)
  const channels = Math.max(...rows.map((row) => row.audio.length))
  while (members.length < channels) {
    let index = 1
    while (nodes.some((n) => n.id === 'stem' + index)) index++
    const n = makeNode(
      'followingSong',
      'stem' + index,
      leader.x,
      Math.min(100000, leader.y + 172 * members.length),
      { group: leader.params.group },
    )
    n.name = 'Stem ' + (members.length + 1)
    nodes.push(n)
    members.push(n)
    cables.push(...routes.map((c) => ({ ...c, from: n.id })))
  }
  if (nodes.length > 128 || cables.length > 384)
    throw Error('Not enough space in this patch for the stem followers.')
  const ids = new Map<File, StemAsset>()
  for (const f of new Set(rows.flatMap((row) => row.audio))) ids.set(f, await store(f))
  const songs = { ...leader.songs }
  rows.forEach(({ song, audio }, i) => {
    const length = ids.get(audio[0])!.duration
    const quarters = tempoMap(song.tempo).beat(length) - song.beatOffset
    const bars = quarters / (((song.beats ?? 4) * 4) / (song.beatUnit ?? 4))
    song.bars = Math.max(1, Math.min(64, Math.ceil(bars - 1e-6)))
    songs[i + 1] = song
  })
  const updated = nodes.map((n) => {
    const slot = members.indexOf(n)
    if (slot < 0) return n
    const pads = { ...n.pads }
    rows.forEach(({ audio }, i) => {
      if (audio[slot]) pads[i] = ids.get(audio[slot])!.id
      else delete pads[i]
    })
    if (n !== leader) return { ...n, pads }
    return { ...leader, pads, songs, params: { ...n.params, clock: 1 } }
  })
  const next = selectSong({ ...patch, nodes: updated, cables }, leader.id, 1)
  return { patch: next, count: rows.length, added: nodes.length - patch.nodes.length }
}

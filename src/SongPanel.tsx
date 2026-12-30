import { useEffect, useMemo, useState } from 'react'
import {
  leaderFor,
  quarterNotes,
  selectSong,
  songClock,
  songFor,
  sourceMap,
  stemFile,
  stemPlan,
} from './songClock.ts'
import { readPlaylist, readSongMidi } from './songFiles.ts'
import { harmonyLabel } from './harmony.ts'
import { decodeSample, storeSample } from './samples.ts'
import type { Patch, PatchNode } from './patchTypes.ts'
import { msg } from './util.ts'

type Props = {
  node: PatchNode
  patch: Patch
  project: { bpm: number }
  playing?: boolean
  engine?: { getStep?: () => number }
}
export function StemPosition({
  node,
  patch,
  project,
  engine,
  playing,
  duration,
}: { duration: number } & Props) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    if (!playing || !engine?.getStep) {
      setStep(0)
      return
    }
    const timer = window.setInterval(() => setStep(engine.getStep!()), 50)
    return () => window.clearInterval(timer)
  }, [playing, engine])
  const leader = leaderFor(node, patch)
  if (!leader) return null
  const plan = stemPlan({ ...node, params: { ...node.params, mute: 0 } }, patch, project.bpm, step)
  if (!plan) return null
  const x = ((plan.start + plan.phase) * 320) / duration
  const beat = Math.floor(((step * (patch.beatUnit ?? 4)) / 16) % (patch.beats ?? 4))
  const width = 320 / (patch.beats ?? 4)
  return (
    <g>
      <rect x={beat * width} width={width} y="60" height="4" fill="var(--blue)" opacity=".72" />
      <line x1={x} x2={x} y1="0" y2="61" stroke="var(--ink)" strokeWidth="2" />
    </g>
  )
}

type Tools = Props & {
  set: (change: Partial<PatchNode>, label: string) => void
  save: (patch: Patch, label: string) => void
  notify: (message: string) => void
  refresh: () => void
  available: number[]
  tab: number
  choose: (tab: number) => void
}

export function SongPanel({ node, patch, save, set, notify, refresh, available, tab, choose }: Tools) {
  const [busy, working] = useState(false)
  const [shuffle, shuffleMode] = useState(false)
  const [remaining, queue] = useState<number[]>([])
  const leader = leaderFor(node, patch)
  const p = node.params
  const clock = useMemo(() => songClock(patch), [patch])
  if (!leader) return null
  const song = songFor(leader)
  const active = leader.params.scene
  if (leader !== node && leader.id !== node.id)
    return (
      <small>
        {song?.name ?? 'Stem set ' + (active ? String.fromCharCode(64 + active) : 'File')} ·{' '}
        {stemFile(node, patch) ? 'Linked' : 'No stem in this set'}
      </small>
    )

  const source = sourceMap(node, patch)
  const beat = (p.from - 1) * quarterNotes(patch) + p.cue
  function jump(delta: number) {
    const bar = quarterNotes(patch)
    const q = Math.max(0, Math.min(bar * 512 - 0.125, beat + delta))
    save(
      {
        ...patch,
        nodes: patch.nodes.map((n) =>
          n.id === node.id ? { ...n, params: { ...p, from: 1 + Math.floor(q / bar), cue: q % bar } } : n,
        ),
      },
      'Move stem cue',
    )
  }
  function useSet(scene: number) {
    if (scene) choose(scene - 1)
    if (!node.songs?.[scene]) return set({ params: { ...p, scene } }, 'Switch stem set')
    save(selectSong(patch, node.id, scene), 'Switch stem set')
  }
  function next(random: boolean) {
    if (!random || available.length < 2)
      return useSet(available[(available.indexOf(active) + 1) % available.length])
    let choices = remaining.filter((i) => i !== active && available.includes(i))
    if (!choices.length) choices = available.filter((i) => i !== active)
    const selected = choices.splice(Math.floor(Math.random() * choices.length), 1)[0]
    queue(choices)
    useSet(selected)
  }
  async function load(files: File[], single: boolean) {
    if (!files.length) return
    working(true)
    try {
      if (single) {
        const f = files[0]
        if (f.size > 2e6) throw Error('Choose a MIDI file under 2 MB.')
        const info = readSongMidi(new Uint8Array(await f.arrayBuffer()), f.name)
        info.beatOffset = p.beatOffset
        const next = {
          ...patch,
          nodes: patch.nodes.map((n) =>
            n.id === node.id
              ? { ...node, songs: { ...node.songs, [active]: info }, params: { ...p, clock: 1 } }
              : n,
          ),
        }
        save(selectSong(next, node.id, active), 'Load MIDI tempo map')
        notify(info.tempo.length + ' tempo points · ' + info.beats + '/' + info.beatUnit)
      } else {
        const ctx = new OfflineAudioContext(2, 1, 48000)
        const result = await readPlaylist(files, patch, node, async (f) => {
          const id = await storeSample(f.name, f)
          return { id, duration: (await decodeSample(ctx, id)).duration }
        })
        save(result.patch, 'Import stem playlist')
        choose(0)
        queue([])
        refresh()
        notify(result.count + ' songs · ' + result.added + ' new followers')
      }
    } catch (e) {
      notify(msg(e))
    } finally {
      working(false)
    }
  }
  return (
    <>
      <div className="pt-row">
        <button disabled={busy || !available.includes(tab + 1)} onClick={() => useSet(tab + 1)}>
          Use {String.fromCharCode(65 + tab)}
        </button>
        <button disabled={busy || !available.length} onClick={() => next(shuffle)}>
          Next
        </button>
        <button disabled={busy || available.length < 2} onClick={() => next(true)}>
          Shuffle
        </button>
      </div>
      <label>
        <input
          type="checkbox"
          checked={shuffle}
          onChange={(e) => {
            shuffleMode(e.target.checked)
            queue([])
          }}
        />{' '}
        Shuffle on Next
      </label>
      <select aria-label="Song selection" value={active} onChange={(e) => useSet(Number(e.target.value))}>
        <option value={0}>File · {node.songs?.[0]?.name ?? 'Single recording'}</option>
        {Array.from({ length: 8 }, (_, i) => i + 1)
          .filter((i) => available.includes(i) || node.songs?.[i] || active === i)
          .map((i) => (
            <option key={i} value={i}>
              {String.fromCharCode(64 + i)} · {node.songs?.[i]?.name ?? 'Stem set'}
            </option>
          ))}
      </select>
      <div className="pt-row">
        <button aria-label="Back one beat" disabled={beat <= 0} onClick={() => jump(-1)}>
          −1 beat
        </button>
        <button onClick={() => jump(-beat)}>Cue 0</button>
        <button aria-label="Forward one beat" onClick={() => jump(1)}>
          +1 beat
        </button>
      </div>
      <small>
        Start {source.start.toFixed(3)} s · {source.seconds.toFixed(3)} s region
      </small>
      {song && (
        <>
          <small>
            {song.harmony ? harmonyLabel(song.harmony) : 'Keep patch key'} · {song.beats}/{song.beatUnit} ·{' '}
            {song.tempo.length} tempo points
          </small>
          <details>
            <summary>Tempo map</summary>
            <div style={{ maxHeight: 122, overflow: 'auto', fontFamily: 'var(--mono)' }}>
              {song.tempo.map(([q, bpm]) => (
                <div key={q}>
                  {Number(q.toFixed(3))} q · {source.map.at(q).toFixed(3)} s · {Number(bpm.toFixed(2))} BPM
                </div>
              ))}
            </div>
            <button
              onClick={() => {
                const songs = { ...node.songs }
                delete songs[active]
                save(
                  { ...patch, nodes: patch.nodes.map((n) => (n.id === node.id ? { ...node, songs } : n)) },
                  'Clear song metadata',
                )
              }}
            >
              Clear map
            </button>
          </details>
        </>
      )}
      <small>
        {!p.clock
          ? 'Project tempo controls playback.'
          : clock?.id === node.id
            ? 'Song controls patch timing. One beat is a quarter note.'
            : clock
              ? 'Another leader controls patch timing.'
              : 'Song clock paused.'}
      </small>
      <label className="pt-btn">
        Read MIDI tempo
        <input
          type="file"
          hidden
          disabled={busy}
          accept=".mid,.midi"
          aria-label="Read stem tempo"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void load(files, true)
          }}
        />
      </label>
      <label className="pt-btn">
        {busy ? 'Importing…' : 'Import playlist'}
        <input
          type="file"
          hidden
          multiple
          disabled={busy}
          accept=".json,.mid,.midi,audio/*"
          aria-label="Import stem playlist"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void load(files, false)
          }}
        />
      </label>
      <small>
        Choose a playlist JSON with all local audio and MIDI files. Replaces sets from A. The first file leads
        and the rest follow. Up to 8 songs, 64 bars each.
      </small>
      <details>
        <summary>Playlist format</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {JSON.stringify(
            {
              songs: [
                {
                  name: 'Take 1',
                  wavs: ['main.wav', 'stem.wav'],
                  midi: 'tempo.mid',
                  keyroot: 'C',
                  keytype: 'major',
                  beatoffset: 0,
                },
              ],
            },
            null,
            2,
          )}
        </pre>
      </details>
    </>
  )
}

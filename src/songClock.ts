import type { Patch, PatchNode, StemSong } from './patchTypes.ts'

export const quarterNotes = (patch: Patch) => ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4)
export function leaderFor(node: PatchNode, patch: Patch) {
  return patch.nodes.find(
    (n) => n.kind === 'controllingSong' && !n.bypass && n.params.group === node.params.group,
  )
}
export function songFor(node: PatchNode) {
  return node.songs?.[node.params.scene ?? 0]
}
export function stemFile(node: PatchNode, patch: Patch) {
  const set = leaderFor(node, patch)?.params.scene ?? 0
  return set ? node.pads?.[set - 1] : node.sample
}

export function selectSong(patch: Patch, id: string, scene: number): Patch {
  const leader = patch.nodes.find((n) => n.id === id && n.kind === 'controllingSong')
  if (!leader) return patch
  const song = leader.songs?.[scene]
  const params = { ...leader.params, scene }
  if (song) {
    Object.assign(params, {
      sourceBpm: Math.round(song.tempo[0][1] * 10) / 10,
      beatOffset: song.beatOffset,
      from: 1,
      cue: 0,
      ...(song.bars ? { bars: song.bars } : {}),
    })
  }
  const conducting = leader.params.clock && !leader.bypass
  return {
    ...patch,
    ...(song?.harmony && !leader.bypass ? { harmony: song.harmony } : {}),
    ...(conducting && song?.beats ? { beats: song.beats, beatUnit: song.beatUnit ?? 4 } : {}),
    ...(conducting && song?.bars ? { bars: song.bars } : {}),
    nodes: patch.nodes.map((n) => (n === leader ? { ...leader, params } : n)),
  }
}

export function songStart(node: PatchNode, patch: Patch) {
  const p = node.params
  return (p.from - 1) * quarterNotes(patch) + (p.cue ?? 0) + (p.beatOffset ?? 0)
}

// A piecewise-linear, invertible clock. Accumulate time only at tempo boundaries,
// never per audio frame. Negative positions provide pre-roll without clipping the map.
export function tempoMap(points: StemSong['tempo']) {
  const seconds = [0]
  for (let i = 1; i < points.length; i++) {
    const [beat, bpm] = points[i - 1]
    seconds.push(seconds[i - 1] + ((points[i][0] - beat) * 60) / bpm)
  }
  function index(q: number, time = false) {
    let a = 0,
      b = points.length
    while (b - a > 1) {
      const m = (a + b) >>> 1
      if ((time ? seconds[m] : points[m][0]) <= q) a = m
      else b = m
    }
    return a
  }
  function at(beat: number) {
    const i = index(beat)
    return seconds[i] + ((beat - points[i][0]) * 60) / points[i][1]
  }
  function beat(t: number) {
    const i = index(t, true)
    return points[i][0] + ((t - seconds[i]) * points[i][1]) / 60
  }
  return { at, beat, bpm: (q: number) => points[index(q)][1] }
}

export function sourceMap(leader: PatchNode, patch: Patch) {
  const p = leader.params
  const song = songFor(leader)
  const points = song?.tempo ?? [[0, p.sourceBpm]]
  const map = tempoMap(points)
  const first = songStart(leader, patch)
  const start = map.at(first)
  const beats = p.bars * quarterNotes(patch)
  const seconds = map.at(first + beats) - start
  return { map, first, start, seconds, beats, points }
}
const wrap = (s: number, span: number) => s - Math.floor(s / span) * span

export function songClock(patch?: Patch) {
  if (!patch) return
  const leader = patch.nodes.find(
    (n) =>
      n.kind === 'controllingSong' &&
      !n.bypass &&
      n.params.clock &&
      n.params.play &&
      n.params.speed > 0 &&
      leaderFor(n, patch) === n,
  )
  if (!leader) return
  const p = leader.params
  const { first, start, beats, points, map, seconds } = sourceMap(leader, patch)
  const span = quarterNotes(patch) * (patch.bars ?? 8) * 4
  const rate = p.speed
  const songAt = (q: number) =>
    p.loop
      ? Math.floor(q / beats) * seconds + map.at(first + wrap(q, beats)) - start
      : map.at(first + q) - start
  const songBeat = (t: number) =>
    p.loop
      ? Math.floor(t / seconds) * beats + map.beat(start + wrap(t, seconds)) - first
      : map.beat(start + t) - first
  const duration = songAt(span / 4) / rate
  const at = (step: number) => Math.floor(step / span) * duration + songAt(wrap(step, span) / 4) / rate
  const step = (t: number) => Math.floor(t / duration) * span + songBeat(wrap(t, duration) * rate) * 4
  const bpm = (pos: number) => {
    const q = wrap(pos, span) / 4
    return map.bpm(first + (p.loop ? wrap(q, beats) : q)) * rate
  }
  return {
    signature: JSON.stringify([leader.id, p.scene, first, beats, points, rate, p.loop, span]),
    selection: JSON.stringify([leader.id, p.scene, stemFile(leader, patch), songFor(leader)?.name]),
    duration,
    span,
    at,
    step,
    bpm,
    id: leader.id,
  }
}
export type SongClock = NonNullable<ReturnType<typeof songClock>>

export function stemPlan(node: PatchNode, patch: Patch, bpm: number, offset: number) {
  const leader = leaderFor(node, patch)
  if (!leader?.params.play || !leader.params.speed || node.params.mute) return
  const p = leader.params
  const trim = (node.params.trim ?? 0) / 1000
  if (p.clock) {
    const source = sourceMap(leader, patch)
    const clock = songClock(patch)
    const elapsed = (clock ? clock.at(offset) : (offset * 15) / bpm) * p.speed
    if (!p.loop && elapsed >= source.seconds) return
    return {
      start: source.start + trim,
      seconds: source.seconds,
      speed: p.speed,
      phase: p.loop ? wrap(elapsed, source.seconds) : elapsed,
      loop: !!p.loop,
      gain: p.groupLevel ** 2,
    }
  }
  const bar = (quarterNotes(patch) * 60) / p.sourceBpm
  const seconds = p.bars * bar
  const speed = (bpm / p.sourceBpm) * p.speed
  const elapsed = ((offset * 15) / bpm) * speed
  if (!p.loop && elapsed >= seconds) return
  const phase = p.loop ? wrap(elapsed, seconds) : elapsed
  const start = (p.from - 1) * bar + trim + (((p.beatOffset ?? 0) + (p.cue ?? 0)) * 60) / p.sourceBpm
  return { start, seconds, speed, phase, loop: !!p.loop, gain: p.groupLevel }
}

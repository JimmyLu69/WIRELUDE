import type { OpenDeck } from './StageRoom.tsx'
import type { CuePack } from './game-score.ts'
import { nextEdge } from './deck.ts'
import { printScene, pickup, type Scene } from './scenes.ts'

type Bus = ReturnType<OpenDeck>
function voice(io: Bus, audio: AudioBuffer, at: number, loop = true) {
  const node = io.ctx.createBufferSource(),
    mix = io.ctx.createGain(),
    fader = io.ctx.createGain()
  node.buffer = audio
  node.loop = loop
  node.connect(mix).connect(fader).connect(io.out)
  io.sources.add(node)
  node.onended = () => {
    io.sources.delete(node)
    node.disconnect()
    mix.disconnect()
    fader.disconnect()
  }
  node.start(at)
  return { node, volume: mix.gain, gain: fader.gain }
}
type Loop = {
  voices: ReturnType<typeof voice>[]
  impact?: ReturnType<typeof voice>
  start: number
  anchor: number
  rate: number
  edges: number[]
  duration: number
  state: number
  hp: number
  intensity: number
  key: string
  fade: number
}
export type SceneStatus = Pick<Loop, 'state' | 'hp' | 'intensity' | 'duration'> & { phase: number }
export function liveScene(io: Bus, update: (v?: SceneStatus, waiting?: number) => void) {
  const c = io.ctx
  let active: Loop | undefined, next: Loop | undefined, timer: number | undefined
  const notify = () =>
    update(
      active && {
        state: active.state,
        hp: active.hp,
        phase: active.state !== 3 ? 0 : active.hp > 0.66 ? 1 : active.hp > 0.33 ? 2 : 3,
        intensity: active.intensity,
        duration: active.duration / active.rate,
      },
      next?.state,
    )
  function promote() {
    window.clearTimeout(timer)
    if (io.closed || !next) return
    const left = next.start - c.currentTime
    if (left > 0) {
      timer = window.setTimeout(promote, Math.max(8, 1000 * left))
      return
    }
    if (active) for (const v of active.voices) v.node.stop(next.start + next.fade + 0.04)
    active = next
    next = undefined
    notify()
  }
  function cancel() {
    window.clearTimeout(timer)
    if (!next) return
    for (const v of next.voices) v.node.stop()
    next.impact?.node.stop()
    if (active)
      for (const v of active.voices) {
        v.gain.cancelAndHoldAtTime(c.currentTime)
        v.gain.setTargetAtTime(0.82, c.currentTime, 0.008)
      }
    next = undefined
  }
  function adjust(loop: Loop, hp: number, intensity: number) {
    const drive = loop.state === 3 ? 1 - hp : 0
    const rate = 1 + 0.12 * drive,
      t = Math.max(loop.start, c.currentTime)
    loop.anchor = t - ((t - loop.anchor) * loop.rate) / rate
    loop.hp = hp
    loop.rate = rate
    loop.intensity = intensity
    loop.voices.forEach((v, i) => {
      v.node.playbackRate.setValueAtTime(rate, t)
      const gain =
        loop.state === 2 || loop.state === 3
          ? i === 0
            ? (0.08 + 0.92 * intensity) * (0.85 + 0.15 * drive)
            : 0.68 + 0.32 * intensity
          : 1
      if (t === loop.start) v.volume.setValueAtTime(gain, t)
      else v.volume.setTargetAtTime(gain, t, 0.024)
    })
  }
  return {
    dispose: () => window.clearTimeout(timer),
    play(
      pack: CuePack,
      matrix: number[][],
      state: number,
      scene: Scene,
      beat: boolean,
      hp: number,
      intensity: number,
      fade: number,
    ) {
      const key = JSON.stringify([state, scene, beat, matrix[state]])
      promote()
      if (next?.key === key) {
        adjust(next, hp, intensity)
        notify()
        return
      }
      cancel()
      if (active?.key === key) {
        adjust(active, hp, intensity)
        notify()
        return
      }
      const split = state === 2 || state === 3
      const parts = (split ? [true, false] : [true]).map((rhythm) =>
        printScene(
          pack,
          split
            ? matrix.with(
                state,
                matrix[state].map((g, i) => ((i === 0) === rhythm ? g : 0)),
              )
            : matrix,
          state,
          scene,
          beat,
        ),
      )
      const hit = active ? pickup(pack) : undefined
      const start = active
        ? nextEdge(
            c.currentTime + 0.025,
            active.anchor,
            active.duration / active.rate,
            active.edges.map((x) => x / active!.rate),
          )
        : c.currentTime + 0.045
      const voices = parts.map(({ audio }) => voice(io, audio, start))
      const impact = hit ? voice(io, hit, Math.max(start - 0.14, c.currentTime + 0.005), false) : undefined
      if (impact) impact.gain.value = 0.32
      if (active)
        for (const v of active.voices) {
          v.gain.cancelAndHoldAtTime(start)
          v.gain.linearRampToValueAtTime(0, start + fade)
        }
      for (const v of voices) {
        v.gain.setValueAtTime(0, start)
        v.gain.linearRampToValueAtTime(0.82, start + (active ? fade : 0.018))
      }
      next = {
        voices,
        impact,
        start,
        anchor: start,
        rate: 1,
        edges: parts[0].edges,
        duration: parts[0].audio.duration,
        state,
        hp,
        intensity,
        key,
        fade,
      }
      adjust(next, hp, intensity)
      notify()
      promote()
    },
  }
}

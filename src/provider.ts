import type { PatchNode, Patch, Unit } from './patchTypes.ts'
import { songClock } from './songClock.ts'
import type { Project } from './types.ts'
export const metrics = [
  'BPM / 240',
  'Seconds per beat',
  'Sample rate / 192k',
  'Measure',
  'Measure time',
  'Measure position',
  'Interval fraction',
  'Interval ms',
  'Steps per measure',
  'Swing',
  'Tempo',
  'Meter top',
  'Meter bottom',
  'Measure ms',
  'Lookahead ms',
  'Sample rate',
  'Buffer size',
  'Sample rate in kHz',
  'Buffer ms',
  'Sample ms',
  'Radians per Hz',
  'Inputs',
  'Outputs',
  'Frame count',
  'FPS',
  'Pixel ratio',
  'Scale',
  'Corner radius',
  'Zoom',
  'Mouse X',
  'Mouse Y',
  'Screen X',
  'Screen Y',
  'Epoch seconds',
  'Millisecond',
  'Second',
  'Minute',
  'Hour',
  'Day of year',
  'Day of month',
  'Day of week',
  'Week',
  'Month',
  'Year',
  'All modules',
  'Notes',
  'Synths',
  'Audio',
  'Instruments',
  'Processors',
  'Modulators',
  'Pulses',
  'Other',
  'Unknown',
  'Output sockets',
  'Cables',
  'Project loaded',
  'Version major',
  'Version minor',
  'Version patch',
]
export const intervalBeats = [
  64 * 4,
  32 * 4,
  16 * 4,
  8 * 4,
  4 * 4,
  3 * 4,
  2 * 4,
  4,
  2,
  4 / 3,
  1.5,
  1,
  2 / 3,
  0.75,
  0.5,
  1 / 3,
  0.375,
  0.25,
  1 / 6,
  0.125,
  0.0625,
]
export const intervals = [
  '64 bars',
  '32 bars',
  '16 bars',
  '8 bars',
  '4 bars',
  '3 bars',
  '2 bars',
  'Whole',
  'Half',
  'Half triplet',
  'Dotted quarter',
  'Quarter',
  'Quarter triplet',
  'Dotted eighth',
  'Eighth',
  'Eighth triplet',
  'Dotted 16th',
  '16th',
  '16th triplet',
  '32nd',
  '64th',
]
export const uiMetrics = { zoom: 1, x: 0, y: 0, screenX: 0, screenY: 0, frame: 0, fps: 0, scale: 1 }
export function readMetric(
  metric: number,
  p: Patch,
  bpm: number,
  sr: number,
  step: number,
  period: number,
  counts: number[],
  channels: number[],
  now = new Date(),
) {
  const beat = p.beats ?? 4,
    den = p.beatUnit ?? 4,
    span = (beat * 16) / den,
    bar = step / span,
    interval = intervalBeats[period] ?? 1
  const day = Math.floor(
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(now.getFullYear(), 0, 1)) /
      86400000,
  )
  const u = uiMetrics
  return (
    [
      bpm / 240,
      60 / bpm,
      sr / 192000,
      Math.floor(bar),
      bar,
      bar % 1,
      (step / (4 * interval)) % 1,
      (interval * 60000) / bpm,
      span / (4 * interval),
      p.swing ?? 0,
      bpm,
      beat,
      den,
      (span * 15000) / bpm,
      210,
      sr,
      128,
      sr / 1000,
      128000 / sr,
      1000 / sr,
      (Math.PI * 2) / sr,
      ...channels,
      u.frame,
      u.fps,
      globalThis.devicePixelRatio || 1,
      u.scale,
      5,
      u.zoom,
      u.x,
      u.y,
      u.screenX,
      u.screenY,
      now.getTime() / 1000,
      now.getMilliseconds(),
      now.getSeconds(),
      now.getMinutes(),
      now.getHours(),
      day + 1,
      now.getDate(),
      now.getDay(),
      Math.floor((day + 7 - now.getDay()) / 7),
      now.getMonth() + 1,
      now.getFullYear(),
      p.nodes.length,
      ...counts,
      p.cables.length,
      1,
      0,
      1,
      0,
    ][metric] ?? 0
  )
}
export function providerUnit(
  ctx: BaseAudioContext,
  n: PatchNode,
  project: Pick<Project, 'bpm' | 'patch'>,
  start: number,
  offset: number,
  offline: boolean,
  groups: string[],
  ports: number,
  inputs: number,
): Unit {
  const patch = project.patch!,
    p = n.params
  const categories = [
    'Note',
    'Synths',
    'Sources',
    'Sequencer',
    'Effects',
    'Modulators',
    'Pulse',
    'Other',
    'Unknown',
  ]
  const stats = categories.map(
    (g) => groups.filter((x) => (categories.includes(x) ? x : 'Other') === g).length,
  )
  stats.push(ports)
  const dt = 15 / project.bpm
  const clock = songClock(patch)
  const read = (at: number) =>
    readMetric(p.metric, patch, clock?.bpm(at) ?? project.bpm, ctx.sampleRate, at, p.period, stats, [
      inputs,
      ctx.destination.channelCount,
    ])
  const dc = ctx.createConstantSource(),
    output = ctx.createGain()
  output.gain.value = p.depth
  dc.offset.value = read(offset)
  dc.connect(output)
  dc.start()
  const tick = (t: number) =>
    dc.offset.setValueAtTime(
      read(clock ? clock.step(clock.at(offset) + t - start) : offset + (t - start) / dt),
      t,
    )
  const moving = [3, 4, 5, 6].includes(p.metric) || (clock && [0, 1, 7, 10, 13].includes(p.metric))
  const timer =
    !offline && !p.sample && !moving && p.metric >= 23 && p.metric <= 43
      ? window.setInterval(() => tick(ctx.currentTime), 40)
      : undefined
  return {
    output,
    params: { depth: output.gain },
    trigger(t) {
      if (p.sample) tick(t)
    },
    scheduleCycle(t, at) {
      if (p.sample || !moving) return
      const total = ((patch.bars ?? 8) * (patch.beats ?? 4) * 16) / (patch.beatUnit ?? 4)
      const size = Math.min(32768, Math.ceil(total * 64))
      const duration = clock ? clock.at(total) - clock.at(at) : (total - at) * dt
      const data = Float32Array.from({ length: size + 1 }, (_, i) =>
        read(clock ? clock.step(clock.at(at) + (i * duration) / size) : at + (i * (total - at)) / size),
      )
      if (total > at)
        dc.offset.setValueCurveAtTime(data, t, Math.max(1 / ctx.sampleRate, duration) * 0.999999)
    },
    dispose() {
      if (timer !== undefined) window.clearInterval(timer)
      dc.stop()
      dc.disconnect()
    },
  }
}
export function curveValue(points: { x: number; y: number }[], x: number) {
  if (!points.length) return 0
  const i = points.findIndex((p) => p.x >= x)
  const before = i <= 0 ? points.at(-1)! : points[i - 1],
    after = i === -1 ? points[0] : points[i]
  const a = before.x - (i === 0 ? 1 : 0),
    b = after.x + (i === -1 ? 1 : 0)
  return b === a ? after.y : before.y + ((after.y - before.y) * (x - a)) / (b - a)
}
export function sliderIndex(x: number, y: number, horizontal: boolean) {
  return { id: 's' + (1 + (horizontal ? y : x)), value: (horizontal ? x : 7 - y) / 7 }
}

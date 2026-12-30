import type { ModuleSpec, PatchNode, Unit } from './patchTypes'
import { cues, cueIndex, livePlayers, playerWheel } from './media-kit.ts'
import {
  attack,
  bank,
  choice,
  clip,
  control,
  decay,
  detune,
  gain,
  gate,
  level,
  random,
  release,
} from './voices-tools'

export const sampleKinds = [
  'instrumentBank',
  'sampler',
  'drumPlayer',
  'seaOfGrain',
  'samplerGrid',
  'samplePlayer',
  'sampleCanvas',
  'beats',
] as const

const region = { start: control('Start', 0, 0, 0.99, 0.001), length: control('Length', 1, 0.01, 1, 0.01) }
const root = control('Root', 60, 0, 127, 1, 'MIDI')
const first = control('First pad', 36, 0, 127, 1, 'MIDI')
const reverse = choice('Direction', ['Forward', 'Reverse'])
const loop = choice('Playback', ['Once', 'Loop'])
const speed = control('Speed', 1, 0.05, 4, 0.01, '×')
const bars = control('Bars', 1, 1, 4, 1)
const slot = (index: number) => control('Part ' + index, index, 0, 8, 1)

export const sampleVoices: Record<string, ModuleSpec> = {
  sampler: {
    name: 'Sampler',
    group: 'Synths',
    description:
      'Record a patched input or choose a local file. Set its root, gate and envelope to play it chromatically.',
    inputs: ['events'],
    modulatable: ['level', 'detune'],
    params: {
      level,
      root,
      detune,
      ...region,
      reverse,
      loop,
      attack,
      decay,
      sustain: control('Sustain', 1),
      release,
      thru: choice('Monitor input', ['Off', 'Pass through']),
      threshold: control('Record threshold', 0.02),
      tune: choice('Record pitch', ['Keep root', 'Detect root']),
    },
  },
  drumPlayer: {
    name: 'Drum Player',
    group: 'Synths',
    description:
      'Assign individual samples or divide a kit recording into hits. Trigger by drum lane, key or velocity.',
    inputs: ['events'],
    modulatable: ['level', 'detune'],
    params: {
      level,
      first,
      slices: control('Hits', 4, 1, 64, 1),
      selection: choice('Select by', ['Kit', 'Key', 'Velocity']),
      detune,
      decay,
    },
  },
  samplerGrid: {
    name: 'Sampler Grid',
    group: 'Synths',
    description:
      'Map samples or slices to ascending keys. In layered mode, columns select keys and rows select velocities.',
    inputs: ['events'],
    modulatable: ['level', 'detune'],
    params: {
      level,
      first,
      rows: control('Rows', 4, 1, 8, 1),
      cols: control('Columns', 4, 1, 8, 1),
      selection: choice('Select by', ['Keys', 'Key × velocity']),
      detune,
      reverse,
      loop,
      attack,
      release,
    },
  },
  seaOfGrain: {
    name: 'Sea of Grain',
    group: 'Synths',
    description: 'Spray overlapping grains around a scan position with seeded timing and tuning variations.',
    inputs: ['events'],
    modulatable: ['level', 'detune'],
    params: {
      level,
      root,
      detune,
      position: control('Position', 0.35),
      scatter: control('Scatter', 0.18),
      scan: control('Scan', 0.1, -1, 1),
      grain: control('Grain', 120, 15, 400, 1, 'ms'),
      density: control('Density', 24, 2, 48, 1, 'Hz'),
      spread: control('Pitch spread', 16, 0, 200, 1, 'ct'),
    },
  },
}
export const sampleSources: Record<string, ModuleSpec> = {
  samplePlayer: {
    name: 'Sample Player',
    group: 'Sources',
    description:
      'Play a recording or trigger its cue points with notes. Adjust each cue’s region, speed and release behavior.',
    params: {
      level,
      speed,
      ...region,
      reverse,
      loop: { ...loop, initial: 1 },
      mode: choice('Launch', ['Transport', 'Cue keys']),
      first: control('First cue key', 60, 0, 96, 1),
      cues: control('Cues', 1, 1, 128, 1),
      keyMode: choice('Cue mapping', ['Relative · wrap', 'Absolute MIDI 0–127']),
      thru: choice('Monitor input', ['Off', 'Pass through']),
    },
    modulatable: ['level', 'speed'],
  },
  sampleCanvas: {
    name: 'Sample Canvas',
    group: 'Sources',
    description: 'Layer recordings on eight lanes. With no clips, play four parts from a single sliced file.',
    params: { level, bars, part1: slot(1), part2: slot(2), part3: slot(3), part4: slot(4) },
    modulatable: ['level'],
  },
  beats: {
    name: 'Beats',
    group: 'Sources',
    description:
      'Layer clips and crossfade groups A and B. With no clips, blend the two halves of one recording.',
    params: { level, bars, mix: control('Crossfade', 0.5) },
    modulatable: ['level', 'mix'],
  },
}

const kit = [36, 38, 42, 46]
export function padCount(node: PatchNode) {
  const p = node.params
  return node.kind === 'drumPlayer' ? p.slices : p.rows * p.cols
}

export function padIndex(node: PatchNode, pitch: number, velocity: number) {
  const p = node.params
  const count = padCount(node)
  const key = (size: number) => (((Math.round(pitch) - p.first) % size) + size) % size
  const layer = (size: number) => Math.min(size - 1, Math.floor(clip(velocity, 0, 1) * size))
  if (node.kind === 'samplerGrid' && p.selection === 1) return layer(p.rows) * p.cols + key(p.cols)
  if (node.kind === 'drumPlayer') {
    if (p.selection === 2) return layer(count)
    const lane = kit.indexOf(pitch)
    if (p.selection === 0 && lane >= 0) return lane % count
  }
  return key(count)
}

// Inverse mapping for audition. A kit lane can shadow a chromatic MIDI note,
// so try the next wrapped copy when a key is reserved for one of the lanes.
export function padTrigger(node: PatchNode, index: number) {
  const p = node.params
  const gridLayers = node.kind === 'samplerGrid' && p.selection === 1
  const layers = gridLayers ? p.rows : node.kind === 'drumPlayer' && p.selection === 2 ? p.slices : 1
  const row = gridLayers ? Math.floor(index / p.cols) : index
  const low = layers === 1 ? 1 : Math.max(1, Math.ceil((row * 127) / layers))
  const high = layers === 1 ? 127 : Math.min(127, Math.ceil(((row + 1) * 127) / layers) - 1)
  const velocity = layers === 1 ? 0.8 : Math.round((low + high) / 2) / 127
  const first =
    node.kind === 'drumPlayer' && p.selection === 0 && index < 4
      ? kit[index]
      : p.first + (gridLayers ? index % p.cols : layers > 1 ? 0 : index)
  let pitch = first
  if (pitch > 127 || padIndex(node, pitch, velocity) !== index) {
    pitch = 0
    while (pitch < 127 && padIndex(node, pitch, velocity) !== index) pitch++
  }
  return { pitch, velocity, low, high }
}

function reversed(ctx: BaseAudioContext, input: AudioBuffer) {
  const result = ctx.createBuffer(input.numberOfChannels, input.length, input.sampleRate)
  for (let i = 0; i < input.numberOfChannels; i++) {
    const out = result.getChannelData(i)
    out.set(input.getChannelData(i))
    out.reverse()
  }
  return result
}

// Assemble the clip once, independent of the browser's timer resolution.
function canvas(ctx: BaseAudioContext, input: AudioBuffer, parts: number[], seconds: number) {
  const frames = Math.round((ctx.sampleRate * seconds) / parts.length)
  const result = ctx.createBuffer(Math.min(2, input.numberOfChannels), frames * parts.length, ctx.sampleRate)
  for (let ch = 0; ch < result.numberOfChannels; ch++) {
    const src = input.getChannelData(ch)
    const dst = result.getChannelData(ch)
    parts.forEach((part, j) => {
      if (part === 0) return
      for (let i = 0; i < frames; i++) {
        const position = ((part - 1 + i / frames) * src.length) / 8
        const k = Math.floor(position)
        const fade = Math.min(1, Math.min(i, frames - 1 - i) / (0.004 * ctx.sampleRate))
        dst[j * frames + i] =
          fade * (src[k] + (src[Math.min(src.length - 1, k + 1)] - src[k]) * (position - k))
      }
    })
  }
  return result
}

export function sampleUnit(
  ctx: BaseAudioContext,
  node: PatchNode,
  input: AudioBuffer | undefined,
  bpm: number,
  startTime: number,
  elapsed: number,
  beats: number,
  samplesById?: Map<string, AudioBuffer>,
): Unit {
  const { kind, params: p } = node
  const { output, play, unit, dc, gesture } = bank(ctx, p.level)
  const reverseCache = new WeakMap<AudioBuffer, AudioBuffer>()
  const oriented = (file?: AudioBuffer) => {
    if (!file || !p.reverse) return file
    let result = reverseCache.get(file)
    if (!result) {
      result = reversed(ctx, file)
      reverseCache.set(file, result)
    }
    return result
  }
  const buffer = oriented(input)
  const cycle = (p.bars * beats * 60) / bpm
  function captureInput(sound: Unit) {
    const returnSignal = ctx.createGain()
    if (p.thru) returnSignal.connect(output)
    return { ...sound, input: returnSignal }
  }
  if (kind === 'samplePlayer') {
    const rate = dc(p.speed, 'speed')
    const cuts = cues(node)
    const wheel = playerWheel(p.speed)
    let remote: ReturnType<typeof wheel>
    let head = 0,
      stamp = 0,
      velocity = 0,
      ratio = 1,
      strength = 1,
      deadline = Infinity
    let left = 0,
      right = buffer?.duration ?? 0,
      repeat = !!p.loop
    let current: AudioBufferSourceNode | undefined
    let parked = false
    let backwards: AudioBuffer | undefined
    const active = new Set<AudioBufferSourceNode>()
    function command(address: string, value: number) {
      if (!buffer) return
      const now = ctx.currentTime
      const seek = address === 'seek'
      if (!seek && address !== 'resume') {
        const next = wheel(address, value)
        if (!next) return
        remote = next
        if ((!current && !parked) || deadline <= now) return
      }
      if (seek) {
        head = clip(value, 0, 0.999999) * buffer.duration
        left = 0
        right = buffer.duration
        repeat = !!p.loop
        ratio = 1
        strength = 1
        deadline = Infinity
      } else {
        head += Math.max(0, now - stamp) * velocity
        const width = right - left
        head = repeat ? left + ((((head - left) % width) + width) % width) : clip(head, left, right)
      }
      stamp = now
      for (const old of active) old.stop(now)
      active.clear()
      velocity = (remote?.speed ?? p.speed) * (remote?.held ? 1 : ratio) * (p.reverse ? -1 : 1)
      parked = velocity === 0
      if (parked) return
      const src = ctx.createBufferSource()
      const back = velocity < 0
      src.buffer = back ? (backwards ??= reversed(ctx, input!)) : input!
      src.loop = repeat
      src.loopStart = back ? buffer.duration - right : left
      src.loopEnd = back ? buffer.duration - left : right
      src.playbackRate.value = Math.abs(velocity)
      const amp = gain(ctx, 0)
      amp.gain.setValueAtTime(0, now)
      amp.gain.linearRampToValueAtTime(strength, now + 0.002)
      src.connect(amp).connect(output)
      const offset = clip(
        back ? buffer.duration - head : head,
        src.loopStart,
        src.loopEnd - 1 / buffer.sampleRate,
      )
      const end = Math.min(deadline, repeat ? Infinity : now + (src.loopEnd - offset) / Math.abs(velocity))
      active.add(src)
      current = src
      play(src, now, Number.isFinite(end) ? end : undefined, offset, () => {
        active.delete(src)
        if (current === src) current = undefined
      })
    }
    function remember(
      src: AudioBufferSourceNode,
      time: number,
      speed: number,
      vol: number,
      gate: number,
      cursor: number,
    ) {
      active.add(src)
      current = src
      stamp = time
      ratio = speed
      strength = vol
      deadline = time + gate
      velocity = p.speed * speed * (p.reverse ? -1 : 1)
      head = p.reverse ? buffer!.duration - cursor : cursor
      left = p.reverse ? buffer!.duration - src.loopEnd : src.loopStart
      right = p.reverse ? buffer!.duration - src.loopStart : src.loopEnd
      repeat = src.loop
    }
    function launch(
      time: number,
      offset: number,
      span: number,
      ratio: number,
      strength: number,
      gateTime: number,
      transport = false,
    ) {
      if (!buffer) return
      const src = ctx.createBufferSource()
      src.playbackRate.value = 0
      const scale = gain(ctx, ratio)
      rate.connect(scale).connect(src.playbackRate)
      src.buffer = buffer
      src.loop = !!p.loop && (transport || Number.isFinite(gateTime))
      src.loopStart = (p.reverse ? Math.max(0, 1 - offset - span) : offset) * buffer.duration
      src.loopEnd = Math.min(buffer.duration, src.loopStart + span * buffer.duration)
      src.connect(gain(ctx, strength)).connect(output)
      const length = src.loopEnd - src.loopStart
      const cursor = transport ? elapsed * p.speed : 0
      if (length <= 0 || (!src.loop && cursor >= length)) {
        rate.disconnect(scale)
        return
      }
      const duration = Math.min(gateTime, src.loop ? Infinity : (length - cursor) / (p.speed * ratio))
      const position = src.loopStart + (cursor % length)
      remember(src, time, ratio, strength, gateTime, position)
      play(src, time, Number.isFinite(duration) ? time + duration : undefined, position, () => {
        active.delete(src)
        if (current === src && !remote?.held) current = undefined
        rate.disconnect(scale)
      })
      if (remote && time <= ctx.currentTime) command('resume', 0)
    }
    if (!p.mode) launch(startTime, p.start, Math.min(p.length, 1 - p.start), 1, 1, Infinity, true)
    const player = captureInput(
      unit((t, d, pitch, velocity, note) => {
        const cue = cuts[cueIndex(node, pitch)] ?? { start: 0, length: 1, speed: 1, gate: false }
        const offset = cue.start + (note?.wheel ?? 0) / (buffer?.duration || 1)
        if (offset >= 1) return
        launch(
          t,
          Math.max(0, offset),
          cue.length,
          cue.speed * 2 ** ((note?.bend ?? 0) / 12),
          velocity,
          cue.gate ? d : Infinity,
        )
      }),
    )
    if (!('startRendering' in ctx)) livePlayers.set(node.id, command)
    return {
      ...player,
      dispose() {
        if (livePlayers.get(node.id) === command) livePlayers.delete(node.id)
        player.dispose?.()
      },
    }
  }
  if (kind === 'sampleCanvas') {
    if (buffer) {
      const src = ctx.createBufferSource()
      src.buffer = canvas(ctx, buffer, [p.part1, p.part2, p.part3, p.part4], cycle)
      src.loop = true
      src.connect(output)
      play(src, startTime, undefined, elapsed % src.buffer.duration)
    }
    return unit()
  }
  if (kind === 'beats') {
    const blend = dc(p.mix, 'mix')
    if (buffer) {
      for (let i = 0; i < 2; i++) {
        const src = ctx.createBufferSource()
        src.buffer = buffer
        src.loop = true
        src.loopStart = (buffer.duration * i) / 2
        src.loopEnd = (buffer.duration * (i + 1)) / 2
        src.playbackRate.value = buffer.duration / (2 * cycle)
        const vol = gain(ctx, 1 - i)
        blend.connect(gain(ctx, i ? 1 : -1)).connect(vol.gain)
        src.connect(vol).connect(output)
        play(src, startTime, undefined, src.loopStart + (elapsed % cycle) * src.playbackRate.value)
      }
    }
    return unit()
  }

  const fine = dc(p.detune, 'detune')
  const rand = random(39817)
  const pads = kind === 'drumPlayer' || kind === 'samplerGrid'
  const samplerUnit = unit((time, duration, pitch, velocity, note) => {
    const index = pads ? padIndex(node, pitch, velocity) : 0
    const assigned = pads ? node.pads?.[index] : undefined
    const file = assigned ? oriented(samplesById?.get(assigned)) : buffer
    if (!file) return
    const total = file.duration
    const voice = gesture(time, duration + (p.release ?? p.decay ?? p.grain / 1000), output, note)
    const speed = p.root === undefined ? 1 : clip(2 ** ((pitch - p.root) / 12), 0.0625, 16)
    function sound(
      start: number,
      offset: number,
      length: number,
      hold: number,
      rise: number,
      tail: number,
      peak: number,
      cents = 0,
    ) {
      const src = ctx.createBufferSource()
      src.buffer = file!
      src.loop = !!p.loop
      src.loopStart = offset
      src.loopEnd = Math.min(total, offset + length)
      src.playbackRate.value = speed
      src.detune.value = cents
      fine.connect(src.detune)
      voice.cents.connect(src.detune)
      const available = length / (speed * 2 ** ((p.detune + cents) / 1200))
      const seconds = src.loop ? hold + tail : Math.min(hold + tail, available)
      tail = Math.min(tail, seconds / 2)
      const amp = gate(
        ctx,
        start,
        seconds - tail,
        peak,
        rise,
        tail,
        kind === 'sampler' ? p.decay : undefined,
        kind === 'sampler' ? p.sustain : undefined,
      )
      src.connect(amp).connect(voice.input)
      play(src, start, start + seconds, offset, () => fine.disconnect(src.detune))
    }
    if (kind === 'seaOfGrain') {
      const width = p.grain / 1000
      const count = Math.min(256, Math.ceil(duration * p.density))
      const level = velocity / Math.sqrt(Math.max(1, p.density * width))
      for (let i = 0; i < count; i++) {
        const t = ((i + (i ? rand() * 0.15 : 0)) * duration) / count
        const pos = clip(p.position + p.scan * t + p.scatter * rand(), 0, 1)
        const start = pos * Math.max(0, total - width * speed)
        sound(time + t, start, total - start, width / 2, width / 2, width / 2, level, rand() * p.spread)
      }
    } else if (kind === 'sampler') {
      sound(
        time,
        (p.reverse ? Math.max(0, 1 - p.start - p.length) : p.start) * total,
        Math.min(p.length, 1 - p.start) * total,
        duration,
        p.attack,
        p.release,
        velocity,
      )
    } else {
      const drums = kind === 'drumPlayer'
      const length = assigned ? total : total / padCount(node)
      sound(
        time,
        assigned ? 0 : index * length,
        length,
        drums ? 0.002 : duration,
        drums ? 0.001 : p.attack,
        drums ? p.decay : p.release,
        velocity,
      )
    }
  })
  return kind === 'sampler' ? captureInput(samplerUnit) : samplerUnit
}

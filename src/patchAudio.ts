import { releaseAcoustic } from './voices-acoustic.ts'
import { prepareStrings } from './voices-strings.ts'
import { createPlugin, preparePlugin } from './plugin.ts'
import { liveDetector } from './liveDetection.ts'
import { harmonicNode, overridden } from './harmony.ts'
import { createExtraAudio } from './extra-events.ts'
import { songClock, stemFile } from './songClock.ts'
import { controllerSpecs, createController } from './controllers.ts'
import { sliceUnit } from './slices.ts'
import { miscUnit } from './sections.ts'
import { audioRouterUnit } from './audioRouter.ts'
import { createHardware, hardwareSpecs } from './hardware.ts'
import { prepareEffects, createEffect, setParameterStep } from './effects.ts'
import { latencyPlan, padded } from './effects-latency.ts'
import { connectRewriteSends } from './effects-loop-control.ts'
import { createVoice, prepareAcoustic } from './voices.ts'
import { decodeSample, sampleIds } from './samples.ts'
import { clipUnit } from './clipAudio.ts'
import { midiOrigin, performanceSession } from './performanceRuntime.ts'
import { liveSource } from './types.ts'
import { noteStream, outlet, stepsFor, cableSignal, specs } from './patch.ts'
import { providerUnit } from './provider.ts'
import { prepareVinyl, vinylUnit } from './vinyl.ts'
import { modUnit } from './voices-cv.ts'
import { streamId } from './taps.ts'
import { callScript, scriptRunning, scriptDelivery, scriptSession } from './scriptHost.ts'
import { commandTimeline, switches, recordStrokes } from './commands.ts'
import { scheduledGates, sceneUnit } from './sceneAudio.ts'
import type { Command } from './patchTypes.ts'
import { returnUnit, externalCarrier, assignOutput, configureSpeakers } from './audioRouting.ts'
import type { Project, Note } from './types.ts'
import type { PatchNode, Unit, Patch } from './patchTypes.ts'

export const performanceIO: {
  input?: MediaStream
  midi?: MIDIAccess
  destination?: MIDIOutput
  meters: Map<string, AnalyserNode[]>
  outputs: Map<string, AudioNode>
} = { meters: new Map(), outputs: new Map() }
export function stopInput() {
  performanceIO.input?.getTracks().forEach((t) => t.stop())
  performanceIO.input = undefined
  window.dispatchEvent(new Event('inputchange'))
}
const prepared = new WeakMap<BaseAudioContext, Promise<void>>()
type Samples = Map<string, AudioBuffer> & { byId?: Map<string, AudioBuffer> }
export async function prepareGraph(ctx: BaseAudioContext, p: Project) {
  const samples: Samples = new Map()
  if (!p.patch) {
    releaseAcoustic(ctx, new Set())
    return samples
  }
  const gates = scheduledGates(p.patch)
  if (p.patch.nodes.some((n) => n.kind === 'karplusStrong' && n.params.engine !== 1))
    await prepareStrings(ctx)
  if (p.patch.nodes.some((n) => n.kind === 'vinylControl' && n.params.deck && (!n.bypass || gates.has(n.id))))
    await prepareVinyl(ctx)
  if (p.patch.nodes.some((n) => n.kind === 'plugin' && !n.bypass)) await preparePlugin(ctx)
  if (!prepared.has(ctx)) prepared.set(ctx, prepareEffects(ctx))
  const active = p.patch.nodes.filter((n) => !n.bypass || gates.has(n.id))
  const acoustic = active.filter((n) => n.kind === 'acoustic')
  const banks = new Set(acoustic.map((n) => n.params.instrument))
  if (acoustic.length) {
    const timeline = commandTimeline(p.patch, stepsFor(p.patch))
    for (const n of acoustic)
      for (const event of timeline.get(n.id) ?? []) if (event.key === 'instrument') banks.add(event.value)
  }
  releaseAcoustic(ctx, banks)
  const ids = [
    ...new Set(
      active.flatMap((n) => {
        if (n.kind !== 'controllingSong' && n.kind !== 'followingSong') return sampleIds(n)
        const id = stemFile(n, p.patch!)
        return id ? [id] : []
      }),
    ),
  ]
  const byId = new Map<string, AudioBuffer>()
  await Promise.all([
    prepared.get(ctx),
    ...Array.from(banks, (i) => prepareAcoustic(ctx, i)),
    ...ids.map(async (id) => {
      byId.set(id, await decodeSample(ctx, id))
    }),
  ])
  for (const n of active) if (n.sample) samples.set(n.id, byId.get(n.sample)!)
  samples.byId = byId
  return samples
}
export function panicMidi(port = performanceIO.destination) {
  if (!port) return
  try {
    ;(port as MIDIOutput & { clear?: () => void }).clear?.()
  } catch {
    /* Disconnected ports may reject queue clearing. */
  }
  for (let channel = 0; channel < 16; channel++)
    for (const control of [64, 120, 123]) {
      try {
        port.send([176 + channel, control, 0])
      } catch {
        /* Allow remaining channels to stop. */
      }
    }
}
function muteNotes() {
  const port = performanceIO.destination
  if (port) {
    try {
      ;(port as MIDIOutput & { clear?: () => void }).clear?.()
      for (let i = 0; i < 16; i++) port.send([176 + i, 123, 0])
    } catch {
      /* disconnected */
    }
  }
}
function midiNote(
  ctx: BaseAudioContext,
  n: PatchNode,
  time: number,
  duration: number,
  pitch: number,
  velocity: number,
  note?: Note,
) {
  const port = performanceIO.destination
  if (!port || port.state !== 'connected') return
  const t = performance.now() + Math.max(0, time - ctx.currentTime) * 1000
  const channel = note?.voice ?? n.params.channel - 1
  port.send([144 + channel, Math.round(pitch), Math.max(1, Math.min(127, Math.round(velocity * 127)))], t)
  port.send([128 + channel, Math.round(pitch), 0], t + duration * 1000)
}
export function buildGraph(
  ctx: BaseAudioContext,
  project: Project,
  out: AudioNode,
  samples: Samples,
  start: number,
  offset: number,
  offline = false,
  range?: [number, number],
) {
  const patch = project.patch!
  const dt = 15 / project.bpm
  const count = stepsFor(patch)
  const clock = songClock(patch)
  const at = clock?.at ?? ((step: number) => step * dt)
  const stepAt = clock?.step ?? ((time: number) => time / dt)
  const origin = at(offset)
  const timeOf = (step: number) => start + (at(step) - origin)
  const positionAt = (time: number) => stepAt(origin + Math.max(0, time - start))
  // Keep the graph, oscillators, delays and releases alive at a loop boundary.
  // Event positions stay in project coordinates while audio time never wraps.
  const from = range?.[0] ?? 0
  const until = range?.[1] ?? count
  const period = until - from
  const liveStep = () => from + ((positionAt(ctx.currentTime) - from) % period)
  const controlled = scheduledGates(patch)
  const latency = latencyPlan(patch, ctx.sampleRate)
  if (!offline) configureSpeakers(ctx, patch, controlled)
  const byId = samples.byId ?? new Map<string, AudioBuffer>()
  const units = new Map<string, Unit>()
  const dispose: (() => void)[] = []
  const makeGain = (n = 1) => {
    const g = ctx.createGain()
    g.gain.value = n
    return g
  }
  const tracks = project.tracks.map(() => makeGain())
  const master = makeGain(offline ? 1 : 0)
  if (!offline) {
    master.gain.setValueAtTime(0, start)
    master.gain.linearRampToValueAtTime(1, start + 0.012)
  }
  const meters = new Map<string, AnalyserNode[]>()
  const levels = new Map<string, AudioNode>()
  const outputs = new Map<string, AudioNode>()
  const mirrors = new Map<string, Unit[]>()
  const paramsFor = (id: string, key: string) =>
    [units.get(id), ...(mirrors.get(id) ?? [])].flatMap((u) => u?.params?.[key] ?? [])
  const permissions = new Map<string, AudioParam>()
  const spawn = (n: PatchNode): Unit => {
    const kind = n.kind
    if (kind === 'audioRouter') return audioRouterUnit(ctx, n, patch.cables)
    if (kind === 'feedback' && patch.cables.some((c) => c.from === n.id && c.tap)) return returnUnit(ctx, n)
    if (n.bypass) {
      const bypass = makeGain()
      return kind === 'output' ? {} : { input: bypass, output: bypass }
    }
    if (Object.hasOwn(controllerSpecs, kind)) return createController(ctx, n) ?? {}
    if (
      ['audioToPulse', 'noteSinger'].includes(kind) &&
      !offline &&
      patch.cables.some((c) => c.to === n.id && c.port === 'audio')
    )
      return liveDetector(ctx, n, project.bpm, keys, patch.tuning)
    if (kind === 'plugin') return createPlugin(ctx, n)
    if (kind === 'vinylControl' && n.params.deck) return vinylUnit(ctx, n, offline)
    if (kind === 'dataProvider')
      return providerUnit(
        ctx,
        n,
        range ? { ...project, patch: { ...patch, bars: (until * (patch.bars ?? 8)) / count } } : project,
        start,
        offset,
        offline,
        patch.nodes.map((n) => specs[n.kind].group),
        patch.nodes.filter((n) => outlet(n.kind)).length,
        performanceIO.input?.getAudioTracks().length ?? 0,
      )
    if (kind === 'curveLooper')
      return modUnit(
        ctx,
        n,
        project.bpm,
        start,
        offset * dt,
        ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4),
      )
    if (kind === 'vocoderCarrier' && patch.cables.some((c) => c.to === n.id && c.port === 'audio'))
      return externalCarrier(ctx, n)
    if (n.clips?.length && ['beats', 'sampleCanvas'].includes(kind))
      return clipUnit(ctx, n, byId, dt, until, clock)
    if (['trackIn', 'input', 'bus', 'output'].includes(kind)) {
      const g = makeGain(n.params.gain)
      if (kind === 'output') {
        const insert = makeGain(patch.nodes.find((v) => v.id === n.id)?.bypass ? 0 : 1)
        permissions.set(n.id, insert.gain)
        assignOutput(ctx, padded(ctx, g.connect(insert), latency.outputs.get(n.id)), master, n, offline)
      }
      if (kind === 'trackIn') tracks[n.params.track].connect(g)
      if (kind === 'input' && performanceIO.input?.active && ctx instanceof AudioContext) {
        const stream = ctx.createMediaStreamSource(performanceIO.input)
        stream.connect(g)
        dispose.push(() => stream.disconnect())
      }
      return { input: g, output: g, params: { gain: g.gain } }
    }
    if (kind === 'crossfade') {
      const input = makeGain(1 - n.params.blend),
        side = makeGain(n.params.blend),
        output = makeGain()
      input.connect(output)
      side.connect(output)
      return { input, output, side }
    }
    if (
      ['valueStream', 'waveformViewer', 'spectrum', 'lissajous', 'audioMeter', 'sampleCapturer'].includes(
        kind,
      )
    ) {
      const input = makeGain()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      if (kind === 'audioMeter') {
        // Smooth the squared signal per channel before downmixing. Inverted
        // stereo channels must not cancel in the control output.
        const square = ctx.createWaveShaper(),
          root = ctx.createWaveShaper()
        square.curve = Float32Array.from({ length: 4097 }, (_, i) => (i / 2048 - 1) ** 2)
        root.curve = Float32Array.from({ length: 8193 }, (_, i) => Math.sqrt(Math.max(0, i / 4096 - 1)))
        const pole = Math.exp(-1 / (ctx.sampleRate * (n.params.smooth ?? 0.04)))
        const smooth = ctx.createIIRFilter([1 - pole], [1, -pole])
        root.channelCountMode = 'explicit'
        root.channelCount = 1
        input.connect(square).connect(smooth).connect(root)
        levels.set(n.id, root)
        dispose.push(() => {
          square.disconnect()
          smooth.disconnect()
          root.disconnect()
        })
      }
      if (kind === 'lissajous') {
        const split = ctx.createChannelSplitter(2),
          right = ctx.createAnalyser()
        right.fftSize = 1024
        input.connect(split)
        split.connect(analyser, 0)
        split.connect(right, 1)
        meters.set(n.id, [analyser, right])
      } else {
        input.connect(analyser)
        meters.set(n.id, [analyser])
      }
      return { input, output: input }
    }
    if (Object.hasOwn(hardwareSpecs, kind))
      return offline ? {} : (createHardware(ctx, n, performanceIO.destination) ?? {})
    if (kind === 'midiOutput')
      return offline ? {} : { trigger: (t, d, p, v, note) => midiNote(ctx, n, t, d, p, v, note) }
    if (outlet(kind) === 'events' || kind === 'label') return {}
    return (
      createExtraAudio(ctx, n, samples.get(n.id), project.bpm, start, offset, patch, byId) ??
      sliceUnit(
        ctx,
        n,
        samples.get(n.id),
        project.bpm,
        start,
        offset * dt,
        ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4),
      ) ??
      miscUnit(ctx, n) ??
      createEffect(ctx, n, project.bpm, { byId, start, offset, patch }) ??
      createVoice(
        ctx,
        n,
        samples.get(n.id),
        project.bpm,
        start,
        offset,
        ((patch.beats ?? 4) * 4) / (patch.beatUnit ?? 4),
        byId,
      ) ??
      {}
    )
  }
  const performanceBus = offline ? undefined : performanceSession()
  const cleanup = () => {
    performanceBus?.dispose()
    master.disconnect()
    for (const u of units.values()) {
      u.dispose?.()
      u.output?.disconnect()
    }
    for (const f of dispose) f()
    for (const t of tracks) t.disconnect()
    if (performanceIO.outputs === outputs) {
      performanceIO.outputs.clear()
      performanceIO.meters.clear()
    }
  }
  let timer: number | undefined
  let stopped = false
  const sinks = () => [...units.entries()].filter(([, u]) => u.trigger)
  const swingInterval = patch.swingInterval ?? 1
  const shift = (s: number) =>
    s + (patch.swing ?? 0) * Math.min(s % (swingInterval * 2), swingInterval * 2 - (s % (swingInterval * 2)))
  const kinds = new Map(patch.nodes.map((n) => [n.id, n.kind]))
  // Route changes have their own fade. A smoothed index would briefly send
  // audio to every intervening destination, including unrelated outputs.
  const isRoute = (id: string, key: string) => key === 'route' && kinds.get(id) === 'audioRouter'
  function adjust(id: string, key: string, value: number, smoothing: number) {
    for (const param of paramsFor(id, key)) {
      if (isRoute(id, key)) param.setValueAtTime(value, ctx.currentTime)
      else param.setTargetAtTime(value, ctx.currentTime, smoothing)
    }
  }
  function change(c: Command, time: number) {
    if (c.key === '$enabled') permissions.get(c.target)?.setValueAtTime(c.value, time)
    else
      for (const param of paramsFor(c.target, c.key)) setParameterStep(param, c.value, time, ctx.sampleRate)
  }
  const held = new Map<string, number>()
  const watched = new Map<string, number>()
  const pitched = (id: string, e: Note) =>
    [
      'razor',
      'oscillator',
      'fmSynth',
      'acoustic',
      'instrumentBank',
      'karplusStrong',
      'additive',
      'sampler',
      'seaOfGrain',
      'plugin',
    ].includes(kinds.get(id)!)
      ? Math.min(
          127,
          Math.max(0, e.pitch + (patch.transpose ?? 0) + 12 * Math.log2((patch.tuning ?? 440) / 440)),
        )
      : e.pitch
  function trigger(id: string, e: Note, time: number, step = positionAt(time)) {
    units
      .get(id)
      ?.trigger?.(
        time,
        Math.max(
          0.005,
          clock ? at(step + Math.min(count, e.length)) - at(step) : Math.min(count, e.length) * dt,
        ),
        pitched(id, e),
        Math.min(1, e.velocity),
        e,
      )
  }
  function keys(id: string, note: Note) {
    if (stopped) return
    const origin = midiOrigin()
    const delivery = scriptDelivery.get(note)
    const notes = noteStream(project, 0, {
      id,
      note: origin ? { ...note, [liveSource]: origin } : note,
      scriptOutput: delivery?.output,
    })
    const manual =
      delivery?.held ||
      ['liveKeys', 'gridKeyboard', 'noteSinger', 'playSequencer', 'noteLooper'].includes(kinds.get(id)!)
    const release: (() => void)[] = []
    const pos = liveStep()
    release.push(recordStrokes(notes, pos, () => positionAt(ctx.currentTime), 1, manual))
    for (const n of patch.nodes)
      if (n.kind === 'script' && !n.bypass && scriptRunning(n.id)) {
        const session = scriptSession(n.id)
        for (const hit of notes.get(n.id + ':pulses') ?? []) callScript(n.id, 'on_pulse', [], pos + hit.step)
        for (const hit of notes.get(n.id + ':notes') ?? []) {
          callScript(n.id, 'on_note', [hit.pitch, Math.round(hit.velocity * 127)], pos + hit.step)
          const end = () => {
            if (!stopped && session === scriptSession(n.id))
              callScript(n.id, 'on_note', [hit.pitch, 0], liveStep())
          }
          if (manual) release.push(end)
          else window.setTimeout(end, (at(pos + hit.step + hit.length) - at(pos)) * 1000)
        }
      }
    for (const n of patch.nodes) {
      const hits = notes.get(n.id)
      if (!n.targets?.length || !hits?.length || n.bypass) continue
      if (n.kind === 'selector')
        for (const c of switches(n, Math.round(hits[0].pitch) % n.targets.length)) change(c, ctx.currentTime)
      if (n.kind === 'noteToggle') {
        held.set(n.id, (held.get(n.id) ?? 0) + 1)
        for (const c of switches(n, 1)) change(c, ctx.currentTime)
        const end = () => {
          const left = Math.max(0, (held.get(n.id) ?? 1) - 1)
          held.set(n.id, left)
          if (!left) for (const c of switches(n, 0)) change(c, ctx.currentTime)
        }
        if (manual) release.push(end)
        else window.setTimeout(end, (at(pos + hits[0].length) - at(pos)) * 1000)
      }
    }
    let sustained = false
    if (performanceBus)
      for (const [node, events] of notes) {
        if (
          events.length &&
          [
            'gridKeyboard',
            'scaleDetect',
            'chordDisplayer',
            'gridNoteDisplayer',
            'noteStream',
            'modulationVisualizer',
            'mpeSmoother',
            'mpeTweaker',
            'pitchBender',
            'unstablePitch',
            'unstableModWheel',
            'unstablePressure',
          ].includes(kinds.get(node)!)
        )
          release.push(performanceBus.observe(node, events, dt, manual))
      }
    for (const [key, u] of sinks())
      for (const e of (notes.get(key) ?? []).slice(0, 256)) {
        if (
          manual &&
          e.step === 0 &&
          u.perform &&
          [
            'pitchChorus',
            'razor',
            'oscillator',
            'fmSynth',
            'acoustic',
            'instrumentBank',
            'karplusStrong',
            'additive',
            'sampler',
            'plugin',
          ].includes(kinds.get(key)!)
        ) {
          sustained = true
          const off = u.perform({ ...e, pitch: pitched(key, e) })
          release.push(performanceBus?.gate(e, off) ?? off)
        } else
          trigger(
            key,
            e,
            clock ? timeOf(positionAt(ctx.currentTime) + e.step) : ctx.currentTime + e.step * dt,
          )
      }
    return Object.assign(() => release.forEach((fn) => fn()), { sustained })
  }
  let commandCycle = -1
  let scheduled = offset,
    currentCycle = -1,
    streams: ReturnType<typeof noteStream>
  function schedule() {
    if (stopped) return
    const now = offline ? offset : positionAt(ctx.currentTime)
    scheduled = Math.max(scheduled, stepAt(at(now) - 0.045))
    const horizon = offline ? count : stepAt(at(now) + 0.21)
    while (scheduled < horizon) {
      const cycle = Math.floor((scheduled - from) / period)
      const base = cycle * period
      const end = Math.min(horizon, base + until)
      if (cycle !== currentCycle) {
        streams = noteStream(project, cycle)
        currentCycle = cycle
        for (const u of units.values()) u.scheduleCycle?.(timeOf(scheduled), scheduled - base)
        for (const n of patch.nodes)
          for (const [key, points] of Object.entries(n.automation ?? {})) {
            const params = paramsFor(n.id, key)
            if (!params.length || !points.length) continue
            const sorted = points.toSorted((a, b) => a.step - b.step).filter((p) => p.step < until)
            const first = sorted.findLast((p) => base + p.step <= scheduled)
            const origin = timeOf(scheduled)
            for (const param of params) {
              setParameterStep(param, first?.value ?? n.params[key], origin, ctx.sampleRate)
              for (const p of sorted)
                if (base + p.step > scheduled) {
                  if (isRoute(n.id, key))
                    setParameterStep(param, p.value, timeOf(base + p.step), ctx.sampleRate)
                  else param.linearRampToValueAtTime(p.value, timeOf(base + p.step))
                }
            }
          }
      }
      if (cycle !== commandCycle) {
        commandCycle = cycle
        for (const [id, commands] of commandTimeline(patch, count, streams)) {
          const target = patch.nodes.find((n) => n.id === id)
          if (!target) continue
          const begin = timeOf(scheduled)
          for (const key of new Set(commands.map((c) => c.key))) {
            const value = key === '$enabled' ? Number(!target.bypass) : target.params[key]
            if (value != null) change({ target: id, key, value, step: 0 }, begin)
          }
          for (const c of commands) if (c.step < until) change(c, Math.max(begin, timeOf(base + c.step)))
        }
      }
      for (const [id] of sinks())
        for (const e of streams.get(id) ?? []) {
          const step = base + Math.min(count - 0.0001, shift(e.step))
          if (step >= scheduled && step < end) trigger(id, e, timeOf(step), step)
        }
      scheduled = end
    }
  }
  try {
    const timelines = commandTimeline(patch, count)
    for (const n of patch.nodes) {
      const active = controlled.has(n.id)
      const state = harmonicNode(active ? { ...n, bypass: false } : n, patch)
      let u = spawn(state)
      const events = timelines.get(n.id)
      if (
        events?.length &&
        !state.bypass &&
        outlet(n.kind) === 'audio' &&
        ![
          'plugin',
          'input',
          'audioMeter',
          'feedback',
          'looper',
          'looperRecorder',
          'looperRewriter',
          'loopStorer',
          'sampleCapturer',
          'audioToPulse',
          'noteSinger',
        ].includes(n.kind)
      )
        u = sceneUnit(
          ctx,
          state,
          u,
          events.filter(
            (c) =>
              c.step < count &&
              (!patch.harmony || n.localScale || n.kind !== 'autoTalent' || !overridden(n.kind, c.key)),
          ),
          dt,
          spawn,
          mirrors,
          clock,
        )
      if (active && n.kind === 'audioRouter' && u.input) {
        const gate = makeGain(n.bypass ? 0 : 1)
        gate.connect(u.input)
        u.input = gate
        permissions.set(n.id, gate.gain)
        dispose.push(() => gate.disconnect())
      } else if (active && u.output && n.kind !== 'output') {
        const gate = makeGain(n.bypass ? 0 : 1)
        const src = u.output
        u.output = src.connect(gate)
        permissions.set(n.id, gate.gain)
        dispose.push(() => src.disconnect())
      }
      units.set(n.id, u)
      if (u.output) outputs.set(n.id, u.output)
    }
    connectRewriteSends(ctx, patch, units)
    for (const c of patch.cables) {
      if (c.port === 'events') continue
      const origin = units.get(c.from)!
      const meterControl =
        kinds.get(c.from) === 'audioMeter' &&
        cableSignal('audioMeter', kinds.get(c.to)!, c.port) === 'control'
      const source = meterControl
        ? levels.get(c.from)
        : c.tap && origin.taps
          ? origin.taps[c.tap]
          : origin.output
      const to = units.get(c.to)!
      const mod = c.port.startsWith('@')
      const dest = mod ? to.params?.[c.port.slice(1)] : c.port === 'side' ? to.side : to.input
      if (mod && dest instanceof AudioParam && outlet(kinds.get(c.from)!) === 'events') {
        const id = streamId(c)
        const unit = units.get(id) ?? {}
        units.set(id, unit)
        const previous = unit.trigger
        const constant = ctx.createConstantSource()
        constant.offset.value = 0
        for (const param of paramsFor(c.to, c.port.slice(1))) constant.connect(param)
        constant.start()
        dispose.push(() => {
          constant.stop()
          constant.disconnect()
        })
        unit.trigger = (t, d, p, v, n) => {
          previous?.(t, d, p, v, n)
          constant.offset.setValueAtTime((c.amount ?? 1) * v, t)
          constant.offset.setValueAtTime(0, t + d)
        }
        continue
      }
      if (source && dest) {
        const amp = makeGain(c.amount ?? 1)
        source.connect(amp)
        if (dest instanceof AudioParam)
          for (const param of paramsFor(c.to, c.port.slice(1))) amp.connect(param)
        else padded(ctx, amp, latency.delays.get(c)).connect(dest)
        dispose.push(() => amp.disconnect())
      }
    }
    schedule()
    if (!offline) {
      performanceIO.meters = meters
      performanceIO.outputs = outputs
      timer = window.setInterval(() => {
        try {
          schedule()
        } catch (err) {
          window.clearInterval(timer)
          console.error(err)
        }
      }, 48)
    }
    master.connect(out)
  } catch (err) {
    cleanup()
    throw err
  }
  let previous = patch
  return {
    tracks,
    latency,
    keys,
    outputs,
    refresh(next: Patch) {
      for (const [i, n] of next.nodes.entries())
        for (const [key, v] of Object.entries(n.params)) {
          if (previous.nodes[i]?.params[key] !== v && !n.automation?.[key]?.length)
            adjust(n.id, key, v, 0.012)
        }
      previous = next
    },
    expression(pressure?: number, wheel?: number, bend?: number) {
      for (const u of units.values()) u.expression?.(pressure, wheel, bend)
    },
    set(id: string, key: string, value: number) {
      for (const n of patch.nodes)
        if (n.kind === 'boundsToPulse' && n.watch?.target === id && n.watch.key === key && !n.bypass) {
          const original = patch.nodes.find((t) => t.id === id)
          const range = n.watch.normalized && original && specs[original.kind].params[key]
          const scale = (x: number) =>
            range && range.max > range.min ? (x - range.min) / (range.max - range.min) : x
          const previous = watched.get(n.id) ?? scale(original?.params[key] ?? value)
          const next = scale(value)
          const high = next >= n.params.high && previous < n.params.high
          if (high || (next <= n.params.low && previous > n.params.low))
            keys(n.id, { pitch: high ? 61 : 60, length: n.params.width, step: 0, velocity: 1 })
          watched.set(n.id, next)
        }
      adjust(id, key, value, 0.01)
    },
    stop(time: number) {
      if (stopped) return
      stopped = true
      if (!offline) {
        window.clearInterval(timer)
        if (patch.nodes.some((n) => n.kind === 'midiOutput' || Object.hasOwn(hardwareSpecs, n.kind)))
          muteNotes()
        master.gain.cancelAndHoldAtTime(time)
        master.gain.setValueAtTime(Math.max(0, Math.min(1, (time - start) / 0.012)), time)
        master.gain.linearRampToValueAtTime(0, time + 0.012)
        window.setTimeout(cleanup, Math.max(0, (time - ctx.currentTime) * 1000) + 65)
      } else cleanup()
    },
  }
}
export type Graph = ReturnType<typeof buildGraph>

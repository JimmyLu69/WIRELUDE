import type { Patch, PatchNode, Cable } from './patchTypes.ts'
import { scheduledGates } from './sceneAudio.ts'
import { formulaSelected } from './formula.ts'

// Fixed processing delay only. Modulated echoes, widening, room propagation and
// feedback delays are musical timing. They must not pull other paths out of time.
export function fixedLatency(n: PatchNode, rate: number) {
  const p = n.params
  switch (n.kind) {
    case 'mastering':
      return 16 + Math.round((rate * p.lookahead) / 1000)
    case 'dynamicEq':
    case 'bandCompressor':
      return Math.round((rate * p.lookahead) / 1000)
    case 'compressor':
      return p.mode
        ? Math.min(Math.floor(rate * 0.05) - 2, Math.floor((rate * Math.fround(p.lookahead)) / 1000))
        : Math.floor(0.006 * rate)
    case 'analogTape':
      return [0, 64, 80, 84][p.oversampling] ?? 0
    case 'distortion':
      return p.mode ? 0 : 128
    case 'waveShaper':
      return formulaSelected(n) ? 0 : 128
    case 'pitchShift':
    case 'pitchChorus':
      return !p.engine ? (rate > 64000 ? 4096 : rate > 32000 ? 2048 : 1024) / (p.latency ? 4 : 1) : 0
    case 'freqDomainBoilerplate':
      return !p.aligned || p.mix === 1 ? 1024 : 0
    case 'autoTalent':
      return p.formant ? 1024 : 0
    case 'plugin':
      return p.compensation ?? 0
    default:
      return 0
  }
}

export function latencyPlan(patch: Patch | undefined, rate: number) {
  const delays = new Map<Cable, number>()
  const arrival = new Map<string, number>()
  const outputs = new Map<string, number>()
  const variable = new Set<string>()
  let total = 0
  if (patch) {
    const gates = scheduledGates(patch)
    const nodes = new Map(patch.nodes.map((n) => [n.id, n]))
    const incoming = new Map<string, Cable[]>()
    const returns: Cable[] = []
    for (const c of patch.cables) {
      if ((c.port !== 'audio' && c.port !== 'side') || c.amount === 0) continue
      if (c.tap === 'Return' && nodes.get(c.from)?.kind === 'feedback') {
        returns.push(c)
        continue
      }
      if (!incoming.has(c.to)) incoming.set(c.to, [])
      incoming.get(c.to)!.push(c)
    }
    // Explicit Return edges close a potentially recursive path. Keep every
    // internal edge on that path unchanged, including its original delay.
    const protectedLinks = new Set<Cable>()
    for (const loop of returns) {
      const seen = new Map<string, boolean>()
      function reaches(id: string): boolean {
        if (id === loop.to) return true
        if (seen.has(id)) return seen.get(id)!
        seen.set(id, false)
        for (const c of incoming.get(id) ?? [])
          if (reaches(c.from)) {
            protectedLinks.add(c)
            seen.set(id, true)
          }
        return seen.get(id)!
      }
      reaches(loop.from)
    }
    function visit(id: string): number {
      if (arrival.has(id)) return arrival.get(id)!
      arrival.set(id, 0)
      const n = nodes.get(id)
      if (!n) return 0
      const links = incoming.get(id) ?? []
      let input = 0
      for (const c of links) input = Math.max(input, visit(c.from))
      for (const c of links) {
        const pad = input - arrival.get(c.from)!
        if (pad > 0 && !protectedLinks.has(c)) delays.set(c, pad)
      }
      const enabled = !n.bypass || gates.has(id)
      const latency = enabled ? fixedLatency(n, rate) : 0
      if (
        enabled &&
        (n.kind === 'plugin' ||
          (['pitchShift', 'pitchChorus'].includes(n.kind) && !latency) ||
          (n.kind === 'analogTape' && (n.params.wow || n.params.flutter)))
      )
        variable.add(id)
      const done = input + latency
      arrival.set(id, done)
      if (n.kind === 'output' && enabled && links.length) {
        total = Math.max(total, done)
        outputs.set(id, done)
      }
      return done
    }
    for (const n of patch.nodes) visit(n.id)
    for (const [id, done] of outputs) outputs.set(id, total - done)
  }
  return { total, delays, outputs, arrival, variable }
}

export function padded(ctx: BaseAudioContext, source: AudioNode, frames = 0): AudioNode {
  if (!frames) return source
  const delay = ctx.createDelay((frames + 1) / ctx.sampleRate)
  delay.delayTime.value = frames / ctx.sampleRate
  return source.connect(delay)
}

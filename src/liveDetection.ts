import { detectEvents, makePeakGate, vocalPitch } from './detection.ts'
import type { Note } from './types.ts'
import type { PatchNode, Unit } from './patchTypes.ts'
import { scaleBank } from './scaleBank.ts'
export const detectorLevels = new Map<
  string,
  { peak: number; armed: boolean; pitch?: number; bands?: Array<{ pitch: number; peak: number }> }
>()
export function liveDetector(
  ctx: BaseAudioContext,
  n: PatchNode,
  bpm: number,
  emit: (id: string, e: Note) => unknown,
  tuning = 440,
): Unit {
  const input = ctx.createAnalyser()
  const pulse = n.kind === 'audioToPulse'
  input.fftSize = pulse ? 1024 : 8192
  const block = new Float32Array(input.fftSize)
  const gate = makePeakGate(n.params.threshold, n.params.release)
  const bank = !pulse && n.params.analysis === 1 ? scaleBank(ctx.sampleRate, n.params, tuning) : undefined
  const status = { peak: 0, armed: true, pitch: undefined as number | undefined, bands: bank?.bins }
  detectorLevels.set(n.id, status)
  let off: ((() => void) & { sustained?: boolean }) | undefined
  let previousTime = ctx.currentTime
  let prev = 0,
    last = -1,
    lastTime = -10
  const timer = window.setInterval(
    () => {
      input.getFloatTimeDomainData(block)
      const now = ctx.currentTime
      if (now === previousTime) return
      const dt = now - previousTime
      previousTime = now
      status.peak = block.reduce((s, x) => Math.max(s, Math.abs(x)), 0)
      const rms = Math.sqrt(block.reduce((s, x) => s + x * x, 0) / block.length)
      if (pulse) {
        const triggered =
          n.params.threshold > 0
            ? gate.step(status.peak, dt)
            : rms > Math.max(0.006, prev * 1.7) && now - lastTime > (n.params.release ?? 50) / 1000
        status.armed = n.params.threshold > 0 ? gate.armed : now - lastTime > (n.params.release ?? 50) / 1000
        if (triggered) {
          emit(n.id, {
            step: 0,
            pitch: n.params.pitch,
            length: n.params.width,
            velocity: n.params.threshold > 0 ? 1 : Math.min(1, rms * 4),
          })
          lastTime = now
        }
        prev = rms
      } else {
        const fundamental = bank?.push(block, Math.max(0, block.length - Math.round(dt * ctx.sampleRate)))
        if (rms < Math.max(0.001, n.params.threshold ?? 0.008)) {
          last = -1
          off?.()
          off = undefined
          status.pitch = undefined
          return
        }
        const base = bank ? fundamental : detectEvents(n.kind, block, ctx.sampleRate, bpm).at(-1)?.pitch
        const pitch = base != null ? vocalPitch(base, n.params) : -1
        if (pitch < 0 || pitch > 127) {
          off?.()
          off = undefined
          status.pitch = undefined
          last = -1
          return
        }
        if (pitch !== last || (!off?.sustained && now - lastTime > 0.225)) {
          off?.()
          const result = emit(n.id, {
            step: 0,
            pitch,
            length: (0.245 * bpm) / 15,
            velocity: bank ? 80 / 127 : Math.min(1, rms * 4),
          })
          off = typeof result === 'function' ? (result as typeof off) : undefined
          status.pitch = pitch
          last = pitch
          lastTime = now
        }
      }
    },
    pulse ? 14 : 48,
  )
  return {
    input,
    dispose() {
      window.clearInterval(timer)
      if (detectorLevels.get(n.id) === status) detectorLevels.delete(n.id)
      off?.()
      input.disconnect()
    },
  }
}

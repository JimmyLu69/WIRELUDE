import type { PatchNode, Unit } from './patchTypes.ts'
import { vinylWorklet as code } from './vinyl-worklet.ts'
const installed = new WeakMap<BaseAudioContext, Promise<void>>()
export function prepareVinyl(ctx: BaseAudioContext) {
  if (!installed.has(ctx)) {
    const url =
      location.protocol === 'file:'
        ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code)
        : URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    installed.set(
      ctx,
      ctx.audioWorklet
        .addModule(url)
        .catch((e) => {
          installed.delete(ctx)
          throw e
        })
        .finally(() => URL.revokeObjectURL(url)),
    )
  }
  return installed.get(ctx)!
}
export type DeckState = {
  reference: number
  speed: number
  ratio: number
  signal: boolean
  ready: boolean
  left: number
  right: number
  test: number | null
  setTest: (hz: number | null) => void
}
export const decks = new Map<string, DeckState>()

export function lockVinyl(p: PatchNode['params'], reading?: DeckState) {
  if (!reading?.signal || !reading.ready) return
  const hz = Math.abs(reading.speed)
  const dvs = p.deck >= 3
  if (!Number.isFinite(hz) || hz < (dvs ? 1 : 200) || hz > (dvs ? 8000 : 3000)) return
  return {
    ...p,
    deck: dvs ? 4 : 2,
    reference: dvs ? Math.round(hz * 100) / 100 : Math.round(hz),
    polarity: dvs && reading.speed < 0 ? 1 : 0,
  }
}
export function vinylUnit(ctx: BaseAudioContext, n: PatchNode, offline: boolean): Unit {
  const reader = new AudioWorkletNode(ctx, 'wirelude-vinyl', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'discrete',
    outputChannelCount: [1],
    processorOptions: n.params,
  })
  const output = ctx.createGain()
  output.gain.value = n.params.depth
  reader.connect(output)
  const data: DeckState = {
    reference: n.params.reference,
    speed: 0,
    ratio: 0,
    signal: false,
    ready: false,
    left: 0,
    right: 0,
    test: null,
    setTest(hz) {
      if (offline || n.params.deck < 3 || decks.get(n.id) !== data) return
      data.ready = false
      reader.port.postMessage(hz)
    },
  }
  let monitor: GainNode | undefined
  if (!offline) {
    // Calibration works even before the first modulation cable is connected.
    monitor = ctx.createGain()
    monitor.gain.value = 0
    reader.connect(monitor).connect(ctx.destination)
    decks.set(n.id, data)
    reader.port.onmessage = (e) => Object.assign(data, e.data)
  }
  return {
    input: reader,
    output,
    params: { depth: output.gain },
    dispose() {
      if (decks.get(n.id) === data) decks.delete(n.id)
      monitor?.disconnect()
      reader.port.postMessage('stop')
      reader.port.close()
      reader.disconnect()
    },
  }
}

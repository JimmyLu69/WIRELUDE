import type { Cable, PatchNode, Unit } from './patchTypes.ts'

export const routerTaps = Array.from({ length: 99 }, (_, i) => String(i + 1))

// The unlabelled cable is a convenience alias for route 1. Allocate stereo
// busses only for wired destinations, even when the route numbers are sparse.
export function audioRouterUnit(ctx: BaseAudioContext, n: PatchNode, cables: Cable[]): Unit {
  if (n.bypass) return {}
  if (!ctx.audioWorklet) throw Error('Audio router needs AudioWorklet or the offline copy')
  const ids = [...new Set([1, ...cables.filter((c) => c.from === n.id).map((c) => Number(c.tap ?? 1))])]
  const kernel = new AudioWorkletNode(ctx, 'wirelude-audioRouter', {
    channelCount: 2,
    channelCountMode: 'explicit',
    numberOfInputs: 1,
    numberOfOutputs: ids.length,
    outputChannelCount: ids.map(() => 2),
    parameterData: n.params,
    processorOptions: { ids },
  })
  const taps: Record<string, GainNode> = {}
  ids.forEach((id, i) => {
    taps[id] = ctx.createGain()
    kernel.connect(taps[id], i)
  })
  const params: Record<string, AudioParam> = {}
  kernel.parameters.forEach((p, k) => {
    params[k] = p
  })
  return {
    input: kernel,
    output: taps[1],
    taps,
    params,
    dispose() {
      kernel.port.postMessage('stop')
      kernel.disconnect()
      for (const tap of Object.values(taps)) tap.disconnect()
    },
  }
}

// Interpolate from the actual mix, including a switch made halfway through
// the preceding fade. A one-hot target preserves gain when routes recombine.
export const routerWorklet = String.raw`
registerProcessor('wirelude-audioRouter', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {name:'route', minValue:1, maxValue:99, defaultValue:1},
      {name:'fade', minValue:0, maxValue:1000, defaultValue:100},
    ]
  }
  constructor(options) {
    super()
    this.ids = options.processorOptions.ids
    this.levels = new Float64Array(this.ids.length)
    this.target = 0
    this.left = 0
    this.running = true
    this.port.onmessage = () => { this.running = false }
  }
  process(inputs, outputs, params) {
    if (!this.running) return false
    const x = inputs[0][0], y = inputs[0][1] || x
    const { route, fade } = params
    for (let frame = 0; frame < outputs[0][0].length; frame++) {
      const target = Math.round(route[frame] ?? route[0])
      if (target !== this.target) {
        const duration = fade[frame] ?? fade[0]
        this.left = this.target ? Math.max(1, Math.round(duration * sampleRate / 1000)) : 1
        this.target = target
      }
      for (let i = 0; i < this.ids.length; i++) {
        if (this.left) {
          const next = this.ids[i] === target ? 1 : 0
          this.levels[i] += (next - this.levels[i]) / this.left
        }
        const gain = this.levels[i]
        if (gain && x) {
          outputs[i][0][frame] = x[frame] * gain
          outputs[i][1][frame] = y[frame] * gain
        }
      }
      if (this.left) this.left--
    }
    return true
  }
})
`

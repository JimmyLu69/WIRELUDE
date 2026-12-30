import { compileFormula, formulaDefault, formulaKeys, formulaParams } from './formula.ts'
import type { PatchNode, Unit } from './patchTypes.ts'

// Keep the five slider targets available when a built-in curve is selected.
// A preset ignores their values. Switching to Formula recreates the processor.
export function presetControls(
  ctx: BaseAudioContext,
  params: Record<string, AudioParam>,
  p: PatchNode['params'],
) {
  for (const key of formulaKeys) {
    const g = ctx.createGain()
    params[key] = g.gain
    g.gain.value = p[key] ?? formulaParams[key].initial
  }
}

export function formulaUnit(ctx: BaseAudioContext, node: PatchNode): Unit {
  const audio = node.kind === 'waveShaper'
  const program = compileFormula(node.text ?? formulaDefault(node.kind), audio)
  if (!ctx.audioWorklet) throw Error('Formula requires AudioWorklet in a local or secure browser.')
  const keys = [...formulaKeys, ...(audio ? ['mix', 'drive', 'level'] : ['depth'])]
  const kernel = new AudioWorkletNode(ctx, 'wirelude-formula', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [audio ? 2 : 1],
    processorOptions: { program, audio },
    parameterData: Object.fromEntries(keys.map((k) => [k, node.params[k] ?? formulaParams[k]?.initial ?? 1])),
  })
  const params: Record<string, AudioParam> = {}
  kernel.parameters.forEach((param, key) => {
    if (keys.includes(key)) params[key] = param
  })
  return {
    input: kernel,
    output: kernel,
    params,
    dispose() {
      kernel.port.postMessage('stop')
      kernel.port.close()
      kernel.disconnect()
    },
  }
}

// The browser only receives a fixed interpreter and an array of validated
// instructions. Expression text is never inserted into executable source.
export const formulaWorklet = String.raw`
class FormulaKernel extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      ...['a', 'b', 'c', 'd', 'e'].map((name) => ({
        name,
        minValue: -8,
        maxValue: 8,
        defaultValue: name === 'a' ? 1 : 0,
      })),
      { name: 'drive', minValue: 0.1, maxValue: 8, defaultValue: 1 },
      { name: 'level', minValue: 0, maxValue: 4, defaultValue: 1 },
      { name: 'mix', minValue: 0, maxValue: 1, defaultValue: 1 },
      { name: 'depth', minValue: 0, maxValue: 1, defaultValue: 1 },
    ]
  }
  constructor(options) {
    super()
    this.audio = options.processorOptions.audio
    this.ops = options.processorOptions.program
    this.state = [new Float64Array(4), new Float64Array(4)]
    this.stack = new Float64Array(96)
    this.frame = 0
    this.done = false
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.done = true
    }
  }
  sample(x, h, t, a, b, c, d, e) {
    const s = this.stack,
      ops = this.ops
    let n = 0
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]
      if (typeof op === 'number') {
        s[n++] = op
        continue
      }
      switch (op) {
        case 'x':
          s[n++] = x
          break
        case 'x1':
          s[n++] = h[0]
          break
        case 'x2':
          s[n++] = h[1]
          break
        case 'y1':
          s[n++] = h[2]
          break
        case 'y2':
          s[n++] = h[3]
          break
        case 't':
          s[n++] = t
          break
        case 'a':
          s[n++] = a
          break
        case 'b':
          s[n++] = b
          break
        case 'c':
          s[n++] = c
          break
        case 'd':
          s[n++] = d
          break
        case 'e':
          s[n++] = e
          break
        case 'neg':
          s[n - 1] = -s[n - 1]
          break
        case '+':
          n--
          s[n - 1] += s[n]
          break
        case '-':
          n--
          s[n - 1] -= s[n]
          break
        case '*':
          n--
          s[n - 1] *= s[n]
          break
        case '/':
          n--
          s[n - 1] = s[n] === 0 ? 0 : s[n - 1] / s[n]
          break
        case '%':
        case 'mod':
          n--
          s[n - 1] = s[n] === 0 ? 0 : s[n - 1] % s[n]
          break
        case '^':
        case 'pow':
          n--
          s[n - 1] = Math.pow(s[n - 1], s[n])
          break
        case 'min':
          n--
          s[n - 1] = Math.min(s[n - 1], s[n])
          break
        case 'max':
          n--
          s[n - 1] = Math.max(s[n - 1], s[n])
          break
        case 'atan2':
          n--
          s[n - 1] = Math.atan2(s[n - 1], s[n])
          break
        case 'step':
          n--
          s[n - 1] = s[n] < s[n - 1] ? 0 : 1
          break
        case 'clamp':
          n -= 2
          s[n - 1] = Math.max(s[n], Math.min(s[n + 1], s[n - 1]))
          break
        case 'mix':
          n -= 2
          s[n - 1] += s[n + 1] * (s[n] - s[n - 1])
          break
        case 'fract':
          s[n - 1] -= Math.floor(s[n - 1])
          break
        case 'sin':
        case 'cos':
        case 'tan':
        case 'asin':
        case 'acos':
        case 'atan':
        case 'sinh':
        case 'cosh':
        case 'tanh':
        case 'abs':
        case 'sqrt':
        case 'cbrt':
        case 'exp':
        case 'log':
        case 'log2':
        case 'log10':
        case 'floor':
        case 'ceil':
        case 'trunc':
        case 'round':
        case 'sign':
          s[n - 1] = Math[op](s[n - 1])
          break
        default:
          return 0
      }
      if (!Number.isFinite(s[n - 1])) s[n - 1] = 0
    }
    const y = Math.min(1, Math.max(-1, s[0]))
    h[1] = h[0]
    h[0] = x
    h[3] = h[2]
    h[2] = y
    return y
  }
  process(inputs, outputs, p) {
    if (this.done) return false
    const input = inputs[0],
      out = outputs[0]
    for (let i = 0; i < out[0].length; i++) {
      const a = p.a[i] ?? p.a[0],
        b = p.b[i] ?? p.b[0],
        c = p.c[i] ?? p.c[0]
      const d = p.d[i] ?? p.d[0],
        e = p.e[i] ?? p.e[0],
        t = this.frame++ / sampleRate
      const drive = p.drive[i] ?? p.drive[0],
        level = p.level[i] ?? p.level[0]
      const depth = p.depth[i] ?? p.depth[0],
        mix = p.mix[i] ?? p.mix[0]
      for (let ch = 0; ch < out.length; ch++) {
        const src = input[ch] || input[0]
        const dry = src && Number.isFinite(src[i]) ? src[i] : 0
        const x = this.audio ? dry * drive : Math.min(1, Math.max(-1, dry))
        const wet = this.sample(x, this.state[ch], t, a, b, c, d, e)
        out[ch][i] = this.audio ? dry * (1 - mix) + wet * level * mix : wet * depth
      }
    }
    return true
  }
}
registerProcessor('wirelude-formula', FormulaKernel)
`

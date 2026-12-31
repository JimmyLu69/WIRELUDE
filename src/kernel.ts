import { wasm, scalarWasm } from './kernel-wasm.ts'
import type { Processor } from './production.ts'
export const kernelKinds = [
  'bypass',
  'trim',
  'compressor',
  'fet',
  'opto',
  'vca',
  'variMu',
  'sidechain',
  'transient',
  'dynamicEq',
  'equalizer',
  'monoBass',
  'midSide',
  'master',
  'saturation',
  'tape',
  'silicon',
  'tube',
  'amp',
  'console',
  'spectralDuck',
  'deRoom',
  'bandTransient',
]
const dynamics: Record<string, number[]> = {
  fet: [0.36, 65, 8],
  opto: [13, 420, 3],
  vca: [4, 105, 4],
  variMu: [25, 275, 2],
  transient: [0.8, 40, 3],
}
const db = (x: number) => 10 ** (x / 20)
export function coefficients(chain: Processor[], sr: number) {
  const rows = new Float32Array(16 * chain.length)
  chain.forEach((p, i) => {
    const k = kernelKinds.indexOf(p.kind)
    if (k < 1 || p.bypass) return
    const [a, r, ratio] = dynamics[p.kind] ?? [3, 98, 4]
    const fc = p.frequency ?? (k === 7 ? 125 : k === 11 ? 130 : 1000)
    const w = 2 * Math.PI * Math.min(0.47, fc / sr),
      alpha = Math.sin(w) / (2 * (p.q ?? 0.85))
    const g = db(
        k === 2
          ? 0
          : (p.gain ??
              (k === 15
                ? 4
                : k >= 14
                  ? 6
                  : k === 8
                    ? 6
                    : k === 7
                      ? -9
                      : k === 13
                        ? 1
                        : [9, 10, 12].includes(k)
                          ? -3
                          : 0)),
      ),
      A = Math.sqrt(g)
    const d = 1 + alpha / A
    const coeff = (ms: number) => 1 - Math.exp(-1000 / (ms * sr))
    const cab =
      (p.cabinet === 'bright' ? 6800 : p.cabinet === 'closed' ? 2900 : 4200) * (1.35 - (p.mic ?? 0.5))
    rows.set(
      [
        k,
        p.amount,
        g,
        coeff(p.attack ?? a),
        coeff(p.release ?? r),
        db(p.threshold ?? (k === 7 ? -32 : k === 2 ? (p.gain ?? -15) : k === 13 ? -10 : -18)),
        1 - 1 / (p.ratio ?? ratio),
        +!!p.key,
        (1 + alpha * A) / d,
        (-2 * Math.cos(w)) / d,
        (1 - alpha * A) / d,
        (-2 * Math.cos(w)) / d,
        (1 - alpha / A) / d,
        1 - Math.exp((-2 * Math.PI * (k === 18 ? cab / 4 : fc)) / sr),
        coeff(2),
        coeff(40),
      ],
      i * 16,
    )
    // A unity-peak band-pass detector keeps unrelated transients out of dynamic EQ.
    if (k === 9)
      rows.set(
        [alpha / (1 + alpha), (-2 * Math.cos(w)) / (1 + alpha), (1 - alpha) / (1 + alpha)],
        i * 16 + 13,
      )
    if (k === 19) rows[i * 16 + 15] = (p.width ?? 0.22) * 0.045
    if (k >= 20) {
      const at = i * 16
      rows[at + 5] = db(p.threshold ?? -32)
      rows[at + 6] = p.depth ?? 0.7
      for (let j = 0; j < 5; j++)
        rows[at + 8 + j] = 1 - Math.exp((-2 * Math.PI * [110, 350, 1100, 3200, 8000][j]) / sr)
      for (let j = 0; j < 3; j++) rows[at + 13 + j] = db(p.bands?.[j] ?? [3, 5, 2][j]) - 1
    }
    if (k === 18) rows[i * 16 + 14] = 1 - Math.exp((-2 * Math.PI * (p.frequency ?? 130)) / sr)
  })
  return rows
}
let mod: WebAssembly.Module | undefined
export function kernelModule() {
  if (!mod) {
    const decode = (v: string) => Uint8Array.from(atob(v), (c) => c.charCodeAt(0))
    const vector = decode(wasm)
    mod = new WebAssembly.Module(WebAssembly.validate(vector) ? vector : decode(scalarWasm))
  }
  return mod
}
export function kernel() {
  const w = new WebAssembly.Instance(kernelModule()).exports as unknown as {
    memory: WebAssembly.Memory
    samples: () => number
    params: () => number
    process: (n: number, c: number, eco: number, start?: number) => void
  }
  return {
    io: new Float32Array(w.memory.buffer, w.samples(), 512),
    args: new Float32Array(w.memory.buffer, w.params(), 384),
    run: w.process,
  }
}
export function renderInsert(buf: AudioBuffer, p: Processor, key?: AudioBuffer) {
  const w = kernel(),
    l = buf.getChannelData(0),
    r = buf.getChannelData(1)
  const kl = key?.getChannelData(0),
    kr = key?.getChannelData(1)
  w.args.set(coefficients([p], buf.sampleRate))
  if (!key) w.args[7] = 0
  for (let i = 0; i < l.length; i += 128) {
    const n = Math.min(128, l.length - i)
    for (let j = 0; j < n; j++) {
      w.io[j] = l[i + j]
      w.io[128 + j] = r[i + j]
      if (kl && kr) {
        w.io[256 + j] = kl[i + j] ?? 0
        w.io[384 + j] = kr[i + j] ?? 0
      }
    }
    w.run(n, 1, 0)
    for (let j = 0; j < n; j++) {
      l[i + j] = w.io[j]
      r[i + j] = w.io[j + 128]
    }
  }
}

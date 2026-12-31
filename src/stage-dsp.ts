import type { Clocked } from './stage-clock.ts'
export const stageKinds = [
  'deEss',
  'bandComp',
  'grainDelay',
  'djFilter',
  'modalBody',
  'studioDrive',
  'adaptiveNotch',
  'autoPhase',
  'irMorph',
  'fdn',
  'tapDelay',
  'carve',
  'valve',
  'oxide',
  'transformer',
  'tapeDeck',
  'cabStack',
  'spectralMatch',
  'vocalShift',
  'stereoBands',
  'nyBus',
]
// Pure factory, also embedded in the worklet. Keep all state outside the block loop.
export type StageSeed = {
  banks?: Float64Array[]
  frame?: number
  randomSeed?: number
  drift1?: number
  drift2?: number
  kernel?: Uint8Array
  lines?: Float32Array[]
  pos?: number
  memory?: Float32Array
  indices?: Uint32Array
}
export type SeekStates = WeakMap<import('./production.ts').Processor, StageSeed>
export function makeStage(sr: number, p: Clocked, seed?: StageSeed) {
  const k = p.kind,
    mix = p.amount
  // Each effect owns its pre-roll banks. Attach them once when the processor
  // is built, never allocate or copy histories in the sample loop.
  let slot = 0
  function stored(size: number, initial = 0) {
    if (!seed) return new Float64Array(size).fill(initial)
    const banks = (seed.banks ??= [])
    return (banks[slot++] ??= new Float64Array(size).fill(initial))
  }
  // Stereo-linked spectral dynamics. Recombining the one-pole differences
  // at unity gives the dry input; only bins carrying energy on both sides duck.
  if (k === 'carve') {
    const cuts = [65, 130, 260, 550, 1150, 2800, 7200].map((hz) => 1 - Math.exp((-6.283185 * hz) / sr))
    const history = stored(32),
      control = stored(8),
      programme = stored(8),
      gain = stored(8, 1)
    const attack = 1 - Math.exp(-1000 / (sr * (p.attack ?? 6))),
      release = 1 - Math.exp(-1000 / (sr * (p.release ?? 130)))
    const floor = 10 ** ((p.threshold ?? -36) / 20),
      depth = p.depth ?? 0.68
    const weights = p.bands?.map((v) => Math.min(1, Math.max(0, Math.abs(v) / 12))) ?? [
      1, 1, 1, 1, 1, 1, 1, 1,
    ]
    function component(c: number, j: number, v: number) {
      const at = c * 8 + j
      history[at] = j === 7 ? v : history[at] + cuts[j] * (v - history[at])
      return history[at] - (j ? history[at - 1] : 0)
    }
    return (L: Float32Array, R: Float32Array, n: number, KL?: Float32Array, KR?: Float32Array) => {
      for (let i = 0; i < n; i++) {
        let a = 0,
          b = 0
        for (let j = 0; j < 8; j++) {
          const l = component(0, j, L[i]),
            r = component(1, j, R[i])
          const dry = Math.max(Math.abs(l), Math.abs(r))
          const side = KL
            ? Math.max(Math.abs(component(2, j, KL[i])), Math.abs(component(3, j, KR?.[i] ?? KL[i])))
            : dry
          control[j] += (side - control[j]) * (side > control[j] ? attack : release)
          programme[j] += (dry - programme[j]) * (dry > programme[j] ? attack : release)
          const over = Math.max(0, control[j] - floor)
          const coverage = programme[j] / (programme[j] + floor * 0.5)
          const target = 1 - (depth * weights[j] * coverage * over) / (over + floor + 0.35 * programme[j])
          gain[j] += (target - gain[j]) * (target < gain[j] ? attack : release)
          a += l * gain[j]
          b += r * gain[j]
        }
        L[i] += mix * (a - L[i])
        R[i] += mix * (b - R[i])
      }
    }
  }
  if (k === 'valve' || k === 'oxide' || k === 'transformer') {
    // Two substeps for each nonlinear transfer, linear interpolation and a
    // three-point decimator. Bias, transformer memory and tape recovery differ.
    const drive = 10 ** ((p.gain ?? 6) / 20),
      colour = p.depth ?? 0.5,
      bias = ((p.shape ?? 0.64) - 0.5) * 1.12
    const v = k === 'valve',
      tape = k === 'oxide'
    const bass = 1 - Math.exp((-Math.PI * 110) / sr),
      lp = 1 - Math.exp((-Math.PI * (19000 - 11000 * colour)) / sr),
      dc = 1 - Math.exp((-Math.PI * 12) / sr)
    const slow = 1 - Math.exp((-Math.PI * 24) / sr),
      bleed = (p.crosstalk ?? 0) * 0.07
    const lo = [0, 0],
      hi = [0, 0],
      h = [0, 0],
      last = [0, 0],
      prior = [0, 0],
      offset = [0, 0],
      power = [0, 0]
    const sub = (c: number, s: number) => {
      lo[c] += bass * (s - lo[c])
      power[c] += slow * (Math.abs(s) - power[c])
      const x =
        (drive * (s + lo[c] * colour * (tape ? 0.28 : 0.14))) / (1 + power[c] * colour * (v ? 0.8 : 0.36))
      h[c] += lp * (x - h[c])
      let y = v
        ? Math.tanh(x + bias) - Math.tanh(bias)
        : tape
          ? Math.tanh(h[c] + 0.18 * colour * (x - h[c]) + bias * 0.08) - Math.tanh(bias * 0.08)
          : 0.74 * Math.tanh(x) + 0.26 * Math.tanh(x + colour * (h[c] - x) * 0.9)
      hi[c] += lp * (y - hi[c])
      y += colour * (hi[c] - y)
      offset[c] += dc * (y - offset[c])
      return (y - offset[c]) / Math.max(0.2, drive ** 0.76)
    }
    return (L: Float32Array, R: Float32Array, n: number) => {
      for (let i = 0; i < n; i++) {
        const a = L[i],
          b = R[i]
        for (let c = 0; c < 2; c++) {
          const d = c ? b : a,
            x = d + bleed * (c ? a : b)
          const mid = sub(c, 0.5 * (prior[c] + x)),
            end = sub(c, x)
          ;(c ? R : L)[i] = d + mix * ((last[c] + mid * 2 + end) * 0.25 - d)
          last[c] = end
          prior[c] = x
        }
      }
    }
  }
  if (k === 'tapeDeck' || k === 'cabStack' || k === 'vocalShift') {
    const size = 1 << 15,
      mask = size - 1,
      ring = [new Float32Array(size), new Float32Array(size)]
    const memory = [0, 0],
      low = [0, 0],
      dc = [0, 0],
      last = [0, 0],
      band = [0, 0]
    let pos = 0,
      phase = 0
    const depth = p.depth ?? 0.45,
      bias = (p.shape ?? 0.54) - 0.5
    const strength = 10 ** ((p.gain ?? 6) / 20)
    const colour = p.cabinet === 'bright' ? 6200 : p.cabinet === 'closed' ? 3150 : 4650
    const distance = p.micDistance ?? 0,
      off = p.micAngle ?? 0
    const top =
      1 -
      Math.exp(
        (-6.283 *
          (k === 'tapeDeck'
            ? 13000
            : colour * (1.22 - 0.55 * depth) * (1 - 0.6 * off) * (1 - 0.24 * distance))) /
          sr,
      )
    const length = Math.max(32, Math.floor(0.048 * sr)),
      increment = (1 - 2 ** ((p.shift ?? 2) / 12)) / length
    const formant = 2 * Math.sin(Math.PI * Math.min(0.2, ((p.frequency ?? 920) * 2 ** (2 * bias)) / sr))
    const tap = (c: number, t: number) => {
      const f = pos - t,
        i = Math.floor(f),
        q = f - i
      return ring[c][i & mask] * (1 - q) + ring[c][(i + 1) & mask] * q
    }
    return (L: Float32Array, R: Float32Array, n: number) => {
      for (let i = 0; i < n; i++, pos++) {
        const sec = pos / sr
        const wow =
          k === 'tapeDeck'
            ? sr * (0.0012 + 0.0008 * depth * (Math.sin(3.17 * sec) + 0.22 * Math.sin(51.8 * sec)))
            : 0
        for (let c = 0; c < 2; c++) {
          const x = c ? R : L,
            dry = x[i]
          ring[c][pos & mask] = dry
          let wet = 0
          if (k === 'vocalShift') {
            const h = (phase + 0.5) % 1,
              f = 0.5 - 0.5 * Math.cos(phase * 6.2831853)
            const shifted =
              increment === 0 ? dry : f * tap(c, 2 + phase * length) + (1 - f) * tap(c, 2 + h * length)
            low[c] += formant * band[c]
            const high = shifted - low[c] - 0.6 * band[c]
            band[c] += formant * high
            wet = shifted + 0.6 * depth * band[c]
          } else {
            let s = dry
            if (k === 'tapeDeck') {
              const input = tap(c, wow) + 0.12 * (p.crosstalk ?? 0) * tap(1 - c, wow + 0.00015 * sr)
              const drive = strength * (input + 0.09 * memory[c]) + bias * 0.55
              const target = Math.tanh(drive) - Math.tanh(bias * 0.55)
              memory[c] += (target - memory[c]) * (0.56 + 0.33 * Math.min(1, Math.abs(input - last[c]) * 8))
              last[c] = input
              s = memory[c] / Math.sqrt(strength)
            } else {
              dc[c] += (dry - dc[c]) * (1 - Math.exp(-440 / sr))
              s = Math.tanh((dry - dc[c]) * strength * 2 + 0.14) - 0.139092
              s = Math.tanh((s + 0.24 * memory[c]) * 1.7) * 0.54
              memory[c] += (s - memory[c]) * 0.18
            }
            low[c] += top * (s - low[c])
            wet =
              low[c] +
              (k === 'cabStack' ? distance * (0.18 * tap(c, 3 + distance * sr * 0.004) - 0.09 * low[c]) : 0)
          }
          x[i] = dry + mix * (wet - dry)
        }
        phase = (phase + 1 + increment) % 1
      }
    }
  }
  if (k === 'nyBus') {
    const envelope = stored(1)
    let env = envelope[0]
    const a = 1 - Math.exp(-1000 / ((p.attack ?? 4) * sr)),
      r = 1 - Math.exp(-1000 / ((p.release ?? 83) * sr))
    const th = 10 ** ((p.threshold ?? -24) / 20),
      ratio = 1 / (p.ratio ?? 8) - 1,
      makeup = 10 ** ((p.gain ?? 6) / 20)
    return (L: Float32Array, R: Float32Array, n: number) => {
      for (let i = 0; i < n; i++) {
        const peak = Math.max(Math.abs(L[i]), Math.abs(R[i]))
        env += (peak - env) * (peak > env ? a : r)
        const g = makeup * Math.max(1, env / th) ** ratio
        L[i] += mix * (Math.tanh(L[i] * g) - L[i])
        R[i] += mix * (Math.tanh(R[i] * g) - R[i])
      }
      envelope[0] = env
    }
  }
  if (k === 'spectralMatch' || k === 'stereoBands') {
    const widths = k === 'stereoBands'
    const points = widths ? [160, 2700] : [65, 130, 260, 550, 1150, 2800, 7200]
    const coef = points.map((f) => 1 - Math.exp((-6.283 * f) / sr))
    const memory = Array.from({ length: 4 }, () => stored(points.length))
    const scatter = stored(3)
    const env = stored(8),
      ref = stored(8),
      g = stored(8, 1)
    const weights = p.bands ?? (widths ? [-10, 1, 4] : [2, 1, -2, -1, 0, 1, 2, 1])
    const depth = p.depth ?? 0.65
    const part = (x: number, j: number, c: number) => {
      const m = memory[c]
      if (j < points.length) m[j] += coef[j] * (x - m[j])
      return (j === points.length ? x : m[j]) - (j ? m[j - 1] : 0)
    }
    return (L: Float32Array, R: Float32Array, n: number, KL?: Float32Array, KR?: Float32Array) => {
      for (let i = 0; i < n; i++) {
        let l = 0,
          r = 0
        for (let j = 0; j <= points.length; j++) {
          const a = part(L[i], j, 0),
            b = part(R[i], j, 1)
          if (widths) {
            const mid = (a + b) * 0.5,
              w = 10 ** (weights[j] / 20)
            // Small all-pass decorrelation on expanded upper bands cancels on mono fold-down.
            const diffuse = scatter[j] - 0.56 * mid
            scatter[j] = mid + 0.56 * diffuse
            const side = (a - b) * 0.5 * w + (j > 0 ? Math.max(0, w - 1) * 0.18 * diffuse : 0)
            l += mid + side
            r += mid - side
          } else {
            const v = (a * a + b * b) * 0.5
            env[j] += (v - env[j]) * (v > env[j] ? 0.003 : 0.00015)
            if (KL) {
              const u = part(KL[i] ?? 0, j, 2),
                w = part(KR?.[i] ?? KL[i] ?? 0, j, 3)
              ref[j] += ((u * u + w * w) * 0.5 - ref[j]) * 0.0006
            }
            const correction =
              KL && p.key
                ? Math.max(
                    -18,
                    Math.min(
                      18,
                      (p.bands?.[j] ?? 0) +
                        depth * Math.max(-9, Math.min(9, 10 * Math.log10((ref[j] + 1e-6) / (env[j] + 1e-6)))),
                    ),
                  )
                : weights[j] * (1 - depth * Math.min(0.8, Math.sqrt(env[j]) * 2))
            g[j] += (10 ** (correction / 20) - g[j]) * 0.001
            l += a * g[j]
            r += b * g[j]
          }
        }
        L[i] += mix * (l - L[i])
        R[i] += mix * (r - R[i])
      }
    }
  }
  if (k === 'autoPhase') {
    // A 128-frame lookahead permits advancing a late microphone. Search both
    // polarities against a smoothed history, then slew the selected delay.
    const l = new Float32Array(1024),
      r = new Float32Array(1024),
      key = new Float32Array(1024)
    let pos = 0,
      shift = 0,
      target = 0,
      polarity = 1,
      pol = 1
    const limit = Math.min(120, Math.max(1, Math.round((Math.abs(p.delay ?? 2) * sr) / 1000)))
    return (L: Float32Array, R: Float32Array, n: number, KL?: Float32Array, KR?: Float32Array) => {
      for (let i = 0; i < n; i++) {
        const w = pos & 1023
        l[w] = L[i]
        r[w] = R[i]
        key[w] = KL ? ((KL[i] ?? 0) + (KR?.[i] ?? KL[i] ?? 0)) * 0.5 : L[i]
        if (pos >= 640 && pos % 512 === 0) {
          let best = 0
          for (let lag = -limit; lag <= limit; lag++) {
            let xy = 0,
              xx = 1e-9,
              yy = 1e-9
            for (let j = 128; j < 512; j += 4) {
              const u = (pos - j - lag) & 1023
              const x = KL ? (l[u] + r[u]) * 0.5 : r[u],
                y = key[(pos - j) & 1023]
              xx += x * x
              yy += y * y
              xy += x * y
            }
            const c = xy / Math.sqrt(xx * yy),
              rank = Math.abs(c) - 0.0002 * Math.abs(lag)
            if (rank > best && rank > 0.55) {
              target = lag
              polarity = c < 0 ? -1 : 1
              best = rank
            }
          }
        }
        shift += (target - shift) * 0.018
        pol += (polarity - pol) * 0.02
        const b = pos - 128,
          u = b - shift,
          a = Math.floor(u),
          f = u - a
        const left = l[b & 1023],
          right = r[b & 1023]
        L[i] = KL ? left + mix * (pol * (l[a & 1023] * (1 - f) + l[(a + 1) & 1023] * f) - left) : left
        R[i] = right + mix * (pol * (r[a & 1023] * (1 - f) + r[(a + 1) & 1023] * f) - right)
        pos++
      }
    }
  }
  if (k === 'tapDelay' || k === 'irMorph') {
    // Two sparse stereo early-reflection impulse responses or four tempo taps.
    const impulse = k === 'irMorph',
      base = Math.min(2, p.at ?? 0.18)
    const size = Math.ceil(sr * (impulse ? 0.35 : base * 3.1)) + 2
    const lines = seed?.lines ?? [new Float32Array(size), new Float32Array(size)]
    if (seed) seed.lines = lines
    const blend = ((p.depth ?? 0.5) * Math.PI) / 2
    const taps = lines.map((_, c) =>
      Array.from({ length: impulse ? 40 : 4 }, (_, j) => {
        const room = j % 2,
          t = Math.floor(j / 2)
        const delay = impulse
          ? (room ? 0.023 : 0.004) + (t + 0.26 * Math.sin(12 * j + 4 * c)) * (room ? 0.015 : 0.0032)
          : base * [0.5, 0.75, 1.5, 2][j]
        const level = impulse
          ? Math.exp(-0.13 * t) *
            (room ? Math.sin(blend) : Math.cos(blend)) *
            (Math.sin(j * 35 + c * 3.3) > 0 ? 0.36 : -0.36)
          : [0.49, 0.37, 0.25, 0.16][j]
        return { delay: Math.max(1, Math.round(delay * sr)), level }
      }),
    )
    let pos = seed?.pos ?? 0
    return (L: Float32Array, R: Float32Array, n: number) => {
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 2; c++) {
          const x = c ? R : L
          let wet = 0
          for (let j = 0; j < taps[c].length; j++) {
            const tap = taps[c][j],
              bank = lines[impulse ? c : c ^ (j % 2)]
            wet += tap.level * bank[(pos + size - tap.delay) % size]
          }
          lines[c][pos] = x[i] + (impulse ? 0 : Math.tanh(wet) * 0.69 * (p.depth ?? 0.35))
          x[i] = x[i] * (1 - 0.48 * mix) + wet * mix
        }
        if (++pos === size) pos = 0
      }
      if (seed) seed.pos = pos
    }
  }
  if (k === 'fdn') {
    const times = [0.0233, 0.0299, 0.0323, 0.0371, 0.0411, 0.0437, 0.0481, 0.0533]
    const lines = seed?.lines ?? times.map((t) => new Float32Array(Math.ceil(t * sr) | 1))
    const decay = times.map((t) => 10 ** ((-3 * t) / (p.decay ?? 2.4))),
      memory = seed?.memory ?? new Float32Array(8),
      indices = seed?.indices ?? new Uint32Array(8)
    if (seed) {
      seed.lines = lines
      seed.memory = memory
      seed.indices = indices
    }
    const damping = 1 - Math.exp((-2 * Math.PI * (p.frequency ?? 6300)) / sr)
    return (L: Float32Array, R: Float32Array, n: number) => {
      for (let i = 0; i < n; i++) {
        let sum = 0,
          wl = 0,
          wr = 0
        for (let j = 0; j < 8; j++) {
          const v = lines[j][indices[j]]
          memory[j] += (v - memory[j]) * damping
          sum += memory[j]
          if (j & 1) wr += j & 2 ? -v : v
          else wl += j & 4 ? -v : v
        }
        for (let j = 0; j < 8; j++) {
          // Orthogonal Householder feedback. Each line has its own RT60 factor.
          lines[j][indices[j]] = (j & 1 ? R[i] : L[i]) * 0.32 + (memory[j] - 0.25 * sum) * decay[j]
          if (++indices[j] === lines[j].length) indices[j] = 0
        }
        L[i] = L[i] * (1 - 0.52 * mix) + wl * 0.62 * mix
        R[i] = R[i] * (1 - 0.52 * mix) + wr * 0.62 * mix
      }
    }
  }
  if (k === 'adaptiveNotch') {
    // Nine parallel constant-skirt bandpass detectors. Stereo-linked attenuation
    // follows peaks above both the threshold and their local spectral neighbours.
    const centre = p.frequency ?? 1200,
      q = Math.max(2, p.q ?? 6)
    const past = stored(4)
    const bands = Array.from({ length: 9 }, (_, j) => {
      const z = stored(6)
      const hz = centre * 2 ** ((j - 4) / 2)
      const w = (2 * Math.PI * Math.min(sr * 0.45, hz)) / sr
      const a = Math.sin(w) / (2 * q)
      return {
        enabled: hz < sr * 0.46,
        b: a / (1 + a),
        c: (2 * Math.cos(w)) / (1 + a),
        d: (1 - a) / (1 + a),
        state: z,
        yl: z[0],
        zl: z[1],
        yr: z[2],
        zr: z[3],
        energy: z[4],
        cut: z[5],
      }
    })
    const floor = 10 ** ((p.threshold ?? -38) / 10)
    const fast = 1 - Math.exp(-1000 / (sr * (p.attack ?? 8))),
      slow = 1 - Math.exp(-1000 / (sr * (p.release ?? 120)))
    const depth = Math.min(0.9, p.depth ?? 0.72)
    let [x1, x2, y1, y2] = past
    return (
      l: Float32Array,
      r: Float32Array,
      n: number,
      _keyL?: Float32Array,
      _keyR?: Float32Array,
      _offset?: number,
    ) => {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < bands.length; j++) {
          const z = bands[j]
          if (!z.enabled) continue
          const a = z.b * (l[i] - x2) + z.c * z.yl - z.d * z.zl,
            b = z.b * (r[i] - y2) + z.c * z.yr - z.d * z.zr
          z.zl = z.yl
          z.yl = a
          z.zr = z.yr
          z.yr = b
          const power = Math.max(a * a, b * b)
          z.energy += (power - z.energy) * (power > z.energy ? fast : slow)
        }
        x2 = x1
        x1 = l[i]
        y2 = y1
        y1 = r[i]
        let dl = 0,
          dr = 0
        for (let j = 0; j < bands.length; j++) {
          const z = bands[j]
          const ref = Math.max(floor, ((bands[j - 1]?.energy ?? 0) + (bands[j + 1]?.energy ?? 0)) * 0.85)
          const target = z.energy > ref ? depth * (1 - ref / z.energy) : 0
          z.cut += (target - z.cut) * (target > z.cut ? fast : slow)
          dl += z.yl * z.cut
          dr += z.yr * z.cut
        }
        l[i] -= mix * dl
        r[i] -= mix * dr
      }
      if (seed) {
        past[0] = x1
        past[1] = x2
        past[2] = y1
        past[3] = y2
        for (let j = 0; j < bands.length; j++) {
          const z = bands[j]
          z.state[0] = z.yl
          z.state[1] = z.zl
          z.state[2] = z.yr
          z.state[3] = z.zr
          z.state[4] = z.energy
          z.state[5] = z.cut
        }
      }
    }
  }
  const low = stored(2),
    high = stored(2),
    env = stored(3)
  const lanes = new Float64Array(6),
    det = new Float64Array(6),
    kLow = stored(2),
    kHigh = stored(2)
  const qInv = 1 / (p.q ?? 0.8),
    g = Math.tan((Math.PI * cutoffForDJ()) / sr)
  function cutoffForDJ() {
    return Math.min(sr * 0.45, p.frequency ?? 1200)
  }
  const norm = 1 / (1 + g * (g + qInv))
  const cutoff = Math.min(sr * 0.45, p.frequency ?? (k === 'deEss' ? 5100 : k === 'modalBody' ? 220 : 1200))
  const a = 1 - Math.exp((-2 * Math.PI * (k === 'bandComp' ? 155 : cutoff)) / sr),
    b = 1 - Math.exp((-2 * Math.PI * 3400) / sr)
  const attack = 1 - Math.exp(-1000 / ((p.attack ?? (k === 'deEss' ? 0.32 : 8)) * sr)),
    release = 1 - Math.exp(-1000 / ((p.release ?? 85) * sr))
  const threshold = 10 ** ((p.threshold ?? (k === 'deEss' ? -24 : -22)) / 20),
    power = 1 - 1 / (p.ratio ?? 3)
  const drive = 10 ** ((p.gain ?? 9) / 20)
  const width = p.width ?? 0.34
  const period = Math.max(128, Math.round((p.at ?? 0.235) * sr))
  const grain = Math.max(64, 2 * Math.round((0.036 * sr) / (p.density ?? 1)))
  const maxDelay = Math.ceil(Math.min(8 * sr, Math.max(period, ...(p.periods ?? []).map((x) => x * sr))))
  const ringSize = k === 'grainDelay' ? maxDelay + grain * 6 + 4 : 1
  const line = seed?.lines ?? [new Float32Array(ringSize), new Float32Array(ringSize)]
  if (seed && k === 'grainDelay') seed.lines = line
  const ratios =
    p.body === 'plate'
      ? [1, 1.59, 2.14, 2.3, 2.65, 3.16]
      : p.body === 'tube'
        ? [1, 3, 5, 7, 9, 11]
        : [1, 2.008, 3.02, 4.19, 5.54, 7.7]
  const modes = ratios.filter((v) => v * cutoff < sr * 0.48)
  const pitch = p.grainPitch === undefined ? width : 1 - 2 ** (p.grainPitch / 12)
  let cursor = 0,
    prevTime = -1,
    randomSeed = seed?.randomSeed ?? 9013,
    drift1 = seed?.drift1 ?? 0,
    drift2 = seed?.drift2 ?? 0
  const random = () => (randomSeed = (Math.imul(randomSeed, 1664525) + 1013904223) | 0) / 2147483648
  // A bounded seek can start far beyond frame zero. Advance the deterministic
  // noise generator by composing its steps, without replaying the skipped audio.
  if (seed?.frame && seed.randomSeed === undefined) {
    const draws = k === 'grainDelay' ? Math.ceil(seed.frame / (grain / 2)) : 0
    let skip = k === 'modalBody' && p.exciter === 'air' ? seed.frame * 2 : Math.max(0, draws - 2)
    let multiplier = 1664525,
      increment = 1013904223
    while (skip > 0) {
      if (skip % 2) randomSeed = (Math.imul(randomSeed, multiplier) + increment) | 0
      increment = Math.imul(multiplier + 1, increment)
      multiplier = Math.imul(multiplier, multiplier)
      skip = Math.floor(skip / 2)
    }
    for (let i = Math.max(0, draws - 2); i < draws; i++) {
      const drift = random() * (p.scatter ?? 0) * grain
      if (i % 2) drift2 = drift
      else drift1 = drift
    }
  }
  const read = (x: Float32Array, k: number) => {
    const at = (k + ringSize * 8) % ringSize,
      j = Math.floor(at)
    return x[j] + (x[(j + 1) % ringSize] - x[j]) * (at - j)
  }
  const radius = Math.exp(-6.91 / (sr * (p.decay ?? 0.85)))
  const resonances = modes.map((v) => 2 * radius * Math.cos((2 * Math.PI * cutoff * v) / sr))
  const z1 = stored(12),
    z2 = stored(12)
  // 4x drive. Low-pass the saturated waveform before decimation. Delay dry by
  // the same 16 sub-samples as the FIR centre.
  const coeff = new Float64Array(33)
  let sum = 0
  for (let j = 0; j < 33; j++) {
    const x = j - 16
    coeff[j] =
      (x === 0 ? 0.22 : Math.sin(Math.PI * 0.22 * x) / (Math.PI * x)) *
      (0.42 - 0.5 * Math.cos((Math.PI * j) / 16) + 0.08 * Math.cos((Math.PI * j) / 8))
    sum += coeff[j]
  }
  const fir = [new Float64Array(64), new Float64Array(64)],
    dry = [new Float64Array(8), new Float64Array(8)]
  let frame = seed?.frame ?? 0
  const bias = p.cabinet === 'bright' ? 0.24 : p.cabinet === 'closed' ? -0.13 : 0.06
  const dc = Math.tanh(bias)
  return (
    l: Float32Array,
    r: Float32Array,
    n: number,
    keyL?: Float32Array,
    keyR?: Float32Array,
    offset = frame / sr,
  ) => {
    for (let i = 0; i < n; i++, frame++) {
      let move = p.sweep ?? ((p.gain ?? -1) > 0 ? 1 : -1)
      let delay = period
      if (k === 'grainDelay' || k === 'djFilter') {
        let time = offset + i / sr
        if (p.duration) time = ((time % p.duration) + p.duration) % p.duration
        if (p.periods && p.duration) {
          const at = (time / p.duration) * (p.periods.length - 1),
            j = Math.floor(at)
          delay = (p.periods[j] + ((p.periods[j + 1] ?? p.periods[j]) - p.periods[j]) * (at - j)) * sr
        }
        if (p.movement?.length) {
          if (time < prevTime) cursor = 0
          while (cursor + 1 < p.movement.length && p.movement[cursor + 1].time <= time) cursor++
          const a = p.movement[cursor],
            b = p.movement[cursor + 1]
          move = b
            ? a.value +
              (b.value - a.value) * Math.max(0, (time - a.time) / Math.max(0.00001, b.time - a.time))
            : a.value
          prevTime = time
        }
      }
      for (let ch = 0; ch < 2; ch++) {
        const out = ch ? r : l,
          x = out[i]
        let wet = x
        if (k === 'djFilter') {
          const band = norm * (low[ch] + g * (x - high[ch]))
          const lp = high[ch] + g * band
          low[ch] = 2 * band - low[ch]
          high[ch] = 2 * lp - high[ch]
          const hp = x - qInv * band - lp
          wet = x + Math.abs(move) * ((move > 0 ? hp : lp) - x)
        } else if (k === 'bandComp' || k === 'deEss') {
          low[ch] += a * (x - low[ch])
          const top = x - low[ch]
          if (k === 'bandComp') {
            high[ch] += b * (x - high[ch])
            lanes[3 * ch] = low[ch]
            lanes[3 * ch + 1] = high[ch] - low[ch]
            lanes[3 * ch + 2] = x - high[ch]
            const key = (ch ? keyR : keyL)?.[i] ?? x
            kLow[ch] += a * (key - kLow[ch])
            kHigh[ch] += b * (key - kHigh[ch])
            det[3 * ch] = kLow[ch]
            det[3 * ch + 1] = kHigh[ch] - kLow[ch]
            det[3 * ch + 2] = key - kHigh[ch]
            continue
          }
          {
            const s = Math.abs(top)
            env[ch] += (s - env[ch]) * (s > env[ch] ? attack : release)
            wet = x - top * Math.max(0, Math.min(0.92, 1 - threshold / (env[ch] + 1e-7)))
          }
        } else if (k === 'modalBody') {
          wet = 0
          const exc =
            p.exciter === 'strike'
              ? x - low[ch]
              : p.exciter === 'bow'
                ? Math.tanh(2.8 * (x + 0.08 * z1[ch * 6] * (1 - radius)))
                : p.exciter === 'air'
                  ? x * (0.8 + 0.42 * random())
                  : x
          low[ch] = x
          for (let j = 0; j < modes.length; j++) {
            const q = ch * 6 + j
            const y = exc + resonances[j] * z1[q] - radius * radius * z2[q]
            wet += ((y - z2[q]) * (1 - radius) * 1.8) / modes[j]
            z2[q] = z1[q]
            z1[q] = y
          }
          wet = Math.tanh(wet)
        } else if (k === 'grainDelay') {
          const head = frame % ringSize,
            phase = frame % grain
          if (!ch && phase === 0) drift1 = random() * (p.scatter ?? 0) * grain
          if (!ch && phase === grain / 2) drift2 = random() * (p.scatter ?? 0) * grain
          const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * phase) / grain)
          const tri = 1 - Math.abs((2 * phase) / grain - 1)
          const w = hann + (tri - hann) * (p.shape ?? 0)
          const speed = p.movement?.length ? 1 - 2 ** move : pitch
          const pos =
            head - Math.min(maxDelay, Math.max(delay, grain * (Math.max(0, -speed) + (p.scatter ?? 0)) + 2))
          const v1 = read(line[ch], pos - phase * speed - drift1)
          const v2 = read(line[ch], pos - ((phase + grain / 2) % grain) * speed - drift2)
          wet = w * v1 + (1 - w) * v2
          if (!p.freeze || frame < ringSize) line[ch][head] = x + Math.tanh(wet) * (p.depth ?? 0.35) * 0.92
        } else if (k === 'studioDrive') {
          const bank = fir[ch],
            head = (frame * 4) & 63
          dry[ch][frame & 7] = x
          for (let j = 0; j < 4; j++) {
            const s = low[ch] + (x - low[ch]) * (j + 1) * 0.25
            bank[head + j] = Math.tanh(s * drive + bias) - dc
          }
          low[ch] = x
          wet = 0
          for (let q = 0; q < 33; q++) wet += coeff[q] * bank[(head + 3 - q) & 63]
          wet /= sum * Math.max(1, Math.sqrt(drive))
          out[i] = dry[ch][(frame - 4) & 7] * (1 - mix) + wet * mix
          continue
        }
        out[i] = x + (wet - x) * mix
      }
      if (k === 'bandComp') {
        let left = 0,
          right = 0
        for (let j = 0; j < 3; j++) {
          const peak = Math.max(Math.abs(det[j]), Math.abs(det[3 + j]))
          env[j] += (peak - env[j]) * (peak > env[j] ? attack : release)
          const g = Math.min(1, (threshold / (env[j] + 1e-9)) ** power)
          left += g * lanes[j]
          right += g * lanes[3 + j]
        }
        l[i] += (left - l[i]) * mix
        r[i] += (right - r[i]) * mix
      }
    }
    if (seed) {
      seed.frame = frame
      seed.randomSeed = randomSeed
      seed.drift1 = drift1
      seed.drift2 = drift2
    }
  }
}

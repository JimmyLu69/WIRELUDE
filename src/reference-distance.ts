// The index lives with the imported audio in memory. No pitch, timing or
// fingerprint is included in a portable recipe, a project or the agent API.
export type TimedPitch = { pitch: number; at: number; seconds?: number }
type Peak = { chunk: number; peaks: number[]; strengths?: number[] }
export function peakGrid(frames: Peak[], dt: number, bpm: number | null) {
  // Two overlapping registers. Each bit represents a possible transposition.
  // Pool adjacent frames independently inside each continuous excerpt.
  const registers = [50, 56].map((base) => {
    const masks = new Uint32Array(frames.length),
      attacks = new Uint32Array(frames.length),
      prominent = new Uint32Array(frames.length)
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]
      for (let j = i - 1; j <= i + 1; j++) {
        if (frames[j]?.chunk !== f.chunk) continue
        for (const p of frames[j].peaks.slice(0, 3)) {
          if (p < base || p >= base + 32) continue
          const bit = 1 << (p - base)
          masks[i] |= bit
          // A sustained voice slipping in and out of the loudest pair
          // is not another attack. Require a fresh peak or a real rise.
          const current = frames[j],
            prior = frames[j - 3]
          const pos = current.peaks.indexOf(p)
          if (pos === 0) prominent[i] |= bit
          const old = prior?.chunk === f.chunk ? prior.peaks.indexOf(p) : -1
          const rise = old < 0 || (current.strengths?.[pos] ?? 0) > 3 * (prior.strengths?.[old] ?? Infinity)
          const stable = [j - 1, j + 1].some(
            (k) => frames[k]?.chunk === f.chunk && frames[k].peaks.includes(p),
          )
          const sustained =
            [j - 4, j - 5, j - 6, j - 7].filter((k) => {
              const earlier = frames[k]
              if (earlier?.chunk !== f.chunk) return false
              const index = earlier.peaks.indexOf(p)
              return (
                index >= 0 &&
                (earlier.strengths?.[index] ?? 0) > (current.strengths?.[pos] ?? Infinity) * 0.72
              )
            }).length >= 2
          if (pos < 2 && rise && stable && !sustained && (old < 0 || old >= 2)) attacks[i] |= bit
        }
      }
    }
    // Pack onset positions separately. A window with fewer than four
    // possible attacks cannot meet any of the pitch checks below.
    const live = new Uint32Array(Math.ceil(attacks.length / 32) + 1)
    // A metronomic partial in a kit can briefly win every frame over
    // a held chord. Count fresh events, not the three-frame tolerance.
    const frequency = Array<number>(32).fill(0)
    for (let i = 0; i < attacks.length; i++) {
      let onset = attacks[i] & ~attacks[i - 1]
      while (onset) {
        const bit = onset & -onset
        frequency[31 - Math.clz32(bit)]++
        onset ^= bit
      }
    }
    const total = frequency.reduce((a, b) => a + b, 0)
    const pedal = frequency.reduce((mask, n, p) => (n >= 8 && n > total * 0.22 ? mask | (1 << p) : mask), 0)
    const intervals: number[] = []
    let last = -1
    for (let i = 0; i < attacks.length; i++)
      if (attacks[i] & ~pedal) {
        live[i >>> 5] |= 1 << (i & 31)
        if (attacks[i] & ~pedal & ~attacks[i - 1]) {
          if (last >= 0 && frames[i].chunk === frames[last].chunk && (i - last) * dt >= 0.09)
            intervals.push(i - last)
          last = i
        }
      }
    const middle = intervals.sort((a, b) => a - b)[intervals.length >> 1]
    const period =
      intervals.length >= 4 &&
      intervals.filter((d) => Math.abs(d - middle) <= 1).length >= intervals.length * 0.7
        ? middle
        : undefined
    return { masks, attacks, base, live, prominent, pedal, period, events: intervals.length }
  })
  const active = new Set<number>()
  for (const f of frames) for (const p of f.peaks.slice(0, 2)) active.add(p)
  return {
    dt,
    bpm,
    registers,
    chunks: Uint8Array.from(frames, (f) => f.chunk),
    usable: active.size >= 3 && registers.some((r) => r.events >= 3),
  }
}
const key = (a: number[]) => a.slice(1).reduce((v, n) => v * 256 + n - a[0] + 128, 0)
const distinct = (a: number[]) => {
  const d = a.slice(1).map((n, i) => n - a[i])
  return new Set(a).size >= 4 && new Set(d).size >= 3 && d.some((n) => n < 0) && d.some((n) => n > 0)
}
export function motifIndex(lines: number[][]) {
  const exact = new Set<number>(),
    contour = new Set<number>(),
    hooks = new Set<number>(),
    repeated = new Set<number>()
  const anchors = new Map<number, number[][]>()
  for (const raw of lines) {
    const line = raw.filter((p, i) => !i || p !== raw[i - 1])
    const last = new Map<number, number>()
    for (let i = 0; i + 5 <= line.length; i++) {
      const hook = line.slice(i, i + 5)
      if (distinct(hook)) {
        const id = key(hook)
        if (i - (last.get(id) ?? i) >= 5) repeated.add(id)
        if (!last.has(id)) last.set(id, i)
        hooks.add(id)
      }
      if (i + 6 <= line.length) exact.add(key(line.slice(i, i + 6)))
      if (i + 8 > line.length) continue
      const a = line.slice(i, i + 8)
      const d = a.slice(1).map((p, j) => p - a[j])
      contour.add(
        d.reduce(
          (v, n) =>
            v * 12 +
            Math.sign(n) *
              (Math.abs(n) < 3 ? 1 : Math.abs(n) <= 5 ? 2 : Math.abs(n) <= 8 ? 3 : Math.abs(n) <= 12 ? 4 : 5),
          0,
        ),
      )
      if (!distinct(a)) continue
      for (let j = 0; j <= 5; j++) {
        const k = key(a.slice(j, j + 3))
        const list = anchors.get(k) ?? []
        if (list.length < 32 && !list.some((row) => row.every((v, k) => v === a[k]))) list.push(a)
        anchors.set(k, list)
      }
    }
  }
  return {
    exact,
    contour,
    hooks,
    repeated,
    anchors,
    grid: undefined as ReturnType<typeof peakGrid> | undefined,
  }
}
export type MotifIndex = ReturnType<typeof motifIndex>
export const hasEvidence = (index: MotifIndex) =>
  !!(index.exact.size || index.hooks.size || index.grid?.usable)
// With a 1.31 budget and a minimum substitution cost of 0.65,
// two gaps, or even one gap plus a substitution, cannot pass.
// Compare only viable paths, including the shifted seven/nine-note cases.
function aligned(a: number[], b: number[]) {
  if (Math.abs(a.length - b.length) > 1) return false
  for (let k = 0; k < 3; k++) {
    const shift = a[k] - b[k]
    if (k && (shift === a[0] - b[0] || (k === 2 && shift === a[1] - b[1]))) continue
    if (a.length === b.length) {
      let cost = 0
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs(a[i] - b[i] - shift)
        if (delta) cost += delta === 1 ? 0.65 : 1
        if (cost > 1.31) break
      }
      if (cost <= 1.31) return true
    } else {
      let i = 0,
        j = 0
      while (i < a.length && j < b.length && a[i] - b[j] === shift) {
        i++
        j++
      }
      if (a.length > b.length) i++
      else j++
      while (i < a.length && j < b.length && a[i] - b[j] === shift) {
        i++
        j++
      }
      if (i === a.length && j === b.length) return true
    }
  }
  return false
}
export function collides(source: MotifIndex, take: MotifIndex) {
  for (const k of take.exact) if (source.exact.has(k)) return true
  for (const k of take.contour) if (source.contour.has(k)) return true
  for (const k of take.hooks) if (source.repeated.has(k)) return true
  for (const k of take.repeated) if (source.hooks.has(k)) return true
  return false
}
export function nearLine(source: MotifIndex, a: number[]) {
  if (a.length < 7 || !distinct(a)) return false
  const seen = new Set<number[]>()
  for (let j = 0; j + 3 <= a.length; j++) {
    const list = source.anchors.get(key(a.slice(j, j + 3)))
    if (!list) continue
    for (const line of list)
      if (!seen.has(line)) {
        seen.add(line)
        if (aligned(line, a)) return true
      }
  }
  return false
}
// Bounded time warping for borderline matches. Move by at most one frame
// between adjacent attacks and penalize a bent time path. Never bridge a cut.
function warp(
  grid: NonNullable<MotifIndex['grid']>,
  attacks: Uint32Array,
  start: number,
  offsets: number[],
  shifts: number[],
  keys: number,
) {
  while (keys) {
    const key = keys & -keys
    keys ^= key
    let row = [0.35, 0.18, 0, 0.18, 0.35]
    for (let j = 0; j < offsets.length; j++) {
      const previous = row
      row = previous.map((cost, k) => {
        const at = start + offsets[j] + k - 2
        if (grid.chunks[at] !== grid.chunks[start]) return Infinity
        const path = Math.min(
          cost,
          (previous[k - 1] ?? Infinity) + 0.18,
          (previous[k + 1] ?? Infinity) + 0.18,
        )
        return path + ((attacks[at] >>> shifts[j]) & key ? 0 : 1)
      })
    }
    if (Math.min(...row) < 2.6) return true
  }
  return false
}
// Match a candidate against simultaneous spectral ridges without assuming
// that any one of them stays loudest. Relative times allow tempo changes.
// Bit-sliced counters test all possible keys at once. Require fresh attacks
// as well as pitch support to reject sustained chords under a different tune.
function possibleStarts(live: Uint32Array, word: number, offsets: number[]) {
  let once = 0,
    twice = 0,
    three = 0,
    four = 0
  for (const t of offsets) {
    const k = word + (t >>> 5),
      bit = t & 31
    const x = bit ? (live[k] >>> bit) | (live[k + 1] << (32 - bit)) : live[k]
    four |= three & x
    three |= twice & x
    twice |= once & x
    once |= x
  }
  return four
}
// Offset patterns recur across every pitch hypothesis on a drum grid.
// Each immutable recording owns its bounded bitset cache.
const startCache = new WeakMap<Uint32Array, Map<string, Uint32Array>>()
function onsetWords(live: Uint32Array, offsets: number[], id: string, length: number) {
  let memo = startCache.get(live)
  if (!memo) startCache.set(live, (memo = new Map()))
  let words = memo.get(id)
  if (words) return words
  words = new Uint32Array(Math.max(0, Math.ceil((length - offsets[offsets.length - 1]) / 32)))
  for (let w = 0; w < words.length; w++) words[w] = possibleStarts(live, w, offsets)
  if (memo.size >= 1024) memo.clear()
  memo.set(id, words)
  return words
}
// A region stretch changes both ticks and seconds. Infer a new scale from
// repeated subdivisions, independently of the session's nominal tempo.
const stretches = new WeakMap<TimedPitch[], { ticks: number[]; ratios: number[] }>()
function intervalScales(ticks: number[], notes: TimedPitch[]) {
  const cached = stretches.get(notes)
  if (cached && cached.ticks.length === ticks.length && ticks.every((v, i) => cached.ticks[i] === v))
    return cached.ratios
  const votes = new Map<number, number>()
  for (let j = 1; j < ticks.length; j++)
    for (let k = 0; k < j; k++) {
      const gap = ticks[j] - ticks[k]
      if (gap < 1.45 || gap > 32) continue
      for (let beats = Math.ceil((gap * 0.72) / 2); beats <= (gap * 1.32) / 2; beats++) {
        const r = Math.round(((beats * 2) / gap) * 1000)
        votes.set(r, (votes.get(r) ?? 0) + 1)
      }
    }
  const best = [...votes].sort((a, b) => b[1] - a[1] || Math.abs(a[0] - 1000) - Math.abs(b[0] - 1000))
  const ratios = best
    .filter(([r, n]) => n >= 2 && n >= best[0][1] * 0.6 && Math.abs(r - 1000) > 12)
    .slice(0, 2)
    .map(([r]) => r / 1000)
  stretches.set(notes, { ticks, ratios })
  return ratios
}
export function overlapping(grid: NonNullable<MotifIndex['grid']>, notes: TimedPitch[], embedded = false) {
  const n = notes.length
  if (n < 5 || n > 10) return false
  const pitches = notes.map((n) => n.pitch),
    low = Math.min(...pitches)
  if (new Set(pitches).size < 3 || Math.max(...pitches) - low >= 32) return false
  const repeated = n <= 6 && pitches.some((p, i) => i && pitches[i - 1] === p)
  const shifts = pitches.map((p) => p - low)
  const times = notes.map((n) => n.at - notes[0].at)
  const measured = notes[0].seconds !== undefined
  const seconds = measured
    ? notes.map((n) => n.seconds! - notes[0].seconds!)
    : times.map((t) => (t * 15) / (grid.bpm ?? 120))
  const steps = times[n - 1]
  if (!steps || !seconds[n - 1]) return false
  const ratios = [1]
  if (grid.bpm) {
    // Pick the closest metrical octave in performed time. Trying every
    // octave multiplies unrelated matches in repeating accompaniment.
    const rate = (steps * 15) / (grid.bpm * seconds[n - 1])
    const closest = [rate, rate / 2, rate * 2].sort(
      (a, b) => Math.abs(Math.log2(a)) - Math.abs(Math.log2(b)),
    )[0]
    ratios.push(closest)
  } else if (measured && n >= 7) {
    // An uncertain beat can still contain a stable local sequence of attacks.
    const interval = grid.registers.find((r) => r.period)?.period
    const median = seconds
      .slice(1)
      .map((v, i) => v - seconds[i])
      .sort((a, b) => a - b)[(n - 1) >> 1]
    if (interval && median > 0) {
      const ratio = (interval * grid.dt) / median
      if (ratio >= 0.7 && ratio <= 1.35) ratios.push(ratio)
    }
  }
  if (!measured) ratios.push(0.5, 2)
  if (measured && n >= 7) ratios.push(...intervalScales(times, notes))
  const seen = new Set<number>()
  for (const ratio of ratios) {
    const offsets = seconds.map((t) => Math.round((t * ratio) / grid.dt))
    const end = offsets[n - 1]
    if (end < 6 || seen.has(end)) continue
    seen.add(end)
    const id = offsets.join(',')
    for (const { masks, attacks, base, live, prominent, pedal } of grid.registers) {
      // Only six notes of the upper register extend beyond the first.
      const highest = Math.max(...shifts)
      const legal = base === 50 ? -1 : -1 << Math.max(0, 26 - highest)
      const firstOffset = offsets[1]
      const words = onsetWords(live, offsets, id, masks.length)
      for (let word = 0; word < words.length; word++) {
        let starts = words[word]
        while (starts) {
          const flag = starts & -starts
          starts ^= flag
          const i = word * 32 + 31 - Math.clz32(flag)
          if (i + end >= masks.length) break
          if (grid.chunks[i] !== grid.chunks[i + end]) continue
          const a = masks[i] >>> shifts[0],
            b = masks[i + firstOffset] >>> shifts[1]
          if (!((a | b) & legal)) continue
          let all = legal,
            one = 0,
            close = -1,
            first = 0,
            second = 0,
            third = 0,
            fourth = 0,
            fifth = 0,
            sixth = 0
          for (let j = 0; j < n; j++) {
            const x = i + offsets[j],
              bit = masks[x] >>> shifts[j],
              hit = (attacks[x] & ~pedal) >>> shifts[j]
            close &= bit | (bit << 1) | (bit >>> 1)
            one = (one & bit) | all
            all &= bit
            if (!one) break
            sixth |= fifth & hit
            fifth |= fourth & hit
            fourth |= third & hit
            third |= second & hit
            second |= first & hit
            first |= hit
            if (j === n - 1) {
              if (n <= 6) {
                let keys = all & (n === 5 ? fourth : fifth)
                while (keys) {
                  const k = keys & -keys
                  keys ^= k
                  let strong = 0
                  for (let q = 0; q < n; q++) {
                    const t = i + offsets[q]
                    const trail = Math.min(t + 2, i + (offsets[q + 1] ?? offsets[q] + 3) - 1)
                    if (
                      ((prominent[t] | (grid.chunks[trail] === grid.chunks[i] ? prominent[trail] : 0)) >>>
                        shifts[q]) &
                      k
                    )
                      strong++
                  }
                  const separate =
                    !repeated ||
                    offsets.every(
                      (off, j) => !j || pitches[j - 1] !== pitches[j] || off - offsets[j - 1] >= 4,
                    )
                  const smooth = pitches.every((p, j) => !j || Math.abs(p - pitches[j - 1]) <= 10)
                  // A distinctive short run needs four fresh attacks and
                  // three dominant pitches. Repeated/rapid accompaniment
                  // must have another onset or a fully dominant contour.
                  if (strong >= 2 && fifth & k) return true
                  if (
                    strong >= 3 &&
                    (!embedded ||
                      (separate && (strong === n || (smooth && (!repeated || new Set(pitches).size >= 4)))))
                  )
                    return true
                }
                break
              }
              const plausible = (all & fifth) | (one & sixth) | (n > 7 ? one & fourth & close : 0)
              if (plausible) {
                let once = 0,
                  twice = 0
                for (let q = 0; q < n; q++) {
                  const bit = prominent[i + offsets[q]] >>> shifts[q]
                  twice |= once & bit
                  once |= bit
                }
                if (((all & fifth) | (one & sixth)) & twice) return true
                if (n > 7 && warp(grid, attacks, i, offsets, shifts, twice & one & fourth & close))
                  return true
              }
            }
          }
        }
      }
    }
  }
  return false
}

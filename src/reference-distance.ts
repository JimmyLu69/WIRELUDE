// The index lives with the imported audio in memory. No pitch, timing or
// fingerprint is included in a portable recipe, a project or the agent API.
export type TimedPitch = { pitch: number; at: number; seconds?: number }
type Peak = { chunk: number; peaks: number[]; strengths?: number[] }
export function peakGrid(frames: Peak[], dt: number, bpm: number | null) {
  // Two overlapping registers. Each bit represents a possible transposition.
  // Pool adjacent frames independently inside each continuous excerpt.
  const registers = [50, 56].map((base) => {
    const masks = new Uint32Array(frames.length),
      attacks = new Uint32Array(frames.length)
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
    for (let i = 0; i < attacks.length; i++) if (attacks[i]) live[i >>> 5] |= 1 << (i & 31)
    return { masks, attacks, base, live }
  })
  return { dt, bpm, registers, chunks: Uint8Array.from(frames, (f) => f.chunk) }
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
        d.reduce((v, n) => v * 8 + Math.sign(n) * (Math.abs(n) < 3 ? 1 : Math.abs(n) <= 5 ? 2 : 3), 0),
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
// Banded dynamic alignment. Equal pitches after transposition cost nothing,
// semitone changes cost less than replacing a note. Allow one inserted attack.
function aligned(a: number[], b: number[]) {
  const shifts = new Set([a[0] - b[0], a[1] - b[1], a[2] - b[2]])
  for (const shift of shifts) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
      let diag = row[0]
      row[0] = i
      for (let j = 1; j <= b.length; j++) {
        const old = row[j],
          diff = Math.abs(a[i - 1] - b[j - 1] - shift)
        row[j] =
          Math.abs(i - j) > 1
            ? 9
            : Math.min(diag + (diff === 0 ? 0 : diff === 1 ? 0.65 : 1), old + 1, row[j - 1] + 1)
        diag = old
      }
    }
    if (row[b.length] <= 1.31) return true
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
export function overlapping(grid: NonNullable<MotifIndex['grid']>, notes: TimedPitch[]) {
  const n = notes.length
  if (n < 5 || n > 10) return false
  const pitches = notes.map((n) => n.pitch),
    low = Math.min(...pitches)
  if (new Set(pitches).size < 3 || Math.max(...pitches) - low >= 32) return false
  if (n <= 6 && !distinct(pitches)) return false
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
  }
  if (!measured) ratios.push(0.5, 2)
  const seen = new Set<number>()
  for (const ratio of ratios) {
    const offsets = seconds.map((t) => Math.round((t * ratio) / grid.dt))
    const end = offsets[n - 1]
    if (end < 10 || seen.has(end)) continue
    seen.add(end)
    for (const { masks, attacks, base, live } of grid.registers) {
      // Only six notes of the upper register extend beyond the first.
      const highest = Math.max(...shifts)
      const legal = base === 50 ? -1 : -1 << Math.max(0, 26 - highest)
      const firstOffset = offsets[1]
      for (let word = 0; word * 32 + end < masks.length; word++) {
        let starts = possibleStarts(live, word, offsets)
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
              hit = attacks[x] >>> shifts[j]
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
                if (all & (n === 5 ? fifth : sixth)) return true
                break
              }
              if (n === 7) {
                if (all & fourth || one & sixth || one & close & fifth) return true
                break
              }
              if (all & fifth || one & sixth || one & close & fifth) return true
              if (one & fourth & close && warp(grid, attacks, i, offsets, shifts, one & fourth & close))
                return true
            }
          }
        }
      }
    }
  }
  return false
}

// At the slowest project tempo a quarter note lasts one second. Leave a
// little room for a late beat before closing a series.
export const TAP_SETTLE_MS = 1150
const MIN_INTERVAL = 210
const WINDOW = 8

export type TapSeries = { times: number[]; bpm?: number }

export function addTap(previous: TapSeries | undefined, now: number): TapSeries | undefined {
  if (!Number.isFinite(now)) return previous
  const last = previous?.times.at(-1)
  if (last === undefined || now - last >= TAP_SETTLE_MS) return { times: [now] }
  if (now - last < MIN_INTERVAL) return previous

  const times = [...previous!.times.slice(1 - WINDOW), now]
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b)
  const middle = Math.floor(gaps.length / 2)
  const median = (gaps[middle] + gaps[gaps.length - 1 - middle]) / 2
  // Drop an isolated missed beat or accidental extra tap, then average the
  // remaining intervals in time rather than averaging rounded BPM estimates.
  const close = gaps.filter((gap) => Math.abs(gap - median) <= median * 0.25)
  const use = close.length >= 2 ? close : gaps
  const interval = use.reduce((a, b) => a + b, 0) / use.length
  const bpm = Math.max(60, Math.min(180, Math.round(60000 / interval)))
  return { times, bpm }
}

import { useEffect, useRef, useState } from 'react'
import type { ParamSpec } from './patchTypes.ts'

type Point = { step: number; value: number }
type Lane = Point[]
export type WriteLane = {
  points: Lane
  span: number
  region?: [number, number]
  revision: number
  disabled?: string
  read: () => number
  commit: (points: Lane) => void
  notify: (message: string) => void
}
const tick = 1 / 1024
const maxPoints = 512
function valueAt(points: Lane, base: number, step: number) {
  let last = { step: 0, value: base }
  for (const next of points) {
    if (next.step > step)
      return last.value + ((next.value - last.value) * (step - last.step)) / (next.step - last.step)
    last = next
  }
  return last.value
}

// Keep the largest deviations from a straight ramp first. Only new points are
// simplified, never automation outside the gesture.
function simplify(points: Lane, limit: number) {
  if (points.length <= limit) return points
  const picked = new Set([0, points.length - 1])
  function inspect(from: number, to: number) {
    const a = points[from],
      b = points[to]
    let error = 0,
      index = from
    for (let i = from + 1; i < to; i++) {
      const p = points[i]
      const deviation = Math.abs(
        p.value - a.value - ((b.value - a.value) * (p.step - a.step)) / (b.step - a.step),
      )
      if (deviation > error) {
        index = i
        error = deviation
      }
    }
    return { from, to, error, index }
  }
  const gaps = [inspect(0, points.length - 1)]
  while (picked.size < limit && gaps.length) {
    const best = gaps.reduce((a, b) => (a.error > b.error ? a : b))
    if (!best.error) break
    picked.add(best.index)
    gaps.splice(gaps.indexOf(best), 1, inspect(best.from, best.index), inspect(best.index, best.to))
  }
  return points.filter((_, i) => picked.has(i))
}

// A completed lap replaces the previous one. Only the last lap and the last
// partial lap can still be audible, even if the pointer is held indefinitely.
export class AutomationTake {
  private current: Lane = []
  private previous?: Lane
  constructor(
    private start: number,
    private end: number,
  ) {}
  private push(step: number, value: number) {
    const points = this.current
    const last = points.at(-1)
    if (last?.step === step) last.value = value
    else points.push({ step, value })
    if (points.length > 4096) this.current = simplify(points, 1024)
  }
  sample(raw: number, value: number) {
    if (!Number.isFinite(raw) || !Number.isFinite(value)) return
    const step = Math.min(this.end - tick, Math.max(this.start, Math.round(raw / tick) * tick))
    const last = this.current.at(-1)
    if (last && step < last.step) {
      this.push(this.end - tick, last.value)
      this.previous = this.current
      this.current = []
      this.push(this.start, value)
    }
    this.push(step, value)
  }
  merge(original: Lane, base: number, spec: ParamSpec, span: number): Lane {
    if (!this.current.length) return original
    const round = (value: number) => (spec.step === 1 ? Math.round(value) : value)
    const old = original.toSorted((a, b) => a.step - b.step)
    const audible = old.filter((p) => p.step < span)
    const ranges = [this.current]
    const next = this.current.at(-1)!.step + tick
    const prev = this.previous
    if (prev) {
      if (next < prev[0].step) ranges.push(prev)
      else if (next < this.end) {
        const value = round(valueAt(prev, base, next))
        ranges[0] = [...this.current, { step: next, value }, ...prev.filter((p) => p.step > next)]
      }
    }
    const inside = (step: number) => ranges.some((r) => r[0].step <= step && step <= r.at(-1)!.step)
    const keep = old.filter((p) => !inside(p.step))
    // Web Audio ramps linearly. Restore the old curve on either side of the
    // punch, including a previously empty lane's static value.
    for (const range of ranges)
      for (const [edge, dir] of [
        [range[0].step, -1],
        [range.at(-1)!.step, 1],
      ]) {
        const step = edge + dir * tick
        if (step < 0 || step >= span || inside(step) || keep.some((p) => Math.abs(p.step - edge) <= tick))
          continue
        keep.push({ step, value: round(valueAt(audible, base, step)) })
      }
    ranges.forEach((r, i) => {
      ranges[i] = r.filter((p, j) => r[j - 1]?.value !== p.value || r[j + 1]?.value !== p.value)
    })
    const min = ranges.map((r) => Math.min(2, r.length))
    const budget = maxPoints - keep.length - min.reduce((sum, n) => sum + n, 0)
    if (budget < 0) throw Error('Automation lane full. Remove points or record over a longer section.')
    const extras = ranges.map((r, i) => r.length - min[i])
    const total = extras.reduce((sum, n) => sum + n, 0)
    const result = [...keep]
    ranges.forEach((r, i) => {
      const allowance = total ? Math.floor((budget * extras[i]) / total) : 0
      result.push(...simplify(r, min[i] + allowance))
    })
    return result.sort((a, b) => a.step - b.step)
  }
}

export function AutomationControl({
  lane,
  p,
  value,
  update,
}: {
  lane: WriteLane
  p: ParamSpec
  value: number
  update: (x: number) => void
}) {
  const [level, show] = useState<number>()
  const job = useRef<
    { take: AutomationTake; id: number; value: number; changed: boolean; frame: number } | undefined
  >(undefined)
  const latest = useRef({ lane, value, update })
  latest.current = { lane, value, update }
  function cancel() {
    const run = job.current
    if (!run) return
    cancelAnimationFrame(run.frame)
    job.current = undefined
    const { lane, value, update } = latest.current
    const now = lane.read()
    update(
      valueAt(
        lane.points.filter((p) => p.step < lane.span).sort((a, b) => a.step - b.step),
        value,
        now,
      ),
    )
    show(undefined)
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && job.current) {
        e.preventDefault()
        cancel()
      }
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', escape, true)
      cancel()
    }
  }, [])
  function start(id: number) {
    if (job.current) return
    const first = lane.read()
    const [lo, hi] =
      lane.region && first >= lane.region[0] && first < lane.region[1] ? lane.region : [0, lane.span]
    const take = new AutomationTake(lo, hi)
    take.sample(first, value)
    job.current = { take, id, value, changed: false, frame: 0 }
    show(value)
    function sample() {
      const run = job.current
      if (!run) return
      run.take.sample(latest.current.lane.read(), run.value)
      latest.current.update(run.value)
      run.frame = requestAnimationFrame(sample)
    }
    sample()
  }
  function change(next: number) {
    const run = job.current
    if (!run) return
    run.changed ||= next !== run.value
    run.value = next
    run.take.sample(lane.read(), next)
    show(next)
    update(next)
  }
  function finish(id: number) {
    const run = job.current
    if (!run || run.id !== id) return
    run.take.sample(lane.read(), run.value)
    cancel()
    if (!run.changed) return
    try {
      lane.commit(run.take.merge(lane.points, value, p, lane.span))
    } catch (e) {
      lane.notify((e as Error).message)
    }
  }
  return (
    <>
      <input
        type="range"
        aria-label={p.label}
        min={p.min}
        max={p.max}
        step={p.step}
        value={level ?? value}
        style={{ accentColor: 'var(--warning)', touchAction: 'none' }}
        onPointerDown={(e) => {
          if (e.button !== 0 || job.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          start(e.pointerId)
        }}
        onPointerUp={(e) => finish(e.pointerId)}
        onPointerCancel={cancel}
        onLostPointerCapture={(e) => {
          if (job.current?.id === e.pointerId) cancel()
        }}
        onKeyDown={(e) => {
          if (/^(Arrow|Page|Home|End)/.test(e.key)) start(-1)
        }}
        onKeyUp={(e) => {
          if (/^(Arrow|Page|Home|End)/.test(e.key)) finish(-1)
        }}
        onBlur={cancel}
        onChange={(e) => change(+e.currentTarget.value)}
      />
      <small style={{ color: 'var(--warning)' }}>
        {level === undefined
          ? 'Drag to record · ' + lane.points.length + ' points'
          : 'Writing ' + level + (p.unit ? ' ' + p.unit : '') + ' · Esc cancels'}
      </small>
    </>
  )
}

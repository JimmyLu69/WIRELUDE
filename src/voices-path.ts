// A gesture is a compact list of [normalized time, X voltage, Y voltage] triples.
export type MotionPoint = [number, number, number]

export function motionPath(text?: string): MotionPoint[] {
  if (text && text.length <= 8192) {
    try {
      const list = JSON.parse(text)
      if (
        Array.isArray(list) &&
        list.length > 1 &&
        list.length <= 256 &&
        list.every(
          (p, i) =>
            Array.isArray(p) &&
            p.length === 3 &&
            p.every((v) => Number.isFinite(v) && Math.abs(v) <= 1) &&
            p[0] >= 0 &&
            (!i || p[0] > list[i - 1][0]),
        )
      )
        return list
    } catch {
      /* Use the editable default below. */
    }
  }
  return [
    [0, -0.7, -0.45],
    [0.22, 0.4, 0.67],
    [0.5, 0.75, -0.6],
    [0.72, -0.5, 0.35],
    [1, -0.7, -0.45],
  ]
}

export function trajectory(path: MotionPoint[], axis: number) {
  let i = 1
  return (time: number) => {
    while (i + 1 < path.length && path[i][0] < time) i++
    const [t, x, y] = path[i - 1]
    const [end, u, v] = path[i]
    const f = Math.max(0, Math.min(1, (time - t) / (end - t)))
    const a = x + (u - x) * f
    const b = y + (v - y) * f
    return axis === 0 ? a : axis === 1 ? b : Math.min(1, Math.hypot(a, b))
  }
}

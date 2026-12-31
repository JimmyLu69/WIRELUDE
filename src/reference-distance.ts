// Fingerprints are local rejection criteria. They never enter a Style or a project.
// Collapse held and repeated pitches, and ignore the absolute key and tempo.
// Six distinct onsets (five intervals) catch transposition. A longer window
// tolerates small interval substitutions that keep the same kind of movement.
export function motifIndex(lines: number[][]) {
  const exact = new Set<number>()
  const contour = new Set<number>()
  for (const pitches of lines) {
    const deltas: number[] = []
    for (let i = 1; i < pitches.length; i++) {
      const d = pitches[i] - pitches[i - 1]
      if (!d) continue
      deltas.push(d)
      if (deltas.length > 7) deltas.shift()
      if (deltas.length >= 5) exact.add(deltas.slice(-5).reduce((v, n) => v * 256 + n + 128, 0))
      if (deltas.length === 7)
        contour.add(
          deltas.reduce((v, n) => v * 8 + Math.sign(n) * (Math.abs(n) < 3 ? 1 : Math.abs(n) <= 5 ? 2 : 3), 0),
        )
    }
  }
  return { exact, contour }
}
export type MotifIndex = ReturnType<typeof motifIndex>
export function collides(source: MotifIndex, take: MotifIndex) {
  for (const k of take.exact) if (source.exact.has(k)) return true
  for (const k of take.contour) if (source.contour.has(k)) return true
  return false
}

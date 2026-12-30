// Labelled, symbolic probes only. There is no rendering or listening vote here.
export function recognize({ harmony, challenge, challenges, scoreMap }) {
  const results = {}
  function check(group, expected, actual) {
    const metric = (results[group] ??= { total: 0, correct: 0, errors: [] })
    metric.total++
    if (expected === actual) metric.correct++
    else metric.errors.push({ expected, actual })
  }
  const roots = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
  const vectors = [
    ['', [0, 4, 7]],
    ['m', [0, 3, 7]],
    ['dim', [0, 3, 6]],
    ['sus4', [0, 5, 7]],
    ['maj7', [0, 4, 7, 11]],
    ['7', [0, 4, 7, 10]],
    ['m7', [0, 3, 7, 10]],
    [' major', [0, 2, 4, 5, 7, 9, 11]],
    [' minor', [0, 2, 3, 5, 7, 8, 10]],
  ]
  roots.forEach((name, root) => {
    for (const [symbol, pitches] of vectors) {
      const isChord = symbol[0] !== ' '
      // A tonic accent disambiguates a mode from its relative. Include background leakage.
      const bins = Array(12).fill(0.005)
      pitches.forEach((pc, i) => {
        bins[(pc + root) % 12] = !isChord && i === 0 ? 2 : 1
      })
      check(isChord ? 'chords' : 'keys', name + symbol, harmony(bins, isChord)?.name)
    }
  })
  check('uncertainty', null, harmony(Array(12).fill(0)))
  check('uncertainty', null, harmony([1, ...Array(11).fill(0)], true))
  check('uncertainty', true, Boolean(harmony([1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1])?.alternative))
  const { project } = challenge(challenges.find((t) => t.id === 'balanced-bars'))
  const [lead, bass, pad, drums] = project.production.timeline.lanes
  check('repetition', 1, scoreMap(project).sections[1].repeatOf)
  // Keep time and interval relationships of the shipped fixture under transposition.
  const analysis = scoreMap(project).music.melody[0]
  for (const n of lead.clips[1].notes) n.pitch -= 12
  const changed = scoreMap(project)
  check('repetition', undefined, changed.sections[1].repeatOf)
  check('repetition', true, analysis.motifs.length > 0)
  check(
    'repetition',
    true,
    changed.music.melody[0].motifs.some((m) => m.bars.length === 2),
  )
  for (const lane of [lead, bass, pad, drums]) lane.clips.length = 1
  const hit = (step, pitch) => ({ step, pitch, length: 0.25, velocity: 0.7 })
  for (const [step, pct] of [
    [2, 50],
    [2.4, 60],
    [8 / 3, 66.67],
  ]) {
    drums.clips[0].notes = [hit(0, 36), hit(step, 42), hit(4, 36)]
    for (const [lag, match] of [
      [0, 100],
      [0.125, 100],
      [0.4, 50],
    ]) {
      bass.clips[0].notes = [hit(0, 36), hit(4 + lag, 36)]
      const { groove } = scoreMap(project).music
      check('timing', pct, groove.swingPct)
      check('timing', match, groove.kickBassPct)
      check('timing', Math.round(lag * 50) / 100, groove.bassLagSteps)
    }
  }
  return results
}

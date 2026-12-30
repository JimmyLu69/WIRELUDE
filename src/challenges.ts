// Twenty fixed starting conditions across five goals. All notes come from
// the shipped demo, transformed deterministically. No external audio or LLM.
import { demoProject } from './demo.ts'
import { makeClip, makeLane } from './production.ts'
import { goals, type MusicOptions } from './music-critic.ts'
import { validateProject } from './core.ts'
const fixtures = [
  'single',
  'duet',
  'overlap',
  'straight',
  'soft',
  'bright',
  'narrow',
  'bass',
  'unison',
  'sparse',
  'bars',
  'human',
  'pan',
  'stereo',
  'first-half',
  'lead-only',
  'locked-accompaniment',
  'locked',
  'silence',
  'drums',
] as const
export const challenges = goals.flatMap((goal, i) =>
  fixtures.map((fixture, j) => ({ id: goal + '-' + fixture, fixture, goal, i, j })),
)
export function challenge(task: (typeof challenges)[number]) {
  const { goal, j, fixture: name } = task
  const project = demoProject()
  project.bpm = 96 + j * 3
  project.name = 'Lab ' + task.id
  const make = (
    id: 'lead' | 'bass' | 'pad' | 'drums',
    source: 'guitar' | 'electricBass' | 'choir' | 'membrane',
  ) => {
    const lane = makeLane(source)
    const clip = makeClip(0, 16)
    clip.notes = project.tracks
      .find((t) => t.id === id)!
      .notes.filter((n) => n.step < 16)
      .map((n) => ({ ...n, length: Math.min(n.length, 16 - n.step), velocity: j === 3 ? 0.65 : n.velocity }))
    clip.id = id + '-phrase'
    lane.id = id + '-lane'
    lane.volume = 0.52
    lane.clips = [clip]
    lane.from = id
    lane.room = 0.08
    return lane
  }
  const a = make('lead', 'guitar'),
    b = make('bass', 'electricBass'),
    c = make('pad', 'choir'),
    d = make('drums', 'membrane')
  const lanes = j === 0 ? [a] : j === 1 ? [a, c] : name === 'drums' ? [d] : [a, b, c, d]
  const options: MusicOptions = { goal, budget: 3, master: 0.8, budgetMs: 30000 }
  switch (name) {
    case 'overlap':
      c.clips[0].notes = structuredClone(a.clips[0].notes)
      break
    case 'soft':
      a.style = 'soft'
      b.volume = 0.18
      break
    case 'bright':
      a.chain.push({ kind: 'equalizer', frequency: 4400, gain: 11, amount: 0.9 })
      break
    case 'narrow':
      a.chain.push({ kind: 'midSide', gain: -9, amount: 0.7 })
      break
    case 'bass':
      b.volume = 1.42
      break
    case 'unison':
      c.source = 'guitar'
      c.clips[0].notes = structuredClone(a.clips[0].notes)
      break
    case 'sparse':
      for (const l of lanes) l.clips[0].notes = l.clips[0].notes.slice(0, 2)
      break
    case 'bars':
      for (const l of lanes) l.clips.push({ ...structuredClone(l.clips[0]), at: 16, id: l.id + '-repeat' })
      break
    case 'human':
      for (const l of lanes) l.human = 0.6
      break
    case 'pan':
      a.pan = -0.68
      c.pan = 0.68
      break
    case 'stereo':
      c.room = 0.6
      d.room = 0.4
      break
    case 'first-half':
      options.from = 0
      options.to = 8
      break
    case 'lead-only':
      options.only = [a.id]
      break
    case 'locked-accompaniment':
      c.locked = true
      break
    case 'locked':
      for (const l of lanes) l.locked = true
      break
    case 'silence':
      for (const l of lanes) l.mute = true
      break
  }
  project.production = { timeline: { bars: name === 'bars' ? 2 : 1, lanes }, master: [] }
  return { project: validateProject(project), options }
}

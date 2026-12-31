import { audibleLanes } from './production.ts'
import type { Project } from './types.ts'
// Advisory only. Do not pan an intentional mono mix, double a copy or change locked lanes.
export function stereoAdvice(p: Project, correlation: number | null) {
  const lanes = audibleLanes(p.production?.timeline?.lanes ?? [])
  const guitars = lanes
    .filter((l) => l.source === 'archtop' || l.source === 'guitar')
    .sort((a, b) => a.pan - b.pan)
  if (correlation == null || correlation < 0.93 || guitars.length < 2) return []
  const left = guitars[0],
    right = guitars.at(-1)!
  if (right.pan - left.pan >= 1.05 || left.panAutomation?.length || right.panAutomation?.length) return []
  return [
    {
      code: 'narrow-guitars',
      correlation,
      tryPan: [
        { lane: left.id, pan: -0.68 },
        { lane: right.id, pan: 0.56 },
      ],
      advice:
        'Audition the two guitars further apart, then verify the mono sum. Check for duplicate takes first.',
    },
  ]
}

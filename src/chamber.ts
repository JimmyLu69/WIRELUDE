import { makeNode } from './patch.ts'
import type { Patch, Cable } from './patchTypes.ts'
import { tapePresets } from './tape-presets.ts'
import { spacePresets } from './space-presets.ts'
import { acousticPresets } from './voices-acoustic.ts'

// A routing preset only. Reuse the project's own notes and drum recording.
export function chamberPatch(): Patch {
  const connect = (from: string, to: string, port = 'audio'): Cable => ({ from, to, port })
  return {
    nodes: [
      makeNode('trackIn', 'drumsIn', 30, 32, { track: 0, gain: 0.32 }),
      makeNode('trackNotes', 'bassNotes', 30, 203, { track: 1 }),
      makeNode('trackNotes', 'leadNotes', 30, 389, { track: 2 }),
      makeNode('trackNotes', 'padNotes', 30, 586, { track: 3 }),
      makeNode('acoustic', 'bassVoice', 297, 203, acousticPresets['Upright bass']),
      makeNode('acoustic', 'piano', 297, 389, { ...acousticPresets['Studio upright'], level: 0.96 }),
      makeNode('acoustic', 'cellos', 297, 586, {
        ...acousticPresets['Cello section'],
        level: 0.19,
        attack: 0.12,
      }),
      makeNode('stereoSpace', 'position', 565, 586, {
        ...spacePresets.stereoSpace['Wide front'],
        distance: 1.15,
        azimuth: 17,
      }),
      makeNode('bus', 'mix', 565, 203, { gain: 1 }),
      makeNode('analogTape', 'reel', 830, 203, { ...tapePresets['Studio reel'], hiss: -100 }),
      makeNode('convolutionRoom', 'room', 830, 411, {
        ...spacePresets.convolutionRoom['Live chamber'],
        mix: 0.23,
      }),
      makeNode('mastering', 'finish', 1100, 411, spacePresets.mastering['Clear lacquer']),
      makeNode('output', 'master', 1370, 411),
    ],
    cables: [
      connect('bassNotes', 'bassVoice', 'events'),
      connect('leadNotes', 'piano', 'events'),
      connect('padNotes', 'cellos', 'events'),
      connect('drumsIn', 'mix'),
      connect('bassVoice', 'mix'),
      connect('piano', 'mix'),
      connect('cellos', 'position'),
      connect('position', 'mix'),
      connect('mix', 'reel'),
      connect('reel', 'room'),
      connect('room', 'finish'),
      connect('finish', 'master'),
    ],
  }
}

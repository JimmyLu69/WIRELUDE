import { directPatch, makeNode } from './patch.ts'
import { factorySounds } from './sounds.ts'
import { applyEdits } from './core.ts'
import type { Project, TrackId, Edit } from './types.ts'

export function designSound(p: Project, track: Exclude<TrackId, 'drums'>, prompt: string): Edit[] {
  const i = p.tracks.findIndex((t) => t.id === track)
  if (p.tracks[i].locked) throw Error('Track is locked')
  const patch = structuredClone(p.patch ?? directPatch())
  const warm = /温暖|暖|warm|dark|柔|暗/i.test(prompt),
    bright = /亮|bright|清|玻璃|glass/i.test(prompt)
  const long = /pad|铺底|ambient|空灵|氛围|长音/i.test(prompt)
  const pluck = /guitar|pluck|弦|吉他|木琴/i.test(prompt)
  const fm = /fm|钟|bell|金属|metal/i.test(prompt)
  const kind = pluck ? 'karplusStrong' : fm ? 'fmSynth' : 'oscillator'
  const bank = factorySounds(kind)
  const sound =
    bank.find((s) => prompt.toLowerCase().includes(s.name.toLowerCase())) ??
    bank[long ? 2 : warm ? 1 : 0] ??
    bank[0]
  const values = { ...sound.set }
  if (kind === 'oscillator')
    Object.assign(values, {
      cutoff: warm ? 1350 : bright ? 10500 : 3200,
      attack: long ? 0.26 : 0.008,
      release: long ? 1.55 : 0.35,
      level: 0.24,
      unison: /宽|wide|stereo/i.test(prompt) ? 6 : 2,
    })
  const source = patch.nodes.find((n) => n.kind === 'trackIn' && n.params.track === i)
  const out = patch.nodes.find((n) => n.kind === 'output' && !n.bypass)
  if (!out) throw Error('Connect a main output first')
  const prior = patch.nodes.find(
    (n) => /^tone_[a-f0-9]{8}$/.test(n.id) && n.kind === 'trackNotes' && n.params.track === i,
  )
  const tag = prior?.id ?? 'tone_' + crypto.randomUUID().slice(0, 8)
  const x = 36,
    y = Math.min(4700, Math.max(...patch.nodes.map((n) => n.y)) + 232)
  const notes = makeNode('trackNotes', tag, x, y, { track: i }),
    synth = makeNode(kind, tag + '_v', x + 270, y, values)
  const room = makeNode('freeverb', tag + '_r', x + 545, y, {
    wet: /dry|干声/i.test(prompt) ? 0 : long ? 0.32 : 0.12,
    room: long ? 0.76 : 0.35,
    dry: 0.84,
  })
  if (prior) {
    const existing = patch.nodes.find((n) => n.id === synth.id)
    const reverb = patch.nodes.find((n) => n.id === room.id && n.kind === 'freeverb')
    if (!existing || !reverb) throw Error('The previously designed voice has been rewired')
    patch.nodes[patch.nodes.indexOf(existing)] = { ...synth, x: existing.x, y: existing.y }
    reverb.params = room.params
    const edits: Edit[] = [{ op: 'patch', value: patch }]
    applyEdits(p, edits)
    return edits
  }
  const edges = patch.cables.filter((c) => c.from === source?.id && c.port === 'audio')
  patch.cables = patch.cables.filter((c) => !edges.includes(c))
  patch.nodes.push(notes, synth, room)
  patch.cables.push(
    { from: notes.id, to: synth.id, port: 'events' },
    { from: synth.id, to: room.id, port: 'audio' },
  )
  if (edges.length) for (const c of edges) patch.cables.push({ ...c, from: room.id })
  else patch.cables.push({ from: room.id, to: out.id, port: 'audio' })
  const edits: Edit[] = [{ op: 'patch', value: patch }]
  applyEdits(p, edits)
  return edits
}

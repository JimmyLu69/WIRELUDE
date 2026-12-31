import { passage, type Passage } from './passage.ts'
import { develop, type Strategy } from './develop.ts'
import type { Project, Edit, Note } from './types.ts'
import { sourceNotes, sourceWindow, type PerformanceNote, type Processor } from './production.ts'
import type { scoreMap } from './score-map.ts'

export type Goal = 'balanced' | 'warm' | 'clear' | 'punch' | 'natural'
export type Scope = Passage & {
  only?: string[]
  from?: number
  to?: number
  allowPitch?: boolean
  development?: boolean
  strategy?: Strategy
  resolution?: number
  pulses?: number
  seed?: number
}
export type Proposal = {
  role: string
  decision: string
  evidence: string
  edits: Edit[]
  focus: string
  priority: number
}
type Context = Scope & {
  goal: Goal
  hz?: number
  rival?: string
  low?: number
  air?: number
  toneShift?: number
  flags?: string[]
  target?: number
  ceiling?: number
  peak?: number | null
  budget?: number
  preferredRole?: string
  weights?: Record<string, number>
}
export function wins(safe: boolean, previousCost: number, candidateCost: number, musicalImprovement: number) {
  return safe && candidateCost < previousCost - 0.001 && musicalImprovement > 0.001
}
const clip = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
export function scoped(p: Project, opts: Scope) {
  const locked = p.tracks.filter((t) => t.locked).map((t) => t.id)
  const protectedIds = new Set<string>()
  const song = p.production?.timeline
  for (const l of song?.lanes ?? []) {
    if (l.locked || l.frozen || locked.some((k) => k === l.source || k === l.from || l.source === 'mix'))
      protectedIds.add(l.id)
  }
  // Protect sidechain sources, sends and parents that also feed a protected strip.
  let change = true
  while (change) {
    change = false
    for (const l of song?.lanes ?? []) {
      if (protectedIds.has(l.id)) {
        for (const k of [l.parent, l.send, l.vca, ...l.chain.map((f) => f.key)])
          if (k && !protectedIds.has(k)) {
            protectedIds.add(k)
            change = true
          }
      }
    }
  }
  const allowed = (id: string) => !opts.only || opts.only.includes(id)
  const byId = new Map(song?.lanes.map((l) => [l.id, l]))
  const solo = song?.lanes.some((l) => l.solo)
  const lanes =
    song?.lanes.filter((l) => {
      if (!allowed(l.id) || protectedIds.has(l.id) || l.source === 'group') return false
      let audible = !solo
      for (let node: typeof l | undefined = l; node; node = node.parent ? byId.get(node.parent) : undefined) {
        const control = node.vca ? byId.get(node.vca) : undefined
        if (node.mute || !node.volume || control?.mute || control?.volume === 0) return false
        if (node.solo) audible = true
      }
      return audible
    }) ?? []
  const tracks = song
    ? []
    : p.tracks.filter(
        (t) =>
          !t.locked && !t.muted && t.volume > 0 && allowed(t.id) && (!p.tracks.some((s) => s.solo) || t.solo),
      )
  const range = opts.from !== undefined || opts.to !== undefined
  const global = !range && !opts.only && !locked.length && !protectedIds.size
  return { lanes, tracks, range, global }
}
export async function advise(p: Project, score: ReturnType<typeof scoreMap>, o: Context) {
  o = passage(p, score, o)
  if ((o.parts || o.preserveMelody || o.section || o.firstBar || o.lastBar) && !o.strategy)
    o = { ...o, development: true }
  const selection = scoped(p, o)
  const { lanes, tracks, range, global } = selection
  const first = o.from ?? 0,
    last = o.to ?? 16384
  if (first >= last) throw Error('Choose a nonempty range')
  const { melody, groove, arrangement } = score.music
  const flat = score.parts.filter((t) => t.mechanical)
  const notes = (target: 'perform' | 'arrange' | 'compose'): Edit[] => {
    const alter = (n: PerformanceNote, i: number, all: PerformanceNote[]) => {
      if (target === 'compose') {
        const prev = all[i - 1]
        if (!o.allowPitch || !prev || Math.abs(n.pitch - prev.pitch) < 10) return n
        const pitch = n.pitch + 12 * Math.sign(prev.pitch - n.pitch)
        return pitch >= 24 && pitch <= 96 ? { ...n, pitch } : n
      }
      const factor =
        target === 'perform'
          ? n.step % 4 === 0
            ? 1.07
            : n.step % 2 === 0
              ? 0.94
              : 0.86
          : 0.85 + 0.14 * Math.min(1, i / Math.max(1, all.length - 1))
      return { ...n, velocity: clip(n.velocity * factor, 0.01, 1) }
    }
    const weight = (id: string) =>
      target === 'compose'
        ? +!!melody.find((m) => m.id === id && m.maxLeap >= 10)
        : target === 'perform'
          ? +flat.some((t) => t.id === id)
          : +score.parts.some((t) => t.id === id && t.role === 'accompaniment')
    if (target === 'compose' && !o.allowPitch) return []
    for (const l of lanes.slice().sort((a, b) => weight(b.id) - weight(a.id))) {
      if (target === 'compose' && !weight(l.id)) continue
      for (const c of l.clips) {
        if (['mix', 'drums', 'lead', 'pad', 'bass', 'sample'].includes(l.source)) continue
        const range = sourceWindow(c, first, last)
        if (!range) continue
        const { from, to } = range
        const original = sourceNotes(p, l, c).filter((n) => n.step >= from && n.step < to)
        const out = original.map(alter)
        if (JSON.stringify(out) !== JSON.stringify(original))
          return [{ op: 'region', lane: l.id, clip: c.id, from, to, notes: out }]
      }
    }
    for (const t of tracks.slice().sort((a, b) => weight(b.id) - weight(a.id))) {
      if (target === 'compose' && (!weight(t.id) || t.id === 'drums')) continue
      const from = Math.ceil(first),
        to = Math.min(128, Math.ceil(last))
      if (from >= to) continue
      const original = t.notes.filter((n) => n.step >= from && n.step < to)
      const out = original.map(alter) as Note[]
      if (JSON.stringify(out) !== JSON.stringify(original))
        return [{ op: 'replace', track: t.id, from, to, notes: out }]
    }
    return []
  }
  const effect = (fx: Processor, master = false, focus?: string): Edit[] => {
    if (range) return []
    const value = structuredClone(p.production ?? { master: [] })
    const lane = lanes.find((l) => l.id === focus) ?? lanes[0]
    const chain =
      master && global
        ? value.master
        : lane
          ? value.timeline?.lanes.find((row) => row.id === lane.id)?.chain
          : global
            ? value.master
            : undefined
    if (!chain || chain.length >= 23) return []
    chain.push(fx)
    return [{ op: 'production', value }]
  }
  const audition = (
    role: string,
    decision: string,
    evidence: string,
    edits: Edit[],
    focus: string,
    priority: number,
  ): Proposal => ({
    role,
    decision,
    evidence,
    edits,
    focus,
    priority: priority + (o.weights?.[role] ?? (role === o.preferredRole ? 3 : 0)),
  })
  const hz = clip(o.hz ?? 320, 45, 14000)
  const warm = o.goal === 'warm',
    punch = o.goal === 'punch',
    natural = o.goal === 'natural'
  const eq: Processor = {
    kind: 'equalizer',
    amount: 0.78,
    frequency: o.toneShift != null ? 4300 : warm ? 3900 : hz,
    gain: o.toneShift ?? (warm ? -2.8 : -3),
    q: 1.2,
  }
  const cut = () => {
    if (tracks.length && o.only && !range) {
      const t = tracks[0]
      return [
        {
          op: 'track' as const,
          track: t.id,
          set: { cutoff: clip(t.cutoff * (o.toneShift != null ? 2 ** (o.toneShift / 12) : 0.84), 80, 16000) },
        },
      ]
    }
    return effect(eq, o.toneShift != null, o.rival)
  }
  const transient: Processor = { kind: 'transient', amount: 0.48, gain: 3.5 }
  const names = new Map(p.production?.timeline?.lanes.map((l) => [l.id, l.name]))
  const entries = score.music.entries
  const layering = new Set(entries.map((x) => x.bar)).size >= 3
  const ending = score.music.ending
  const composer = () =>
    audition(
      'Composer',
      o.allowPitch ? 'Resolve octave leaps' : 'Review the chord changes',
      melody.map((t) => (names.get(t.id) ?? t.id) + ' Δ' + t.maxLeap).join(', ') || 'unknown',
      notes('compose'),
      'melody',
      natural ? 9 : 4,
    )
  const arranger = () =>
    audition(
      'Arranger',
      layering ? 'Compare the successive entrances before changing the build' : 'Compare repeated sections',
      layering
        ? entries
            .slice(0, 16)
            .map((e) => (names.get(e.id) ?? e.id) + ' @ ' + e.bar)
            .join(' → ')
        : arrangement.map((s) => s.label + ' ' + s.from + '–' + s.to).join(', '),
      notes('arrange'),
      'contrast',
      score.sections.some((s) => s.repeatOf) ? 7 : 3,
    )
  const designer = () =>
    audition(
      'Sound designer',
      warm ? 'Soften upper mids' : punch ? 'Shape the attack' : 'Add subtle tube saturation',
      String(Math.round(o.air ?? 0)) + '% above 2 kHz',
      effect(warm ? eq : punch ? transient : { kind: 'tube', gain: 1, amount: 0.23 }),
      'tone',
      warm || punch ? 12 : 6,
    )
  const performer = () =>
    audition(
      'Performer',
      'Vary accents',
      flat.map((t) => t.id).join(', ') || 'varied',
      notes('perform'),
      'expression',
      natural ? 14 : flat.length ? 10 : 5,
    )
  const mixer = () =>
    audition(
      'Mix engineer',
      o.toneShift != null ? 'Match reference brightness' : 'Try a narrow cut',
      (o.rival ?? 'mix') + ' · ' + hz + ' Hz',
      cut(),
      'masking',
      o.toneShift != null ? 17 : o.goal === 'clear' ? 13 : o.goal === 'balanced' ? 10 : 4,
    )
  const mastering = () =>
    audition(
      'Mastering',
      'Aim for ' + (o.target ?? -16) + ' LUFS within ' + (o.ceiling ?? -1.5) + ' dBTP',
      String(o.peak ?? '—') + ' dBTP',
      effect(
        punch
          ? { ...transient, amount: 0.75 }
          : { kind: 'vca', amount: 0.35, threshold: -19, ratio: 1.8, attack: 19, release: 132 },
        true,
      ),
      'dynamics',
      o.peak != null && o.peak >= (o.ceiling ?? -1.5) ? 11 : 4,
    )
  const critic = () =>
    audition(
      'Critic',
      ending
        ? 'Check the ensemble stop and remaining attacks before shortening the tail'
        : 'Discard overloads and regressions',
      [
        ending
          ? `${ending.hits} shared hits in bars ${ending.firstBar}–${ending.lastBar}, ${ending.laterOnsets} later attacks, ${ending.restBars} resting bars`
          : '',
        ...(o.flags ?? []),
      ]
        .filter(Boolean)
        .join(', ') || 'no threshold crossed',
      [],
      'audit',
      0,
    )
  const producer = () =>
    audition(
      'Producer',
      o.budget ? 'Keep best verified proposal' : 'Analysis only',
      o.goal,
      groove.kickBassPct !== null && groove.kickBassPct < 65
        ? effect({ kind: 'dynamicEq', frequency: 115, threshold: -28, gain: -2, amount: 0.6 })
        : effect(punch ? transient : { kind: 'monoBass', amount: 0.58, frequency: 105 }, true),
      'compatibility',
      3,
    )
  if (o.strategy) {
    const action = o.strategy
    const count = action === 'create_variations' || action === 'reharmonize' ? 3 : 1
    return [
      ...Array.from({ length: count }, (_, i) =>
        audition(
          action === 'orchestrate'
            ? 'Arranger'
            : action === 'humanize_performance'
              ? 'Performer'
              : 'Composer',
          action.replaceAll('_', ' '),
          [first, last, 'seed', (o.seed ?? 0) + i].join(' '),
          develop(p, score, selection, { ...o, seed: (o.seed ?? 0) + i }, action),
          'development',
          20 - i,
        ),
      ),
      critic(),
    ]
  }
  if (o.development) {
    const ideas = [
      ['Arranger', 'layers', 'Thin the opening and bring layers back'],
      ['Performer', 'pulse', 'Answer the beat with a quiet pickup'],
      [
        'Composer',
        'answer',
        o.allowPitch ? 'Invert the motif against local harmony' : 'Echo the opening articulation',
      ],
    ] as const
    return [
      ...ideas.map(([role, idea, label], i) =>
        audition(
          role,
          label,
          (o.from ?? 0) + '–' + (o.to ?? 'end') + ' · ' + idea,
          develop(p, score, selection, o, idea),
          'development',
          16 - i,
        ),
      ),
      critic(),
    ]
  }
  return Promise.all(
    [composer, arranger, designer, performer, mixer, mastering, critic, producer].map(async (role) => role()),
  )
}
export function ordered(roles: Proposal[]) {
  const seen = new Set<string>()
  return roles
    .filter((r) => r.edits.length)
    .sort((a, b) => b.priority - a.priority)
    .filter((r) => {
      const key = JSON.stringify(r.edits)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

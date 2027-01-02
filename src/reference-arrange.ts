import {
  sectionLayers,
  sectionalVoice,
  voiceFamily,
  chooseVoices,
  ensembleLayers,
} from './reference-voices.ts'
import { phrasePlan, themeShape, type Phrasing } from './reference-phrasing.ts'
import { makeLane, makeClip, type Lane, type Production, type PerformanceNote } from './production.ts'
import { IDS, type Edit, type Note, type TrackId } from './types.ts'
import type { Direction, SketchLength } from './reference-sketch.ts'
import { bound, tempo, type Style } from './reference-style.ts'
import { resolveIdentity, type Details } from './reference-features.ts'
import type { Rhythm } from './reference-rhythm.ts'

type Part = TrackId | 'texture' | 'answer' | 'percussion' | 'strings'
const core = (): Record<Part, Note[]> => ({
  drums: [],
  bass: [],
  lead: [],
  pad: [],
  texture: [],
  answer: [],
  percussion: [],
  strings: [],
})
const wrap = (n: number, m: number) => ((n % m) + m) % m
function close(note: number, previous: number, low: number, high: number) {
  const base = low + wrap(note - low, 12)
  return [base, base + 12, base + 24]
    .filter((p) => p <= high)
    .sort((a, b) => Math.abs(a - previous) - Math.abs(b - previous))[0]
}
// Compare the whole chord before placing any one voice. Keep extensions
// in the chord, bound the hand span and avoid crossing the neighbouring part.
export function leadChord(tones: number[], previous: number[], openness: number, smooth: number) {
  let best: number[] | undefined
  let loss = Infinity
  const search = (placed: number[], cost: number) => {
    if (cost >= loss) return
    const j = placed.length
    if (j === tones.length) {
      const width = placed.at(-1)! - placed[0]
      const total = cost + Math.abs(width - (8 + 13 * openness)) * 0.8
      if (total < loss) {
        loss = total
        best = placed
      }
      return
    }
    const low = j ? placed[j - 1] + 1 : 46
    for (let n = low + wrap(tones[j] - low, 12); n <= 80; n += 12) {
      if (j && n - placed[0] > 25) break
      const move = Math.abs(n - (previous[j] ?? 52 + 4 * j))
      const gap = j ? n - placed[j - 1] : 0
      const strain = (gap === 1 && n < 59 ? 4 : 0) + Math.max(0, gap - 12)
      search([...placed, n], cost + move * (0.2 + 0.7 * smooth) + strain)
    }
  }
  search([], 0)
  return best
}
function localLine(detail: Details, index: number) {
  const full = detail.phrasing,
    local = detail.lines?.[index]
  if (!full || !local) return full
  const result = { ...full }
  for (const k of Object.keys(result) as (keyof Phrasing)[]) {
    const confidence = k === 'center' && local.center ? Math.max(local.clarity, 0.5) : local.clarity
    result[k] += 0.76 * confidence * (local[k] - full[k])
  }
  return result
}
export { voiceFamily }
export function unmetered(s: Style) {
  const d = s.detail
  return (
    !!d?.phrasing &&
    s.confidence < 0.3 &&
    d.palette.drums < 0.5 &&
    (s.activity < 0.22 || (voiceFamily(d) === 'zither' && (d.color?.lowPulse ?? 1) < 0.16))
  )
}
// The span sets the role. Preserve movement inside long merged spans and
// short sounding pickups inside a mostly silent eighth of the source.
export function barEnergy(style: Style, bar: number, bars: number, span?: { energy: number; role: string }) {
  const raw = style.energy[Math.floor((bar * 8) / bars)]
  if (!span || span.role === 'rest' || span.energy < 0.023) return span?.energy ?? raw
  return raw < 0.023 ? span.energy : 0.84 * raw + 0.16 * span.energy
}

// Choose one trim for the whole arrangement. Account for overlapping
// voices, the played gates and the busiest bar, excluding intentional rests.
// Leave the user's monitor level and all relative dynamics intact.
function arrangementTrim(lanes: Lane[], phrases: Record<TrackId, Note[]>[], steps: number, bars: number) {
  const power = Array<number>(bars).fill(0)
  for (const l of lanes)
    for (const [i, c] of l.clips.entries()) {
      const events = c.localNotes ? c.notes : phrases[i][l.from!]
      for (const n of events) {
        const bar = Math.floor((c.at + n.step) / steps)
        const amount = n.velocity * l.volume * c.gain
        power[bar] += (amount * amount * Math.sqrt(n.length) * 16) / steps
      }
    }
  const audible = power.filter((v) => v > 0)
  if (!audible.length) return 0
  const average = audible.reduce((sum, v) => sum + v, 0) / audible.length
  // The reference instruments at unity sum to around -30 LUFS for
  // one unit of activity. Reserve extra headroom for isolated accents.
  const reference = Math.max(average, Math.max(...audible) * 0.6)
  return Math.round(10 * Math.max(0, Math.min(11, 10.4 - 10 * Math.log10(reference)))) / 10
}

export function arrange(
  style: Style,
  detail: Details,
  r: Rhythm,
  seed: number,
  direction: Direction,
  bars: SketchLength,
  repairs = 0,
  repairBacking = false,
) {
  // In-memory recipes bypass the file parser. Use the same allocation for
  // sectional handoffs and lane gains as a restored take.
  const id = detail.identity && resolveIdentity(detail.identity)
  if (detail.identity !== id) detail = { ...detail, identity: id }
  const { palette: p, harmony: h, mix, form, expression } = detail
  const compound = r.meter === '6/8'
  const bpm = Math.min(compound ? 160 : 200, tempo(style))
  const spans = detail.sections && detail.sections.length > 1 ? detail.sections : undefined
  const spanAt = (bar: number) => {
    if (!spans || bar >= bars) return
    const center = spans.findLast((s) => s.start <= (bar + 0.5) / bars)
    if (center?.role !== 'rest') return center
    // A short pickup can be shorter than half a destination bar. Preserve
    // any sounding overlap instead of quantizing the whole piece to silence.
    return (
      spans.find(
        (s, i) => s.role !== 'rest' && s.start < (bar + 1) / bars && (spans[i + 1]?.start ?? 1) > bar / bars,
      ) ?? center
    )
  }
  // A short pickup can claim the end of an otherwise silent bar. Use
  // the same overlap rule for motif offsets and reprises as for playback.
  // Rounding to the next bar here used to index the motif at -1.
  const firstBar = (passage: NonNullable<typeof spans>[number]) => {
    const bar = Math.floor(passage.start * bars)
    return spanAt(bar) === passage ? bar : Math.min(bar + 1, bars - 1)
  }
  const leadEvidence = spans?.some((s) => s.melody > 0.16)
  const colors = spans?.map((s) => s.color) ?? []
  const pulse = compound ? 6 : 4
  const count = compound ? 2 : r.meter === '3/4' ? 3 : 4
  const steps = count * pulse
  const sparse = direction === 'sparse',
    driving = direction === 'driving'
  const voices = chooseVoices(style, detail, direction, r)
  const free = unmetered(style)
  const zither = voices.lead === 'guzheng'
  const chamberSolo = free && zither
  const resolved = detail.identity?.parts.texture || ensembleLayers(detail)
  if (!resolved && colors.includes('guitar') && voices.drums !== 'membrane') voices.texture = 'guitar'
  if (!detail.phrasing && colors.includes('winds')) voices.answer = 'winds'
  if (!resolved && colors.includes('synth') && !colors.includes('guitar')) voices.texture = 'modalKeys'
  // Bright compound grooves need a short response ahead of the strings.
  const drivingCompound = compound && style.bright > 0.54 && p.drums > 0.68 && style.activity > 0.6
  if (drivingCompound && !detail.color && !detail.identity?.parts.lead) {
    voices.lead = 'archtop'
    voices.pad = 'piano'
    voices.answer = 'harp'
  }
  const walking = !drivingCompound && (voices.lead === 'archtop' || voices.lead === 'trumpet')
  const electronic = voices.drums === 'membrane' || voices.drums === 'drums'
  const broken = !!detail.backing && voices.drums === 'membrane' && bpm >= 150 && r.meter === '4/4'
  const soft = voices.lead === 'feltkeys'
  const orchestral = !free && !drivingCompound && voices.strings === 'cello' && !electronic && !walking
  const rock = voices.lead === 'guitar' && p.drums > 0.54 && !electronic
  if (rock && style.contrast > 0.62 && !detail.identity?.parts.bass) voices.bass = 'pickedbass'
  Object.assign(voices, detail.identity?.parts)
  const bowedLead = voices.lead === 'strings' || voices.lead === 'violin'
  const lyrical = bowedLead || ['piano', 'feltkeys', 'clarinet', 'winds'].includes(voices.lead)
  const quietEnsemble = bowedLead && !electronic && p.drums < 0.32 && style.activity < 0.16
  const compKeys = ['piano', 'feltkeys'].includes(voices.pad) && h.seventh > 0.3 && h.confidence > 0.32
  // Partition complete two-bar phrases. The same pair gets complementary
  // slots even when the ranking of the two players changes. Bit reversal
  // spreads handoffs across the song without randomness or double attacks.
  const partner = id?.inferred && id.duet !== voices.lead ? id.duet : undefined
  const share = partner ? (id?.support ?? 0) : 0
  const assigned = id?.inferred ? id.players?.filter((x) => x.share > 0) : undefined
  const players = assigned?.some((x) => x.voice === voices.lead) ? assigned : undefined
  const seatBars = players && players.length > bars / 2 ? 1 : 2
  const pairs = bars / seatBars
  const priority = (v: Lane['source']) => (v === 'piano' ? '0' : v === 'lead' ? 'z' : v)
  const first = partner && priority(partner) < priority(voices.lead)
  const quota = Math.round((first ? share : 1 - share) * pairs)
  // A saved v2.9.8 duet retains its original order. New blends distribute
  // whole phrases among all distinct colors using largest remainders.
  const order: Lane['source'][] = []
  if (players) {
    const seats = players
      .map(({ voice, share }) => ({
        voice,
        share,
        count: Math.floor(pairs * share),
        extra: (pairs * share) % 1,
        played: 0,
      }))
      .sort((a, b) => b.extra - a.extra || (a.voice < b.voice ? -1 : 1))
    const spare = pairs - seats.reduce((s, x) => s + x.count, 0)
    for (let i = 0; i < spare; i++) seats[i].count++
    // Carry a phrase across an unbroken passage, prefer a new player at
    // a change in texture. Reprise and answer positions use different timbres.
    for (let i = 0; i < pairs; i++) {
      const bar = i * seatBars,
        bin = Math.floor((bar * 8) / bars),
        span = spanAt(bar)
      const part = span ?? form[bin],
        energy = span?.energy ?? style.energy[bin]
      const changed =
        bar > 0 && (span ? span !== spanAt(bar - 1) : bin !== Math.floor(((bar - 1) * 8) / bars))
      const score = (x: (typeof seats)[number]) => {
        const bold = ['lead', 'trumpet', 'guitar', 'guzheng'].includes(x.voice)
        const same = order[i - 1] === x.voice
        const local = bold ? energy + part.drums : 1 - energy + part.space
        const noise = rand(i + 1, 141 + x.voice.charCodeAt(0) + (sparse ? 40 : driving ? 90 : 0))()
        const repeat =
          part.repeat >= 0 && part.repeat < bin && order[Math.floor((part.repeat * pairs) / 8)] === x.voice
        return (
          ((i + 1) * x.count) / pairs -
          x.played +
          0.44 * local +
          0.56 * noise +
          (same ? (changed ? -0.5 : 0.73) : 0) +
          (repeat ? 0.44 : 0) +
          (bold ? (driving ? 0.34 : sparse ? -0.27 : 0) : 0)
        )
      }
      const next = seats.filter((x) => x.played < x.count).sort((a, b) => score(b) - score(a))[0]
      next.played++
      order.push(next.voice)
    }
  }
  const guest = (bar: number) => order[Math.floor(bar / seatBars)]
  const partnerCarries = (bar: number) => {
    if (order.length) return guest(bar) === partner
    let x = Math.floor(bar / 2),
      rank = 0
    for (let n = pairs; n > 1; n /= 2) {
      rank = rank * 2 + (x & 1)
      x >>= 1
    }
    return first ? rank < quota : rank >= quota
  }
  const duet = !!partner && (order.length ? order.includes(partner) : quota > 0 && quota < pairs)
  const dialogue = duet && bars >= 16 && bowedLead && voices.pad === 'piano' && partner === 'piano'
  const colorsByPart = Array.from({ length: 8 }, (_, i) => sectionalVoice(detail, i))
  const relay =
    bars >= 16 &&
    bowedLead &&
    colorsByPart.includes('winds') &&
    colorsByPart.includes('strings') &&
    partner !== 'winds' &&
    !order.includes('winds')
  const windsCarry = (bar: number) => relay && colorsByPart[Math.floor((bar * 8) / bars)] === 'winds'
  const keysCarry = (bar: number) => (duet && partnerCarries(bar)) || windsCarry(bar)
  const parts = Array.from({ length: bars / 8 }, () => core())
  // Stable per-bar streams let edits to percussion leave the melodic contour intact.
  function rand(bar: number, stream: number) {
    let state = (seed ^ Math.imul(bar + 19, 0x9e3779b1) ^ Math.imul(stream + 7, 0x85ebca6b)) >>> 0
    const roll = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
    roll()
    roll()
    return roll
  }
  const shape = themeShape(rand, sparse ? -1 : driving ? 1 : 0)
  const init = rand(0, 0)
  const tonic = Math.floor(init() * 12)
  const shade = style.minor * (1 - h.confidence * 0.35) + h.minor * h.confidence * 0.35
  const minor = init() < shade
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const key =
    ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][tonic] + (minor ? ' minor' : ' major')
  const themes = Array.from({ length: 4 }, () => Array.from({ length: 6 }, () => Math.floor(init() * 4)))
  const chordSteps = [
    [0, 2, 5, 3, 1],
    [4, 4, 6],
    [5, 3],
    [4, 0, 1],
    [0, 5, 0],
    [1, 3, 4],
    [0, 2],
  ]
  let resolveTo: number | undefined
  let bassAnchor = 38
  let callMotion = 0
  let chord = 0,
    previous = [52, 56, 60, 64, 68],
    last = 65
  const cadenceCells = new Map<string, number>()
  const rhythmCells = new Map<string, number>()
  const moves: NonNullable<NonNullable<Production['timeline']>['changes']> = []
  const notesByBar: number[] = []
  for (let bar = 0; bar < bars; bar++) {
    const index = Math.floor((bar * 8) / bars)
    // Short detected attacks can cut across a returning bar. For a sparse
    // solo use the broad phrase relation for the motif, not the attack cut.
    // For a walking bass with a repeated swing figure trust the wider phrase over small attack cuts.
    const recalled =
      bars === 8 &&
      walking &&
      !compound &&
      (r.triplet > 0.5 || r.swing > 0.55) &&
      form[index].repeat >= 0 &&
      form[index].repeat < index
    const span = chamberSolo || recalled ? undefined : spanAt(bar)
    const habits = localLine(detail, index)
    const backing = detail.backing?.[index]
    const section = span ?? form[index]
    // Short windows attenuate uncertain observations.  They
    // control articulation independently of the presence of a swell.
    const detailed = bars >= 16 && !!backing
    const express = (value: number | undefined) =>
      value == null
        ? 0
        : (value - 0.5) * (bars >= 16 ? 1 : free || drivingCompound ? 0.18 : rock ? 0.25 : 0.32)
    const touch = backing?.breath ?? expression?.separation
    const sustain = voices.lead === 'trumpet' ? bound(1 - 2 * (expression?.separation ?? 0.5)) : 0
    const harmonicRate =
      bars >= 16 && h.confidence > 0.2
        ? bound(
            h.rate +
              0.28 * (section.chords - 0.5) * h.confidence +
              0.12 * (section.change - 0.5) +
              (backing?.turnover != null ? 0.22 * (bound(4 * backing.turnover) - 0.4) : 0),
          )
        : h.rate
    const lag = backing?.bassLag != null ? (backing.bassLag - 0.5) / 4 : undefined
    // A short passage gets only a small local offset when we have
    // a reliable global groove.
    const localDelay =
      lag != null && (backing?.lock ?? 0) > 0.35
        ? (r.feel?.bassDelay ?? 0) +
          (lag - (r.feel?.bassDelay ?? 0)) * (detailed || r.feel?.bassDelay == null ? 0.55 : 0.08)
        : (r.feel?.bassDelay ?? 0)
    const lift = express(backing?.swell)
    const ref = section.repeat >= 0 ? section.repeat : span ? spans!.indexOf(span) : index
    const inSection = span ? bar - firstBar(span) : bar % (bars / 8)
    // Repeat indices belong to the selected section map. A free solo can
    // use the eight-part form even when shorter passages were detected.
    const repeatStart = section.repeat < 0 ? undefined : span ? firstBar(spans![ref]) : (ref * bars) / 8
    const motif = themes[ref % 4]
    const random = rand(ref * 4 + inSection, 2),
      drum = rand(recalled ? ref : bar, 3),
      melody = rand(ref * 4 + inSection, 4)
    const speed = Math.max(40, Math.min(240, Math.round(bpm * r.speed[index] * (compound ? 1.5 : 1))))
    if (!bar || Math.abs(speed - moves.at(-1)!.bpm) > 1)
      moves.push({ bar, bpm: speed, beats: compound ? 6 : count, unit: compound ? 8 : 4 })
    const start = (bar % 8) * steps,
      phrase = parts[Math.floor(bar / 8)]
    const energy = barEnergy(style, bar, bars, span)
    if (section.role === 'rest' || energy < 0.023) {
      notesByBar.push(0)
      continue
    }
    const build = section.role === 'peak' || section.role === 'build'
    const following = bar + 1 < bars ? barEnergy(style, bar + 1, bars, spanAt(bar + 1)) : 0
    const liftInto = following > energy + 0.2
    const release = bar + 1 < bars && following < energy * 0.58
    const drop = energy < 0.31 && (section.role === 'break' || section.role === 'opening')
    const density = bound(
      0.34 * style.activity +
        0.43 * section.density +
        0.13 * energy +
        0.12 * section.drums +
        (sparse ? -0.2 : driving ? 0.19 : 0) +
        (build ? 0.1 : 0) +
        (backing?.kit != null ? (backing.kit - 0.45) * 0.1 : 0),
    )
    const arc = following - energy
    const rise = build ? Math.min(0.07, Math.max(0, arc) * 0.4) : 0
    const force =
      (0.06 + 0.94 * energy ** (0.74 + style.contrast * 0.26)) * (sparse ? 0.87 : driving ? 1.04 : 1)
    const pivot =
      !recalled && index >= 4 && index < 7 && h.modulation > 0.26 ? (h.modulation > 0.65 ? 5 : 7) : 0
    const degree = (d: number) => tonic + pivot + scale[wrap(d, 7)] + Math.floor(d / 7) * 12
    const layer = sectionLayers(detail, index)
    const add = (id: Part, at: number, pitch: number, length: number, velocity: number) => {
      if (at < 0 || at >= steps) return
      if (backing) {
        if (layer) {
          if (id === 'texture') {
            const breath = ['winds', 'clarinet', 'trumpet'].includes(voices.texture)
            const presence = breath ? layer.breath : layer.keys
            velocity *= 1 + 0.26 * presence
            length *= 1 + (breath ? 0.14 * layer.breath : -0.16 * layer.accent)
          }
          if (id === 'answer') velocity *= 1 + 0.26 * layer.reply
          if (id === 'strings') velocity *= 1 + 0.22 * layer.strings
          if (id === 'pad' && resolved)
            velocity *=
              1 + 0.16 * (['strings', 'violin', 'cello'].includes(voices.pad) ? layer.strings : layer.keys)
        }
        // Redistribute energy inside a phrase without moving its boundaries.
        velocity *= 1 + lift * (at / steps - 0.5) * (id === 'pad' || id === 'strings' ? 0.54 : 0.25)
        if (id === 'lead' && length < pulse * 1.8 && !zither)
          length *= 1 - (0.22 + 0.36 * sustain) * express(touch)
        if (id === 'bass' && backing?.lowGate != null)
          length *= (detailed ? 0.975 : 1) + 0.27 * express(backing.lowGate)
        if (id === 'pad' && !detailed)
          velocity *= 1 + 0.12 * express(backing.spread) * Math.max(-1, Math.min(1, (pitch - 60) / 12))
        if (id === 'drums' && pitch === 42) {
          length *= 1 + 0.4 * express(backing.airGate)
          velocity *= 1 + express(backing.kitAccent) * (at % pulse < 0.12 ? 0.26 : -0.28)
        }
      }
      const offset = start + at
      const list = phrase[id]
      if (list.some((n) => n.step === offset && n.pitch === pitch)) return
      list.push({
        step: offset,
        pitch,
        length: Math.max(0.1, Math.min(length, steps - at)),
        velocity: Math.max(0.03, bound(velocity * force * (1 + (rise * at) / steps))),
      })
    }
    const ternary =
      compound ||
      (r.triplet > 0.18 && r.triplet < 0.82 && backing?.shuffle != null
        ? backing.shuffle > 0.48
        : r.triplet > 0.5)
    const fast = r.division === 4 && !sparse && !ternary
    const rhythm = ternary ? [0, 1 / 3, 2 / 3] : fast ? [0, 0.25, 0.5, 0.75] : [0, r.swing]
    const weak = ternary ? 2 / 3 : r.swing
    const breathe = section.role === 'break' || (section.role === 'opening' && energy < 0.45)
    const solo = span && span.melody > 0.45 && span.chords < 0.18 && span.drums < 0.19
    // A pluck produces a sharp attack too. Require periodic or dense evidence
    // before adding a rhythm section to a quiet, unmetered instrumental.
    const drums =
      free ||
      quietEnsemble ||
      (drop && section.drums < 0.25) ||
      (dialogue && (bar < 2 || bar === bars - 1 || (bars === 32 && (bar === 16 || bar === 17))))
        ? false
        : span
          ? span.drums > 0.12 || (driving && span.drums > 0.05)
          : section.drums > 0.09 || (driving && !breathe) || (p.drums > 0.23 && energy > 0.63)
    const bass =
      free && style.bass < 0.22
        ? false
        : span
          ? span.bass > 0.015 || span.drums > 0.33
          : section.bass > 0.012 || (!breathe && p.bass > 0.07) || section.drums > 0.17
    const rich = h.confidence > 0.18 || p.keys > 0.5 || p.strings > 0.54
    const quick = harmonicRate > 0.62 && count !== 3 && (!habits || (bar % 2 === 1 && bar < bars - 1))
    const length = quick ? count / 2 : count
    const cadence =
      bar === bars - 1 || (spanAt(bar + 1) ?? form[Math.floor(((bar + 1) * 8) / bars)])?.role === 'rest'
    const held = h.rate === 0 && (h.confidence > 0.45 || (h.sus2 ?? 0) + (h.sus4 ?? 0) > 0.65)
    const accent = (beat: number) =>
      count === 3
        ? beat
          ? 0.58 + 0.23 * r.accents[beat]
          : 1.18
        : r.accents.some(Boolean)
          ? 0.54 + 0.46 * r.accents[beat % 4]
          : beat
            ? 0.87
            : 1
    // Let a returning section recall its own motif, keeping new chords and local register.
    const themeBar =
      repeatStart !== undefined && (chamberSolo || recalled || span) ? repeatStart + inSection : bar
    const plan =
      habits &&
      phrasePlan(
        habits,
        themeBar,
        count,
        rand,
        density,
        style.syncopation,
        sparse ? -1 : driving ? 1 : 0,
        bar,
      )
    // Let the first beats identify a take. The answering voice and
    // changing harmony move the motif into a different register on return.
    if (plan)
      for (const [beat, cell] of plan.entries()) {
        // Develop the take's own call. A return retains the opening, a
        // bridge inverts the answer and the final return compresses it.
        let turn = shape(themeBar, beat)
        if (detailed && bar >= 8 && !cadence) {
          const recall = section.role === 'return' || section.repeat >= 0
          const call = shape(inSection % 2, beat)
          if (recall && beat < 2) turn = call
          else if (inSection % 2 === 1 && beat === count - 1) {
            // Answer the generated call in contrary motion, retaining
            // only the reference's phrasing and preferred leap sizes.
            const reply = shape(Math.max(0, themeBar - 1), 0)
            turn = -reply
            cell.jump = -Math.sign(reply || 1) * Math.min(3, Math.max(1, Math.abs(cell.jump)))
          } else if (beat > 0 && (section.role === 'break' || build))
            cell.jump = -Math.sign(call) * Math.max(1, Math.abs(cell.jump))
          if (recall && beat >= 2 && bar >= bars * 0.75)
            cell.jump = Math.sign(call) * Math.min(2, Math.abs(cell.jump))
        }
        if (beat === 0) cell.anchor = Math.sign(turn)
        if (lyrical && beat === 0 && !cadence) {
          // Start a question in a new register and let its reply descend.
          cell.anchor +=
            (build ? 1.5 : 0) + [0, 0.5, 1, -0.5, -1, -0.5, 0.5, -1][bar % 8] + (keysCarry(bar) ? 1 : 0)
        }
        if (beat < 2 || section.role === 'return')
          cell.jump =
            Math.sign(turn) * Math.max(1, Math.round(0.6 * Math.abs(cell.jump) + 0.4 * Math.abs(turn)))
      }
    const chordNotes: number[] = []
    for (let beat = 0; beat < count; beat++) {
      const t = beat * pulse
      if (beat % length === 0) {
        const choices = chordSteps[chord]
        const transition = () => {
          if (h.fifths === undefined || h.confidence < 0.16)
            return choices[Math.floor(random() * choices.length)]
          // Sample root motion, conditional on the current chord function.
          const weights = scale.map((_, d) => {
            const gap = Math.min(wrap(d - chord, 7), wrap(chord - d, 7))
            return (
              (gap === 3 ? h.fifths! : gap === 2 ? (h.thirds ?? 0) : gap === 1 ? (h.seconds ?? 0) : 0) *
                h.confidence +
              (choices.includes(d) ? 0.22 : 0) +
              (chord === 4 && d === 0 ? (h.resolution ?? h.cadence) * 0.65 : 0)
            )
          })
          let chance = random() * weights.reduce((v, x) => v + x, 0)
          return Math.max(
            0,
            weights.findIndex((w) => (chance -= w) <= 0),
          )
        }
        if (held || cadence) chord = 0
        else if (bar === bars - 2 && random() < 0.4 + h.cadence * 0.6) chord = 4
        else if (
          bar &&
          (!breathe || bar % 2 || h.rate > 0.26) &&
          random() < Math.min(1, 0.26 + 0.8 * harmonicRate + 0.25 * (1 - (h.hold ?? 0.25)))
        )
          chord = transition()
        if (repeatStart !== undefined && !inSection && !beat) chord = notesByBar[repeatStart] ?? 0
        if (resolveTo != null && !cadence && !held) chord = resolveTo
        resolveTo = undefined
        // Use a secondary dominant only with room for its resolution.
        // Borrow the subdominant quality from the parallel mode.
        const colorRoll = rand(bar, 65 + beat)
        const applied =
          !held &&
          !cadence &&
          bar < bars - 2 &&
          [1, 2, 5].includes(chord) &&
          colorRoll() < Math.min(0.6, (h.applied ?? 0) * 4 * h.confidence)
        if (applied) resolveTo = (chord + 3) % 7
        const borrowed = !held && chord === 3 && colorRoll() < (h.borrowing ?? 0) * h.confidence
        // Sample nested chord densities. A change of color cannot consume
        // transitions from the progression's random stream.
        const richness = detailed && backing?.layers != null ? 0.88 + 0.24 * backing.layers : 1
        const extended = bound(Math.max(h.extension, h.ninth ?? 0) * richness)
        const chance = Math.max(extended, h.seventh)
        const seventh = rand(held ? 0 : bar, 21 + beat)() < chance
        const extension = seventh && rand(held ? 0 : bar, 26 + beat)() * chance < extended
        const root = degree(chord)
        const qualityRoll = rand(held ? 0 : bar, 12 + beat)()
        const qualitySum = (h.major7 ?? 0) + (h.minor7 ?? 0) + (h.dominant7 ?? 0)
        const functional =
          compKeys && Math.max(h.major7 ?? 0, h.minor7 ?? 0, h.dominant7 ?? 0) < qualitySum * 0.75
        const q = qualityRoll * qualitySum
        const sus2 = h.sus2 ?? 0,
          sus4 = h.sus4 ?? 0
        const intervals = applied
          ? [0, 4, 7, 10]
          : borrowed
            ? [0, minor ? 4 : 3, 7, ...(seventh ? [10] : [])]
            : seventh && functional && !held
              ? [0, 2, 4, 6].map((n) => degree(chord + n) - root)
              : seventh && qualitySum > 0.14
                ? q < (h.major7 ?? 0)
                  ? [0, 4, 7, 11]
                  : q < (h.major7 ?? 0) + (h.minor7 ?? 0)
                    ? [0, 3, 7, 10]
                    : [0, 4, 7, 10]
                : !seventh && qualityRoll < sus2 + sus4
                  ? [0, qualityRoll < sus2 ? 2 : 5, 7]
                  : (seventh ? [0, 2, 4, 6] : [0, 2, 4]).map((n) => degree(chord + n) - root)
        if (extension)
          intervals.push(held || (qualitySum > 0.14 && !functional) ? 14 : degree(chord + 8) - root)
        const tones = intervals.map((n) => root + n)
        const led =
          detailed && backing?.spread != null && rich && !held
            ? leadChord(tones, previous, backing.spread, h.smooth ?? 0.5)
            : undefined
        chordNotes.splice(0)
        for (const [j, n] of tones.entries()) {
          const prev = previous[j] ?? 52 + j * 4
          // Reserve the remaining upper extensions before minimizing voice motion.
          const low = j ? chordNotes[j - 1] + 1 : 46
          const highest = 80 - (tones[tones.length - 1] - n)
          const tone =
            led?.[j] ??
            close(
              n,
              (h.smooth ?? 0.5) < 0.23 && j === 0 ? 51 + Math.round(section.register * 6) : prev,
              low,
              highest,
            )
          chordNotes.push(tone)
          const sustain = backing ? 0.35 * p.sustain + 0.65 * (backing.sustain ?? p.sustain) : p.sustain
          const comp =
            backing &&
            !solo &&
            !sparse &&
            !held &&
            !cadence &&
            (walking ||
              soft ||
              (compKeys && !quietEnsemble && !free && bar % 4 !== 3) ||
              (voices.lead === 'guitar' && sustain < 0.55 && harmonicRate > 0.32))
          const support = walking ? Math.max(h.hold ?? 0, h.extension) * h.extension : 0
          const gate = Math.round(
            length * pulse * (comp ? 0.19 + 0.26 * sustain + 0.26 * support : 0.65 + 0.35 * sustain),
          )
          // Leave space for the solo and bring inner voices back on a weak subdivision.
          if (comp && j > 0 && length >= 2) {
            const stab = t + pulse * (length - 2 + weak)
            add(
              'pad',
              stab,
              tone,
              Math.min(pulse * (0.85 + 0.31 * support), length * pulse + t - stab),
              0.25 + 0.08 * energy + 0.09 * support,
            )
          }
          if (chamberSolo && !solo) {
            // Roll the chord under a plucked lead. Spread inner voices over
            // the response, so they do not all mask the first pick.
            const lag = j === 0 ? 0 : (pulse * length * (j - 0.5)) / tones.length
            add('pad', t + lag, tone, Math.max(1, length * pulse - lag), j === 0 ? 0.24 : 0.39)
          } else if (!solo)
            add(
              'pad',
              t,
              tone,
              held
                ? length * pulse
                : comp && j > 0
                  ? Math.min(gate, pulse * (length - 2 + weak) - 0.08)
                  : gate,
              (0.41 - j * 0.025) * (0.86 + 0.14 * section.chords) * (1 + 0.23 * support),
            )
        }
        previous = [...chordNotes]
        // Keep the upper voices intact and prefer a close chord tone in
        // the bass when the source has evidence for inversions.
        const invert =
          !held &&
          !cadence &&
          !!bar &&
          !applied &&
          colorRoll() < (h.inversion ?? 0) * (h.smooth ?? 0.5) * h.confidence
        bassAnchor = (invert ? tones.slice(0, 3) : [root])
          .map((n) => 32 + wrap(n - 32, 12))
          .sort((a, b) => Math.abs(a - bassAnchor) - Math.abs(b - bassAnchor))[0]
        if (
          !sparse &&
          rich &&
          !breathe &&
          !solo &&
          (span
            ? span.color === 'strings'
            : orchestral || section.space > 0.42 || (p.strings > 0.63 && build))
        )
          add('strings', t, chordNotes[0] - 12, length * pulse, 0.37)
      }
      const swing = t + pulse * weak
      if (drums) {
        // Keep the pulse audible without overwhelming references with little
        // low end. Lift weak subdivisions on swung and compound grids.
        const floor = orchestral && !zither ? 0.19 : 0.29
        const weight = backing ? floor + (1 - floor) * bound(style.bass / 0.31) : 1
        const lift = backing ? (ternary ? 0.018 : r.swing > 0.55 ? 0.162 : style.bright * 0.08) : 0
        if (broken) {
          if (!beat || beat === 2) add('drums', beat === 2 && !sparse ? swing : t, 36, 1, 0.89 * accent(beat))
          if (!sparse && !cadence && beat === 1) add('drums', t + pulse * 0.75, 38, 0.65, 0.25)
        } else if (
          (electronic && density > (habits && !driving ? 0.78 : 0.45)) ||
          !beat ||
          (beat === 2 && count > 2) ||
          (driving && beat % 2 === 0) ||
          (density > 0.7 && (detail.tone?.sub ?? mix.sub) > 0.14)
        )
          add('drums', t, 36, 1, 0.91 * weight * accent(beat))
        // Mark the quarter-note pulse under a swing subdivision without
        // flattening the space between strong beats.
        else if (walking && ternary && !compound && beat % 2 && (backing?.lock ?? 0) > 0.6)
          add('drums', t, 36, 1, 0.49 * weight * accent(beat))
        if (beat === 1 || beat === 3)
          add('drums', t, 38, 1, (orchestral ? 0.34 : soft ? 0.47 : 0.69) * accent(beat))
        for (const [j, fraction] of rhythm.entries()) {
          const feel = rhythm.length === r.division ? r.feel : undefined
          const weightAt = feel && feel.weights.some(Boolean) ? 0.52 + 0.76 * feel.weights[j] : 1
          const touch = weightAt * (walking && h.extension > 0.46 ? 1.29 : 1) * (orchestral ? 1.25 : 1)
          if (
            !fraction ||
            ((r.division !== 1 || driving) &&
              (!sparse || beat % 2 === 1) &&
              (density > 0.35 || r.swing > 0.55 || ternary || fast))
          )
            add(
              'drums',
              t + pulse * (fraction + (feel?.offsets[j] ?? 0)),
              42,
              1,
              touch *
                (fraction ? 0.24 + lift + 0.3 * style.syncopation : (0.32 + lift * 0.5) * accent(beat)) *
                (1 + style.bright * 0.48),
            )
        }
        if (habits && electronic && !broken && !sparse && beat === 1 && bar % 4 !== 3 && !cadence)
          add('drums', swing, 36, 1, 0.64)
        if (liftInto && !sparse && !cadence && beat === count - 1 && !orchestral)
          add('drums', t + pulse * (ternary ? 2 / 3 : 0.75), 38, 0.6, 0.48)
        if (drum() < style.syncopation * 0.68) add('drums', swing, 36, 1, 0.46 + 0.18 * style.syncopation)
        if (!sparse && (!soft || build) && !orchestral && density > 0.63 && rich && (beat % 2 || build))
          add('percussion', swing, 46, 1, 0.32)
        if (section.change > 0.48 && beat === count - 1 && !cadence && !sparse)
          add('drums', t + pulse - 1, 38, 1, 0.35)
      }
      if (bass && (!beat || beat % length === 0 || density > 0.41 || beat === 2 || r.swing > 0.57)) {
        const sync = backing?.lock ?? 0
        const kick = phrase.drums.some((n) => n.pitch === 36 && n.step === start + swing)
        const offbeat =
          beat !== 0 &&
          beat % length !== 0 &&
          drum() <
            (1 - sync) * Math.max(style.syncopation * 0.59, (backing?.offbeat ?? 0) * 0.91) +
              sync * Number(kick)
        const d =
          chord +
          (beat % length === 0
            ? 0
            : walking
              ? [0, 2, 4, 5][beat]
              : beat % 2
                ? 4
                : habits && electronic
                  ? 0
                  : 2)
        add(
          'bass',
          Math.max(0, (offbeat ? swing : t) + pulse * localDelay),
          beat % length === 0
            ? bassAnchor
            : 32 +
                wrap(
                  (walking && beat % length !== 0 && beat < 3
                    ? chordNotes[beat % chordNotes.length]
                    : degree(d)) - 32,
                  12,
                ),
          offbeat
            ? pulse * (1 - weak)
            : backing
              ? pulse * (1 - 0.34 * (backing.bassMotion ?? 0) - 0.21 * (backing.pulse ?? 0))
              : Math.round(pulse * (density > 0.52 ? 0.7 : 1)),
          0.72 * accent(beat),
        )
      }
      const lead = span
        ? !leadEvidence || span.melody > 0.16 || (!drums && !bass) || !!solo
        : !breathe || section.melody > 0.16 || !drums
      const cell = plan?.[beat]
      if (cell && habits) {
        // Backing has its own entrances. A rest in the lead must not cut
        // the underlying pulse or prevent a counterline from answering it.
        if (
          backing &&
          !solo &&
          !free &&
          !sparse &&
          !breathe &&
          !cadence &&
          !release &&
          !drop &&
          (!walking || (backing.texture ?? 0) > 0.69) &&
          rich &&
          ((backing.layers ?? 0) > 0.29 || build || electronic) &&
          (!lyrical || (build && !keysCarry(bar)) || (bar % 4 === 2 && cell.space)) &&
          (cell.space || (!cell.split && !cell.offset && (electronic || beat % 2 === 1)))
        ) {
          const rising =
            detailed && (backing?.contrary ?? 0) > 0.32 && callMotion ? callMotion < 0 : bar % 4 < 2
          const pos = (rising ? beat + 1 : count - beat) % chordNotes.length
          const voice = close(chordNotes[pos], orchestral ? 67 : 61, 52, 74)
          add(
            'texture',
            swing,
            voice,
            pulse * (1 - weak) * (0.54 + 0.4 * (backing.sustain ?? p.sustain)),
            0.26 + 0.16 * (backing.layers ?? 0),
          )
        }
        if (!lead) continue
        if (cadence && beat > 0) continue
        if (cell.space && !cadence) {
          // Hand the end of a phrase to a fresh counterline. No parallel loop.
          if (
            !solo &&
            !sparse &&
            !cadence &&
            !rock &&
            !drop &&
            !release &&
            rich &&
            (walking || (backing?.reply ?? 1) > 0.13 || orchestral || build) &&
            (!chamberSolo || (backing?.reply ?? 0) > 0.52) &&
            beat >= count - 2 &&
            bar % 2 === 1 &&
            (bar % 4 === 3 || rand(bar, 114)() < 0.38 + (detailed ? 0.3 * (backing?.contrary ?? 0) : 0))
          ) {
            // Reflect the direction of the newly written call in longer
            // exchanges. Resolve the reply to the current chord.
            const exchange = bars > 8 && ((backing?.reply ?? 0) > 0.24 || (backing?.contrary ?? 0) > 0.32)
            const response = close(
              degree(chord + (beat === count - 1 ? 2 : 4)),
              last - (exchange ? Math.sign(callMotion) * 4 : 3),
              60,
              76,
            )
            if (beat === count - 2 && plan?.[beat + 1]?.space) {
              add('answer', t, response, pulse * weak * 0.78, 0.6)
              const resolution = exchange
                ? close(
                    degree(chord + (callMotion > 0 ? 2 : 7)),
                    response - Math.sign(callMotion) * 3,
                    58,
                    79,
                  )
                : close(degree(chord + 3), response, 59, 77)
              add('answer', swing, resolution, pulse * (1 - weak) * 0.8, 0.49)
            } else if (beat !== count - 1 || !phrase.answer.some((n) => n.step >= start + t - pulse))
              add('answer', t, response, pulse * 0.81, 0.62)
          }
          continue
        }
        const on = cell.offset ? swing : t,
          gap = t + pulse - on
        const target = beat === 0 ? (cell.low + cell.high) * 0.5 + cell.anchor * 2 : last + cell.jump
        const stepTone = (from: number, direction: number) => {
          const pitches = Array.from({ length: cell.high - cell.low + 1 }, (_, i) => cell.low + i).filter(
            (x) =>
              (chordNotes.some((n) => wrap(x - n, 12) === 0) ||
                (scale.includes(wrap(x - tonic - pivot, 12)) &&
                  chordNotes.every((n) => wrap(x - n, 12) !== 1))) &&
              x !== from,
          )
          return pitches.sort((a, b) => Math.abs(a - from - direction) - Math.abs(b - from - direction))[0]
        }
        const allowed = cadence ? [degree(0)] : chordNotes
        const tones = allowed.flatMap((n) =>
          Array.from({ length: cell.high - cell.low + 1 }, (_, i) => cell.low + i).filter(
            (q) => wrap(q - n, 12) === 0,
          ),
        )
        // A repair in another bar must not affect this bar's contour.
        const before = phrase.lead.at(-2)
        const prev = before && before.step >= start ? before.pitch : undefined
        const third = phrase.lead.at(-3)
        const oscillating = third && third.step >= start && last === third.pitch
        const priority = (x: number) =>
          Math.abs(x - target) +
          (x === last && !cadence ? 4 : 0) +
          (x === prev && !cadence && beat ? 1.8 : 0) +
          (lyrical ? 0.7 * Math.max(0, Math.abs(x - last) - 6) : 0)
        const first =
          tones.sort((a, b) => priority(a) - priority(b))[0] ??
          close(degree(chord), last, cell.low, cell.high + 3)
        let pitch =
          !cadence && ((beat % 2 && melody() < 0.48) || (beat && first === last))
            ? stepTone(last, cell.jump)
            : first
        if (!cadence && pitch === prev && oscillating) pitch = stepTone(last, last > pitch ? 2 : -2)
        const pickup = zither && habits.burst > 0.23 && themeBar % 4 === 0 && beat === 0
        const split =
            !cell.offset &&
            ((cell.split && (!bowedLead || cell.gate > 0.84 || beat === count - 1)) ||
              (free && beat === 1 && habits.burst > 0.26) ||
              (voices.lead === 'lead' && beat % 2 === 0 && habits.motion > 0.68 && !sparse)) &&
            !cadence,
          grace =
            (cell.grace || pickup || (beat === 0 && bar % 4 === 0 && habits.burst > 0.34)) &&
            !cadence &&
            (voices.lead === 'guzheng' || voices.lead === 'harp')
        const flourish = grace && beat === 0 && (pickup || habits.burst > 0.31)
        const entry = grace ? (flourish ? 0.81 : Math.min(0.46, gap * 0.2)) : 0
        if (grace) {
          const lower = stepTone(pitch, -3)
          if (flourish) {
            add('lead', on, stepTone(pitch, -9), 1.86, 0.36)
            add('lead', on + 0.26, stepTone(pitch, -6), 1.48, 0.45)
          }
          add('lead', on + (flourish ? 0.54 : 0), lower, Math.max(0.41, entry), 0.46)
        }
        const stretch = plan?.[beat + 1]?.space
          ? lyrical
            ? 0.98
            : free || sparse || (orchestral && habits.short < 0.5)
              ? 0.7
              : 0
          : 0
        const noteLength = split ? pulse * weak : gap + pulse * stretch
        add(
          'lead',
          on + entry,
          pitch,
          cadence
            ? steps * 0.8
            : (noteLength - entry) *
                (bowedLead ? 0.74 + 0.26 * cell.gate : cell.gate) *
                (expression ? 1.04 - 0.23 * expression.separation : 1),
          (0.69 - (beat % 2) * 0.09) * (expression ? 1 + expression.accent * (beat ? -0.075 : 0.11) : 1),
        )
        // Measured tremolo on held zither notes; leave the next attack clear.
        if (
          zither &&
          !sparse &&
          !split &&
          !cell.offset &&
          (cadence || noteLength > pulse * 1.4) &&
          habits.burst > 0.18
        ) {
          const end = Math.min(steps, on + (cadence ? steps * 0.76 : noteLength * 0.91))
          const period = Math.max(0.5, Math.min(1.5, bpm / (78 + 38 * habits.motion)))
          for (let at = on + entry + period, j = 0; at < end; at += period, j++)
            add(
              'lead',
              at,
              pitch,
              Math.min(0.86 * period, end - at),
              (0.32 + (j % 2) * 0.08) * (1 - (0.4 * (at - on)) / (end - on)),
            )
        }
        callMotion = pitch - last
        last = pitch
        if (split) {
          last = stepTone(pitch, -cell.jump * 0.68)
          add('lead', swing, last, Math.min(pulse * (1 - weak) * cell.gate, steps - swing), 0.51)
        }
        continue
      }
      if (lead && (!beat || melody() < density * 0.8 + 0.23) && (!cadence || beat === 0)) {
        const on = t + (beat && melody() < style.syncopation * 0.7 ? pulse * weak : 0)
        const choice = wrap(
          motif[(beat + inSection) % motif.length] + Math.sign(shape(themeBar, beat)),
          chordNotes.length,
        )
        const d = cadence ? chord : chord + 2 * choice
        const pitch = close(
          !cadence ? chordNotes[choice] : degree(d),
          last,
          56 + Math.round(section.register * 7),
          80,
        )
        const gap = t + pulse - on
        const short = density > 0.62 && melody() < 0.46 && on === t && !cadence
        add(
          'lead',
          on,
          pitch,
          cadence
            ? steps - 1
            : short
              ? pulse * weak
              : Math.min(gap, Math.round(pulse * (0.72 + 0.28 * p.sustain))),
          (0.54 + 0.15 * accent(beat)) * (1 - 0.1 * shade),
        )
        last = pitch
        if (short)
          add(
            'lead',
            swing,
            close(degree(d + (melody() < shade ? -1 : 1)), last, 58, 81),
            pulse * (1 - weak),
            0.46,
          )
      } else if (
        !solo &&
        (!span || span.color === 'winds' || span.role === 'return') &&
        rich &&
        !sparse &&
        !breathe &&
        !soft &&
        !rock &&
        !release &&
        !drop &&
        !electronic &&
        beat % 2
      )
        add('answer', t, close(degree(chord + 4), 65, 58, 76), pulse, 0.4)
      if (
        !sparse &&
        !breathe &&
        rich &&
        !solo &&
        (!span || ['guitar', 'synth'].includes(span.color) || build) &&
        ((!walking && !soft) || build) &&
        !release &&
        !drop &&
        (density > 0.42 || p.guitar > 0.38 || build) &&
        !cadence
      )
        add('texture', swing, chordNotes[(beat + 1) % chordNotes.length] + 12, pulse * (1 - weak), 0.34)
    }
    // Keep an opening and its first reprise. Develop subsequent short
    // endings against the current chord, before applying any local repair.
    if (detailed && !cadence && !zither) {
      const line = phrase.lead.filter((n) => n.step >= start).sort((a, b) => a.step - b.step)
      if (line.length >= 2 && line.length <= 4) {
        const grid = line.map((n) => Math.round(2 * (n.step - start))).join(',')
        const id = grid + '/' + line.map((n) => n.pitch - line[0].pitch).join(',')
        const uses = cadenceCells.get(id) ?? 0,
          plays = rhythmCells.get(grid) ?? 0
        cadenceCells.set(id, uses + 1)
        rhythmCells.set(grid, plays + 1)
        const end = line.at(-1)!,
          before = line.at(-2)!
        if (uses >= 2) {
          const choices = chordNotes
            .map((p) => close(p, before.pitch, 55, 83))
            .filter((p) => p !== before.pitch && p !== end.pitch && Math.abs(p - before.pitch) <= 7)
            .sort((a, b) => Math.abs(a - before.pitch) - Math.abs(b - before.pitch))
          if (choices.length) end.pitch = choices[(uses - 2) % choices.length]
        }
        if (plays >= 3 || uses >= 2) {
          const sync = plays % 2 === 0 ? weak : 1 - weak
          const shift = Math.round(pulse * sync * 4) / 4
          const rest = start + steps - end.step
          if (rest >= shift + 1 && end.length > shift + 0.5) {
            end.step += shift
            end.length -= shift
          } else if (end.step - before.step >= shift + 1 && end.step - shift >= before.step + before.length) {
            end.step -= shift
            end.length += shift
          }
        }
      }
    }
    // Change only the rejected bar, after writing it. Keep the original
    // voice-leading state at the seam and all unrelated parts untouched.
    if (repairs & (1 << bar)) {
      // A collision can also live in an inner line. Revoice held harmony
      // and passing bass notes, keeping downbeats and chord membership.
      if (repairBacking && detailed && !cadence) {
        const pads = phrase.pad.filter((n) => n.step >= start)
        const alt = rand(bar, 112)
        for (const group of new Set(pads.map((n) => n.step))) {
          const stack = pads.filter((n) => n.step === group).sort((a, b) => a.pitch - b.pitch)
          const choices = stack.filter(
            (n, k) => k > 0 && n.pitch - 12 >= 44 && !stack.some((x) => x.pitch === n.pitch - 12),
          )
          if (choices.length) choices[Math.floor(alt() * choices.length)].pitch -= 12
        }
        for (const n of phrase.bass.filter((n) => n.step > start)) {
          const available = pads
            .filter((x) => x.step <= n.step && x.step + x.length > n.step)
            .map((x) => 32 + wrap(x.pitch - 32, 12))
            .filter((x) => x !== n.pitch)
          if (available.length) n.pitch = available[Math.floor(alt() * available.length)]
        }
        for (const n of phrase.strings.filter((n) => n.step >= start)) {
          const harmony = pads.filter((x) => x.step === n.step)
          if (harmony.length) n.pitch = 43 + wrap(harmony.at(-1)!.pitch - 43, 12)
        }
      }
      for (const role of ['lead', 'answer', 'texture'] as const) {
        const line = phrase[role].filter((n) => n.step >= start)
        const alternate = rand(bar, 92)
        for (const [i, n] of line.entries()) {
          if (cadence && i === 0) continue
          const direction = alternate() < 0.5 ? -1 : 1
          const distance = i % 2 ? 2 : 4
          const tones = Array.from({ length: 15 }, (_, j) => n.pitch + j - 7).filter(
            (x) =>
              x >= 50 &&
              x <= 88 &&
              x !== n.pitch &&
              scale.includes(wrap(x - tonic - pivot, 12)) &&
              (!i ? chordNotes.some((c) => wrap(c - x, 12) === 0) : true),
          )
          const cost = (x: number) => Math.abs(x - n.pitch - distance * direction)
          n.pitch = tones.sort((a, b) => cost(a) - cost(b))[0] ?? n.pitch
        }
      }
    }
    notesByBar.push(chord)
  }
  for (const part of parts) for (const notes of Object.values(part)) notes.sort((a, b) => a.step - b.step)
  const edits: Edit[] = [{ op: 'project', bpm, key }]
  const phrases = parts.map(
    (part) =>
      Object.fromEntries(
        IDS.map((id) => {
          // The pattern editor stores integer steps. Keep precise swing in local timeline clips.
          const seen = new Set<number>()
          const notes = part[id]
            .map((n) => {
              const step = Math.min(steps * 8 - 1, Math.round(n.step))
              return { ...n, step, length: Math.min(steps * 8 - step, Math.max(1, Math.round(n.length))) }
            })
            .filter((n) => {
              const key = n.step * 128 + n.pitch
              if (seen.has(key)) return false
              seen.add(key)
              return true
            })
          return [id, notes]
        }),
      ) as Record<TrackId, Note[]>,
  )
  const notes = phrases[0]
  const habits = detail.phrasing
  const lanes: Lane[] = []
  const names = {
    drums: 'Drums',
    bass: 'Bass',
    lead: 'Lead',
    pad: 'Harmony',
    texture: 'Pulse',
    answer: 'Response',
    strings: 'Foundation',
    percussion: 'Percussion',
  }
  for (const role of Object.keys(names) as Part[]) {
    const main = IDS.find((id) => id === role)
    if (main) {
      const synth =
        main === 'pad' && voices.pad === 'pad'
          ? {
              wave: 'sawtooth' as const,
              acoustic: 0,
              volume: 0.46,
              attack: 0.12 + 0.32 * p.sustain,
              release: 0.6,
              cutoff: 900 + 2400 * style.bright,
              resonance: 0.8,
              lfoDepth: 0.08,
            }
          : main === 'lead' && voices.pad === 'pad'
            ? {
                wave: 'triangle' as const,
                acoustic: 0,
                volume: 0.57,
                attack: 0.02,
                release: 0.12 + 0.34 * p.sustain,
                cutoff: 1700 + 2500 * style.bright,
                resonance: 1,
                delay: 0.08,
                lfoDepth: 0.04,
              }
            : main === 'lead' &&
                (voices.lead === 'lead' || order.includes('lead') || (duet && partner === 'lead'))
              ? {
                  wave: 'square' as const,
                  acoustic: 0,
                  volume: 0.53,
                  attack: 0.003,
                  release: 0.06,
                  cutoff: 2850,
                  resonance: 1.1,
                  delay: 0.07,
                  lfoDepth: 0,
                }
              : main === 'drums' && voices.drums === 'drums'
                ? { drumKit: 3, volume: 0.75 }
                : main === 'bass' && voices.bass === 'bass'
                  ? {
                      wave: 'sawtooth' as const,
                      acoustic: 0,
                      volume: 0.62,
                      attack: 0.003,
                      release: 0.08,
                      cutoff: 520,
                      resonance: 1.5,
                      delay: 0,
                      lfoDepth: 0,
                    }
                  : {}
      edits.push(
        { op: 'track', track: main, set: { muted: false, solo: false, ...synth } },
        { op: 'replace', track: main, from: 0, to: 128, notes: notes[main] },
      )
    } else if (!parts.some((q) => q[role].length)) continue
    const lane = makeLane(voices[role], names[role])
    const drums = role === 'drums' || role === 'percussion'
    const foundation = role === 'bass' || drums
    lane.from = main ?? (drums ? 'drums' : role === 'strings' ? 'pad' : 'lead')
    if (!foundation) lane.musicalRole = role === 'lead' ? 'melody' : 'accompaniment'
    lane.style =
      lane.source === 'strings' || lane.source === 'violin' || lane.source === 'cello'
        ? 'bow'
        : lane.source === 'guitar'
          ? p.sustain < 0.45
            ? 'palmMute'
            : 'strum'
          : lane.source === 'doubleBass'
            ? 'pizzicato'
            : role === 'lead'
              ? p.sustain > 0.54
                ? 'legato'
                : 'natural'
              : 'natural'
    lane.touch = 0.16 + 0.54 * style.contrast
    if (expression && role === 'lead') {
      lane.touch = 0.18 + 0.55 * expression.accent
      if (['winds', 'clarinet', 'trumpet', 'violin', 'archtop', 'guitar'].includes(lane.source)) {
        if (expression.slide > 0.18) lane.glideMs = Math.round(16 + expression.slide * 74)
        if (expression.vibrato > 0.48) lane.style = 'vibrato'
        else if (expression.separation > 0.69) lane.style = 'staccato'
        else if (expression.separation < 0.24) lane.style = 'legato'
      }
      if (lane.source === 'guitar' && expression.rake > 0.36) lane.style = 'strum'
    }
    lane.volume =
      role === 'drums'
        ? 0.39 + 0.11 * p.drums
        : role === 'bass'
          ? 0.31 + 0.22 * style.bass
          : role === 'lead'
            ? 0.49
            : role === 'pad'
              ? 0.29
              : 0.22
    if (habits && role === 'lead')
      lane.volume =
        voices.lead === 'lead'
          ? 0.36
          : voices.lead === 'trumpet'
            ? 0.609
            : voices.lead === 'guzheng'
              ? 0.517
              : 0.54
    if (habits && role === 'bass') lane.volume = 0.51
    if (detail.backing && role === 'bass') lane.volume *= 0.52 + 0.48 * bound(style.bass / 0.34)
    if (walking && compound && role === 'pad') lane.volume *= 1 + 0.25 * p.sustain
    if (role === 'lead' && zither) {
      lane.pickPoint = 0.28
      lane.touch = 0.46
    }
    if (compound && walking && role === 'lead') lane.volume *= 0.96
    if (habits && role === 'drums' && electronic) lane.volume = 0.636
    if (role === 'drums' && (soft || walking)) lane.volume *= 1.13
    if (role === 'bass' && style.bass < 0.16 && detail.backing) lane.volume *= 0.75
    if (role === 'bass' && style.contrast > 0.73 && rock) lane.volume *= 0.78
    if (detail.backing && style.bass < 0.18) {
      const lean = 1 - style.bass / 0.18
      if (role === 'bass') lane.volume *= 1 - 0.39 * lean
      if (role === 'drums') lane.volume *= 1 + 0.38 * lean * style.bright
      if (role === 'lead' && style.bright > 0.45) lane.volume *= 0.86
      if (role === 'pad' && rock) lane.volume *= 0.82
    }
    if (habits && role === 'answer') lane.volume = walking || soft ? 0.235 : 0.39
    if (detail.backing && role === 'pad' && (walking || soft)) lane.volume = walking ? 0.49 : 0.38
    if (compKeys && role === 'pad' && !walking) lane.volume = 0.46
    if (dialogue && role === 'pad') lane.volume = 0.55
    if (chamberSolo && role === 'pad') {
      lane.volume = 0.36
    }
    if (detail.backing && role === 'texture' && (walking || soft || electronic)) lane.volume = 0.31
    if (walking && h.extension > 0.46) {
      if (role === 'lead' && voices.lead === 'archtop') lane.volume *= 0.81
      if (role === 'pad') lane.volume *= 1.15
      if (role === 'drums') lane.volume *= 1.04
    }
    if (orchestral && !compound) {
      if (role === 'drums') lane.volume *= 1.14
      if (role === 'lead') lane.volume *= 0.81
      if (role === 'pad') lane.volume *= 1.31
    }
    if (drivingCompound) {
      if (role === 'drums') lane.volume *= 1.21
      if (role === 'pad') lane.volume *= 1.56
    }
    lane.pan = foundation
      ? 0
      : ({ lead: -0.16, pad: 0.29, texture: -0.46, answer: 0.55, strings: -0.25 } as Record<string, number>)[
          role
        ] * (detail.backing ? 0.14 + style.width * 1.16 : 0.4 + style.width)
    if (walking && role === 'pad') lane.pan *= 0.69
    if (detail.backing && role === 'pad' && rock && h.rate < 0.4) lane.volume *= 1.6
    // Keep dense piano extensions behind the swing accents when there
    // is a separate keyboard pulse doubling the comping part.
    if (detail.backing && walking && h.extension > 0.8 && voices.texture === voices.pad) {
      if (role === 'pad') lane.volume *= 0.95
      if (role === 'drums') lane.volume = Math.min(1, 1.18 * lane.volume)
    }
    // A bright backbeat with little sub energy needs room for the
    // transients. Avoid doubling the low end with the backing section.
    if (detail.backing && (drivingCompound || rock) && style.bass < 0.16) {
      lane.volume *= role === 'drums' ? 1.22 : role === 'bass' ? 0.7 : role === 'lead' ? 1 : 0.8
      lane.volume = Math.min(1, lane.volume)
    }
    if (id?.support != null) {
      const contribution = id.support
      const amount = id.inferred ? bound(contribution / 0.3) : 1
      if (role === 'pad' || role === 'answer') lane.volume *= 1 + amount * (1.12 * contribution - 0.58)
      if (role === 'lead') lane.volume *= 1 - amount * 0.16 * (contribution - 0.5)
      lane.volume = Math.min(1, lane.volume)
    }
    lane.room = foundation ? 0.025 : (0.04 + 0.31 * mix.space) * (0.54 + 0.46 * style.width)
    if (chamberSolo) {
      lane.room *= 0.48
      lane.pan *= 0.64
    }
    lane.noise = 0.025 + 0.065 * mix.drive + (soft ? 0.055 : 0)
    lane.pedal = 0.12 + 0.31 * p.sustain
    const touch = role === 'lead' ? expression : undefined
    if (lane.source === 'guitar' || lane.source === 'archtop') {
      lane.strumMs = Math.round(7 + 39 * (touch?.rake ?? 1 - p.sustain))
      lane.palm = bound(0.14 + 0.64 * (touch?.separation ?? 1 - p.sustain))
      lane.stroke = 'alternate'
      lane.pickPoint = 0.16 + 0.42 * (1 - style.bright)
    } else if (['violin', 'cello', 'strings'].includes(lane.source)) {
      lane.bowSpeed = 0.32 + 0.44 * style.activity
      lane.bowPressure = 0.36 + 0.31 * p.sustain
      lane.continuePhrase = true
    } else if (['piano', 'feltkeys'].includes(lane.source)) {
      lane.pedal = bound(0.18 + 0.57 * p.sustain - 0.22 * h.rate)
      if (chamberSolo) lane.pedal = 0.82
      lane.softPedal = bound(0.43 - 0.33 * style.bright)
      lane.hammer = 0.35 + 0.48 * style.contrast
    } else if (['clarinet', 'winds', 'trumpet'].includes(lane.source)) {
      lane.breathPressure = 0.45 + 0.38 * (touch?.accent ?? style.contrast)
      lane.breathSeconds = 4 + 3 * p.sustain
      lane.doubleTongue = (habits?.burst ?? 0) > 0.43
    }
    if (!foundation && mix.space > 0.15)
      lane.chain.push({ kind: mix.space > 0.52 ? 'hall' : 'reverb', amount: 0.03 + mix.space * 0.16 })
    if (drums || role === 'bass')
      lane.chain.push({ kind: 'compressor', amount: 0.07 + 0.32 * mix.compression })
    if (role === 'lead' || role === 'pad')
      lane.moves = form.flatMap((s, i) =>
        Math.abs(s.space - style.width) > 0.09 && s.role !== 'rest'
          ? [
              {
                kind: 'width' as const,
                part: lane.from!,
                from: (i * steps * bars) / 8,
                to: ((i + 1) * steps * bars) / 8,
                amount: s.space * 0.47,
              },
            ]
          : [],
      )
    lane.clips = parts.map((part, j) => {
      const clip = makeClip(j * 8 * steps, 8 * steps)
      const local = part[role]
      const expressive = bars >= 16 && detail.backing?.some((b) => b.swell != null)
      if (
        expressive &&
        ['strings', 'cello', 'violin', 'guitar', 'archtop', 'winds', 'clarinet'].includes(lane.source)
      ) {
        let bow = false,
          lastOn = -1
        const notes: PerformanceNote[] = local.map((note, k) => {
          const before = local[k - 1]
          const breath = !before || note.step - before.step - before.length > pulse * 0.25
          const reg = detail.backing![Math.min(7, Math.floor(((j * 8 + note.step / steps) * 8) / bars))]
          const rise = (reg.swell ?? 0.5) - 0.5
          if (['guitar', 'archtop'].includes(lane.source)) {
            const detached = note.length < pulse * 0.48 && (expression?.separation ?? 0) > 0.45
            return { ...note, style: detached ? 'palmMute' : lane.style }
          }
          if (['winds', 'clarinet'].includes(lane.source)) {
            const rest = local[k + 1] && local[k + 1].step - note.step > pulse * 1.5
            return { ...note, style: rest ? 'breath' : breath ? 'natural' : 'legato' }
          }
          if (note.step !== lastOn && (breath || note.step - lastOn >= pulse)) bow = !bow
          lastOn = note.step
          return {
            ...note,
            bowDown: bow,
            style: note.length < pulse * 0.36 ? 'staccato' : 'bow',
            expression:
              note.length < pulse
                ? undefined
                : [
                    { at: 0, bend: 0, pressure: 0.64, tone: 0.5 },
                    {
                      at: note.length * 0.66,
                      bend: 0,
                      pressure: bound(0.68 + rise * 0.5),
                      tone: bound(0.55 + rise * 0.4),
                    },
                    { at: note.length, bend: 0, pressure: 0.5, tone: 0.45 },
                  ],
          }
        })
        return { ...clip, localNotes: true, notes }
      }
      if (role === 'lead' && (zither || voices.lead === 'trumpet')) {
        // Performance details belong to the local clip. The editable
        // pattern stays quantized and only contains neutral note data.
        const played: PerformanceNote[] = local.map((note, k) => {
          const prev = local[k - 1],
            next = local[k + 1]
          if (zither) {
            if (expressive && note.length >= pulse && (expression?.slide ?? 0) > 0.18)
              return {
                ...note,
                style: 'slide',
                expression: [
                  { at: 0, bend: 0, pressure: 0.74, tone: 0.48 },
                  {
                    at: note.length * 0.52,
                    bend: 0.24 + 0.56 * (expression?.slide ?? 0),
                    pressure: 0.62,
                    tone: 0.56,
                  },
                  { at: note.length, bend: 0, pressure: 0.45, tone: 0.4 },
                ],
              }
            if (prev && prev.length <= 1 && Math.abs(note.pitch - prev.pitch) <= 5 && note.length > 1.5)
              return { ...note, style: 'slide' }
            if (
              note.pitch >= 73 &&
              note.length > 2 &&
              note.step % (4 * steps) >= 3 * steps &&
              note.pitch <= 81
            )
              return { ...note, style: 'harmonic', velocity: note.velocity * 0.78 }
            return note
          }
          const phraseEnd = expressive && (note.step + note.length) % (steps * 2) > steps * 1.8
          const tail =
            !next ||
            next.step - note.step > pulse * (1.15 + 0.32 * (1 - (expression?.separation ?? 0.68))) ||
            phraseEnd
          const length = tail
            ? Math.min(note.length, (next?.step ?? 8 * steps) - note.step - pulse * 0.12)
            : note.length
          return {
            ...note,
            length: Math.max(0.1, length),
            style: note.length < 1.6 ? 'staccato' : tail ? 'breath' : lane.style,
            velocity: bound(
              note.velocity * (tail ? 0.93 : 1.03) * (1 + 0.22 * ((expression?.accent ?? 0.5) - 0.5)),
            ),
            ...(expressive && length > pulse * 0.8
              ? {
                  expression: [
                    { at: 0, bend: 0, pressure: 0.62, tone: 0.64 },
                    { at: length * 0.38, bend: 0, pressure: 0.74, tone: 0.7 },
                    { at: length, bend: 0, pressure: tail ? 0.28 : 0.61, tone: 0.45 },
                  ],
                }
              : {}),
          }
        })
        return { ...clip, localNotes: true, notes: played }
      }
      return j === 0 && main && local.every((n) => Number.isInteger(n.step) && Number.isInteger(n.length))
        ? clip
        : { ...clip, localNotes: true, notes: local }
    })
    lanes.push(lane)
  }
  // A minority guest never cancels an independent woodwind section.
  // Subtract the assigned notes as each guest is added, including rests.
  function handoff(second: Lane['source'], carry: (bar: number) => boolean) {
    const principal = lanes.find((l) => l.musicalRole === 'melody')!
    const solo = makeLane(
      second,
      second === 'winds' ? 'Woodwind theme' : second === 'piano' ? 'Piano theme' : 'Second theme',
    )
    Object.assign(solo, {
      from: 'lead',
      musicalRole: 'melody',
      volume: second === 'lead' ? 0.36 : second === 'piano' ? 0.82 : 0.68,
      pan: 0.08,
      room: second === 'winds' ? 0.26 : 0.16,
      pedal: second === 'piano' ? 0.28 : 0,
    })
    solo.clips = principal.clips.map((clip, i) => {
      const assigned = (n: Note) => carry(Math.floor((clip.at + n.step) / steps))
      const notes = parts[i].lead.filter(assigned)
      clip.notes = (clip.localNotes ? clip.notes : parts[i].lead).filter((n) => !assigned(n))
      clip.localNotes = true
      return { ...makeClip(clip.at, clip.length), localNotes: true, notes }
    })
    if (solo.clips.some((c) => c.notes.length)) lanes.push(solo)
  }
  if (order.length) {
    for (const voice of new Set(order)) {
      if (voice !== voices.lead) handoff(voice, (bar) => guest(bar) === voice)
    }
  } else if (duet) handoff(partner!, partnerCarries)
  if (relay)
    handoff(
      'winds',
      (bar) => windsCarry(bar) && (order.length ? guest(bar) === voices.lead : !duet || !partnerCarries(bar)),
    )
  // When a string section hands off to a wind solo, the number of
  // attacks can change much faster than the intended crescendo. Estimate
  // the played power in each bar and limit the gain correction at the seam.
  if (
    detail.backing &&
    ((orchestral && !compound && Math.max(...style.energy) - Math.min(...style.energy) > 0.18) ||
      drivingCompound)
  ) {
    const power = Array<number>(bars).fill(0)
    const each = (visit: (note: Note, bar: number, volume: number) => void, includePattern = false) => {
      for (const lane of lanes)
        for (const [i, clip] of lane.clips.entries()) {
          const group = phrases[i][lane.from!]
          const events = clip.localNotes ? clip.notes : group
          for (const note of events) visit(note, Math.floor((clip.at + note.step) / steps), lane.volume)
          if (includePattern && clip.localNotes && lane.name === names[lane.from!]) {
            for (const note of group) visit(note, Math.floor((clip.at + note.step) / steps), lane.volume)
          }
        }
    }
    each((n, bar, volume) => {
      power[bar] += (n.velocity * volume) ** 2 * Math.sqrt(n.length)
    })
    const levels = power.map((value, bar) => {
      const target = style.energy[Math.floor((8 * bar) / bars)]
      return value > 0 && target >= 0.023 ? Math.sqrt(value) / target : 0
    })
    const audible = levels.filter((x) => x > 0)
    const center = audible.reduce((a, b) => a + b, 0) / Math.max(1, audible.length)
    each((n, bar) => {
      if (levels[bar])
        n.velocity = Math.max(
          0.03,
          Math.min(
            0.99,
            n.velocity * Math.max(0.75, Math.min(1.28, (center / levels[bar]) ** (compound ? 0.56 : 1))),
          ),
        )
    }, true)
  }
  const master: Production['master'] = [
    { kind: style.bright < 0.27 ? 'tapeDeck' : 'saturation', amount: 0.035 + 0.14 * mix.drive },
    {
      kind: 'midSide',
      amount: detail.backing ? 0.69 : 0.4,
      gain: detail.backing ? Math.min(2, 15 * style.width - 11) : style.width * 6 - 3,
    },
  ]
  if (chamberSolo) master.push({ kind: 'midSide', amount: 0.85, gain: -3 * (1 - style.width) })
  if (detail.backing && style.bass < 0.19)
    master.push({
      kind: 'equalizer',
      frequency: 129,
      q: 0.49,
      amount: 0.9,
      gain: -6 * (1 - style.bass / 0.19),
    })
  if (detail.backing && style.bright > 0.6 && style.bass < 0.22)
    master.push({
      kind: 'equalizer',
      frequency: 92,
      q: 0.62,
      amount: 0.93,
      gain: -Math.min(7.5, (0.22 - style.bass) * 45 * style.contrast),
    })
  if (detail.backing && style.bright < 0.16 && (walking || orchestral))
    master.push({
      kind: 'equalizer',
      frequency: 4300,
      q: 0.62,
      amount: 0.94,
      gain: -4.7 * (1 - style.bright / 0.16),
    })
  if (detail.backing && style.bright > 0.43)
    master.push({
      kind: 'equalizer',
      frequency: 3600,
      q: 0.64,
      amount: 0.82,
      gain: (style.bass < 0.18 ? 10.9 : 6.4) * style.bright,
    })
  if (detail.backing) {
    // Snare and trumpet attacks have much higher crest factors than the
    // average note model. Reserve headroom before printing the master.
    const transient =
      (voices.drums === 'rustykit' ? 1.5 : 0) +
      (voices.lead === 'trumpet' ? 1.5 : 0) +
      (drivingCompound ? 2.3 : 0)
    const gain = Math.max(0, arrangementTrim(lanes, phrases, steps, bars) - transient)
    if (gain > 0) master.push({ kind: 'trim', amount: 1, gain })
  }
  edits.push({ op: 'production', value: { master, timeline: { bars, lanes, changes: moves } } })
  return {
    edits,
    instruments: lanes.map((l) => l.source),
    bpm,
    key,
    direction,
    notes,
    bars,
    phrases,
    seed,
    repairs,
    repairBacking,
  }
}

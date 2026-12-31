import { makeLane, makeClip, type Lane, type Production } from './production.ts'
import { IDS, type Edit, type Note, type TrackId } from './types.ts'
import type { Direction, SketchLength } from './reference-sketch.ts'
import { bound, tempo, type Style } from './reference-style.ts'
import type { Details } from './reference-features.ts'
import type { Rhythm } from './reference-rhythm.ts'

type Voice = Lane['source']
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
function chooseVoices(style: Style, detail: Details, direction: Direction, r: Rhythm) {
  const p = detail.palette,
    h = detail.harmony
  const { width, body, sub } = detail.tone ?? {
    width: style.width,
    body: detail.mix.body,
    sub: detail.mix.sub,
  }
  const chamber = p.strings > 0.5 && p.sustain > 0.36 && width > 0.36
  const mellow = body > 0.55 && style.bright < 0.26 && r.swing > 0.53
  const jazz = r.swing > 0.57 && h.seventh > 0.18 && !mellow
  const electric = p.synth > 0.56 && (p.synth > p.guitar || sub > 0.12)
  const plucked = p.guitar > 0.52 && p.guitar > p.keys * 0.73
  const sparse = direction === 'sparse'
  const voices: Record<Part, Voice> = {
    drums: electric ? 'membrane' : plucked || mellow ? 'rustykit' : 'drumRoom',
    bass: chamber || jazz ? 'doubleBass' : p.bass > 0.54 ? 'electricBass' : 'pickedbass',
    lead: mellow
      ? 'feltkeys'
      : jazz
        ? 'archtop'
        : chamber || p.winds > 0.47
          ? 'clarinet'
          : electric
            ? 'modalKeys'
            : plucked
              ? 'guitar'
              : sparse
                ? 'harp'
                : 'piano',
    pad: mellow
      ? 'modalKeys'
      : jazz
        ? 'piano'
        : chamber || width > 0.5
          ? 'strings'
          : electric
            ? 'modalKeys'
            : style.bright > 0.4
              ? 'piano'
              : 'feltkeys',
    texture: electric ? 'modalKeys' : plucked ? 'guitar' : 'harp',
    answer: chamber ? 'winds' : jazz ? 'trumpet' : 'violin',
    strings: chamber ? 'cello' : 'strings',
    percussion: 'drumRoom',
  }
  return voices
}

export function arrange(
  style: Style,
  detail: Details,
  r: Rhythm,
  seed: number,
  direction: Direction,
  bars: SketchLength,
) {
  const { palette: p, harmony: h, mix, form } = detail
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
  const leadEvidence = spans?.some((s) => s.melody > 0.16)
  const colors = spans?.map((s) => s.color) ?? []
  const pulse = compound ? 6 : 4
  const count = compound ? 2 : r.meter === '3/4' ? 3 : 4
  const steps = count * pulse
  const sparse = direction === 'sparse',
    driving = direction === 'driving'
  const voices = chooseVoices(style, detail, direction, r)
  if (colors.includes('guitar')) voices.texture = 'guitar'
  if (colors.includes('winds')) voices.answer = 'winds'
  if (colors.includes('synth') && !colors.includes('guitar')) voices.texture = 'modalKeys'
  const walking = voices.lead === 'archtop'
  const electronic = voices.drums === 'membrane'
  const soft = voices.lead === 'feltkeys'
  const orchestral = voices.strings === 'cello' && !electronic
  const parts = Array.from({ length: bars / 8 }, () => core())
  // Stable per-bar streams let edits to percussion leave the melodic contour intact.
  function rand(bar: number, stream: number) {
    let state = (seed ^ Math.imul(bar + 19, 0x9e3779b1) ^ Math.imul(stream + 7, 0x85ebca6b)) >>> 0
    const roll = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
    roll()
    roll()
    return roll
  }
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
  let chord = 0,
    previous = [52, 56, 60, 64, 68],
    last = 65
  const moves: NonNullable<NonNullable<Production['timeline']>['changes']> = []
  const notesByBar: number[] = []
  for (let bar = 0; bar < bars; bar++) {
    const index = Math.floor((bar * 8) / bars)
    const span = spanAt(bar)
    const section = span ?? form[index]
    const ref = section.repeat >= 0 ? section.repeat : span ? spans!.indexOf(span) : index
    const inSection = span ? bar - Math.max(0, Math.ceil(span.start * bars - 0.5)) : bar % (bars / 8)
    const motif = themes[ref % 4]
    const random = rand(ref * 4 + inSection, 2),
      drum = rand(bar, 3),
      melody = rand(ref * 4 + inSection, 4)
    const speed = Math.max(40, Math.min(240, Math.round(bpm * r.speed[index] * (compound ? 1.5 : 1))))
    if (!bar || Math.abs(speed - moves.at(-1)!.bpm) > 1)
      moves.push({ bar, bpm: speed, beats: compound ? 6 : count, unit: compound ? 8 : 4 })
    const start = (bar % 8) * steps,
      phrase = parts[Math.floor(bar / 8)]
    if (section.role === 'rest' || (span?.energy ?? style.energy[index]) < 0.023) {
      notesByBar.push(0)
      continue
    }
    const energy = span?.energy ?? style.energy[index]
    const build = section.role === 'peak' || section.role === 'build'
    const density = bound(
      0.34 * style.activity +
        0.43 * section.density +
        0.13 * energy +
        0.12 * section.drums +
        (sparse ? -0.2 : driving ? 0.19 : 0) +
        (build ? 0.1 : 0),
    )
    const force =
      (0.27 + 0.72 * energy ** (0.55 + style.contrast * 0.4)) * (sparse ? 0.87 : driving ? 1.04 : 1)
    const pivot = index >= 4 && index < 7 && h.modulation > 0.26 ? (h.modulation > 0.65 ? 5 : 7) : 0
    const degree = (d: number) => tonic + pivot + scale[wrap(d, 7)] + Math.floor(d / 7) * 12
    const add = (id: Part, at: number, pitch: number, length: number, velocity: number) => {
      if (at < 0 || at >= steps) return
      const offset = start + at
      const list = phrase[id]
      if (list.some((n) => n.step === offset && n.pitch === pitch)) return
      list.push({
        step: offset,
        pitch,
        length: Math.max(0.1, Math.min(length, steps - at)),
        velocity: Math.max(0.03, bound(velocity * force)),
      })
    }
    const ternary = r.triplet > 0.5 || compound
    const fast = r.division === 4 && !sparse && !ternary
    const rhythm = ternary ? [0, 1 / 3, 2 / 3] : fast ? [0, 0.25, 0.5, 0.75] : [0, r.swing]
    const weak = ternary ? 2 / 3 : r.swing
    const breathe = section.role === 'break' || (section.role === 'opening' && energy < 0.45)
    const solo = span && span.melody > 0.45 && span.chords < 0.18 && span.drums < 0.19
    const drums = span
      ? span.drums > 0.12 || (driving && span.drums > 0.05)
      : section.drums > 0.09 || (driving && !breathe) || (p.drums > 0.23 && energy > 0.63)
    const bass = span
      ? span.bass > 0.015 || span.drums > 0.33
      : section.bass > 0.012 || (!breathe && p.bass > 0.07) || section.drums > 0.17
    const rich = h.confidence > 0.18 || p.keys > 0.5 || p.strings > 0.54
    const quick = h.rate > 0.62 && count !== 3
    const length = quick ? count / 2 : count
    const cadence =
      bar === bars - 1 || (spanAt(bar + 1) ?? form[Math.floor(((bar + 1) * 8) / bars)])?.role === 'rest'
    const held = h.rate === 0 && (h.confidence > 0.45 || (h.sus2 ?? 0) + (h.sus4 ?? 0) > 0.65)
    const accent = (beat: number) => 0.78 + 0.22 * r.accents[beat % 4]
    const chordNotes: number[] = []
    for (let beat = 0; beat < count; beat++) {
      const t = beat * pulse
      if (beat % length === 0) {
        const choices = chordSteps[chord]
        if (held || cadence) chord = 0
        else if (bar === bars - 2 && random() < 0.4 + h.cadence * 0.6) chord = 4
        else if (
          bar &&
          (!breathe || bar % 2 || h.rate > 0.26) &&
          random() < Math.min(1, 0.26 + 0.8 * h.rate + 0.25 * (1 - (h.hold ?? 0.25)))
        )
          chord = choices[Math.floor(random() * choices.length)]
        if (section.repeat >= 0 && !inSection && !beat)
          chord =
            notesByBar[spans ? Math.max(0, Math.ceil(spans[ref].start * bars - 0.5)) : (ref * bars) / 8] ?? 0
        const seventh = random() < h.seventh || h.extension > 0.28
        const extension = seventh && random() < Math.max(h.extension, h.ninth ?? 0)
        const root = degree(chord)
        const qualityRoll = rand(held ? 0 : bar, 12 + beat)()
        const qualitySum = (h.major7 ?? 0) + (h.minor7 ?? 0) + (h.dominant7 ?? 0)
        const q = qualityRoll * qualitySum
        const sus2 = h.sus2 ?? 0,
          sus4 = h.sus4 ?? 0
        const intervals =
          seventh && qualitySum > 0.14
            ? q < (h.major7 ?? 0)
              ? [0, 4, 7, 11]
              : q < (h.major7 ?? 0) + (h.minor7 ?? 0)
                ? [0, 3, 7, 10]
                : [0, 4, 7, 10]
            : !seventh && qualityRoll < sus2 + sus4
              ? [0, qualityRoll < sus2 ? 2 : 5, 7]
              : (seventh ? [0, 2, 4, 6] : [0, 2, 4]).map((n) => degree(chord + n) - root)
        if (extension) intervals.push(14)
        const tones = intervals.map((n) => root + n)
        chordNotes.splice(0)
        for (const [j, n] of tones.entries()) {
          const prev = previous[j] ?? 52 + j * 4
          // Reserve the remaining upper extensions before minimizing voice motion.
          const low = j ? chordNotes[j - 1] + 1 : 46
          const highest = 80 - (tones[tones.length - 1] - n)
          const tone = close(n, prev, low, highest)
          chordNotes.push(tone)
          const gate = Math.round(length * pulse * (0.65 + 0.35 * p.sustain))
          if (!solo)
            add(
              'pad',
              t,
              tone,
              held ? length * pulse : gate,
              (0.41 - j * 0.025) * (0.86 + 0.14 * section.chords),
            )
        }
        previous = [...chordNotes]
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
        if (
          (electronic && density > 0.45) ||
          !beat ||
          (beat === 2 && count > 2) ||
          (driving && beat % 2 === 0) ||
          (density > 0.7 && (detail.tone?.sub ?? mix.sub) > 0.14)
        )
          add('drums', t, 36, 1, 0.91 * accent(beat))
        if (beat === 1 || beat === 3)
          add('drums', t, 38, 1, (orchestral ? 0.34 : soft ? 0.47 : 0.69) * accent(beat))
        for (const [j, fraction] of rhythm.entries()) {
          const feel = rhythm.length === r.division ? r.feel : undefined
          const touch = feel && feel.weights.some(Boolean) ? 0.52 + 0.76 * feel.weights[j] : 1
          if (
            !fraction ||
            ((!sparse || beat % 2 === 1) && (density > 0.35 || r.swing > 0.55 || ternary || fast))
          )
            add(
              'drums',
              t + pulse * (fraction + (feel?.offsets[j] ?? 0)),
              42,
              1,
              touch * (fraction ? 0.24 + 0.3 * style.syncopation : 0.32 * accent(beat)),
            )
        }
        if (drum() < style.syncopation * 0.68) add('drums', swing, 36, 1, 0.46 + 0.18 * style.syncopation)
        if (!sparse && (!soft || build) && !orchestral && density > 0.63 && rich && (beat % 2 || build))
          add('percussion', swing, 46, 1, 0.32)
        if (section.change > 0.48 && beat === count - 1 && !cadence && !sparse)
          add('drums', t + pulse - 1, 38, 1, 0.35)
      }
      if (bass && (!beat || beat % length === 0 || density > 0.41 || beat === 2 || r.swing > 0.57)) {
        const offbeat = beat !== 0 && beat % length !== 0 && drum() < style.syncopation * 0.59
        const d = chord + (beat % length === 0 ? 0 : walking ? [0, 2, 4, 5][beat] : beat % 2 ? 4 : 2)
        add(
          'bass',
          Math.max(0, (offbeat ? swing : t) + pulse * (r.feel?.bassDelay ?? 0)),
          32 + wrap(degree(d) - 32, 12),
          offbeat ? pulse * (1 - weak) : Math.round(pulse * (density > 0.52 ? 0.7 : 1)),
          0.72 * accent(beat),
        )
      }
      const lead = span
        ? !leadEvidence || span.melody > 0.16 || (!drums && !bass) || !!solo
        : !breathe || section.melody > 0.16 || !drums
      if (lead && (!beat || melody() < density * 0.8 + 0.23) && (!cadence || beat === 0)) {
        const on = t + (beat && melody() < style.syncopation * 0.7 ? pulse * weak : 0)
        const choice = motif[(beat + inSection) % motif.length] % chordNotes.length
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
        (density > 0.42 || p.guitar > 0.38 || build) &&
        !cadence
      )
        add('texture', swing, chordNotes[(beat + 1) % chordNotes.length] + 12, pulse * (1 - weak), 0.34)
    }
    notesByBar.push(chord)
  }
  const edits: Edit[] = [{ op: 'project', bpm: Math.min(180, bpm), key }]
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
      edits.push(
        { op: 'track', track: main, set: { muted: false, solo: false } },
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
    lane.pan = foundation
      ? 0
      : ({ lead: -0.16, pad: 0.29, texture: -0.46, answer: 0.55, strings: -0.25 } as Record<string, number>)[
          role
        ] *
        (0.4 + style.width)
    lane.room = foundation ? 0.025 : 0.04 + 0.31 * mix.space
    lane.noise = 0.025 + 0.065 * mix.drive + (soft ? 0.055 : 0)
    lane.pedal = 0.12 + 0.31 * p.sustain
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
      return j === 0 && main && local.every((n) => Number.isInteger(n.step) && Number.isInteger(n.length))
        ? clip
        : { ...clip, localNotes: true, notes: local }
    })
    lanes.push(lane)
  }
  const master: Production['master'] = [
    { kind: style.bright < 0.27 ? 'tapeDeck' : 'saturation', amount: 0.035 + 0.14 * mix.drive },
    { kind: 'midSide', amount: 0.4, gain: style.width * 6 - 3 },
  ]
  edits.push({ op: 'production', value: { master, timeline: { bars, lanes, changes: moves } } })
  return { edits, instruments: lanes.map((l) => l.source), bpm, key, direction, notes, bars, phrases, seed }
}

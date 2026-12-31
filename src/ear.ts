import { reviewDirections } from './direction-review.ts'
import { playability } from './feasibility.ts'
import { auditWords } from './intent-check.ts'
import { affinity } from './taste.ts'
import { fingerprint, conflicts, type Fingerprint } from './mix-analysis.ts'
import { measureMaster } from './space-meter.ts'
import { renderSong } from './song-render.ts'
import { scoreMap } from './score-map.ts'
import { applyEdits } from './core.ts'
import { grid } from './deck.ts'
import { scoped } from './committee.ts'
import { initialSong, audibleLanes, type Processor } from './production.ts'
import type { Project, Edit } from './types.ts'
import { changes, noteView } from './cherry.ts'
import { automaticBrief, auditPlan, branchSet, previewPlan } from './arrange.ts'
import { wave } from './stemExport.ts'
import { audibleDifference } from './audible.ts'
const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : -120)
import { stereoAdvice } from './stereo-advice.ts'
export function spatial(b: AudioBuffer, markers: number[]) {
  const l = b.getChannelData(0),
    r = b.getChannelData(1)
  let lr = 0,
    ll = 0,
    rr = 0,
    mid = 0,
    side = 0
  const bars = markers.map((start, i) => {
    let power = 0
    const a = Math.round(start * b.sampleRate),
      z = Math.min(b.length, Math.round((markers[i + 1] ?? b.duration) * b.sampleRate))
    for (let j = a; j < z; j++) {
      const x = l[j],
        y = r[j]
      if (!Number.isFinite(x + y)) throw Error('Invalid signal')
      lr += x * y
      ll += x * x
      rr += y * y
      mid += (x + y) ** 2
      side += (x - y) ** 2
      power += x * x + y * y
    }
    return round(10 * Math.log10(power / (2 * Math.max(1, z - a))))
  })
  const total = ll + rr
  const spectrum = fingerprint(b)
  const power = spectrum.frames.map((x) => x.power.reduce((a, b) => a + b, 0))
  // Late energy is a warning sign, not an estimate of a room's RT60.
  let late = 0,
    count = 0
  for (let i = 1; i < power.length - 6; i++)
    if (power[i] > power[i - 1] * 3 && power[i] > 1e-6) {
      late += Math.min(1, power[i + 5] / power[i])
      count++
    }
  return {
    bars,
    correlation: round(lr / Math.sqrt(ll * rr + 1e-18)),
    sidePct: round((100 * side) / (side + mid + 1e-18)),
    latePct: count >= 3 ? round((late / count) * 100) : null,
    bands: spectrum.bands.map((v) => v.percent),
    rms: round(10 * Math.log10(total / (2 * b.length))),
  }
}
export async function listenScore(p: Project, deep = true, priority: string[] = []) {
  const clock = grid(p)
  if (clock.duration > 240) throw Error('Choose a score up to 240 seconds')
  const stems = new Map<string, Fingerprint>(),
    names = new Map<string, string>()
  const music = scoreMap(p).music
  const lead = new Set<string>(music.leadByBar.flat())
  const sources = audibleLanes(p.production?.timeline?.lanes ?? [])
  const weight = (l: (typeof sources)[number]) =>
    priority.includes(l.id) || priority.includes(l.from ?? l.source)
      ? 3
      : lead.has(l.id) || l.from === 'lead' || l.source === 'lead'
        ? 2
        : l.source === 'bass' || l.from === 'bass'
          ? 1
          : 0
  const visible = new Set(
    sources
      .toSorted((a, b) => weight(b) - weight(a))
      .slice(0, 12)
      .map((l) => l.id),
  )
  const moves: import('./mix-moves.ts').MoveReading[] = []
  const audio = await renderSong(p, {
    onMove: (e) => moves.push(e),
    onLane: (l, b) => {
      if (!deep || !visible.has(l.id) || stems.size >= 12) return
      names.set(l.id, l.name)
      if (l.from === 'lead' || l.source === 'lead') lead.add(l.id)
      stems.set(l.id, fingerprint(b))
    },
  })
  // Inspect the original four inputs separately when the entire mix is one clip.
  if (deep && stems.size <= 1 && !p.patch) {
    const timeline = p.production?.timeline ?? initialSong(p, 8)
    const lane = timeline.lanes.find((l) => l.source === 'mix')
    if (
      lane &&
      (!p.production?.timeline || visible.has(lane.id)) &&
      timeline.lanes.length === 1 &&
      !lane.frozen &&
      !lane.clips.some((c) => c.samples.length) &&
      clock.duration <= 90
    ) {
      stems.clear()
      for (const t of p.tracks) {
        if (t.muted || (!t.solo && p.tracks.some((x) => x.solo))) continue
        const copy = { ...lane, source: t.id, moves: lane.moves?.filter((m) => m.part === t.id) }
        const stem = await renderSong(
          { ...p, production: { timeline: { ...timeline, lanes: [copy] }, master: [] } },
          { lane: copy.id },
        )
        stems.set(t.id, fingerprint(stem))
        names.set(t.id, t.name)
        if (t.id === 'lead') lead.add(t.id)
      }
    }
  }
  const shape = spatial(audio, clock.bars),
    m = measureMaster(audio)
  const rows = conflicts(stems)
  const clash = rows.find((r) => lead.has(r.a) || lead.has(r.b)) ?? rows[0]
  const candidate = clash ? (lead.has(clash.a) ? clash.b : clash.a) : undefined
  const rival = candidate && !lead.has(candidate) ? candidate : undefined
  const sections = music.form.map((s) => ({
    name: s.label,
    feature: s.feature,
    detail: s.detail,
    peakBar: s.peakBar,
    leadIds: s.leadIds,
    index: s.occurrence,
    from: s.from,
    to: s.to,
    db: round(
      10 *
        Math.log10(
          shape.bars.slice(s.from - 1, s.to).reduce((a, b) => a + 10 ** (b / 10), 0) / (s.to - s.from + 1),
        ),
    ),
  }))
  const hook = sections.find((s) => s.name === 'chorus'),
    verse = sections.find((s) => s.name === 'verse')
  const silent = [...stems]
    .filter(([, s]) => !s.frames.some((f) => f.power.some((x) => x > 1e-12)))
    .map(([k]) => names.get(k) ?? k)
  const report = {
    moves,
    coverage: {
      eligible: sources.length,
      omitted: sources.filter((l) => !visible.has(l.id)).map((l) => l.name),
      silent,
      measured: [...stems.keys()].map((k) => names.get(k) ?? k),
      splitMix: !!sources.some((l) => l.source === 'mix') && stems.has('lead'),
      silentBars: shape.bars.flatMap((db, i) => (db <= -96 ? [i + 1] : [])),
    },
    ...shape,
    stereoAdvice: stereoAdvice(p, shape.correlation),
    sections,
    chorusLift: hook && verse ? round(hook.db - verse.db) : null,
    kickBassPct: music.groove.kickBassPct,
    peak: round(m.truePeak),
    lufs: round(m.integrated),
    rival,
    mask: clash && { ...clash, a: names.get(clash.a) ?? clash.a, b: names.get(clash.b) ?? clash.b },
    sources: stems.size,
    playability: playability(p),
  }
  return { audio, report }
}
export type Listening = Awaited<ReturnType<typeof listenScore>>['report']
export function repairEdits(p: Project, r: Listening): Edit[] {
  const prod = structuredClone(p.production ?? { master: [] }),
    edits: Edit[] = []
  const { lanes, global } = scoped(p, {})
  if (r.mask && r.mask.overlapPct > 12 && r.rival) {
    const lane = prod.timeline?.lanes.find((l) => l.id === r.rival && lanes.some((a) => l.id === a.id))
    if (lane && lane.chain.length < 24)
      lane.chain.push({
        kind: 'dynamicEq',
        frequency: Math.min(16000, Math.max(50, r.mask.hz)),
        gain: -2.5,
        q: 1.3,
        amount: 0.78,
        threshold: -27,
      })
    else {
      const t = p.tracks.find((t) => t.id === r.rival && !t.locked && t.id !== 'lead')
      if (t && (!prod.timeline || global))
        edits.push({ op: 'track', track: t.id, set: { volume: t.volume * 0.87 } })
    }
  }
  if (!global) {
    if (JSON.stringify(prod) !== JSON.stringify(p.production ?? { master: [] }))
      edits.push({ op: 'production', value: prod })
    return edits
  }
  const add = (fx: Processor) => {
    if (prod.master.length < 24 && !prod.master.some((x) => x.kind === fx.kind && !x.bypass))
      prod.master.push(fx)
  }
  if (r.correlation < 0.05 || r.sidePct > 45)
    add({ kind: 'stereoBands', amount: 0.55, bands: [-12, -3, -2, 0, 0, 0, 0, 0] })
  if (r.latePct != null && r.latePct > 74) add({ kind: 'deRoom', amount: 0.2, depth: 0.32 })
  if (r.bands[4] + r.bands[5] > 43 || r.bands[2] > 55)
    add({
      kind: 'dynamicEq',
      frequency: r.bands[2] > 55 ? 320 : 3800,
      amount: 0.65,
      gain: -2.2,
      threshold: -22,
    })
  if (r.peak > -1.5 && prod.master.length < 24)
    prod.master.push({ kind: 'trim', gain: Math.max(-18, -1.8 - r.peak), amount: 1 })
  if (JSON.stringify(prod) !== JSON.stringify(p.production ?? { master: [] }))
    edits.push({ op: 'production', value: prod })
  return edits
}
export function penalty(r: Listening) {
  return (
    Math.max(0, r.peak + 1.5) * 6 +
    Math.max(0, r.sidePct - 40) * 0.15 +
    Math.max(0, (r.latePct ?? 0) - 70) * 0.05 +
    Math.max(0, r.bands[2] - 55) * 0.1 +
    Math.max(0, r.bands[4] + r.bands[5] - 43) * 0.1 +
    (r.mask?.overlapPct ?? 0) * 0.04 +
    Math.min(
      4,
      (r.playability ?? []).reduce((sum, v) => sum + v.hands + v.range + v.breath + v.technique, 0) * 0.1,
    )
  )
}
type Pass = Awaited<ReturnType<typeof listenScore>>
export async function checkRepair(p: Project, first?: Pass, limit = 3) {
  const before = first ?? (await listenScore(p))
  let best = before,
    winner = p,
    last: Pass | undefined
  const rounds: { report: Listening; improved: boolean; scoreChange: number; label: string }[] = []
  for (let i = 0; i < Math.max(1, Math.min(3, limit)); i++) {
    const edits = repairEdits(winner, best.report)
    if (!edits.length) break
    const candidate = applyEdits(winner, edits)
    const step = await listenScore(candidate)
    last = step
    const progress = penalty(step.report) - penalty(best.report)
    const improvement =
      step.report.rms > -96 &&
      progress < -0.001 &&
      (step.report.peak <= -1 || step.report.peak < best.report.peak) &&
      (audibleDifference(best.audio, step.audio).changed || step.report.peak < best.report.peak - 0.25)
    rounds.push({
      report: step.report,
      improved: improvement,
      scoreChange: round(progress),
      label: edits.map((e) => (e.op === 'track' ? e.track : e.op)).join(' / '),
    })
    if (!improvement) break
    best = step
    winner = candidate
  }
  const after = winner !== p ? best : last
  const delta = after ? audibleDifference(before.audio, after.audio) : undefined
  const restoredHeadroom = before.report.peak > -1.5 && best.report.peak <= -1.5
  const approved = winner !== p && best.report.peak <= -1 && !!(delta?.changed || restoredHeadroom)
  const edits = approved ? changes(p, winner, true).map((r) => r.edit) : []
  return { before: before.report, after: after?.report, delta, restoredHeadroom, edits, approved, rounds }
}
export function shapeScore(p: Project, flavour: number) {
  const next = structuredClone(p.production ?? { master: [] })
  const song = next.timeline
  const edits: Edit[] = []
  if (song) {
    const lanes = scoped(p, {}).lanes
    const end = scoreMap(p).sections.length
    for (const l of song.lanes) {
      if (!lanes.some((a) => a.id === l.id) || l.locked || l.frozen) continue
      if (!l.automation.length) {
        if (end >= 2) {
          const last = song.changes?.length ? undefined : end * 16
          if (last)
            l.automation = [
              { step: 0, value: 0.82 },
              { step: Math.floor(last * 0.65), value: 1 },
              { step: last, value: 0.75 },
            ]
        }
      }
      if (l.touch == null && !['mix', 'drums', 'bass', 'lead', 'pad', 'audio', 'group'].includes(l.source))
        l.touch = [0.4, 0.58, 0.74][flavour]
      if (l.chain.length < 24)
        l.chain.push(
          flavour === 0
            ? { kind: 'tapeDeck', amount: 0.14 }
            : flavour === 1
              ? { kind: 'nyBus', amount: 0.12 }
              : { kind: 'stereoBands', amount: 0.22 },
        )
    }
  } else {
    for (const t of p.tracks)
      if (!t.locked && t.id !== 'lead')
        edits.push({
          op: 'track',
          track: t.id,
          set: { cutoff: Math.min(16000, t.cutoff * (flavour === 0 ? 0.91 : 1.1)) },
        })
    if (scoped(p, {}).global && next.master.length < 24)
      next.master.push({ kind: flavour === 0 ? 'tapeDeck' : 'nyBus', amount: 0.12 })
  }
  if (JSON.stringify(next) !== JSON.stringify(p.production ?? { master: [] }))
    edits.push({ op: 'production', value: next })
  return applyEdits(p, edits)
}
export async function auditionPlan(p: Project, brief: string, shape = false) {
  const automatic = automaticBrief(brief, scoreMap(p))
  brief = automatic?.brief ?? brief
  const { tree, plan } = branchSet([], p, 0, 'Director', 'Director', brief)
  const priority = [...new Set(plan.flatMap((o) => o.parts ?? []))]
  const origin = await listenScore(p, true, priority)
  const trials = []
  for (const [i, t] of tree.slice(1).entries()) {
    const whole =
      shape &&
      !plan.some(
        (o) =>
          o.protectedKeys?.length ||
          o.exclude?.length ||
          o.parts?.length ||
          o.firstBar ||
          o.lastBar ||
          o.section ||
          o.gainDb != null,
      )
    let v = whole ? shapeScore(t.project, i) : t.project
    let r = await listenScore(v, true, priority)
    const repair = whole ? await checkRepair(v, r, 2) : undefined
    const raw = r.report
    if (repair?.approved) {
      v = applyEdits(v, repair.edits)
      r = await listenScore(v, true, priority)
    }
    const rows = changes(p, v, true)
    const audit = noteView(p, changes(p, v))
    const originalWords = auditWords(p, brief, audit)
    if (originalWords.violations.length) continue
    const verified = { ...auditPlan(p, plan, audit), originalWords }
    if (verified.protectedChanges) throw Error('Protected scope changed · ' + verified.protectedChanges)
    const change = audibleDifference(origin.audio, r.audio)
    const difference = round(r.report.lufs - origin.report.lufs)
    if (r.report.rms <= -96 || (!change.changed && Math.abs(difference) < 0.01)) continue
    const preference = affinity(p, v)
    const evidence = reviewDirections(
      p,
      v,
      plan,
      audit,
      origin.audio,
      r.audio,
      penalty(r.report),
      preference,
      r.report.moves,
    )
    if (evidence.compliance < 100) continue
    trials.push({
      name: t.label,
      preference,
      evidence,
      raw,
      rounds: repair?.rounds ?? [],
      repaired: !!repair?.approved,
      verified,
      report: r.report,
      comparedTo: origin.report,
      scoreChange: round(penalty(r.report) - penalty(origin.report)),
      difference,
      change,
      automatic,
      project: v,
      edits: rows.map((r) => r.edit),
    })
  }
  if (!trials.length) throw Error('No audible candidates passed all instructions. Original retained.')
  return trials.sort(
    (a, b) =>
      Number(b.report.peak <= -1) - Number(a.report.peak <= -1) ||
      b.evidence.rank - a.evidence.rank ||
      penalty(a.report) - penalty(b.report),
  )
}
export async function directMusic(p: Project, brief: string, shape = false) {
  const trials = await auditionPlan(p, brief, shape)
  return {
    automatic: automaticBrief(brief, scoreMap(p)),
    plan: previewPlan(p, brief),
    trials: trials.map(({ project: _, ...rest }) => rest),
  }
}
// Explicitly initiated browser-to-endpoint transfer. Credentials stay in component memory.
export async function audioOpinion(p: Project, url: string, token: string, model = '') {
  const target = new URL(url)
  if (
    target.username ||
    target.password ||
    !(
      target.protocol === 'https:' ||
      (target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))
    )
  )
    throw Error('Use an HTTPS or loopback endpoint')
  const { audio, report } = await listenScore(p, false)
  const form = new FormData()
  form.set(
    'audio',
    wave(audio, 0, 0, Math.min(audio.length, 12 * audio.sampleRate), 'pcm24').file,
    'review.wav',
  )
  form.set('metrics', JSON.stringify(report))
  form.set('task', 'Assess clarity, space, groove and timbre. Offer suggestions only.')
  const headers: Record<string, string> = token ? { Authorization: 'Bearer ' + token } : {}
  let body: FormData | string = form
  if (model.trim()) {
    headers['Content-Type'] = 'application/json'
    const bytes = new Uint8Array(await (form.get('audio') as Blob).arrayBuffer())
    let data = ''
    for (let k = 0; k < bytes.length; k += 16384) data += String.fromCharCode(...bytes.subarray(k, k + 16384))
    body = JSON.stringify({
      model: model.trim(),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: form.get('task') + ' ' + form.get('metrics') },
            { type: 'input_audio', input_audio: { data: btoa(data), format: 'wav' } },
          ],
        },
      ],
    })
  }
  const response = await fetch(target, {
    method: 'POST',
    body,
    headers,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
  })
  if (!response.ok) throw Error('Reviewer HTTP ' + response.status)
  const data = await response.json()
  const review = model.trim() ? data?.choices?.[0]?.message?.content : data?.review
  if (typeof review !== 'string') throw Error('Expected JSON review field')
  return review.slice(0, 4096)
}

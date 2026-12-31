import { StemStream } from '../src/stream.ts'
import { reductionTrace, maskingEQ, pairedExcerpt } from '../src/fx-review.ts'
import { directSong, localPrints, streamSong, LiveSong } from '../src/live-song.ts'
import { demoProject } from '../src/demo.ts'
import { checkBar } from '../src/spot-check.ts'
import { initialSong, makeLane, makeClip, splitClip } from '../src/production.ts'
import { applyEdits, validateProject } from '../src/core.ts'
import { branchSet, directorPlan } from '../src/arrange.ts'
import { auditionPlan } from '../src/ear.ts'
import { renderSong, clearVoiceCache } from '../src/song-render.ts'
import { gameLayers, wrapTail, stateGains, cuePlan, defaultMatrix } from '../src/game-score.ts'
const mk = (bars = 16) => {
  const p = demoProject()
  p.bpm = 120
  if (bars) p.production = { master: [], timeline: initialSong(p, bars) }
  return validateProject(p)
}
const R = 48000,
  dt = 0.125
const rms = (b, a = 0, z = b.duration) => {
  let e = 0,
    n = 0
  for (let k = 0; k < b.numberOfChannels; k++) {
    const s = b.getChannelData(k)
    for (let i = Math.round(a * b.sampleRate); i < Math.min(s.length, Math.round(z * b.sampleRate)); i++) {
      e += s[i] ** 2
      n++
    }
  }
  return Math.sqrt(e / (n || 1))
}
const diff = (a, b, offset = 0, start = 0, end = b.duration) => {
  let x = 0,
    e = 0,
    peak = 0
  for (let c = 0; c < 2; c++) {
    let s = a.getChannelData(c),
      t = b.getChannelData(c)
    for (
      let i = Math.round(start * b.sampleRate);
      i < Math.min(t.length, Math.round(end * b.sampleRate));
      i++
    ) {
      let d = s[offset + i] - t[i]
      peak = Math.max(peak, Math.abs(d))
      x += d * d
      e += s[offset + i] ** 2
    }
  }
  return { peak, residualDB: 10 * Math.log10(Math.max(x / Math.max(e, 1e-12), 1e-12)) }
}
const clip = (at, len, notes) => ({ ...makeClip(at, len), localNotes: true, notes })
const lane = (type, clips) => ({ ...makeLane(type), room: 0, clips })
const given = (bars, lanes, master = []) => {
  const p = mk(bars)
  p.production = { timeline: { lanes, bars }, master }
  return validateProject(p)
}
const n = (step, pitch = 69, length = 4, velocity = 0.72) => ({ pitch, step, length, velocity })
const results = {}
const test = async (k, fn) => {
  try {
    results[k] = await fn()
  } catch (e) {
    results[k] = { error: e.message, source: e.stack?.slice(0, 250) }
  }
}
window.runChecks = async () => {
  await test('liveGates', async () => {
    const ctx = new OfflineAudioContext(2, 2 * R, R)
    const live = new LiveSong(ctx, ctx.destination)
    const p = given(1, [lane('violin', [clip(0, 16, [n(0, 69, 15)])]), lane('piano', [])])
    const [voice, silent] = p.production.timeline.lanes
    const sync = () =>
      live.sync(
        p,
        (t) => t / dt,
        () => true,
      )
    await sync()
    const calls = []
    // Count only the output gate automation for this graph.
    for (const strip of live.strips.values())
      for (const g of [strip.main, strip.send]) {
        const set = g.gain.setTargetAtTime.bind(g.gain)
        g.gain.setTargetAtTime = (...args) => {
          calls.push(args[0])
          return set(...args)
        }
      }
    const pause = ctx.suspend(0.2)
    const rendering = ctx.startRendering()
    await pause
    voice.pan = 0.2
    await sync()
    const unchanged = calls.length
    voice.mute = true
    await sync()
    silent.solo = true
    voice.mute = false
    await sync()
    const muted = calls.slice()
    const resume = ctx.suspend(0.6)
    await ctx.resume()
    await resume
    silent.solo = false
    await sync()
    await ctx.resume()
    const b = await rendering
    const transitions = calls.splice(0)
    live.stop(ctx.currentTime)
    return {
      unchanged,
      muted,
      transitions,
      stopped: calls,
      quiet: rms(b, 0.35, 0.55),
      audible: rms(b, 0.75, 1.1),
    }
  })
  for (const kind of [
    'tapDelay',
    'masterDelay',
    'compressorDelay',
    'masterCompressor',
    'grainDelay',
    'bandComp',
    'nyBus',
    'deRoom',
  ])
    await test(kind, async () => {
      const l = lane('violin', [clip(0, 112, [n(0, 64, 3), n(4, 67, 2), n(90, 71, 1, 0.35)])])
      l.from = 'lead'
      const delay = { kind: 'tapDelay', amount: 1, at: 2, depth: 1 }
      if (kind === 'tapDelay') l.chain = [delay]
      const compressor = {
        kind: 'compressor',
        amount: 1,
        ratio: 10,
        attack: 10,
        release: 1200,
        threshold: -40,
      }
      if (kind === 'compressorDelay' || kind === 'masterCompressor')
        l.clips[0].notes.splice(2, 0, n(70, 72, 8, 1), n(78, 67, 2, 1), n(82, 72, 2, 0.18))
      if (kind === 'compressorDelay') l.chain = [compressor, delay]
      if (['grainDelay', 'bandComp', 'nyBus', 'deRoom'].includes(kind)) {
        l.clips[0].notes.splice(2, 0, n(70, 72, 8, 1), n(78, 67, 2, 1), n(82, 72, 3, 0.18))
        l.chain =
          kind === 'grainDelay'
            ? [{ kind, at: 0.21, amount: 1, depth: 0.35, scatter: 0.8 }]
            : [{ ...compressor, kind }]
      }
      const master = kind === 'masterDelay' ? [delay] : kind === 'masterCompressor' ? [compressor] : []
      const p = given(120, [l, ...Array.from({ length: 3 }, () => lane('piano', []))], master)
      const a = await renderSong(given(7, [l], master))
      // Exercise the actual playback racks with a sample clock, including the
      // 8-second chunk boundary. Realtime deadline checks live in tests/soak.mjs.
      const ctx = new OfflineAudioContext(2, 3 * R, R)
      const live = new LiveSong(ctx, ctx.destination)
      try {
        const setup = await live.sync(
          p,
          () => 80,
          () => true,
          2.5,
        )
        const played = await ctx.startRendering()
        const start = Math.round(setup.start * R)
        const offset = 10 * R - start
        return {
          direct: directSong(p),
          prints: localPrints(p).length,
          refRMS: rms(a, 10.1, 11.0),
          liveRMS: rms(played, setup.start + 0.1, setup.start + 1.0),
          stream: streamSong(p),
          stats: { ...live.stats },
          offset,
          start,
          pre: diff(a, played, offset, setup.start + 0.1, setup.start + 0.99),
          post: diff(a, played, offset, setup.start + 1.26, setup.start + 1.8),
        }
      } finally {
        live.stop(ctx.currentTime)
      }
    })
  for (const split of [false, true])
    await test(split ? 'postMix' : 'postGroup', async () => {
      const g = lane('group', [])
      g.chain = [
        { kind: 'reverb', amount: 0.17 },
        { kind: 'tapeDeck', amount: 0.31 },
      ]
      g.volume = 0.7
      const children = split
        ? [lane('mix', [makeClip(0, 32)])]
        : [
            lane('piano', [clip(0, 32, [n(0, 64, 7), n(16, 65, 8), n(30, 69, 2)])]),
            lane('cello', [clip(0, 32, [n(0, 48, 14), n(18, 50, 13)])]),
          ]
      for (const child of children) child.parent = g.id
      if (split) children[0].clips[0].patternNotes = { lead: [n(0, 69, 4)] }
      const p = given(2, [...children, g], [{ kind: 'nyBus', amount: 0.26 }])
      const before = JSON.stringify(p)
      const pack = await gameLayers(p, { processed: true, tailSeconds: 1, introBars: 1 })
      const raw = await renderSong(p, { tailSeconds: 1 })
      const full = wrapTail(raw, pack.frames, pack.loopStartFrame)
      let error = 0,
        peak = 0
      for (let ch = 0; ch < 2; ch++) {
        const repeat = pack.repeats.map((b) => b.getChannelData(ch))
        const first = pack.buffers.map((b) => b.getChannelData(ch))
        const reference = full.getChannelData(ch),
          once = raw.getChannelData(ch)
        const jump = reference[pack.loopStartFrame] - once[pack.frames - 1]
        for (let i = 0; i < pack.frames; i++) {
          const k = pack.frames - i - 1
          const fade =
            k < 96 && Math.abs(jump) > 0.002 ? jump * (0.5 + 0.5 * Math.cos((Math.PI * k) / 96)) : 0
          const a = first.reduce((s, x) => s + x[i], 0)
          const b = repeat.reduce((s, x) => s + x[i], 0)
          error = Math.max(
            error,
            Math.abs(a - (once[i] + fade) * pack.gain),
            Math.abs(b - reference[i] * pack.gain),
          )
          peak = Math.max(peak, Math.abs(a), Math.abs(b))
        }
      }
      return {
        errorPeak: error,
        peak,
        count: pack.buffers.length,
        unchanged: before === JSON.stringify(p),
        processed: pack.processed,
      }
    })
  await test('intro', async () => {
    const l = lane('violin', [clip(0, 48, [n(45, 65, 3)])])
    l.chain = [{ kind: 'tapDelay', at: 0.5, amount: 0.9, depth: 0.7 }]
    const p = given(3, [l])
    const dry = await renderSong(p, { lane: l.id, tailSeconds: 3 })
    const pack = await gameLayers(p, { introBars: 1, tailSeconds: 3 })
    const b = pack.buffers[0]
    return {
      loopFrame: pack.loopStartFrame,
      firstNoteSec: 45 * dt,
      source: rms(dry, 2.1, 2.9),
      inGame: rms(b, 2.1, 2.9),
      fromEnd: rms(dry, 6.1, 6.9),
      gain: pack.gain,
      repeat: rms(pack.repeats[0], 2.1, 2.9),
    }
  })
  const row = (i, kind = 'cello') => ({
    ...lane(kind, [clip(0, 16, [n(0, 52 + i, 2), n(6, 57 + i, 2)])]),
    name: 'row' + i,
  })
  for (const kind of ['stem', 'keyed', 'keyedTrimmed', 'muted', 'solo', 'single'])
    await test(kind, async () => {
      const rows = Array.from({ length: 8 }, (_, i) => row(i)),
        l = rows[7]
      if (kind.startsWith('keyed'))
        l.chain = [{ kind: 'sidechain', amount: 0.8, key: rows[0].id, threshold: -38 }]
      if (kind === 'muted') for (let i = 0; i < 7; i++) rows[i].mute = true
      if (kind === 'solo') l.solo = true
      const p = given(1, kind === 'keyedTrimmed' ? [rows[0], l] : kind === 'single' ? [l] : rows)
      clearVoiceCache()
      let calls = 0
      const ran = []
      const t = performance.now(),
        b = await renderSong(p, {
          lane: kind === 'stem' || kind.startsWith('keyed') ? l.id : undefined,
          onVoice: () => calls++,
          onLane: (l) => ran.push(l.name),
        })
      const ms = performance.now() - t
      const ref = await renderSong(given(1, kind.startsWith('keyed') ? [rows[0], l] : [l]), {
        lane: kind.startsWith('keyed') ? l.id : undefined,
      })
      return { calls, ran, ms, rms: rms(b), vsMinimal: diff(ref, b) }
    })

  const lead = lane('piano', [
    clip(
      0,
      64,
      Array.from({ length: 16 }, (_, i) => n(i * 4, [60, 64, 67, 65][i % 4], 2)),
    ),
  ])
  lead.from = 'lead'
  lead.chain = [{ kind: 'equalizer', amount: 0.65, gain: 3, frequency: 800, q: 1 }]
  const cello = lane('cello', [clip(0, 64, [n(0, 48, 2), n(16, 50, 2), n(32, 53, 2)])])
  cello.from = 'pad'
  const drums = lane('rustykit', [clip(0, 64, [n(0, 36, 1), n(8, 38, 1)])])
  const band = given(4, [lead, cello, drums])
  const answer = '最后两小节让大提琴回应钢琴，保留原来的旋律动机，鼓不要动，最后两拍留白'
  const param = 'Set piano slot 1 frequency 2 kHz gain -3 dB Q 1.2'

  const p = structuredClone(band)
  p.production.timeline.lanes[1].clips[0].notes.push(n(56, 60, 2), n(60, 62, 2))
  for (const s of [
    '最后两小节让大提琴回应钢琴，最后两拍不动',
    '最后两小节让大提琴回应钢琴，最后两拍留白',
    '最后两小节让大提琴回应钢琴。最后两拍留白',
    answer,
  ])
    await test(s, async () => {
      const rows = (q) =>
        q.production.timeline.lanes[1].clips
          .flatMap((c) => c.notes.map((n) => [c.at + (n.step - c.offset) * c.stretch, n.pitch]))
          .filter((n) => n[0] >= 56 && n[0] < 64)
      const plan = directorPlan(p, s)
      try {
        const r = await auditionPlan(p, s)
        return {
          before: rows(p),
          plan: plan.map((o) => [o.from, o.to, o.responseEnd ?? null]),
          after: r.map((x) => ({
            tail: rows(x.project),
            score: x.evidence.compliance,
            protectedChanges: x.verified.protectedChanges,
          })),
        }
      } catch (e) {
        return { rejected: e.message.slice(0, 180) }
      }
    })

  const change = (s) => branchSet([], band, 0, 'qa', 'qa', s).tree[1].project
  await test('q', async () => {
    const intended = await renderSong(change(param)),
      missing = await renderSong(change(param.replace('Q 1.2', 'Q1.2'))),
      absent = await renderSong(change(param.replace('Q 1.2', '')))
    return { vsIntended: diff(intended, missing), vsAbsent: diff(absent, missing) }
  })
  await test('width', async () => {
    const l = lane('violin', [clip(0, 32, [n(1, 67, 3), n(14, 69, 4)])])
    l.from = 'lead'
    const p = given(2, [l])
    const width = (b) => {
      const x = b.getChannelData(0),
        y = b.getChannelData(1)
      let sum = 0
      for (let i = 1000; i < x.length - 1000; i++) sum += (x[i] - y[i]) ** 2
      return Math.sqrt(sum)
    }
    const a = await renderSong(p),
      b = []
    for (const s of [
      'Narrow the lead stereo width by 30%',
      'Make lead stereo width narrower by 30%',
      'Set the lead stereo width to 70%',
    ]) {
      const q = branchSet([], p, 0, 'qa', 'qa', s).tree[1].project
      const moves = [],
        out = await renderSong(q, { onMove: (x) => moves.push(x.passed) })
      b.push({ s, relativeSide: width(out) / width(a), moves })
    }
    return b
  })

  await test('role', async () => {
    const low = lane('archtop', [clip(0, 48, [n(0, 54), n(4, 52)])]),
      hi = lane('archtop', [clip(0, 48, [n(0, 65), n(8, 67)])])
    hi.musicalRole = 'melody'
    const p = given(3, [low, hi]),
      pack = await gameLayers(p, { bars: 2, tailSeconds: 1 })
    return {
      gains: stateGains(pack, cuePlan('战斗去掉旋律', defaultMatrix).gains, 2),
      frames: pack.buffers[0].length,
    }
  })
  await test('cut', async () => {
    const a = lane('piano', [clip(0, 16, [n(0, 66, 10)])]),
      b = structuredClone(a)
    b.id = crypto.randomUUID()
    b.clips[0].id = crypto.randomUUID()
    a.musicalRole = 'melody'
    b.musicalRole = 'accompaniment'
    const p = given(1, [a, b])
    const q = await maskingEQ(p)
    const d = await renderSong(p),
      s = await renderSong(applyEdits(p, q.edits))
    const reduction = reductionTrace(d, s)
    return {
      matched: q.fx.key === a.id && q.edits[0].value.timeline.lanes[1].chain.length === 1,
      frequency: q.fx.frequency,
      signal: diff(d, s),
      max: reduction.max,
      seconds: pairedExcerpt({ dry: d, wet: s, reduction }).duration,
    }
  })
  await test('wet', async () => {
    const p = change('Set piano slot 1 to 40%')
    const q = await auditionPlan(p, 'Set piano slot 1 to 65%')
    return {
      peak: diff(await renderSong(band), await renderSong(q[0].project)).peak,
      compliance: q[0].evidence.compliance,
    }
  })
  await test('continuous', async () => {
    const q = lane('winds', [
      clip(
        0,
        64,
        Array.from({ length: 8 }, (_, i) => n(i * 8, 67, 8)),
      ),
    ])
    q.style = 'legato'
    q.breathSeconds = 6
    q.touch = 0.8
    const p = given(4, [q]),
      alt = structuredClone(p)
    alt.bpm = 60
    p.production.timeline.changes = [{ bpm: 60, bar: 0, beats: 4, unit: 4 }]
    return diff(await renderSong(p), await renderSong(alt))
  })
  for (const source of ['feltkeys', 'cello', 'archtop', 'pickedbass', 'winds', 'rustykit'])
    await test('play_' + source, async () => {
      const l = lane(source, [
        clip(0, 16, [
          n(0, source === 'rustykit' ? 38 : 54, 2),
          n(2, source === 'rustykit' ? 38 : 54, 2),
          n(5, source === 'rustykit' ? 42 : 57, 6),
        ]),
      ])
      const flat = await renderSong(given(1, [l]))
      l.touch = 0.85
      const expressive = await renderSong(given(1, [l]))
      return { peak: diff(flat, expressive).peak, rms: rms(expressive) }
    })
  for (const [kind, style] of [
    ['cello', 'natural'],
    ['winds', 'legato'],
  ])
    await test(kind, async () => {
      const l = lane(kind, [clip(0, 224, [n(0, 64, 224)])])
      l.style = style
      const p = given(14, [l])
      let maxFrames = 0
      const a = await renderSong(p)
      const b = await renderSong(p, {
        lane: l.id,
        rawLane: true,
        window: { start: R * 21, frames: R * 3 },
        onVoice: (f) => (maxFrames = f),
      })
      return { max: maxFrames / R, ...diff(a, b, R * 21), ref: rms(a, 21, 24), live: rms(b) }
    })
  for (const [source, stretch, bpm] of [
    ['winds', 1, 60],
    ['violin', 1, 180],
    ['piano', 1.5, 120],
  ]) {
    await test('split_' + source, async () => {
      const l = lane(source, [
        {
          ...clip(
            0,
            64,
            Array.from({ length: 8 }, (_, i) => n(i * 8, 67 + (i % 4), 6)),
          ),
          stretch,
        },
      ])
      const p = given(4, [l])
      if (bpm !== 120) p.production.timeline.changes = [{ bar: 0, bpm, beats: 4, unit: 4 }]
      const q = structuredClone(p)
      q.production.timeline.lanes[0].clips = splitClip(l.clips[0], 32)
      const a = await renderSong(validateProject(p))
      return { rms: rms(a), ...diff(a, await renderSong(validateProject(q))) }
    })
  }
  await test('fadeCrop', async () => {
    const l = lane('piano', [{ ...clip(0, 48, [n(0, 62, 3), n(20, 65, 8), n(33, 68, 4)]), fadeOut: 32 }])
    const p = given(3, [l]),
      full = await renderSong(p, { lane: l.id })
    const pack = await gameLayers(p, { bars: 2, tailSeconds: 0 })
    return { rms: rms(full, 2.5, 3.1), ...diff(full, pack.buffers[0], 0, 0.01, 3.85) }
  })
  for (const scope of ['master', 'sum'])
    await test('wide_' + scope, async () => {
      const lanes = Array.from({ length: 16 }, (_, i) =>
        lane('violin', [clip(0, 16, [n(2 + (i % 6), 50 + i, 1, 0.2)])]),
      )
      return checkBar(given(4, lanes), lanes[0].id, 1, scope)
    })
  await test('wideSeam', async () => {
    const l = lane('violin', [clip(0, 96, [n(30, 69, 32)])])
    const p = given(6, [l, ...Array.from({ length: 15 }, () => lane('piano', []))])
    p.production.timeline.changes = [{ bar: 3, bpm: 121.2, beats: 4, unit: 4 }]
    return checkBar(p, l.id, 3, 'master')
  })
  await test('pedalReturn', async () => {
    const l = lane('piano', [clip(0, 208, [n(0, 46, 148), n(152, 47, 3), n(165, 46, 4)])])
    Object.assign(l, { pedal: 0.6, softPedal: 0.6, touch: 0, noise: 0.4 })
    const p = given(13, [l])
    const opts = { lane: l.id, rawLane: true }
    const full = await renderSong(p, opts)
    let max = 0
    const slice = await renderSong(p, {
      ...opts,
      window: { start: 18 * R, frames: 2 * R },
      onVoice: (f) => (max = Math.max(max, f / R)),
    })
    return { max, rms: rms(slice, 1, 1.3), ...diff(full, slice, 18 * R) }
  })
  await test('narrowBell', async () => {
    const notes = [
      n(0, 68, 3),
      n(150, 65, 9),
      n(159, 67, 2),
      n(164, 67, 7),
      n(172, 68, 4, 0.18),
      n(178, 70, 1, 0.2),
    ]
    const l = lane('cello', [clip(0, 192, notes)])
    l.chain = [{ kind: 'equalizer', frequency: 55, q: 16, amount: 1, gain: 17 }]
    const full = await renderSong(given(12, [l]))
    const ctx = new OfflineAudioContext(2, 3 * R, R)
    const live = new LiveSong(ctx, ctx.destination)
    try {
      const setup = await live.sync(
        given(120, [l]),
        () => 168,
        () => true,
        2.4,
      )
      const audio = await ctx.startRendering()
      const offset = 21 * R - Math.round(setup.start * R)
      return {
        rms: rms(full, 21.09, 22.8),
        ...diff(full, audio, offset, setup.start + 0.09, setup.start + 1.8),
      }
    } finally {
      live.stop(ctx.currentTime)
    }
  })
  await test('streamBlend', async () => {
    const l = lane('violin', [clip(0, 144, [n(20, 68, 20), n(44, 63, 14)])])
    const p = given(9, [l])
    const run = async (wide) => {
      const ctx = new OfflineAudioContext(2, 7 * R, R)
      const stats = { windows: 0, late: 0, errors: 0, cacheHits: 0 }
      const stream = new StemStream(ctx, p, l.id, 18, stats, undefined, undefined, undefined, wide)
      await stream.prime(0)
      await stream.start(ctx.destination, 0, 0, 7)
      const audio = await ctx.startRendering()
      stream.stop(ctx.currentTime)
      if (stats.errors || stats.late) throw Error(JSON.stringify(stats))
      return audio
    }
    const ref = await run(false),
      wide = await run(true)
    return { rms: Math.min(rms(ref, 3, 3.008), rms(ref, 6, 6.008)), ...diff(ref, wide) }
  })
  await test('pedalHistory', async () => {
    const notes = Array.from({ length: 24 }, (_, i) => n(i * 3, 50 + (i % 6), 2, 0.88))
    const l = lane('piano', [clip(0, 96, notes)])
    l.pedal = 0.95
    l.resonance = 0.9
    const p = given(6, [l]),
      q = structuredClone(p)
    q.production.timeline.lanes[0].clips[0].notes.push(n(88, 60, 3))
    const original = await renderSong(p)
    const updated = await renderSong(q)
    return { rms: rms(original, 0.2, 2), ...diff(original, updated, 0, 0.05, 8) }
  })
  for (const source of ['guitar', 'archtop', 'piano'])
    await test('tail_' + source, async () => {
      const l = lane(source, [clip(0, 240, [n(0, 67, 198), n(202, 72, 2)])])
      const p = given(15, [l])
      const a = await renderSong(p, { lane: l.id, rawLane: true })
      let max = 0
      const b = await renderSong(p, {
        lane: l.id,
        rawLane: true,
        window: { start: 24 * R, frames: 3 * R },
        onVoice: (f) => (max = Math.max(max, f / R)),
      })
      return { max, release: rms(a, 24, 25), rms: rms(a, 24, 27), ...diff(a, b, 24 * R) }
    })
  return results
}

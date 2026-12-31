// Offline browser fixtures. Compare independently rendered audio and actual changed note positions.
import { mixPassages } from '../src/mix-moves.ts'
import { acousticTrace } from '../src/players.ts'
import { demoProject } from '../src/demo.ts'
import { initialSong, makeLane, makeClip } from '../src/production.ts'
import { validateProject } from '../src/core.ts'
import { branchSet, auditPlan } from '../src/arrange.ts'
import { changes, noteView } from '../src/cherry.ts'
import { auditionPlan } from '../src/ear.ts'
import { scoreMap } from '../src/score-map.ts'
import { renderSong } from '../src/song-render.ts'
import { phrased } from '../src/players.ts'
import { checkBar } from '../src/spot-check.ts'
import { splitClip } from '../src/production.ts'
import { playability } from '../src/feasibility.ts'
import { qualityCard } from '../src/music-quality.ts'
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

window.runChecks = async () => {
  const results = {}
  const group = async (id, run) => {
    const rows = (results[id] = {})
    await run(async (name, fn) => {
      try {
        rows[name] = await fn()
      } catch (err) {
        rows[name] = { error: err.message }
      }
    })
  }
  await group('scope', async (test) => {
    const p = mk()
    for (const s of [
      '第八小节之后不要改动，鼓密一点',
      '第8小节之后不要改动，鼓密一点',
      'Do not change anything after bar eight, denser drums',
      'Do not change anything after bar 8, denser drums',
      '第5-8小节让底鼓更密，踩镲更稀',
      'In bars 5 through 8 make the kick denser and the hi-hat sparser',
      'Make the theremin denser',
      '让班卓琴更密一点',
      'Remove the reverb from the lead',
      '把贝斯的饱和关掉',
      'Reduce reverb on the lead by 20%',
      'Narrow the lead stereo width by 30%',
      'Set the lead low-pass to 2 kHz',
      'Set the lead low-pass to 8 kHz',
      'Mute drums in bar 1, mute snare in bar 1',
    ])
      await test(s, async () => {
        const { tree, plan } = branchSet([], p, 0, 'audit', 'isolated', s)
        const q = tree[1].project,
          rows = noteView(p, changes(p, q))
        const bars = {}
        for (const r of rows)
          if (!r.mixMove) {
            const k = r.track === 'drums' ? 'MIDI' + r.pitch : r.track
            const b = Math.floor(r.step / 16) + 1
            if (!(bars[k] ??= []).includes(b)) bars[k].push(b)
          }
        const { protectedBars, protectedChanges } = auditPlan(p, plan, rows)
        return {
          bars,
          moves: q.production.timeline.lanes.flatMap((l) => l.moves ?? []),
          protectedBars,
          protectedChanges,
        }
      })
  })
  await group('ear', async (test) => {
    for (const s of [
      '第二小节之后不要改动，鼓密一点',
      'Make the theremin denser',
      'Remove the reverb from the lead',
      '把贝斯的饱和关掉',
      'In bars 1 through 2 make the kick denser and the hi-hat sparser',
    ])
      await test(s, async () => {
        const p = mk(4),
          trials = await auditionPlan(p, s)
        return trials.map((t) => {
          const rows = noteView(p, changes(p, t.project))
          return {
            compliance: t.evidence.compliance,
            protectedChanges: t.verified.protectedChanges,
            changedAfterBarTwo: rows.filter((r) => r.step >= 32).length,
            tracks: [...new Set(rows.map((r) => r.track))],
            moves: t.report.moves?.map((m) => [m.move?.kind, m.move?.amount, m.passed]),
          }
        })
      })
  })
  await group('mix', async (test) => {
    for (const src of ['drumRoom', 'rustykit'])
      await test(src, async () => {
        const l = lane(src, [clip(0, 32, [n(2, 38, 1), n(8, 38, 1), n(18, 36, 1)])])
        const p = given(2, [l])
        const a = await renderSong(p),
          results = []
        for (const s of [
          'Mute drums in bar 1',
          'Mute snare in bar 1',
          'Mute drums in bar 1, mute snare in bar 1',
          'Mute snare in bar 1, mute drums in bar 1',
        ]) {
          const { tree } = branchSet([], p, 0, 'qa', 'qa', s)
          const m = [],
            b = await renderSong(tree[1].project, { onMove: (r) => m.push([r.move.kind, r.passed, r.after]) })
          let dot = 0,
            energy = 0
          const x = a.getChannelData(0),
            y = b.getChannelData(0)
          for (let i = 0; i < 1.9 * R; i++) {
            dot += x[i] * y[i]
            energy += x[i] * x[i]
          }
          results.push({
            s,
            dry: rms(a, 0, 1.9),
            actual: rms(b, 0, 1.9),
            unaffected: diff(a, b, 0, 2.1, 3.8).peak,
            relative: dot / energy,
            monitors: m,
          })
        }
        try {
          const trials = await auditionPlan(p, 'Mute drums in bar 1, mute snare in bar 1')
          results.push({ trials: trials.map((t) => t.evidence.compliance) })
        } catch (e) {
          results.push({ rejected: e.message })
        }
        return results
      })
  })
  await group('held', async (test) => {
    await test('muteCarry', async () => {
      const l = lane('violin', [clip(0, 48, [n(8, 60, 32), n(8, 64, 32), n(8, 67, 32)])])
      l.from = 'lead'
      const p = given(3, [l]),
        q = branchSet([], p, 0, 'qa', 'qa', 'Mute lead in bar 2').tree[1].project
      const a = await renderSong(p),
        b = await renderSong(q)
      const sc = scoreMap(q)
      return {
        before: rms(a, 2.05, 3.9),
        after: rms(b, 2.05, 3.9),
        moves: q.production.timeline.lanes[0].moves,
        bar2: sc.sections[1],
        bar3: sc.sections[2],
        partial: sc.partial,
        events: sc.music.changes.slice(0, 4),
      }
    })
    await test('melodyTail', async () => {
      const l = lane('piano', [
        clip(
          0,
          160,
          Array.from({ length: 160 }, (_, i) => n(i, 60 + (i % 4), 0.7)),
        ),
      ])
      l.from = 'lead'
      const p = given(10, [l]),
        q = structuredClone(p)
      for (const x of q.production.timeline.lanes[0].clips[0].notes) if (x.step >= 128) x.pitch += 12
      const card = qualityCard(q, scoreMap(p), scoreMap(q), 100, 100)
      return {
        notes: 160,
        changed: 32,
        partial: card.partial,
        themes: card.melody.themes,
        compact: qualityCard(q, structuredClone(scoreMap(p)), structuredClone(scoreMap(q)), 100, 100).melody
          .themes[0],
      }
    })
  })
  await group('tails', async (test) => {
    for (const kind of ['dry', 'delay', 'room', 'filter', 'saturation'])
      await test(kind, async () => {
        const l = lane('violin', [clip(0, 96, [n(0, 64, 4), n(23, 69, 1), n(31, 72, 2)])])
        l.from = 'lead'
        if (kind !== 'dry') l.moves = [{ kind, from: 0, to: 64, part: 'lead', amount: 0.8 }]
        const p = given(6, [l])
        const opt = { lane: l.id, rawLane: true }
        const a = await renderSong(p, opt),
          b = await renderSong(p, { ...opt, window: { start: 3 * R, frames: 3 * R } })
        const { residual, peak, first, pass, stats } = await checkBar(p, l.id, 2)
        return { rawDiff: diff(a, b, 3 * R, 0, 0.8), bar2: { residual, peak, first, pass, stats } }
      })
  })
  await group('players', async (test) => {
    for (const k of [60, 77, 84, 88])
      await test('cello' + k, async () => {
        const notes = [n(0, k, 22, 0.85)],
          l = lane('cello', [clip(0, 32, notes)])
        l.noise = 0
        l.pedal = 0
        l.style = 'tremolo'
        const p = given(2, [l]),
          a = await renderSong(p),
          hit = acousticTrace(notes, l, dt)[0]
        return {
          seconds: phrased(notes, l, dt)[0].length,
          range: playability(p)[0].range,
          root: hit.attack[0].root,
          head: rms(a, 0.3, 0.7),
          mid: rms(a, 1.5, 1.85),
          late: rms(a, 2.28, 2.56),
          end: rms(a, 2.59, 2.65),
        }
      })
    await test('ensembles', async () => {
      const notes = [n(0, 69, 4, 1)]
      return [1, 2, 4, 8].map((ensemble) => {
        const l = { ...lane('violin', [clip(0, 16, notes)]), ensemble, style: 'staccato' }
        const hits = acousticTrace(notes, l, dt)
        return {
          ensemble,
          attacks: hits.length,
          layers: hits[0].attack.map((z) => [z.layer, +z.weight.toFixed(4)]),
        }
      })
    })
    await test('windSplit', async () => {
      const notes = Array.from({ length: 8 }, (_, i) => n(i * 8, 71, 8))
      const l = lane('winds', [clip(0, 64, notes)])
      l.breathSeconds = 6
      const p = given(4, [l]),
        q = given(4, [{ ...l, clips: splitClip(l.clips[0], 32) }])
      const a = await renderSong(p),
        b = await renderSong(q)
      return { original: playability(p)[0], split: playability(q)[0], diff: diff(a, b) }
    })
  })
  await group('single', async (test) => {
    for (const src of ['drumRoom', 'rustykit', 'membrane'])
      for (const touch of [0, 1])
        await test(src + touch, async () => {
          const l = lane(src, [clip(0, 32, [n(1, 36, 1), n(12, 38, 1), n(18, 36, 1)])])
          l.touch = touch
          l.noise = 0
          const p = given(2, [l]),
            q = branchSet([], p, 0, 'qa', 'qa', 'Mute snare in bar 1').tree[1].project
          const a = await renderSong(p),
            m = [],
            b = await renderSong(q, { onMove: (r) => m.push([r.passed, r.after]) })
          const dry = rms(a, 1.46, 1.9),
            actual = rms(b, 1.46, 1.9)
          const empty = structuredClone(p)
          empty.production.timeline.lanes[0].clips[0].notes.splice(1, 1)
          const ref = await renderSong(empty)
          return {
            dry,
            actual,
            expected: rms(ref, 1.46, 1.9),
            attenuationDB: 20 * Math.log10(Math.max(1e-9, actual) / dry),
            m,
          }
        })
  })
  await group('budget', async (test) => {
    for (const hasMove of [false, true])
      await test(hasMove ? 'keys' : 'dry', async () => {
        const l = lane('drumRoom', [clip(0, 960, [n(533, 38, 1), n(540, 36, 1), n(562, 38, 1)])])
        if (hasMove) l.moves = [{ kind: 'mute', from: 528, to: 576, keys: [38], part: 'drums', amount: 1 }]
        const p = given(60, [l])
        const logs = []
        const original = window.OfflineAudioContext
        window.OfflineAudioContext = new Proxy(original, {
          construct(T, args) {
            if (args[1] > 1)
              logs.push({ seconds: args[1] / args[2], outMiB: (args[1] * args[0] * 4) / 1048576 })
            return Reflect.construct(T, args)
          },
        })
        try {
          const runs = []
          for (const s of [66, 69]) {
            const start = performance.now()
            const output = await renderSong(p, {
              lane: l.id,
              rawLane: true,
              window: { start: s * R, frames: 3 * R },
            })
            runs.push({
              window: s,
              elapsedMs: Math.round(performance.now() - start),
              rms: rms(output),
              renders: logs.splice(0),
            })
          }
          return runs
        } finally {
          window.OfflineAudioContext = original
        }
      })
  })
  await group('controls', async (test) => {
    const p = mk(2)
    for (const s of [
      '取消贝斯静音',
      '把主旋律的立体声宽度缩小30%',
      '把主旋律低通调到2kHz',
      '把主旋律低通调到8kHz',
      '第1小节后不要动，鼓密一点',
    ])
      await test(s, async () => {
        const { tree, plan } = branchSet([], p, 0, 'qa', 'qa', s),
          q = tree[1].project
        const rows = noteView(p, changes(p, q)),
          audit = auditPlan(p, plan, rows)
        const moves = q.production.timeline.lanes.flatMap((l) => l.moves ?? [])
        return {
          moves,
          changedBars: [...new Set(rows.map((r) => 1 + Math.floor(r.step / 16)))],
          protectedBars: audit.protectedBars,
          protectedChanges: audit.protectedChanges,
        }
      })
    await test('cancelAudition', async () => {
      const trials = await auditionPlan(p, '取消贝斯静音')
      return trials.map((t) => ({ compliance: t.evidence.compliance, move: t.report.moves[0] }))
    })
    await test('width', async () => {
      const l = lane('violin', [clip(0, 32, [n(1, 67, 3), n(14, 69, 4)])])
      l.from = 'lead'
      const a = given(2, [l]),
        q = branchSet([], a, 0, 'qa', 'qa', '把主旋律的立体声宽度缩小30%').tree[1].project
      const side = (b) => {
        let e = 0
        const x = b.getChannelData(0),
          y = b.getChannelData(1)
        for (let i = 1000; i < x.length - 1000; i++) e += (x[i] - y[i]) ** 2
        return Math.sqrt(e / (x.length - 2000))
      }
      const before = side(await renderSong(a)),
        after = side(await renderSong(q))
      return { before, after, ratio: after / before }
    })
    await test('filter', async () => {
      const l = lane('violin', [clip(0, 32, [n(1, 67, 3), n(14, 69, 4)])])
      l.from = 'lead'
      const a = given(2, [l]),
        f = (k) => branchSet([], a, 0, 'qa', 'qa', '把主旋律低通调到' + k + 'kHz').tree[1].project
      const before = await renderSong(a),
        lo = await renderSong(f(2)),
        hi = await renderSong(f(8))
      return { vsOriginal: diff(before, lo), twoVsEight: diff(lo, hi) }
    })
    for (const cutoff of [2000, 8000])
      await test('response' + cutoff, async () => {
        const l = lane('violin', [])
        l.from = 'lead'
        l.moves = [{ kind: 'filter', part: 'lead', amount: 1, frequency: cutoff, from: 0, to: 16 }]
        const b = new AudioBuffer({ length: R, numberOfChannels: 2, sampleRate: R })
        for (let c = 0; c < 2; c++) {
          const x = b.getChannelData(c)
          for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * cutoff * i) / R)
        }
        const ref = rms(b, 0.1, 0.9)
        await mixPassages(
          b,
          l,
          0,
          (s) => s * dt,
          () => {
            throw Error('Unexpected submix')
          },
        )
        return 20 * Math.log10(rms(b, 0.1, 0.9) / ref)
      })
  })
  return results
}

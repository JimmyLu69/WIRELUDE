import { mixPassages } from '../src/mix-moves.ts'
import { demoProject } from '../src/demo.ts'
import { initialSong, makeLane, makeClip } from '../src/production.ts'
import { validateProject } from '../src/core.ts'
import { branchSet } from '../src/arrange.ts'
import { auditionPlan } from '../src/ear.ts'
import { renderSong } from '../src/song-render.ts'
import { renderPlayer } from '../src/players.ts'
import { checkBar } from '../src/spot-check.ts'
import { wrapTail } from '../src/game-score.ts'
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
  for (const k of [2, 8])
    await test('response' + k, async () => {
      const l = lane('violin', [clip(0, 32, [n(2, 71, 2)])])
      l.from = 'lead'
      const change = (p) =>
        branchSet([], p, 0, 'qa', 'qa', 'Set the lead low-pass to ' + k + ' kHz').tree[1].project
      const a = given(2, [l]),
        b = change(a),
        c = (() => {
          try {
            return change(b)
          } catch (e) {
            if (/Already set/.test(e.message)) return b
            throw e
          }
        })()
      const testTone = async (p) => {
        const out = new AudioBuffer({ length: R, numberOfChannels: 2, sampleRate: R })
        for (let ch = 0; ch < 2; ch++) {
          const x = out.getChannelData(ch)
          for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * k * 1000 * i) / R)
        }
        const measured = [],
          raw = rms(out, 0.1, 0.9)
        await mixPassages(
          out,
          p.production.timeline.lanes[0],
          0,
          (s) => s * dt,
          () => {
            throw Error('Unexpected')
          },
          (m) => measured.push(m.passed),
        )
        return {
          db: 20 * Math.log10(rms(out, 0.1, 0.9) / raw),
          measured,
          moves: p.production.timeline.lanes[0].moves.length,
        }
      }
      return { once: await testTone(b), twice: await testTone(c) }
    })

  for (const s of ['Set lead stereo width to 70%', '把主旋律的低通从2kHz调到8kHz'])
    await test(s, async () => {
      const l = lane('violin', [clip(0, 32, [n(1, 67, 3), n(14, 69, 4)])])
      l.from = 'lead'
      const p = given(2, [l]),
        change = (p, s) => branchSet([], p, 0, 'qa', 'qa', s).tree[1].project
      const q = change(p, s),
        dry = await renderSong(p),
        monitors = [],
        a = await renderSong(q, { onMove: (r) => monitors.push([r.move.kind, r.passed]) }),
        twice = await renderSong(
          (() => {
            try {
              return change(q, s)
            } catch (e) {
              if (/Already set/.test(e.message)) return q
              throw e
            }
          })(),
        ),
        ref2 = await renderSong(change(p, 'Set the lead low-pass to 2 kHz')),
        ref8 = await renderSong(change(p, 'Set the lead low-pass to 8 kHz'))
      const width = (b) => {
        const x = b.getChannelData(0),
          y = b.getChannelData(1)
        let sum = 0
        for (let i = 1000; i < x.length - 1000; i++) sum += (x[i] - y[i]) ** 2
        return Math.sqrt(sum)
      }
      return {
        moves: q.production.timeline.lanes[0].moves,
        monitors,
        width: width(a) / width(dry),
        sourceDiff: diff(dry, a),
        vs2: diff(ref2, a),
        vs8: diff(ref8, a),
        repeat: diff(a, twice),
      }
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

  await test('slot', async () => {
    const trials = await auditionPlan(band, param)
    const changed = trials[0].project
    const expected = structuredClone(band)
    Object.assign(expected.production.timeline.lanes[0].chain[0], { frequency: 2000, gain: -3, q: 1.2 })
    return {
      moves: trials[0].report.moves.map((r) => r.passed),
      ...diff(await renderSong(expected), await renderSong(changed), 0, 0.12, 7.86),
    }
  })
  await test('auto', async () => {
    const trials = await auditionPlan(band, 'auto')
    return trials.map((t) => ({ brief: t.automatic.brief, changes: t.verified.protectedChanges }))
  })
  for (const stage of ['strip', 'master', 'fdn', 'sum'])
    await test(stage, async () => {
      const delay = { kind: 'tapDelay', amount: 0.8, at: 0.19 }
      const l = lane('violin', [clip(0, 64, [n(14, 69, 1), n(23, 71, 1)])])
      if (stage === 'strip' || stage === 'sum') l.chain = [delay]
      if (stage === 'fdn') l.chain = [{ kind: 'fdn', amount: 0.8, decay: 1.25 }]
      const p = given(4, [l], stage === 'master' ? [delay] : [])
      const r = await checkBar(p, l.id, 2, stage === 'fdn' ? 'strip' : stage)
      return { pass: r.pass, residual: r.residual }
    })
  await test('held', async () => {
    const l = lane('cello', [clip(0, 256, [n(0, 69, 252)])])
    l.style = 'tremolo'
    const p = given(16, [l])
    const full = await renderSong(p)
    let maxFrames = 0
    const w = await renderSong(p, {
      lane: l.id,
      rawLane: true,
      window: { start: 27 * R, frames: 3 * R },
      onVoice: (n) => (maxFrames = Math.max(maxFrames, n)),
    })
    return { ...diff(full, w, 27 * R), rms: rms(w), seconds: maxFrames / R }
  })
  await test('batched', async () => {
    const notes = Array.from({ length: 56 }, (_, i) => n(i * 2, 60 + (i % 4), 1.9))
    const l = lane('archtop', [clip(0, 112, notes)])
    const render = () => renderPlayer(l, notes, dt, 14 * R, R)
    const a = await render()
    const old = OfflineAudioContext.prototype.suspend
    try {
      OfflineAudioContext.prototype.suspend = undefined
      return diff(await render(), a)
    } finally {
      OfflineAudioContext.prototype.suspend = old
    }
  })
  await test('loop', async () => {
    const b = new AudioBuffer({ sampleRate: R, length: R * 3, numberOfChannels: 2 })
    b.getChannelData(0)[2 * R + 55] = 0.2
    b.getChannelData(1)[2 * R + 61] = -0.1
    const out = wrapTail(b, R * 2, R)
    return {
      intro: rms(out, 0, 0.99),
      left: out.getChannelData(0)[R + 55],
      right: out.getChannelData(1)[R + 61],
      length: out.length,
    }
  })
  return results
}

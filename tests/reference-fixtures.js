import { describeReference, referenceExcerpt, blendReferences, tempo } from '../src/reference-style.ts'
import { styleFile, openStyle } from '../src/reference-sketch.ts'
import { demoProject } from '../src/demo.ts'
import { makeLane, makeClip } from '../src/production.ts'
import { renderSong } from '../src/song-render.ts'
const sr = 24000
// A silent local handoff must not replay the global pattern. The next
// clip starts late on purpose and has a different, fractional attack.
window.checkPerformedSynth = async () => {
  const p = demoProject()
  p.bpm = 120
  const lane = makeLane('lead', 'Lead')
  lane.from = 'lead'
  lane.musicalRole = 'melody'
  lane.clips = [0, 16].map((at) => ({
    ...makeClip(at, 16),
    localNotes: true,
    notes: at ? [{ step: 4.5, pitch: 67, length: 2, velocity: 0.8 }] : [],
  }))
  p.production = { timeline: { lanes: [lane], bars: 2 }, master: [] }
  const t = p.tracks.find((t) => t.id === 'lead')
  Object.assign(t, {
    acoustic: 0,
    volume: 0.6,
    muted: false,
    notes: [{ step: 0, pitch: 55, length: 4, velocity: 0.8 }],
  })
  const audio = await renderSong(p, { rate: sr })
  return audio.getChannelData(0).findIndex((x) => Math.abs(x) > 0.0001) / sr
}
function clicks(bpm, sub = 0, hz = 1200, channels = 1) {
  const b = new AudioBuffer({ length: sr * 8, sampleRate: sr, numberOfChannels: channels })
  const x = b.getChannelData(channels === 6 ? 2 : 0)
  function hit(t, g, f) {
    const start = Math.round(t * sr)
    for (let i = 0; i < 0.09 * sr && start + i < x.length; i++)
      x[start + i] += g * Math.sin((2 * Math.PI * f * i) / sr) * Math.exp((-i * 70) / sr)
  }
  for (let n = 0; (n * 60) / bpm < 8; n++) {
    hit((n * 60) / bpm, n % 4 ? 0.48 : 0.85, hz)
    if (sub) hit(((n + sub) * 60) / bpm, 0.28, hz * 1.3)
  }
  return b
}
const ref = (profile, id) => ({ id, weight: 50, profile })
const describe = (...args) => describeReference(clicks(...args)).profile
const summary = (s) => ({ bpm: s.bpm, sync: s.syncopation, swing: s.rhythm?.swing, confidence: s.confidence })
window.checkReference = async () => {
  let saved = true,
    center
  const constant = clicks(120)
  const x = constant.getChannelData(0)
  // Exercise normalization of exactly periodic windows across a range of gains.
  for (const g of [0.01, 0.17, 0.31, 0.6]) {
    for (let i = 0; i < x.length; i++) x[i] = g * Math.sin((2 * Math.PI * 40 * (i % 3000)) / sr)
    try {
      const r = describeReference(constant).profile
      openStyle(styleFile({ ...r, bpm: tempo(r) }, 8, 45))
    } catch {
      saved = false
    }
  }
  try {
    const b = clicks(120, 0, 1200, 6),
      r = describeReference(b)
    const excerpt = referenceExcerpt(b, r)
    center =
      excerpt.getChannelData(0).some((v) => Math.abs(v) > 0.01) &&
      excerpt.getChannelData(1).some((v) => Math.abs(v) > 0.01)
        ? r.profile.bpm
        : 'missing preview'
  } catch (e) {
    center = e.message
  }
  return {
    saved,
    center,
    straight: summary(describe(120, 0.5)),
    swing: summary(describe(120, 2 / 3)),
    fast: [180, 181].map((b) => summary(describe(b))),
    mixed: summary(blendReferences([ref(describe(80), 'A'), ref(describe(160), 'B')])),
    bands: [40, 100, 370].map((f) => describe(120, 0, f).bass),
  }
}

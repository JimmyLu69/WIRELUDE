const sr = 24000
const cases = [
  { id: 'jazz', bpm: 120, sub: 0.667, hz: 920, chord: [0, 4, 7, 11, 14], bass: 92, width: 0.24 },
  { id: 'electronic', bpm: 128, sub: 0.5, hz: 5200, chord: [0, 3, 7], bass: 43, width: 0.13 },
  { id: 'rock', bpm: 120, hz: 2800, chord: [0, 7, 12], bass: 98, width: 0.35 },
  { id: 'symphonic', bpm: 100, meter: 3, hz: 820, chord: [0, 3, 7, 12], bass: 130, width: 0.86 },
  { id: 'lo-fi', bpm: 84, sub: 0.6, hz: 390, chord: [0, 3, 7, 10], bass: 81, width: 0.12 },
  { id: 'game', bpm: 120, triple: true, hz: 2300, chord: [0, 4, 7], bass: 110, width: 0.52 },
]
const suite = [
  ...cases,
  { id: 'funk', bpm: 104, sub: 0.54, hz: 2200, chord: [0, 4, 7, 10, 14], bass: 73, width: 0.34 },
  { id: 'drum-and-bass', bpm: 170, sub: 0.5, hz: 4600, chord: [0, 3, 7, 10], bass: 42, width: 0.49 },
  { id: 'bossa', bpm: 112, sub: 0.58, hz: 1170, chord: [0, 4, 7, 11], bass: 98, width: 0.28 },
  { id: 'ambient', bpm: 78, meter: 3, hz: 610, chord: [0, 2, 7, 12], bass: 132, width: 0.85 },
  { id: 'house', bpm: 124, sub: 0.5, hz: 3450, chord: [0, 3, 7, 10, 14], bass: 49, width: 0.19 },
  { id: 'cinematic', bpm: 92, triple: true, hz: 960, chord: [0, 5, 7, 12], bass: 65, width: 0.62 },
]
function exercise(spec) {
  const { id, bpm, sub, hz, chord, bass, width, meter = 4, triple } = spec
  const pulse = 60 / bpm
  const length = Math.round(8 * meter * pulse * sr)
  const buf = new AudioBuffer({ numberOfChannels: 2, sampleRate: sr, length })
  const x = buf.getChannelData(0),
    y = buf.getChannelData(1)
  const tone = (t, hz, g, duration, decay, side = 0) => {
    const a = Math.round(t * sr)
    for (let j = 0; j < duration * sr && a + j < length; j++) {
      const v =
        g *
        Math.sin((2 * Math.PI * hz * j) / sr) *
        Math.exp((-decay * j) / sr) *
        Math.min(1, (duration * sr - j) / 120)
      x[a + j] += v * (1 - side)
      y[a + j] += v * (1 + side)
    }
  }
  for (let bar = 0; bar < 8; bar++) {
    const t = bar * meter * pulse
    const level =
      spec.levels?.[bar] ??
      (id === 'symphonic'
        ? 0.32 + 0.09 * bar
        : id === 'electronic' && bar === 4
          ? 0.37
          : id === 'game' && bar === 3
            ? 0.55
            : 0.86)
    const base = (spec.key ?? 196) * 2 ** ([0, 5, 2, 7][bar % 4] / 12)
    for (const [i, n] of chord.entries()) {
      const f = base * 2 ** (n / 12)
      tone(t, f, level * 0.034, meter * pulse, id === 'rock' ? 1.3 : 0.13, i % 2 ? width : -width)
      if (id === 'rock') tone(t, 3 * f, level * 0.012, meter * pulse, 1.8)
    }
    for (let k = 0; k < meter; k++) {
      const at = t + k * pulse
      tone(at, bass, level * (id === 'electronic' ? 0.18 : 0.042), pulse, id === 'electronic' ? 6 : 4)
      tone(at, hz, level * (triple ? (k % 2 ? 0.46 : 0.82) : k ? 0.51 : 0.87), 0.086, 64)
      if (sub) tone(at + sub * pulse, hz * 0.87, level * 0.285, 0.082, 64)
      if (triple) for (const u of [1 / 3, 2 / 3]) tone(at + u * pulse, hz * 0.92, level * 0.24, 0.055, 85)
    }
  }
  return buf
}

export { sr, cases, exercise, suite }

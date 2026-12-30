import type { InstrumentBank } from './voices-regions.ts'
import { decodeSample } from './samples.ts'

export function canWriteSF2(bank: InstrumentBank) {
  return bank.zones.every((z) => !z.off && z.cycle === 1 && z.db <= 0)
}

// One SF2 preset. Trim at the PCM boundary, link stereo channels and
// append 46 silent guard frames after each sample.
export async function writeSF2(bank: InstrumentBank) {
  const valid = (condition: boolean) => {
    if (!condition) throw Error('Unsupported SoundFont mapping')
  }
  valid(canWriteSF2(bank))
  const encoder = new TextEncoder()
  const bytes = (s: string) => encoder.encode(s)
  const text = (size: number, s: string) => {
    const data = new Uint8Array(size)
    data.set(bytes(s.replace(/[^ -~]/g, '_').slice(0, size - 1)))
    return data
  }
  const pair = (a = 0, b = 0) => {
    const out = new DataView(new ArrayBuffer(4))
    out.setUint16(0, a, true)
    out.setUint16(2, b, true)
    return out.buffer
  }
  const block = (id: string, ...parts: BlobPart[]) => {
    const payload = new Blob(parts)
    valid(payload.size % 2 === 0)
    const h = new DataView(new ArrayBuffer(4))
    h.setUint32(0, payload.size, true)
    return new Blob([bytes(id), h.buffer, payload])
  }
  const phdr = new Uint8Array(76),
    inst = new Uint8Array(44)
  phdr.set(text(20, bank.name))
  phdr.set(bytes('EOP'), 38)
  phdr[62] = 1
  inst.set(text(20, bank.name))
  inst.set(bytes('EOI'), 22)
  const hydra: BlobPart[] = [],
    pcm: BlobPart[] = [],
    gen: ArrayBuffer[] = [],
    bags: ArrayBuffer[] = []
  let written = 0
  const ctx = new OfflineAudioContext(2, 1, 48000)
  const sounds = new Map<string, number[]>()
  for (const z of bank.zones) {
    const id = [z.sample, z.offset, z.end, z.loopStart, z.loopEnd].join('|')
    let linked = sounds.get(id)
    if (!linked) {
      valid(sounds.size < 256)
      const buffer = await decodeSample(ctx, z.sample)
      const rate = buffer.sampleRate,
        n = buffer.numberOfChannels
      const offset = Math.round(rate * z.offset),
        last = z.end ? Math.round(rate * z.end) : buffer.length
      const length = last - offset
      valid(n <= 2 && rate <= 50000 && length >= 48 && last <= buffer.length && length <= rate * 120)
      const start = z.loopEnd ? Math.round(z.loopStart * rate) - offset : 8
      const end = z.loopEnd ? Math.round(z.loopEnd * rate) - offset : length - 8
      valid(start >= 0 && end <= length && end - start >= 8)
      const first = hydra.length
      linked = []
      for (let c = 0; c < n; c++) {
        valid((written + length + 46) * 2 <= 64 * 1024 * 1024)
        const h = new DataView(new ArrayBuffer(46))
        new Uint8Array(h.buffer).set(text(20, 'Sample ' + (first + c)))
        h.setUint32(20, written, true)
        h.setUint32(24, written + length, true)
        h.setUint32(28, written + start, true)
        h.setUint32(32, written + end, true)
        h.setUint32(36, rate, true)
        h.setUint8(40, 60)
        if (n === 2) h.setUint16(42, first + 1 - c, true)
        h.setUint16(44, n === 1 ? 1 : c === 0 ? 4 : 2, true)
        const raw = new DataView(new ArrayBuffer(2 * (length + 46))),
          data = buffer.getChannelData(c)
        for (let j = 0; j < length; j++)
          raw.setInt16(2 * j, Math.max(-32768, Math.min(32767, Math.round(data[offset + j] * 32768))), true)
        linked.push(first + c)
        pcm.push(raw.buffer)
        hydra.push(h.buffer)
        written += length + 46
      }
      sounds.set(id, linked)
    }
    const timecents = (t: number) => Math.max(-12000, Math.round(1200 * Math.log2(t)))
    for (const [ch, sample] of linked.entries()) {
      valid(linked.length === 1 || z.pan === 0)
      bags.push(pair(gen.length))
      const pan = linked.length === 1 ? Math.round(500 * z.pan) : ch ? 500 : -500
      const semitones = Math.trunc(z.cents / 100)
      gen.push(
        pair(43, z.lo + (z.hi << 8)),
        pair(44, z.velLo + (z.velHi << 8)),
        pair(17, pan),
        pair(34, timecents(z.attack)),
        pair(38, timecents(z.release)),
        pair(48, Math.round(-10 * z.db)),
        pair(51, semitones),
        pair(52, Math.round(z.cents - semitones * 100)),
        pair(54, z.loopEnd ? 1 : 0),
        pair(58, z.root),
        pair(53, sample),
      )
    }
  }
  new DataView(inst.buffer).setUint16(42, bags.length, true)
  const info = block(
    'LIST',
    bytes('INFO'),
    block('ifil', pair(2, 1)),
    block('isng', text(8, 'EMU8000')),
    block('INAM', text(64, bank.name)),
  )
  const audio = block('LIST', bytes('sdta'), block('smpl', ...pcm))
  const directory = block(
    'LIST',
    bytes('pdta'),
    block('phdr', phdr),
    block('pbag', pair(), pair(1)),
    block('pmod', new ArrayBuffer(10)),
    block('pgen', pair(41), pair()),
    block('inst', inst),
    block('ibag', ...bags, pair(gen.length)),
    block('imod', new ArrayBuffer(10)),
    block('igen', ...gen, pair()),
    block('shdr', ...hydra, text(46, 'EOS')),
  )
  return block('RIFF', bytes('sfbk'), info, audio, directory)
}

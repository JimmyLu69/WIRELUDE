import { instrumentSchema, region, type InstrumentBank } from './voices-regions.ts'

type Block = { at: number; size: number }
type Gen = Map<number, number>
const MiB = 1024 * 1024
const valid = (ok: unknown) => {
  if (!ok) throw Error('Invalid or unsupported SoundFont')
}
const ident = (view: DataView, i: number) =>
  String.fromCharCode(view.getUint8(i), view.getUint8(i + 1), view.getUint8(i + 2), view.getUint8(i + 3))

// Read chunk boundaries first. Never allocate from an unchecked sample count.
export function soundFont(bytes: ArrayBuffer) {
  const v = new DataView(bytes)
  const u16 = (i: number) => v.getUint16(i, true),
    u32 = (i: number) => v.getUint32(i, true)
  valid(
    bytes.byteLength >= 12 &&
      bytes.byteLength <= 96 * MiB &&
      ident(v, 0) === 'RIFF' &&
      ident(v, 8) === 'sfbk' &&
      u32(4) === bytes.byteLength - 8,
  )
  const blocks = new Map<string, Block>()
  function walk(start: number, end: number, parent = '') {
    let count = 0
    while (start < end) {
      valid(++count <= 128 && start + 8 <= end)
      const id = ident(v, start),
        size = u32(start + 4),
        at = start + 8
      valid(at + size <= end)
      if (!parent && id === 'LIST') {
        valid(size >= 4)
        const tag = ident(v, at)
        if (tag === 'pdta' || tag === 'sdta') walk(at + 4, at + size, tag)
      } else if (
        (parent === 'pdta' && ['phdr', 'pbag', 'pgen', 'inst', 'ibag', 'igen', 'shdr'].includes(id)) ||
        (parent === 'sdta' && id === 'smpl')
      ) {
        valid(!blocks.has(id))
        blocks.set(id, { at, size })
      }
      start = at + size + (size % 2)
    }
    valid(start === end)
  }
  walk(12, bytes.byteLength)
  function table(key: string, width: number, max: number) {
    const b = blocks.get(key)
    valid(b && b.size % width === 0 && b.size >= width && b.size / width <= max)
    const length = b!.size / width
    return {
      length,
      at(i: number) {
        valid(Number.isInteger(i) && i >= 0 && i < length)
        return b!.at + i * width
      },
    }
  }
  const samples = table('smpl', 2, 48 * MiB)
  valid(ident(v, samples.at(0)) !== 'OggS')
  const headers = table('shdr', 46, 8193),
    ph = table('phdr', 38, 1025),
    inst = table('inst', 22, 8193)
  const pb = table('pbag', 4, 65536),
    ib = table('ibag', 4, 65536),
    pg = table('pgen', 4, 65536),
    ig = table('igen', 4, 65536)
  const name = (at: number) =>
    new TextDecoder('windows-1252')
      .decode(new Uint8Array(bytes, at, 20))
      .split('\0')[0]
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
  const programs = Array.from({ length: ph.length - 1 }, (_, i) => {
    const at = ph.at(i)
    return u16(at + 22) + ':' + u16(at + 20) + ' ' + (name(at) || 'SF2')
  })
  valid(programs.length)
  function load(index: number) {
    const waves = new Map<string, Blob>()
    const zones: InstrumentBank['zones'] = []
    let used = 0,
      budget = 0
    const list = (index: number, preset: boolean) => {
      const [entries, bags, gens, offset, selector] = preset
        ? ([ph, pb, pg, 24, 41] as const)
        : ([inst, ib, ig, 20, 53] as const)
      const start = u16(entries.at(index) + offset),
        end = u16(entries.at(index + 1) + offset)
      valid(end > start && end < bags.length)
      let global: Gen = new Map()
      const result: Gen[] = []
      for (let i = start; i < end; i++) {
        const a = u16(bags.at(i)),
          b = u16(bags.at(i + 1))
        valid(b >= a && b <= gens.length && b - a <= 128 && (budget += 1 + b - a) < 100000)
        const zone = new Map(global)
        for (let j = a; j < b; j++) {
          const ptr = gens.at(j),
            op = u16(ptr)
          zone.set(op, [41, 43, 44, 53, 54, 58].includes(op) ? u16(ptr + 2) : v.getInt16(ptr + 2, true))
        }
        if (i === start && !zone.has(selector)) global = zone
        else {
          valid(zone.has(selector))
          result.push(zone)
        }
      }
      return result
    }
    const read = (n: number) => {
      valid(n < headers.length - 1)
      const h = headers.at(n)
      const pos = u32(h + 20),
        end = u32(h + 24),
        rate = u32(h + 36),
        type = u16(h + 44)
      valid(
        [1, 2, 4, 8].includes(type) && rate >= 8000 && rate <= 192000 && end <= samples.length && end > pos,
      )
      return { h, pos, end, rate, type, link: u16(h + 42) }
    }
    const pendingStereo = new Map<string, number>()
    for (const pre of list(index, true))
      for (const zone of list(pre.get(41)!, false)) {
        const amount = (op: number, def = 0) => (zone.get(op) ?? def) + (pre.get(op) ?? 0)
        const range = (op: number) => {
          const p = pre.get(op) ?? 0x7f00,
            q = zone.get(op) ?? 0x7f00
          return [Math.max(p & 255, q & 255), Math.min(p >> 8, q >> 8)]
        }
        const [lo, hi] = range(43),
          [velLo, velHi] = range(44)
        if (lo > hi || velLo > velHi || !velHi) continue
        const id = zone.get(53)!,
          z = read(id)
        const linked = z.type === 2 || z.type === 4
        const pair = linked ? read(z.link) : undefined
        if (pair)
          valid(
            pair.link === id && pair.rate === z.rate && pair.type !== z.type && [2, 4].includes(pair.type),
          )
        const skip = amount(0) + amount(4) * 32768
        const length = z.end - z.pos + amount(1) + amount(12) * 32768 - skip
        const channels = pair ? (z.type === 2 ? [pair, z] : [z, pair]) : [z]
        valid(
          length > 0 &&
            length <= z.rate * 120 &&
            channels.every((ch) => ch.pos + skip >= 0 && ch.pos + skip + length <= samples.length),
        )
        const sample = 'sf' + channels[0].h + '_' + skip + '_' + length
        if (!waves.has(sample)) {
          const n = channels.length
          used += 44 + n * 2 * length
          valid(used <= 64 * MiB && waves.size < 256)
          const raw = new ArrayBuffer(44 + n * length * 2),
            out = new DataView(raw)
          const tag = (i: number, s: string) =>
            new Uint8Array(raw, i, s.length).set(new TextEncoder().encode(s))
          tag(0, 'RIFF')
          out.setUint32(4, raw.byteLength - 8, true)
          tag(8, 'WAVEfmt ')
          out.setUint32(16, 16, true)
          out.setUint16(20, 1, true)
          out.setUint16(22, n, true)
          out.setUint32(24, z.rate, true)
          out.setUint32(28, z.rate * 2 * n, true)
          out.setUint16(32, 2 * n, true)
          out.setUint16(34, 16, true)
          tag(36, 'data')
          out.setUint32(40, length * 2 * n, true)
          channels.forEach((ch, c) => {
            const first = samples.at(ch.pos + skip)
            for (let i = 0; i < length; i++)
              out.setInt16(44 + (i * n + c) * 2, v.getInt16(first + 2 * i, true), true)
          })
          waves.set(sample, new Blob([raw], { type: 'audio/wav' }))
        }
        const base = zone.get(58) ?? v.getUint8(z.h + 40)
        // Collapse a matching L/R pair exactly once. A deliberately doubled
        // layer (e.g. detuned unison with identical key ranges) must survive.
        if (linked) {
          const key = [
            sample,
            lo,
            hi,
            velLo,
            velHi,
            base,
            amount(51),
            amount(52),
            amount(48),
            amount(54),
          ].join('/')
          const waiting = pendingStereo.get(key) ?? 0
          const side = z.type === 4 ? 1 : -1
          pendingStereo.set(key, waiting + side)
          if (waiting * side < 0) continue
        }
        const loop = amount(54) & 1
        const from = u32(z.h + 28) + amount(2) + amount(45) * 32768 - z.pos - skip
        const to = u32(z.h + 32) + amount(3) + amount(50) * 32768 - z.pos - skip
        if (loop) valid(from >= 0 && to > from && to <= length)
        const seconds = (op: number) => Math.min(20, 2 ** (amount(op, -12000) / 1200))
        valid(zones.length < 512)
        zones.push({
          ...region(sample),
          lo,
          hi,
          velLo,
          velHi,
          root: base === 255 ? 60 : base,
          cents: amount(51) * 100 + amount(52) + v.getInt8(z.h + 41),
          pan: linked ? 0 : Math.max(-1, Math.min(1, amount(17) / 500)),
          db: Math.max(-144, Math.min(24, -amount(48) / 10)),
          attack: seconds(34),
          release: seconds(38),
          loopStart: loop ? from / z.rate : 0,
          loopEnd: loop ? to / z.rate : 0,
        })
      }
    return { map: instrumentSchema.parse({ name: programs[index], zones }), waves }
  }
  return { programs, load }
}

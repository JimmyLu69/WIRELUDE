import { decodeSample, storeInstrument } from './samples.ts'
import { instrumentSchema, region, type InstrumentBank, type Region } from './voices-regions.ts'
import { soundFont } from './voices-sf2.ts'

const MiB = 1024 * 1024
const fail = (): never => {
  throw Error('Invalid or unsupported instrument bank')
}
const check = (condition: unknown) => {
  if (!condition) fail()
}
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { fatal: true })
const path = (s: string) => {
  const p = s
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
  check(
    p.length &&
      p.length < 512 &&
      !/[\x00-\x1f:]/.test(p) &&
      p.split('/').every((x) => x && x !== '.' && x !== '..'),
  )
  return p
}
type Package = { map: InstrumentBank; waves: Map<string, Blob> }
type Prepared = { programs: string[]; load: (index: number) => Promise<Package> | Package }

function checksum(data: Uint8Array) {
  let state = -1
  for (const b of data) {
    state ^= b
    for (let i = 0; i < 8; i++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0)
  }
  return (state ^ -1) >>> 0
}
// A deliberately bounded STORE-only ZIP. No paths are written to disk and
// compressed entries, links, descriptors, encryption and ZIP64 are rejected.
function unpack(bytes: ArrayBuffer) {
  const v = new DataView(bytes),
    files: File[] = []
  const u16 = (i: number) => v.getUint16(i, true),
    u32 = (i: number) => v.getUint32(i, true)
  let cursor = 0
  while (cursor + 30 <= v.byteLength && u32(cursor) === 0x04034b50) {
    const n = u32(cursor + 18),
      size = u16(cursor + 26),
      a = cursor + 30,
      b = a + size + u16(cursor + 28)
    check(
      files.length < 257 &&
        !(u16(cursor + 6) & ~0x800) &&
        !u16(cursor + 8) &&
        n === u32(cursor + 22) &&
        b + n <= bytes.byteLength,
    )
    const name = path(decoder.decode(new Uint8Array(bytes, a, size)))
    const data = new Uint8Array(bytes, b, n)
    check(checksum(data) === u32(cursor + 14))
    files.push(new File([data], name))
    cursor = b + n
  }
  check(
    files.length > 0 &&
      u32(cursor) === 0x02014b50 &&
      u32(bytes.byteLength - 22) === 0x06054b50 &&
      u16(bytes.byteLength - 12) === files.length,
  )
  return files
}
function pack(files: Map<string, Uint8Array<ArrayBuffer>>) {
  const pieces: BlobPart[] = [],
    toc: BlobPart[] = []
  let size = 0,
    dirSize = 0
  for (const [path, data] of files) {
    const name = encoder.encode(path)
    const crc = checksum(data)
    for (const central of [false, true]) {
      const raw = new ArrayBuffer((central ? 46 : 30) + name.length)
      const h = new DataView(raw)
      const pos = central ? 6 : 4
      h.setUint32(0, central ? 0x02014b50 : 0x04034b50, true)
      h.setUint16(4, 20, true)
      h.setUint16(pos, 20, true)
      h.setUint16(pos + 2, 0x800, true)
      h.setUint16(pos + 8, 33, true)
      h.setUint32(pos + 10, crc, true)
      h.setUint32(pos + 14, data.length, true)
      h.setUint32(pos + 18, data.length, true)
      h.setUint16(pos + 22, name.length, true)
      new Uint8Array(raw, raw.byteLength - name.length).set(name)
      if (central) {
        h.setUint32(42, size, true)
        toc.push(raw)
        dirSize += raw.byteLength
      } else pieces.push(raw, data)
    }
    size += 30 + name.length + data.length
  }
  const footer = new DataView(new ArrayBuffer(22))
  footer.setUint32(0, 0x06054b50, true)
  footer.setUint16(8, files.size, true)
  footer.setUint16(10, files.size, true)
  footer.setUint32(12, dirSize, true)
  footer.setUint32(16, size, true)
  return new Blob([...pieces, ...toc, footer.buffer], { type: 'application/zip' })
}

async function header(file: Blob) {
  const v = new DataView(await file.slice(0, 1024 * 1024).arrayBuffer())
  const four = (i: number) => v.getUint32(i, false)
  check(file.size <= 64 * MiB && v.byteLength >= 44 && four(0) === 0x52494646 && four(8) === 0x57415645)
  const u16 = (i: number) => v.getUint16(i, true),
    u32 = (i: number) => v.getUint32(i, true)
  check(u32(4) + 8 === file.size)
  let rate = 0,
    channels = 0,
    stride = 0
  for (let i = 12; i + 8 <= v.byteLength;) {
    const n = u32(i + 4)
    check(i + 8 + n <= file.size)
    if (four(i) === 0x666d7420) {
      check(rate === 0)
      const type = u16(i + 8)
      channels = u16(i + 10)
      rate = u32(i + 12)
      stride = u16(i + 20)
      const bits = u16(i + 22)
      check(
        n >= 16 &&
          [1, 2].includes(channels) &&
          ((type === 1 && [8, 16, 24, 32].includes(bits)) || (type === 3 && bits === 32)) &&
          rate >= 8000 &&
          rate <= 192000 &&
          stride === (channels * bits) / 8,
      )
    }
    if (four(i) === 0x64617461) {
      const seconds = n / stride / rate
      check(seconds > 0 && seconds <= 120 && n % stride === 0)
      // A second data or fmt chunk can disagree with our duration bound.
      // Only allow bounded ancillary chunks after the declared payload.
      let rest = i + 8 + n + (n % 2)
      check(file.size - rest <= MiB)
      if (rest < file.size) {
        const trailer = new DataView(await file.slice(rest).arrayBuffer())
        for (let j = 0; j < trailer.byteLength;) {
          check(j + 8 <= trailer.byteLength)
          const name = trailer.getUint32(j),
            size = trailer.getUint32(j + 4, true)
          check(name !== 0x64617461 && name !== 0x666d7420)
          j += 8 + size + (size % 2)
          check(j <= trailer.byteLength)
        }
      }
      return { rate, seconds, channels }
    }
    i += 8 + n + (n % 2)
  }
  return fail()
}
function midi(value: string) {
  const n = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(value)
  if (!n) return Number(value)
  return (
    (Number(n[3]) + 1) * 12 +
    'C D EF G A B'.indexOf(n[1].toUpperCase()) +
    (n[2] === '#' ? 1 : n[2] === 'b' ? -1 : 0)
  )
}
function sfzRows(text: string) {
  check(text.length <= 1024 * 1024 && !/^\s*#/m.test(text))
  text = text
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const spans = [...text.matchAll(/<([a-z_]+)>/gi)]
  check(spans.length && spans.length <= 2048)
  let global = {},
    master = {},
    group = {},
    prefix = ''
  const rows: Record<string, string>[] = []
  for (let j = 0; j < spans.length; j++) {
    const r = spans[j],
      tag = r[1].toLowerCase()
    const part = text.slice(r.index! + r[0].length, spans[j + 1]?.index).trim()
    const fields: Record<string, string> = Object.create(null)
    for (const m of part.matchAll(/(?:^| )([a-z0-9_]{1,64})\s*=\s*(.*?)(?= [a-z0-9_]{1,64}\s*=|$)/gi)) {
      const value = m[2].trim().replace(/^"(.*)"$/, '$1')
      check(value.length <= 512)
      fields[m[1].toLowerCase()] = value
    }
    if (tag === 'control') prefix = fields.default_path ?? ''
    else if (tag === 'global') {
      global = fields
      master = group = {}
    } else if (tag === 'master') {
      master = fields
      group = {}
    } else if (tag === 'group') group = fields
    else if (tag === 'region') {
      const z: Record<string, string> = { ...global, ...master, ...group, ...fields }
      check(rows.length < 512 && !!z.sample)
      z.sample = path(prefix + z.sample)
      rows.push(z)
    } else fail()
  }
  return rows
}

async function sfz(main: File, files: File[]): Promise<Package> {
  check(main.size <= MiB)
  const sources = sfzRows(decoder.decode(await main.arrayBuffer()))
  const waves = new Map<string, Blob>(),
    ids = new Map<File, string>(),
    rates = new Map<File, number>()
  const zones: Region[] = []
  for (const row of sources) {
    const find = (s: string) =>
      files.filter(
        (f) =>
          s.toLowerCase() === f.name.toLowerCase() ||
          f.webkitRelativePath.toLowerCase().endsWith('/' + s.toLowerCase()),
      )
    let matches = find(row.sample)
    if (!matches.length) matches = find(row.sample.split('/').pop()!)
    check(matches.length === 1)
    const file = matches[0]
    if (!ids.has(file)) {
      const id = 's' + ids.size
      ids.set(file, id)
      waves.set(id, file)
      rates.set(file, (await header(file)).rate)
    }
    const rate = rates.get(file)!
    const root = midi(row.key ?? row.pitch_keycenter ?? '60')
    const loop = ['loop_continuous', 'loop_sustain'].includes(row.loop_mode)
    check(!row.trigger || ['attack', 'first', 'legato', 'release', 'release_key'].includes(row.trigger))
    check(!loop || row.loop_end !== undefined)
    zones.push({
      ...region(ids.get(file)!),
      root,
      lo: midi(row.key ?? row.lokey ?? '0'),
      hi: midi(row.key ?? row.hikey ?? '127'),
      velLo: +(row.lovel ?? 1),
      velHi: +(row.hivel ?? 127),
      db: +(row.volume ?? 0),
      pan: Number(row.pan ?? 0) / 100,
      cents: Number(row.tune ?? 0) + 100 * Number(row.transpose ?? 0),
      offset: Number(row.offset ?? 0) / rate,
      end: row.end ? (+row.end + 1) / rate : 0,
      loopStart: loop ? Number(row.loop_start ?? 0) / rate : 0,
      loopEnd: loop ? (+row.loop_end + 1) / rate : 0,
      attack: +(row.ampeg_attack ?? 0.002),
      release: +(row.ampeg_release ?? 0.15),
      cycle: +(row.seq_length ?? 1),
      order: +(row.seq_position ?? 1),
      off: !!row.trigger?.startsWith('release'),
      ...(row.trigger === 'legato' ? { legato: true } : {}),
      ...(row.sw_previous != null ? { previous: midi(row.sw_previous) } : {}),
    })
  }
  return {
    map: instrumentSchema.parse({ name: main.name.replace(/\.sfz$/i, '').slice(0, 96), zones }),
    waves,
  }
}
export async function inspectBank(input: File[]): Promise<Prepared> {
  check(input.length > 0 && input.length <= 257 && input.reduce((sum, x) => sum + x.size, 0) <= 96 * MiB)
  if (input.length === 1 && /\.sf2$/i.test(input[0].name)) return soundFont(await input[0].arrayBuffer())
  const files =
    input.length === 1 && /\.zip$/i.test(input[0].name) ? unpack(await input[0].arrayBuffer()) : input
  const defs = files.filter((f) => /\.sfz$/i.test(f.name))
  if (defs.length) {
    check(defs.length === 1)
    return { programs: [defs[0].name], load: () => sfz(defs[0], files) }
  }
  check(files.every((f) => /\.wav$/i.test(f.name)) && files.length <= 256)
  return {
    programs: [files[0].name],
    load: () => {
      const waves = new Map<string, Blob>(),
        zones: Region[] = []
      const roots = files
        .map((f, i) => {
          const tokens = f.name.replace(/\.wav$/i, '').split(/[_ ]+/)
          const tags: Record<string, number> = {}
          while (tokens.length > 1) {
            const m = /^(v|rr|rel|from)(\d*)$/i.exec(tokens.at(-1)!)
            if (!m) break
            const k = m[1].toLowerCase()
            check(!(k in tags) && (k === 'rel' || !!m[2]))
            tags[k] = Number(m[2])
            tokens.pop()
          }
          const hint = /(?:^|[ _.-])([a-g][#b]?-?\d|\d{1,3})$/i.exec(tokens.join('_'))?.[1]
          const off = 'rel' in tags,
            previous = tags.from
          check(!off || previous === undefined)
          return {
            root: hint ? midi(hint) : Math.min(127, 60 + i),
            f,
            off,
            previous,
            velocity: tags.v,
            rr: tags.rr,
          }
        })
        .sort((a, b) => a.root - b.root)
      const keys = [...new Set(roots.filter((x) => !x.off && x.previous === undefined).map((x) => x.root))]
      for (const { root, f, off, previous, velocity, rr } of roots) {
        const i = keys.indexOf(root),
          id = 's' + zones.length
        check(i >= 0)
        const siblings = roots.filter((x) => x.root === root && x.off === off && x.previous === previous)
        const tagged = siblings.some((x) => x.velocity !== undefined || x.rr !== undefined)
        const layers = tagged
          ? [...new Set(siblings.map((x) => x.velocity ?? 1))].sort((a, b) => a - b)
          : siblings
        const layer = tagged
          ? (layers as number[]).indexOf(velocity ?? 1)
          : siblings.findIndex((x) => x.f === f)
        const takes = tagged
          ? siblings
              .filter((x) => (x.velocity ?? 1) === (velocity ?? 1))
              .sort((x, y) => (x.rr ?? 1) - (y.rr ?? 1))
          : []
        if (tagged) check(takes.every((x, j) => (x.rr ?? 1) === j + 1))
        waves.set(id, f)
        zones.push({
          ...region(id),
          root,
          lo: i ? Math.floor((keys[i - 1] + root) / 2) + 1 : 0,
          hi: i + 1 < keys.length ? Math.floor((keys[i + 1] + root) / 2) : 127,
          off,
          ...(previous === undefined ? {} : { legato: true, previous }),
          cycle: takes.length || 1,
          order: rr ?? 1,
          velLo: Math.floor((127 * layer) / layers.length) + 1,
          velHi: Math.floor((127 * (layer + 1)) / layers.length),
        })
      }
      return { map: instrumentSchema.parse({ name: files[0].name.slice(0, 96), zones }), waves }
    },
  }
}

export async function installBank(pkg: Package): Promise<InstrumentBank> {
  const { map, waves } = pkg
  const ids = [...waves.keys()]
  const decoder = new OfflineAudioContext(2, 1, 48000)
  const rows: { name: string; blob: Blob; buffer: AudioBuffer }[] = []
  let memory = 0
  check(ids.length <= 256 && [...waves.values()].reduce((s, b) => s + b.size, 0) <= 64 * MiB)
  for (const key of ids) {
    const blob = waves.get(key)!
    const info = await header(blob)
    memory += info.channels * info.seconds * 48000 * 4
    check(memory < 128 * MiB)
    const buffer = await decoder.decodeAudioData(await blob.arrayBuffer())
    check(buffer.numberOfChannels === info.channels && Math.abs(buffer.duration - info.seconds) < 0.001)
    for (let c = 0; c < buffer.numberOfChannels; c++) check(buffer.getChannelData(c).every(Number.isFinite))
    check(
      map.zones
        .filter((z) => z.sample === key)
        .every((z) => z.offset < buffer.duration && Math.max(z.end, z.loopEnd) <= buffer.duration + 0.0001),
    )
    rows.push({
      name: blob instanceof File ? blob.name : map.name + ' ' + (rows.length + 1) + '.wav',
      blob,
      buffer,
    })
  }
  const saved = await storeInstrument(rows)
  return { name: map.name, zones: map.zones.map((z) => ({ ...z, sample: saved[ids.indexOf(z.sample)] })) }
}

export async function exportBank(map: InstrumentBank) {
  const ctx = new OfflineAudioContext(2, 1, 48000)
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  const ids = [...new Set(map.zones.map((z) => z.sample))]
  let size = 0,
    decoded = 0
  for (const [i, key] of ids.entries()) {
    const b = await decodeSample(ctx, key)
    const m = b.numberOfChannels
    check(m <= 2 && b.duration <= 120)
    check(
      map.zones
        .filter((z) => z.sample === key)
        .every((z) => z.offset < b.duration && Math.max(z.end, z.loopEnd) <= b.duration + 0.0001),
    )
    const length = 44 + b.length * m * 2
    size += length
    decoded += b.duration * m * 48000 * 4
    check(size <= 64 * MiB && decoded < 128 * MiB)
    const raw = new Uint8Array(length),
      h = new DataView(raw.buffer)
    raw.set(encoder.encode('RIFF'))
    h.setUint32(4, length - 8, true)
    raw.set(encoder.encode('WAVEfmt '), 8)
    h.setUint32(16, 16, true)
    h.setUint16(20, 1, true)
    h.setUint16(22, m, true)
    h.setUint32(24, b.sampleRate, true)
    h.setUint32(28, b.sampleRate * m * 2, true)
    h.setUint16(32, m * 2, true)
    h.setUint16(34, 16, true)
    raw.set(encoder.encode('data'), 36)
    h.setUint32(40, length - 44, true)
    for (let c = 0; c < m; c++) {
      const data = b.getChannelData(c)
      for (let j = 0; j < data.length; j++)
        h.setInt16(44 + 2 * (j * m + c), Math.max(-32768, Math.min(32767, Math.round(data[j] * 32768))), true)
    }
    files.set('sample' + i + '.wav', raw)
  }
  const lines = map.zones.map((z) => {
    const i = ids.indexOf(z.sample),
      file = 'sample' + i + '.wav'
    const rate = new DataView(files.get(file)!.buffer).getUint32(24, true)
    return [
      '<region> sample=' + file,
      'lokey=' + z.lo,
      'hikey=' + z.hi,
      'pitch_keycenter=' + z.root,
      'lovel=' + z.velLo,
      'hivel=' + z.velHi,
      'volume=' + z.db,
      'pan=' + z.pan * 100,
      'tune=' + z.cents,
      'offset=' + Math.round(z.offset * rate),
      z.end ? 'end=' + (Math.round(z.end * rate) - 1) : '',
      'ampeg_attack=' + z.attack,
      'ampeg_release=' + z.release,
      'seq_length=' + z.cycle,
      'seq_position=' + z.order,
      'trigger=' + (z.off ? 'release' : z.legato ? 'legato' : 'attack'),
      z.previous === undefined ? '' : 'sw_previous=' + z.previous,
      z.loopEnd
        ? 'loop_mode=loop_continuous loop_start=' +
          Math.round(z.loopStart * rate) +
          ' loop_end=' +
          (Math.round(z.loopEnd * rate) - 1)
        : 'loop_mode=no_loop',
    ].join(' ')
  })
  files.set(map.name.replace(/[\\/:*?"<>|]/g, '_') + '.sfz', encoder.encode(lines.join('\n')))
  return pack(files)
}

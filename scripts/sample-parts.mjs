// Split the shipped CC0 Vorbis recordings without re-encoding. Vorbis overlap
// needs one preceding packet at each cut. Cut only at verified packet boundaries.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  let x = i << 24
  for (let n = 0; n < 8; n++) x = (x << 1) ^ (x & 0x80000000 ? 0x04c11db7 : 0)
  return x
})
function pageCopy(source, number, end, final, prev) {
  let page = Buffer.from(source)
  if (prev) {
    const n = prev[26]
    let j = n - 1
    while (j > 0 && prev[26 + j] === 255) j--
    const laces = prev.subarray(27 + j, 27 + n)
    const size = laces.reduce((a, v) => a + v, 0)
    if (laces.length + page[26] > 255) throw Error('Vorbis page overflow')
    const p = 27 + page[26]
    page = Buffer.concat([
      page.subarray(0, 27),
      laces,
      page.subarray(27, p),
      prev.subarray(prev.length - size),
      page.subarray(p),
    ])
    page[26] += laces.length
  }
  page[5] = final ? 4 : 0
  page.writeBigInt64LE(BigInt(end), 6)
  page.writeUInt32LE(number, 18)
  page.writeUInt32LE(0, 22)
  let crc = 0
  for (const b of page) crc = (crc << 8) ^ table[(crc >>> 24) ^ b]
  page.writeUInt32LE(crc >>> 0, 22)
  return page
}
// Our two-mode Vorbis banks have whole packets on each page. Drop only
// packets with a verifiable frame offset. Keep one packet for overlap-add.
// A shortened final granule or an unknown encoder falls back to whole pages.
function trimPage(page, prev, from, to, start, end, blocks) {
  if (page[5] & 4 || !prev || (start <= from && end >= to)) return
  const n = prev[26]
  let last = prev[26 + n]
  for (let j = n - 1; j > 0 && prev[26 + j] === 255; j--) last += 255
  const block = (byte) => blocks[(byte >> 1) & 1]
  const data = 27 + page[26]
  let previous = block(prev[prev.length - last]),
    cursor = data,
    frame = from,
    begin = data,
    lace = 0
  let left, right
  for (let i = 0; i < page[26]; i++) {
    const size = page[27 + i]
    cursor += size
    if (size === 255) continue
    const current = block(page[begin])
    if (!current || page[begin] & 1) return
    frame += (previous + current) / 4
    if (frame <= start && i + 1 < page[26]) left = { index: begin, lace, frame }
    if (!right && frame >= end) right = { index: cursor, lace: i + 1, frame }
    previous = current
    begin = cursor
    lace = i + 1
  }
  if ((!left && !right) || frame !== to) return
  const trimmed = Buffer.concat([
    page.subarray(0, 27),
    page.subarray(27 + (left?.lace ?? 0), 27 + (right?.lace ?? page[26])),
    page.subarray(left?.index ?? data, right?.index),
  ])
  trimmed[26] = (right?.lace ?? page[26]) - (left?.lace ?? 0)
  return { trimmed, start: left?.frame, end: right?.frame ?? to }
}
function split(bank, zones, emit) {
  const pages = [],
    ends = []
  for (let i = 0; i < bank.length;) {
    if (bank.toString('ascii', i, i + 4) !== 'OggS' || bank[i + 5] & 1)
      throw Error('Unsupported Vorbis framing')
    let size = 27 + bank[i + 26]
    for (let j = 0; j < bank[i + 26]; j++) size += bank[i + 27 + j]
    pages.push(bank.subarray(i, i + size))
    ends.push(Number(bank.readBigInt64LE(i + 6)))
    i += size
  }
  if (ends[1] !== 0 || ends[2] <= 0) throw Error('Invalid Vorbis headers')
  return zones.map(([start, length], i) => {
    const first = ends.findIndex((end) => end > start)
    const last = ends.findIndex((end) => end >= start + length)
    if (first < 2 || last < first) throw Error('Invalid zone ' + i)
    const mode = pages[0][27 + pages[0][26] + 28]
    const blocks = [2 ** (mode & 15), 2 ** (mode >> 4)]
    const data = pages.slice(0, 2)
    let offset = ends[first - 1]
    for (let k = first; k <= last; k++) {
      const cut =
        k > 2 && (k === first || k === last)
          ? trimPage(pages[k], pages[k - 1], ends[k - 1], ends[k], start, start + length, blocks)
          : undefined
      if (cut?.start != null) offset = cut.start
      data.push(
        pageCopy(
          cut?.trimmed ?? pages[k],
          data.length,
          (cut?.end ?? ends[k]) - offset,
          k === last,
          cut?.start == null && k === first && first > 2 ? pages[k - 1] : null,
        ),
      )
    }
    emit(i, Buffer.concat(data))
    return [start - offset, length, start]
  })
}
// The shorter final Ogg page has different lacing, timestamps and CRC.
// Retain those bytes from the full file, omit the shared pages and packets.
function remainder(full, attack) {
  let same = 0
  while (same < attack.length && attack[same] === full[same]) same++
  const last = attack.lastIndexOf('OggS')
  const from = last + 27 + attack[last + 26]
  const to = full.indexOf(attack.subarray(from), same)
  const count = to < same ? 0 : attack.length - from
  const offset = count ? to : same
  const header = Buffer.alloc(16)
  ;[same, from, count, offset].forEach((v, i) => header.writeUInt32LE(v, i * 4))
  return Buffer.concat([header, full.subarray(same, offset), full.subarray(offset + count)])
}
export function sampleParts(target, read) {
  const manifest = {}
  const standard = JSON.parse(read('src/acoustic-catalog.ts').toString().split('export const catalog = ')[1])
  const catalog = [...standard, ...JSON.parse(read('src/articulations.json'))].map(({ id, zones }) => [
    id,
    zones.map((z) => z.slice(3, 5)),
  ])
  for (const [id, rows] of Object.entries(JSON.parse(read('src/recorded.json'))))
    catalog.push([id, rows.map((z) => z.slice(4, 6))])
  for (const [id, zones] of catalog) {
    const bank = read('dist/instruments/' + id + '.ogg')
    const hash = createHash('sha256')
      .update('v7')
      .update(bank)
      .update(JSON.stringify(zones))
      .digest('hex')
      .slice(0, 16)
    const dir = join(target, 'takes', hash)
    mkdirSync(dir, { recursive: true })
    // Independent, packet-aligned attacks from the same recordings. Retain
    // the exact bank URLs so previously cached full takes remain usable.
    const full = []
    const zonesFull = split(bank, zones, (slot, data) => {
      full.push(data)
      writeFileSync(join(dir, id + '-' + slot + '.ogg'), data)
    })
    const head = id === 'upright' ? 66150 : 61740
    const attacks = []
    const starts = split(
      bank,
      zones.map(([start, length]) => [start, Math.min(length, head + 2048)]),
      (slot, data) => {
        if (zones[slot][1] > head + 4096) {
          attacks[slot] = data
          writeFileSync(join(dir, id + '-' + slot + '-a2.ogg'), data)
          writeFileSync(join(dir, id + '-' + slot + '-r2.bin'), remainder(full[slot], data))
        }
      },
    )
    // A held chord often needs only the first part of the release.
    // Each stage reuses all complete packets already received.
    const mid = 119070
    const bodies = ['upright', 'feltkeys', 'pickedbass', 'doublebass', 'archtop'].includes(id)
      ? split(
          bank,
          zones.map(([start, n]) => [start, Math.min(n, mid + 2048)]),
          (slot, data) => {
            if (!attacks[slot] || zones[slot][1] <= mid + 4096) return
            writeFileSync(join(dir, id + '-' + slot + '-am3.bin'), remainder(data, attacks[slot]))
            writeFileSync(join(dir, id + '-' + slot + '-mf3.bin'), remainder(full[slot], data))
          },
        ).map(([offset], slot) => (attacks[slot] && zones[slot][1] > mid + 4096 ? offset : -1))
      : undefined
    // The first two Ogg pages (including the Vorbis codebooks) are
    // identical for all velocities in a bank. Send them once. Each
    // independently addressable body includes a packet of decoder guard.
    const contours =
      standard.some((b) => b.id === id) && id !== 'pizzicato'
        ? [0.32, 0.64, 0.72, 0.84, 1.08, 1.26, 1.42, 1.54, 1.71, 1.83, 2.01, 2.14, 2.55].map((t) =>
            Math.round(t * 44100),
          )
        : []
    const cuts = contours.filter((n) => zones.some((z) => n + 3072 < z[1]))
    // Byte budgets must reflect actual compressed packets, including
    // per-zone Vorbis padding. Share setup only on the first bank read.
    const sizes = full.map(() => [])
    let setup
    if (cuts.length) {
      const header = full[0].subarray(0, full[0].indexOf('OggS', full[0].indexOf('OggS', 4) + 4))
      setup = header.length
      writeFileSync(join(dir, id + '-v4.bin'), header)
      const previous = []
      for (const n of cuts) {
        const parts = split(
          bank,
          zones.map(([start, len]) => [start, Math.min(n + 1536, len)]),
          (slot, data) => {
            if (zones[slot][1] <= n + 3072) return
            if (!data.subarray(0, header.length).equals(header)) throw Error('Unexpected codec setup')
            const file = join(dir, id + '-' + slot + '-')
            sizes[slot].push(data.length - header.length)
            writeFileSync(file + 'p4-' + n + '.bin', data.subarray(header.length))
            if (previous[slot]) writeFileSync(file + 'd4-' + n + '.bin', remainder(data, previous[slot]))
            previous[slot] = data
          },
        )
        if (parts.some(([start], i) => start !== zonesFull[i][0])) throw Error('Inconsistent offset ' + id)
      }
      full.forEach(
        (data, i) =>
          previous[i] && writeFileSync(join(dir, id + '-' + i + '-d4-0.bin'), remainder(data, previous[i])),
      )
    }
    manifest[id] = {
      ...(cuts.length ? { cuts, setup, sizes: sizes.map((s, i) => [...s, full[i].length]) } : {}),
      ...(bodies?.some((x) => x >= 0) ? { mid, bodies } : {}),
      hash,
      zones: zonesFull,
      head,
      attacks: starts.map(([offset], slot) => (zones[slot][1] > head + 4096 ? offset : -1)),
    }
  }
  return manifest
}

// Split the shipped CC0 Vorbis recordings without re-encoding. Vorbis overlap
// needs one preceding packet at each cut. Keep whole pages at the trailing end.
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
    const offset = ends[first - 1]
    const data = pages.slice(0, 2)
    for (let k = first; k <= last; k++)
      data.push(
        pageCopy(
          pages[k],
          data.length,
          ends[k] - offset,
          k === last,
          k === first && first > 2 ? pages[first - 1] : null,
        ),
      )
    emit(i, Buffer.concat(data))
    return [start - offset, length, start]
  })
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
      .update('v1')
      .update(bank)
      .update(JSON.stringify(zones))
      .digest('hex')
      .slice(0, 16)
    const dir = join(target, 'takes', hash)
    mkdirSync(dir, { recursive: true })
    manifest[id] = {
      hash,
      zones: split(bank, zones, (slot, data) => writeFileSync(join(dir, id + '-' + slot + '.ogg'), data)),
    }
  }
  return manifest
}

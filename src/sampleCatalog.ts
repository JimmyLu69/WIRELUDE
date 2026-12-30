// Connected libraries are opt-in. Addresses and previews never enter the shared session.
export type SoundEntry = { name: string; tags: string; source: File | string }
const maxEntries = 4096
const maxSample = 64 * 1024 * 1024
function validateUrl(value: string, base?: URL) {
  const url = new URL(value, base)
  if (
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw Error('Use HTTPS or a local loopback library.')
  if (base && url.origin !== base.origin) throw Error('Keep audio files on the library origin.')
  return url
}
export function parseCatalog(data: unknown, address: string): SoundEntry[] {
  if (
    !data ||
    typeof data !== 'object' ||
    !('samples' in data) ||
    !Array.isArray(data.samples) ||
    data.samples.length > maxEntries
  )
    throw Error('Use a catalog with up to 4096 samples.')
  const base = validateUrl(address)
  return data.samples.map((item: unknown, index: number) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !('name' in item) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      !('url' in item) ||
      typeof item.url !== 'string' ||
      !item.url.trim()
    )
      throw Error('Invalid catalog entry ' + (index + 1))
    const tags = 'tags' in item ? item.tags : undefined
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every((s) => typeof s === 'string')))
      throw Error('Expected a list of tags.')
    return {
      name: item.name.trim().slice(0, 160),
      tags: (tags ?? []).join(' ').slice(0, 256),
      source: validateUrl(item.url, base).href,
    }
  })
}
export function findSounds(entries: SoundEntry[], text: string) {
  const norm = (s: string) =>
    s
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}+/gu, '')
  const tokens = norm(text.trim()).split(/\s+/)
  return entries.filter((item) => {
    const match = norm(item.name + ' ' + item.tags)
    return tokens.every((q) => match.includes(q))
  })
}
export function folderSounds(files: FileList) {
  const entries = Array.from(files).filter(
    (f) =>
      f.size &&
      f.size <= maxSample &&
      (/\.(wav|mp3|flac|ogg|m4a|aac|opus|webm|aiff?)$/i.test(f.name) || f.type.startsWith('audio/')),
  )
  if (entries.length > maxEntries) throw Error('Select a folder with up to 4096 samples.')
  return entries.map((source) => ({
    source,
    name: source.name,
    tags: source.webkitRelativePath.split('/').slice(0, -1).join(' '),
  }))
}
async function read(url: URL, max: number, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok || !response.body) throw Error('Library returned HTTP ' + response.status)
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let length = 0
  try {
    if (Number(response.headers.get('content-length')) > max) throw Error('File exceeds library size limit.')
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > max) throw Error('File exceeds library size limit.')
      chunks.push(value.slice())
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return new Blob(chunks, { type: response.headers.get('content-type') ?? '' })
}
export async function connectCatalog(address: string, signal: AbortSignal) {
  const url = validateUrl(address)
  const index = await read(url, 2 * 1024 * 1024, signal)
  return parseCatalog(JSON.parse(await index.text()), url.href)
}
export async function readSound(entry: SoundEntry, signal: AbortSignal) {
  return typeof entry.source === 'string' ? read(validateUrl(entry.source), maxSample, signal) : entry.source
}

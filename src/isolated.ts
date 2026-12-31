import catalog from './isolated.json'
import { inspectBank, installBank } from './voices-bank-files.ts'
import { wave } from './stemExport.ts'
export { catalog }
export type SetId = keyof typeof catalog
export async function isolated(id: SetId) {
  const embedded = document.getElementById('tone-' + id)?.textContent
  const bytes = embedded
    ? Uint8Array.from(atob(embedded), (c) => c.charCodeAt(0)).buffer
    : await (await fetch('/isolated/' + id + '.ogg')).arrayBuffer()
  const row = catalog[id]
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  if (hash !== row.hash) throw Error('Bank checksum mismatch')
  const src = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes)
  const files = row.zones.map(({ root, rr, at, frames }) => {
    const b = new AudioBuffer({ sampleRate: 48000, numberOfChannels: 2, length: frames })
    for (let j = 0; j < 2; j++) b.getChannelData(j).set(src.getChannelData(0).subarray(at, at + frames))
    return new File([wave(b, 0, 0, b.length, 'pcm24').file], id + '_' + root + '_rr' + rr + '.wav', {
      type: 'audio/wav',
    })
  })
  const pkg = await (await inspectBank(files)).load(0)
  // Correct each take with its measured fundamental before transposing.
  // Retain the recorded vibrato around that centre.
  for (const zone of pkg.map.zones) {
    const take = row.zones.find((t) => t.root === zone.root && t.rr === zone.order)
    if (take) zone.cents += Math.round((take.root - take.tuning) * 1000) / 10
  }
  pkg.map.name = id + ' · A440 · ' + row.license
  return installBank(pkg)
}

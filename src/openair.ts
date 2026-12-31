import { storeSample } from './samples.ts'
import { wave } from './stemExport.ts'
export const rooms = [
  ['Nashville • Balcony', 'Adam Townsell', 406],
  ['York • Central Hall', 'Alexander Vilkaitis, Ilias Antonopoulos, Joska De Langen, Xuan Liu', 435],
  ['Wheldrake Wood', 'www.openairlib.net', 1293],
  ['R1 • ORTF', 'Audiolab (University of York), Dr. Damian T. Murphy', 626],
] as const
const files = [
  [
    'https://raw.githubusercontent.com/usein-abilev/web-audio-fx/116b4e323734d129aab1c3c4c2a72ccf877c32af/static/impulse-responses/1st-baptist-nashville/1st_baptist_nashville_balcony.wav',
    '2fb3f2fb3ec5a9db2e27428b7fd96ed14b28688073390ac099b08d57828584c8',
  ],
  [
    'https://raw.githubusercontent.com/usein-abilev/web-audio-fx/116b4e323734d129aab1c3c4c2a72ccf877c32af/static/impulse-responses/central-hall-university-york/ir_centre_stalls.wav',
    '83d0feaac3604715073ea5def509403c0497eb76bed7ed19755f37b357c50272',
  ],
  [
    'https://raw.githubusercontent.com/usein-abilev/web-audio-fx/116b4e323734d129aab1c3c4c2a72ccf877c32af/static/impulse-responses/forest-in-wheldrakewood/S1R1_M30.wav',
    '4616f9f60d500a9aed57bae95392d837233c20a0c0ea6356d5b4c6ccc6357eaa',
  ],
  [
    'https://raw.githubusercontent.com/usein-abilev/web-audio-fx/116b4e323734d129aab1c3c4c2a72ccf877c32af/static/impulse-responses/r1-nuclear-reactor-hall/stereo/r1_ortf-48k.wav',
    '77a39d4ee15ee336624d078962045775005e9a488c8453e9f5fa4656a3467e2d',
  ],
]
import { york } from './york.ts'
export async function yorkImpulse(index: number, file?: Blob) {
  const room = york[index]
  const bytes = file
    ? await file.arrayBuffer()
    : await (
        await fetch('/room-ir/' + index, { redirect: 'error', signal: AbortSignal.timeout(25000) })
      ).arrayBuffer()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== room.hash) throw Error('Please import the original OpenAIR WAV · ' + room.name)
  const title = 'OpenAIR · University of York · ' + room.name
  if (room.format === 'stereo') return storeSample(title, new Blob([bytes], { type: 'audio/wav' }))
  const buffer = await new OfflineAudioContext(4, 1, 48000).decodeAudioData(bytes)
  const stereo = new AudioBuffer({ numberOfChannels: 2, length: buffer.length, sampleRate: 48000 })
  for (let c = 0; c < 2; c++) stereo.copyToChannel(buffer.getChannelData(0), c)
  return storeSample(title + ' · W 48k', wave(stereo, 0, 0, buffer.length, 'pcm24').file)
}
export async function installRoom(index: number) {
  const [url, expected] = files[index]
  const res = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw Error('OpenAIR HTTP ' + res.status)
  const bytes = await res.arrayBuffer()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== expected) throw Error('OpenAIR checksum mismatch')
  const [name, author, id] = rooms[index]
  const title = 'OpenAIR · ' + name + ' · ' + author + ' · CC BY 4.0 · ' + id
  // Central Hall is first-order B-format. Use its omnidirectional W channel.
  if (index === 1) {
    const b = await new OfflineAudioContext(4, 1, 48000).decodeAudioData(bytes)
    const stereo = new AudioBuffer({ sampleRate: 48000, numberOfChannels: 2, length: b.length })
    for (let c = 0; c < 2; c++) stereo.getChannelData(c).set(b.getChannelData(0))
    return storeSample(title + ' · W 48k', wave(stereo, 0, 0, b.length, 'pcm24').file)
  }
  return storeSample(title, new Blob([bytes], { type: 'audio/wav' }))
}

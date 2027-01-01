import {
  describeReference,
  referenceExcerpt,
  stereo,
  planar,
  type ReferenceRegion,
} from './reference-style.ts'
export type AnalysisRequest =
  | { id: string; region: ReferenceRegion; channels?: Float32Array[]; sampleRate?: number }
  | { id: string; drop: true }
export type Measurement = ReturnType<typeof describeReference>
export type Result =
  { measurement: Measurement; channels: Float32Array[]; sampleRate: number } | { error: string } | null

export class ReferenceCache {
  private files = new Map<string, { pcm: AudioBuffer; regions: Map<ReferenceRegion, Measurement> }>()
  constructor(private limit = 128 * 1024 * 1024) {}
  read(request: AnalysisRequest): Result {
    const { id } = request
    let file = this.files.get(id)
    this.files.delete(id)
    if ('drop' in request) return null
    if (request.channels && request.sampleRate) {
      const decoded = planar(request.channels, request.sampleRate)
      const pcm =
        decoded.numberOfChannels <= 2
          ? decoded
          : planar(stereo(decoded, 0, decoded.length), decoded.sampleRate)
      file = { pcm, regions: new Map() }
    }
    if (!file) return null
    this.files.set(id, file)
    let bytes = 0
    for (const [key, { pcm }] of [...this.files].reverse()) {
      bytes += pcm.numberOfChannels * pcm.length * 4
      if (bytes > this.limit) this.files.delete(key)
    }
    const { pcm, regions } = file
    const measurement =
      regions.get(request.region) ?? describeReference(pcm, request.region, regions.get('whole')?.profile)
    regions.set(request.region, measurement)
    const excerpt = referenceExcerpt(pcm, measurement)
    return {
      measurement,
      sampleRate: pcm.sampleRate,
      channels: Array.from({ length: excerpt.numberOfChannels }, (_, i) => excerpt.getChannelData(i).slice()),
    }
  }
}

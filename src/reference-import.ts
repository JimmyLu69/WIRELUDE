import { selectTakes } from './reference-selection.ts'
import AnalysisWorker from './reference-worker.ts?worker&inline'
import { ReferenceCache, type AnalysisRequest, type Result } from './reference-cache.ts'
import { fileLimit, regionBounds, type ReferenceRegion } from './reference-style.ts'

// Studio serializes uploads and range changes. Each instance owns its worker and its cache.
export class ReferenceImporter {
  private local = new ReferenceCache()
  private worker?: Worker
  private fallback = false
  private generation = 0
  private cancel?: () => void
  private ids = new WeakMap<File, string>()
  private async query(input: AnalysisRequest) {
    if (this.fallback) return this.local.read(input)
    try {
      const worker = (this.worker ??= new AnalysisWorker())
      if ('drop' in input) {
        worker.postMessage(input)
        return null
      }
      return await new Promise<Result>((resolve, reject) => {
        this.cancel = () => reject(Error('disposed'))
        worker.onmessage = ({ data }) => {
          this.cancel = undefined
          resolve(data)
        }
        worker.onerror = (e) => {
          e.preventDefault()
          reject(Error('worker'))
        }
        worker.postMessage(input, input.channels?.map((c) => c.buffer) ?? [])
      })
    } catch (e) {
      if (e instanceof Error && e.message === 'disposed') throw e
      this.worker?.terminate()
      this.fallback = true
      this.cancel = undefined
      return null
    }
  }
  async select(...input: Parameters<typeof selectTakes>) {
    if (this.fallback) return selectTakes(...input)
    try {
      const worker = (this.worker ??= new AnalysisWorker())
      return await new Promise<ReturnType<typeof selectTakes>>((resolve, reject) => {
        this.cancel = () => reject(Error('disposed'))
        worker.onmessage = ({ data }) => {
          this.cancel = undefined
          if (data.takes) resolve(data.takes)
          else reject(Error(data.error))
        }
        worker.onerror = (e) => {
          e.preventDefault()
          reject(Error('worker'))
        }
        worker.postMessage({ select: input })
      })
    } catch (e) {
      if (e instanceof Error && e.message === 'disposed') throw e
      this.cancel = undefined
      return selectTakes(...input)
    }
  }
  async analyze(file: File, region: ReferenceRegion = 'whole') {
    if (file.size > fileLimit) throw Error('large')
    const generation = this.generation
    const id = this.ids.get(file) ?? crypto.randomUUID()
    let result = this.ids.has(file) ? await this.query({ id, region }) : null
    if (!result) {
      const decoded = await new OfflineAudioContext(2, 1, 24000).decodeAudioData(await file.arrayBuffer())
      if (generation !== this.generation) throw Error('disposed')
      regionBounds(decoded.duration, region)
      const input = () => ({
        id,
        region,
        sampleRate: decoded.sampleRate,
        channels: Array.from({ length: decoded.numberOfChannels }, (_, i) =>
          decoded.getChannelData(i).slice(),
        ),
      })
      result = await this.query(input())
      if (!result) result = this.local.read(input())
    }
    if (!result || 'error' in result) {
      if (!this.ids.has(file)) await this.query({ id, drop: true })
      throw Error(result?.error ?? 'analysis')
    }
    this.ids.set(file, id)
    const { measurement, sampleRate, channels } = result
    const excerpt = new AudioBuffer({
      numberOfChannels: channels.length,
      length: channels[0].length,
      sampleRate,
    })
    channels.forEach((c, i) => excerpt.getChannelData(i).set(c))
    return { ...measurement, file, excerpt }
  }
  remove(file: File) {
    const id = this.ids.get(file)
    if (id) void this.query({ id, drop: true })
    this.ids.delete(file)
  }
  close() {
    this.generation++
    this.cancel?.()
    this.cancel = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.local = new ReferenceCache()
    this.ids = new WeakMap()
  }
}

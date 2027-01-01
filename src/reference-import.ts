import { intake } from './reference-early.ts'
import { directions } from './reference-sketch.ts'
import { selectTakes, type screen } from './reference-selection.ts'
import AnalysisWorker from './reference-worker.ts?worker&inline'
import { ReferenceCache, type AnalysisRequest, type Result } from './reference-cache.ts'
import { fileLimit, regionBounds, type ReferenceRegion } from './reference-style.ts'

// Studio serializes uploads and range changes. Each instance owns its worker and its cache.
export class ReferenceImporter {
  // Results are valid only for the untouched sketch and original input set.
  readonly checked = new WeakMap<object, ReturnType<typeof screen>>()
  private local = new ReferenceCache()
  private worker?: Worker
  private fallback = false
  private generation = 0
  private owners = new WeakMap<File, ReferenceImporter>()
  private children = new Set<ReferenceImporter>()
  async batch(files: File[]) {
    // Bound the extra memory. Large or compressed recordings are decoded in series.
    if (
      navigator.hardwareConcurrency < 4 ||
      this.children.size > 0 ||
      files.length < 2 ||
      files.length > 3 ||
      files.some((f) => !f.name.toLowerCase().endsWith('.wav') || f.size > 16 * 1024 * 1024)
    )
      return
    return Promise.allSettled(
      files.map(async (file, i) => {
        if (!i || this.children.size >= 2 || this.owners.has(file)) return this.analyze(file)
        const worker = new ReferenceImporter()
        this.children.add(worker)
        try {
          const analysis = await worker.analyze(file)
          if (!this.children.has(worker)) throw Error('disposed')
          this.owners.set(file, worker)
          return analysis
        } catch (e) {
          worker.close()
          this.children.delete(worker)
          throw e
        }
      }),
    )
  }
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
    const [style, bars, seed, guards, partial] = input
    let takes: ReturnType<typeof selectTakes> | undefined
    if (!this.fallback && bars >= 16 && guards.length && navigator.hardwareConcurrency >= 4) {
      // The same candidate pools run independently. If two winners
      // coincide, fall back to the ordered pass with exclusion enabled.
      const workers: Worker[] = []
      try {
        const cancel = new Promise<never>((_, reject) => {
          this.cancel = () => reject(Error('disposed'))
        })
        const jobs = directions.map(
          (direction) =>
            new Promise<ReturnType<typeof selectTakes>>((resolve, reject) => {
              const worker = new AnalysisWorker()
              workers.push(worker)
              worker.onmessage = ({ data }) => (data.takes ? resolve(data.takes) : reject(Error(data.error)))
              worker.onerror = (e) => {
                e.preventDefault()
                reject(Error('worker'))
              }
              worker.postMessage({ select: [style, bars, seed, guards, partial, direction] })
            }),
        )
        const matches = (await Promise.race([Promise.all(jobs), cancel])).flat()
        if (
          (partial || matches.length === directions.length) &&
          new Set(matches.map((t) => t.signature)).size === matches.length
        )
          takes = matches
      } catch (e) {
        if (e instanceof Error && e.message === 'disposed') throw e
      } finally {
        for (const worker of workers) worker.terminate()
        this.cancel = undefined
      }
    }
    takes ??= await this.serial(...input)
    for (const t of takes) {
      if (t.screened) this.checked.set(t, t.screened)
      delete t.screened
      delete t.signature
    }
    return takes
  }
  private async serial(...input: Parameters<typeof selectTakes>) {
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
  async analyze(
    file: File,
    region: ReferenceRegion = 'whole',
  ): Promise<import('./reference-cache.ts').Measurement & { file: File; excerpt: AudioBuffer }> {
    const owner = this.owners.get(file)
    if (owner) return owner.analyze(file, region)
    if (file.size > fileLimit) throw Error('large')
    const generation = this.generation
    const start = intake.pending.get(file)
    intake.pending.delete(file)
    const id = start?.id ?? this.ids.get(file) ?? crypto.randomUUID()
    let result = this.ids.has(file) ? await this.query({ id, region }) : null
    if (start) {
      if (!this.worker) this.worker = start.worker
      const analyzed = await start.work
      if (this.worker !== start.worker || !analyzed) {
        start.worker.terminate()
        if (this.worker === start.worker) this.worker = undefined
      }
      if (generation !== this.generation) throw Error('disposed')
      if (region === 'whole') result = analyzed
    }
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
    const owner = this.owners.get(file)
    if (owner) {
      owner.close()
      this.children.delete(owner)
      this.owners.delete(file)
      return
    }
    const id = this.ids.get(file)
    if (id) void this.query({ id, drop: true })
    this.ids.delete(file)
  }
  close() {
    this.generation++
    for (const child of this.children) child.close()
    this.children.clear()
    this.owners = new WeakMap()
    this.cancel?.()
    this.cancel = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.local = new ReferenceCache()
    this.ids = new WeakMap()
  }
}

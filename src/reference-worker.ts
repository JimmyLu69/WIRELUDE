import { ReferenceCache, type AnalysisRequest } from './reference-cache.ts'
import { selectTakes } from './reference-selection.ts'
const cache = new ReferenceCache()
self.onmessage = ({ data }: { data: AnalysisRequest | { select: Parameters<typeof selectTakes> } }) => {
  try {
    if ('select' in data) {
      self.postMessage({ takes: selectTakes(...data.select) })
      return
    }
    const result = cache.read(data)
    if ('drop' in data) return
    const transfer = result && 'channels' in result ? result.channels.map((c) => c.buffer) : []
    self.postMessage(result, { transfer })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'analysis' })
  }
}

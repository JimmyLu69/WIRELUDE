// The hashed paths come from the same build as the app. Never mix rows
// from different releases, even with a stale offline service worker.
type Catalog = { studio: [string, string][]; core: [string, string][] }
const loaded = new Map<string, Catalog>()
const assets: Record<string, string> =
  typeof document === 'undefined'
    ? {}
    : JSON.parse(document.getElementById('wl-languages')?.textContent ?? '{}')
export function prepareLanguage(code: string): Promise<boolean> | undefined {
  if (code === 'en' || loaded.has(code)) return
  const path = assets[code]
  if (!path) return Promise.resolve(false)
  return fetch(path, { signal: AbortSignal.timeout(9000) })
    .then(async (r) => {
      if (!r.ok) return false
      const data: Catalog = await r.json()
      if (!Array.isArray(data.studio) || !Array.isArray(data.core)) return false
      loaded.set(code, data)
      // The first page load predates service worker activation. Persist just
      // this dictionary when the matching build takes control.
      if ('serviceWorker' in navigator)
        void navigator.serviceWorker.ready
          .then((reg) => {
            reg.active?.postMessage({ language: path })
          })
          .catch(() => {})
      return true
    })
    .catch(() => false)
}
export function fillCatalog(code: string, _column: number, messages: Map<string, string>) {
  const catalog = loaded.get(code)
  if (!catalog) return
  for (const [source, target] of catalog.studio) {
    messages.set(source, target)
    messages.set(source.toLowerCase(), target)
  }
  for (const [source, target] of catalog.core) {
    const words = target.split('|')
    source.split('|').forEach((phrase, j) => messages.set(phrase.toLowerCase(), words[j]))
  }
}

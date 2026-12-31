// The public studio keeps just the small app shell offline. Samples load on demand.
// Deliberately exclude API calls, projects, shared URL fragments and release checks.
const cacheName = 'wirelude-web-' + '__BUILD__'
const shell = __SHELL__
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      await cache.addAll(shell.map((path) => new Request(path, { cache: 'reload' })))
      await self.skipWaiting()
    })(),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      const names = await caches.keys()
      await Promise.all(
        names.filter((n) => n.startsWith('wirelude-web-') && n !== cacheName).map((n) => caches.delete(n)),
      )
    })(),
  )
})
self.addEventListener('message', (e) => {
  if (e.data === 'wirelude-build') e.ports[0]?.postMessage('__BUILD__')
})
self.addEventListener('fetch', (event) => {
  const r = event.request,
    url = new URL(r.url)
  if (r.method !== 'GET' || url.origin !== self.location.origin || !shell.includes(url.pathname)) return
  event.respondWith(
    (async () => {
      const cached = await (await caches.open(cacheName)).match(url.pathname)
      if (r.mode === 'navigate') {
        try {
          const response = await fetch(r, { cache: 'no-store' })
          if (response.ok) return response
        } catch {}
      }
      return cached || fetch(r)
    })(),
  )
})

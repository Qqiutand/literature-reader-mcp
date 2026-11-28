const STATIC_CACHE = 'lr-static-v4'
const MEDIA_CACHE = 'lr-media-v2'

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(['/', '/favicon.svg?v=2', '/manifest.webmanifest']))
      .catch(() => {}),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('lr-') && k !== STATIC_CACHE && k !== MEDIA_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

function isImmutableStatic(url) {
  return (
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/favicon.svg' ||
    url.pathname === '/manifest.webmanifest'
  )
}

function isImmutableMedia(url, req) {
  if (req.method !== 'GET' || req.headers.has('range')) return false
  // Versioned covers, streamed PDF pages, PDF page metadata, content-addressed figures, and structured content
  if (url.pathname.endsWith('/cover') && url.searchParams.has('v')) return true
  if (/^\/api\/documents\/[^/]+\/pages\/\d+$/.test(url.pathname) && url.searchParams.has('h')) return true
  if (url.pathname.endsWith('/pdf-meta') && url.searchParams.has('h')) return true
  if (/^\/api\/documents\/[^/]+\/assets\/[a-f0-9]{64}$/.test(url.pathname)) return true
  if (url.pathname.endsWith('/content') && url.searchParams.has('v')) return true
  return false
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // 1. Cache-first for Vite hashed bundles, KaTeX fonts, and icons
  if (isImmutableStatic(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      }),
    )
    return
  }

  // 2. Cache-first for content-addressed covers, figures, and versioned structured blocks
  if (isImmutableMedia(url, req)) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      }),
    )
    return
  }

  // 3. Network-first with offline/tunnel fallback for HTML navigation
  if (req.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.ok) {
            const cache = await caches.open(STATIC_CACHE)
            cache.put('/', res.clone())
          }
          return res
        })
        .catch(async () => (await caches.match('/')) || Response.error()),
    )
  }
})

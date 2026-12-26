// Network first, cache as the offline fallback. The exchange rate API is
// cross-origin and is left alone: the app keeps the last rates in localStorage.
const CACHE = 'p2p-calculator-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    } catch (error) {
      const cached = await cache.match(request);
      if (cached) return cached;
      throw error;
    }
  })());
});

// The first visit loads its files before this worker is in control,
// so the page sends their URLs to be cached.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'CACHE_URLS') return;
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(event.data.urls)));
});

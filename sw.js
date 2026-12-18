importScripts('./js/sw-cache.js');

const CACHE = 'stalllaterne-33ac87c8a5';
const ASSETS = [
  './',
  './index.html',
  './css/app.css',
  './js/ui.js',
  './js/engine.js',
  './js/storage.js',
  './js/geo.js',
  './js/weather.js',
  './js/html.js',
  './js/sw-cache.js',
  './fonts/inter-latin.woff2',
  './fonts/fraunces-latin.woff2',
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
];

function isPrecached(request) {
  const href = new URL(request.url).href.split('#')[0].split('?')[0];
  return ASSETS.some((asset) => new URL(asset, self.location).href === href);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const asset of ASSETS) {
      const url = new URL(asset, self.location).href;
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error('Precache fehlgeschlagen: ' + asset);
      await cache.put(url, response);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.destination === 'serviceworker') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  const { respondFromCacheOrNetwork, NETWORK_RACE_MS } = self.StallCache;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return respondFromCacheOrNetwork({
      request: event.request,
      cache,
      fetchImpl: (request) => fetch(request),
      timeoutMs: NETWORK_RACE_MS,
      isNavigate: event.request.mode === 'navigate',
      waitUntil: (work) => event.waitUntil(work),
      canUpdateCache: (request) => !isPrecached(request),
    });
  })());
});

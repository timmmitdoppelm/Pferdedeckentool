importScripts('./js/sw-cache.js');

const CACHE = 'stalllaterne-v6';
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
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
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

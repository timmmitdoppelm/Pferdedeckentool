const NETWORK_RACE_MS = 3000;

async function matchCached(cache, request, isNavigate) {
  const direct = await cache.match(request, { ignoreSearch: true });
  if (direct) return direct;
  if (!isNavigate) return null;
  return (await cache.match('./index.html')) || (await cache.match('./')) || null;
}

function mayStore(request, canUpdateCache) {
  return typeof canUpdateCache === 'function' && canUpdateCache(request);
}

async function trimRuntimeCache(cache, canUpdateCache) {
  if (!cache || typeof cache.keys !== 'function' || typeof canUpdateCache !== 'function') return;
  const keys = await cache.keys();
  const extra = [];
  for (const request of keys) {
    if (canUpdateCache(request)) extra.push(request);
  }
  const overflow = extra.length - 24;
  if (overflow > 0) await Promise.all(extra.slice(0, overflow).map((request) => cache.delete(request)));
}

async function respondFromCacheOrNetwork({ request, cache, fetchImpl, timeoutMs, isNavigate, waitUntil, canUpdateCache }) {
  const cached = await matchCached(cache, request, isNavigate);
  if (cached && !mayStore(request, canUpdateCache)) return cached;

  let networkResponse = null;
  const network = Promise.resolve()
    .then(() => fetchImpl(request))
    .then((fresh) => {
      networkResponse = fresh;
      if (fresh && fresh.ok && mayStore(request, canUpdateCache)) {
        const stored = typeof fresh.clone === 'function' ? fresh.clone() : fresh;
        waitUntil(Promise.resolve(cache.put(request, stored)).then(() => trimRuntimeCache(cache, canUpdateCache)).catch(() => {}));
        return fresh;
      }
      return fresh && fresh.ok ? fresh : null;
    })
    .catch(() => null);

  if (cached) {
    waitUntil(network.catch(() => {}));
    return cached;
  }

  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const fresh = await Promise.race([network, deadline]);
    if (fresh) return fresh;
    if (networkResponse) return networkResponse;
    const fallback = isNavigate ? await matchCached(cache, './index.html', false) : null;
    if (fallback) return fallback;
    return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  } finally {
    clearTimeout(timer);
  }
}

globalThis.StallCache = { NETWORK_RACE_MS, respondFromCacheOrNetwork };

import { readFileSync } from 'node:fs';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const code = readFileSync(new URL('../js/sw-cache.js', import.meta.url), 'utf8');
new Function(code)();
const { respondFromCacheOrNetwork, NETWORK_RACE_MS } = globalThis.StallCache;

function memoryCache(entries) {
  const store = new Map(entries || []);
  return {
    store,
    async match(request) {
      const key = typeof request === 'string' ? request : request.url;
      return store.has(key) ? store.get(key) : undefined;
    },
    async put(request, response) {
      store.set(typeof request === 'string' ? request : request.url, response);
    },
  };
}

function ok(body) {
  return { ok: true, body, clone() { return ok(body); } };
}

check('Frist für eigene Dateien ist drei Sekunden', NETWORK_RACE_MS === 3000, String(NETWORK_RACE_MS));

{
  const cache = memoryCache([
    ['http://app/js/ui.js', ok('export { render }')],
    ['http://app/js/engine.js', ok('export function computeBlanketRecommendation() {}')],
  ]);
  let fetches = 0;
  const fetchImpl = () => {
    fetches += 1;
    return fetches === 1 ? Promise.resolve(ok('export { renderV2 }')) : Promise.reject(new Error('Netz weg'));
  };
  const ui = await respondFromCacheOrNetwork({
    request: { url: 'http://app/js/ui.js', mode: 'same-origin' },
    cache, fetchImpl, timeoutMs: 40, isNavigate: false, waitUntil: () => {}, canUpdateCache: () => false,
  });
  const engine = await respondFromCacheOrNetwork({
    request: { url: 'http://app/js/engine.js', mode: 'same-origin' },
    cache, fetchImpl, timeoutMs: 40, isNavigate: false, waitUntil: () => {}, canUpdateCache: () => false,
  });
  const stillPaired = ui.body.includes('render }') && engine.body.includes('computeBlanketRecommendation')
    && cache.store.get('http://app/js/ui.js').body.includes('render }')
    && cache.store.get('http://app/js/engine.js').body.includes('computeBlanketRecommendation');
  check('Halb fehlgeschlagenes Update lässt die App-Dateien zusammen', fetches === 0 && stillPaired, 'Abrufe ' + fetches);
}

{
  const cache = memoryCache([['http://app/extra.txt', ok('cached')]]);
  let finish;
  const fetchImpl = () => new Promise((resolve) => { finish = () => resolve(ok('fresh')); });
  const waits = [];
  const started = Date.now();
  const result = await respondFromCacheOrNetwork({
    request: { url: 'http://app/extra.txt', mode: 'same-origin' },
    cache, fetchImpl, timeoutMs: 40, isNavigate: false,
    waitUntil: (work) => waits.push(Promise.resolve(work)),
    canUpdateCache: () => true,
  });
  const elapsed = Date.now() - started;
  check('Lie-Fi liefert eine Nicht-App-Datei sofort aus dem Cache', result.body === 'cached' && elapsed < 40, result.body + ' nach ' + elapsed + ' ms');
  finish();
  await Promise.all(waits);
  await Promise.all(waits);
  check('Nur eine Nicht-App-Datei wird im Hintergrund ersetzt', cache.store.get('http://app/extra.txt').body === 'fresh', cache.store.get('http://app/extra.txt').body);
}

{
  const cache = memoryCache();
  const started = Date.now();
  const result = await respondFromCacheOrNetwork({
    request: { url: 'http://app/index.html', mode: 'navigate' },
    cache,
    fetchImpl: () => new Promise((resolve) => setTimeout(() => resolve(ok('only-net')), 80)),
    timeoutMs: 200,
    isNavigate: true,
    waitUntil: () => {},
  });
  check('Ohne Cache wartet die Seite auf das Netz', result.body === 'only-net' && Date.now() - started >= 70, result.body);
}

{
  const cache = memoryCache([['http://app/app.css', ok('old')]]);
  const waits = [];
  const started = Date.now();
  const result = await respondFromCacheOrNetwork({
    request: { url: 'http://app/app.css', mode: 'no-cors' },
    cache,
    fetchImpl: async () => ok('new'),
    timeoutMs: 500,
    isNavigate: false,
    waitUntil: (work) => waits.push(Promise.resolve(work)),
    canUpdateCache: () => true,
  });
  await Promise.all(waits);
  await Promise.all(waits);
  check('Schnelles Netz frischt den Cache auf, die Seite bleibt beim vorhandenen Stand', result.body === 'old' && cache.store.get('http://app/app.css').body === 'new' && Date.now() - started < 400, result.body);
}

{
  const cache = memoryCache([['./index.html', ok('shell')]]);
  const result = await respondFromCacheOrNetwork({
    request: { url: 'http://app/missing', mode: 'navigate' },
    cache,
    fetchImpl: async () => { throw new Error('offline'); },
    timeoutMs: 200,
    isNavigate: true,
    waitUntil: () => {},
  });
  check('Navigation ohne Treffer fällt auf index.html zurück', result.body === 'shell', result.body);
}

{
  const started = Date.now();
  const result = await respondFromCacheOrNetwork({
    request: { url: 'http://app/missing.js', mode: 'no-cors' },
    cache: memoryCache(),
    fetchImpl: () => new Promise(() => {}),
    timeoutMs: 40,
    isNavigate: false,
    waitUntil: () => {},
  });
  check('Ohne Cache endet ein hängender Abruf nach der Frist', result.status === 503 && Date.now() - started < 400, String(result.status));
}

if (failures.length) {
  console.error(failures.length + ' Netz-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Netz-Tests grün');

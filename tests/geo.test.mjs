import { searchLocation } from '../js/geo.js';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const nominatimHits = [];
globalThis.fetch = async (url) => {
  const href = String(url);
  if (href.includes('nominatim.openstreetmap.org')) {
    nominatimHits.push(Date.now());
    return { ok: true, json: async () => [{ lat: '49.14', lon: '9.21', display_name: 'Stall am Waldrand', name: 'Stall' }] };
  }
  if (href.includes('photon.komoot.io')) return { ok: true, json: async () => ({ features: [] }) };
  if (href.includes('geocoding-api.open-meteo.com')) return { ok: true, json: async () => ({ results: [] }) };
  throw new Error('unerwartete Adresse ' + href);
};

const first = await searchLocation('Stall Waldrand', { explicit: true });
const secondStarted = Date.now();
const second = await searchLocation('Stall Waldrand', { explicit: true });
const gap = nominatimHits.length >= 2 ? nominatimHits[1] - nominatimHits[0] : 0;
check('Eingabetaste findet den Stall über Nominatim', first.length === 1 && first[0].shortName === 'Stall' && second.length === 1, JSON.stringify(first[0]));
check('Nominatim lässt mindestens eine Sekunde zwischen zwei Anfragen', nominatimHits.length === 2 && gap >= 900 && Date.now() - secondStarted >= 900, nominatimHits.length + ' Anfragen, Abstand ' + gap + ' ms');

const quiet = nominatimHits.length;
let typingError = '';
try { await searchLocation('Stall Waldrand', { explicit: false }); }
catch (e) { typingError = e.message; }
check('Tippen fragt Nominatim nicht', nominatimHits.length === quiet && typingError.includes('keine Treffer'), typingError);

const burstStart = Date.now();
let burst = null;
for (let i = 0; i < 4; i++) {
  burst = searchLocation('Stall Waldrand ' + i, { explicit: true });
  if (i < 3) await new Promise((resolve) => setTimeout(resolve, 60));
}
await burst;
const lastBurst = nominatimHits.filter((at) => at >= burstStart).at(-1) || 0;
check('Abgebrochene Enter-Suche verlängert die Nominatim-Pause nicht', lastBurst > 0 && lastBurst - burstStart < 1800, (lastBurst - burstStart) + ' ms bis zur letzten Anfrage');

if (failures.length) {
  console.error(failures.length + ' Standort-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Standort-Tests grün');

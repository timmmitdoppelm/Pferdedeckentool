import { readFileSync } from 'node:fs';
import { COMPARISON_MODELS, fetchWithTimeout, loadHorsesWeather, locationGroupKey, parseMeteoTime, WeatherAPI, WeatherNormalizer } from '../js/weather.js';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const fixture = JSON.parse(readFileSync(new URL('./fixtures/open-meteo-berlin.json', import.meta.url), 'utf8'));
const normalized = WeatherNormalizer.normalizeOpenMeteo(fixture);
check('Fixture verwirft die Stunde ohne Temperatur', normalized.length === 2 && normalized.droppedHours === 1 && normalized[1].precipitationProbability === 0, JSON.stringify(normalized.map((p) => p.temperature)));

const atThree = parseMeteoTime('2026-12-18T03:00', 3600, 'Europe/Berlin');
const nights = WeatherNormalizer.findNights(fixture, 3, atThree);
const ongoing = parseMeteoTime('2026-12-17T16:26', 3600, 'Europe/Berlin');
check('Um 3 Uhr ist die laufende Nacht die erste', nights[0] && nights[0].sunset === ongoing, String(nights[0] && nights[0].sunset));

const beforeChange = parseMeteoTime('2027-03-28T01:30', 7200, 'Europe/Berlin');
const afterChange = parseMeteoTime('2027-03-28T03:30', 3600, 'Europe/Berlin');
check('Sommerzeitwechsel: 01:30 bleibt UTC+1', beforeChange === Date.parse('2027-03-28T01:30:00+01:00'), String(beforeChange));
check('Sommerzeitwechsel: 03:30 ist UTC+2, nicht der Offset der Serie', afterChange === Date.parse('2027-03-28T03:30:00+02:00') && afterChange !== Date.parse('2027-03-28T03:30:00+01:00'), String(afterChange));

const originalFetch = globalThis.fetch;
globalThis.fetch = () => new Promise(() => {});
const started = Date.now();
let timeoutMessage = '';
try {
  await fetchWithTimeout('https://example.invalid/forecast', 40);
} catch (e) {
  timeoutMessage = e.message;
}
globalThis.fetch = originalFetch;
check('Hängender Abruf endet mit Zeitüberschreitung', timeoutMessage === 'Zeitüberschreitung' && Date.now() - started < 1000, timeoutMessage + ' nach ' + (Date.now() - started) + ' ms');

let hungCalls = 0;
globalThis.fetch = () => {
  hungCalls += 1;
  return new Promise(() => {});
};
const hungStart = Date.now();
let forecastTimeout = '';
try {
  await WeatherAPI.getForecast(49.14, 9.21, 40);
} catch (e) {
  forecastTimeout = e.message;
}
check('Zeitüberschreitung bricht weitere Feldsätze ab', forecastTimeout === 'Zeitüberschreitung' && hungCalls === 1 && Date.now() - hungStart < 500, hungCalls + ' Abrufe, ' + forecastTimeout);

let httpCalls = 0;
const httpUrls = [];
globalThis.fetch = async (url) => {
  httpCalls += 1;
  httpUrls.push(String(url));
  return { ok: false, status: 500, headers: { get: () => '0' }, json: async () => ({ reason: 'Feld unbekannt' }) };
};
let httpMessage = '';
try {
  await WeatherAPI.getForecast(49.14, 9.21, 40);
} catch (e) {
  httpMessage = e.message;
}
globalThis.fetch = originalFetch;
check('Ein Serverfehler wiederholt nur denselben Abruf', httpCalls === 2 && httpUrls.every((url) => url.includes('icon_seamless')) && httpMessage.includes('Open-Meteo'), httpCalls + ' Abrufe, ' + httpMessage);

let netCalls = 0;
globalThis.fetch = async () => {
  netCalls += 1;
  throw new TypeError('Failed to fetch');
};
const netStarted = Date.now();
let netMessage = '';
try {
  await WeatherAPI.getForecast(49.14, 9.21, 40);
} catch (e) {
  netMessage = e.message;
}
globalThis.fetch = originalFetch;
check('Netzfehler wird einmal wiederholt, eine Zeitüberschreitung nicht', netCalls === 2 && netMessage === 'Failed to fetch' && Date.now() - netStarted >= 600 && Date.now() - netStarted < 2500, netCalls + ' Abrufe, ' + netMessage + ' nach ' + (Date.now() - netStarted) + ' ms');

let limitedCalls = 0;
globalThis.fetch = async () => {
  limitedCalls += 1;
  return { ok: false, status: 429, headers: { get: () => '0' }, json: async () => ({ reason: 'Zu viele Anfragen' }) };
};
let limitedMessage = '';
try {
  await WeatherAPI.getForecast(49.14, 9.21, 40);
} catch (e) {
  limitedMessage = e.message;
}
globalThis.fetch = originalFetch;
check('Rate-Limit fällt nicht auf weitere Feldsätze zurück', limitedCalls === 2 && limitedMessage.includes('Open-Meteo'), String(limitedCalls));

let badFieldCalls = 0;
globalThis.fetch = async (url) => {
  badFieldCalls += 1;
  if (String(url).includes('weather_code')) return { ok: false, status: 400, headers: { get: () => null }, json: async () => ({ reason: 'Feld unbekannt' }) };
  return { ok: true, headers: { get: () => null }, json: async () => fixture };
};
const reduced = await WeatherAPI.getForecast(49.14, 9.21, 40);
globalThis.fetch = originalFetch;
check('Nur ein unbekannter Feldsatz wechselt auf den reduzierten Abruf', badFieldCalls === 2 && reduced === fixture, String(badFieldCalls));

check('Nachbarstall teilt sich den Ort, ein entfernter Stall nicht', locationGroupKey(49.142, 9.211) === locationGroupKey(49.144, 9.214) && locationGroupKey(49.142, 9.211) !== locationGroupKey(49.16, 9.211), locationGroupKey(49.144, 9.214));
let sharedCalls = 0;
globalThis.fetch = async () => {
  sharedCalls += 1;
  return { ok: true, json: async () => fixture };
};
const barn = { latitude: 49.1427, longitude: 9.2109 };
const herd = [1, 2, 3, 4].map((n) => ({
  id: 'h' + n,
  housing: 'paddock',
  clipping: n === 1 ? 'full' : 'none',
  coat: 'normal',
  ageGroup: 'adult',
  bodyCondition: 'normal',
  sensitivity: 'normal',
  location: barn,
}));
herd.push({ ...herd[0], id: 'hfar', clipping: 'none', location: { latitude: 52.52, longitude: 13.405 } });
const shared = await loadHorsesWeather(herd);
globalThis.fetch = originalFetch;
check('Fünf Pferde an zwei Orten brauchen vier Abrufe', sharedCalls === 4 && shared.filter((item) => item.ok).length === 5, sharedCalls + ' Abrufe');
const broken = { ...herd[0], id: 'hboom' };
Object.defineProperty(broken, 'housing', { get() { throw new Error('kaputt'); } });
globalThis.fetch = async () => ({ ok: true, json: async () => fixture });
const isolated = await loadHorsesWeather([herd[0], broken]);
globalThis.fetch = originalFetch;
const intact = isolated.find((item) => item.id === 'h1');
const failedHorse = isolated.find((item) => item.id === 'hboom');
check('Ein defektes Pferd löscht nicht das Wetter des Nachbarpferds', intact && intact.ok && intact.cache && failedHorse && failedHorse.ok === false, JSON.stringify(isolated.map((item) => item.id + ':' + item.ok)));

check('Vergleich nutzt die Leitmodelle und nicht GFS', COMPARISON_MODELS.length >= 5 && COMPARISON_MODELS.includes('icon_d2') && COMPARISON_MODELS.includes('ecmwf_ifs') && COMPARISON_MODELS.includes('ecmwf_aifs025_single') && COMPARISON_MODELS.includes('meteofrance_arpege_europe') && COMPARISON_MODELS.includes('ukmo_global_deterministic_10km') && !COMPARISON_MODELS.includes('gfs_seamless'), COMPARISON_MODELS.join(','));
const spreadCalls = [];
globalThis.fetch = async (url) => {
  spreadCalls.push(String(url));
  return { ok: false, status: 400, json: async () => ({}) };
};
await WeatherAPI.getModelSpread(49.14, 9.21);
globalThis.fetch = originalFetch;
check('Fällt ein Leitmodell aus, bleibt ein kürzerer Vergleich', spreadCalls.length === 2 && spreadCalls[0].includes('icon_d2') && spreadCalls[0].includes('meteofrance_arpege_europe') && spreadCalls[1].includes('ecmwf_ifs') && !spreadCalls[1].includes('gfs_seamless'), String(spreadCalls.length));

if (failures.length) {
  console.error(failures.length + ' Wetter-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Wetter-Tests grün');

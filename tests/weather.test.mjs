import { readFileSync } from 'node:fs';
import { fetchWithTimeout, parseMeteoTime, WeatherAPI, WeatherNormalizer } from '../js/weather.js';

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
globalThis.fetch = async () => {
  httpCalls += 1;
  return { ok: false, status: 500, json: async () => ({ reason: 'Feld unbekannt' }) };
};
let httpMessage = '';
try {
  await WeatherAPI.getForecast(49.14, 9.21, 40);
} catch (e) {
  httpMessage = e.message;
}
globalThis.fetch = originalFetch;
check('Ein HTTP-Fehler probiert den reduzierten Feldsatz', httpCalls > 1 && httpMessage.includes('Open-Meteo'), httpCalls + ' Abrufe, ' + httpMessage);

if (failures.length) {
  console.error(failures.length + ' Wetter-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Wetter-Tests grün');

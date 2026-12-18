import { computeBlanketRecommendation, computeConfidence, interpolatePointAt, mapToBlanketRange, nextBlanketOffset, rainMultiplier, windMultiplierForHousing } from '../js/engine.js';
import { parseMeteoTime, WeatherNormalizer, forecastSearchParams } from '../js/weather.js';
import { AppStorage } from '../js/storage.js';

function h(hourOffset, temperature, windSpeed = 5, windGust = null, precipitation = 0, precipitationProbability = 0, humidity = 70) {
  return { t: hourOffset * 3600000, temperature, windSpeed, windGust: windGust ?? windSpeed, precipitation, precipitationProbability, humidity };
}
function baseHorse(overrides = {}) {
  return { clipping: 'none', coat: 'low', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal', ...overrides };
}

export function runCalculationTests() {
    const results = [];
    const assert = (name, cond, detail) => results.push({ name, pass: !!cond, detail });
    const sunset = 0, sunrise = 10 * 3600000;
    const t1 = computeBlanketRecommendation({ hourly: [h(0,12,5),h(3,10,5),h(6,9,5),h(10,8,5)], sunset, sunrise, housing: 'closed', horse: baseHorse() });
    assert('TEST 1: keine extreme Decke bei mildem Wetter + geschlossener Box', t1.blanket.range[1] <= 100, 'raw=' + t1.rawInsulation.toFixed(1));
    const t2 = computeBlanketRecommendation({ hourly: [h(0,10,20),h(3,8,20),h(6,7,20),h(10,6,20)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 2: leichte Decke plausibel', t2.blanket.range[1] > 0 && t2.blanket.range[1] <= 200, 'raw=' + t2.rawInsulation.toFixed(1));
    const t3 = computeBlanketRecommendation({ hourly: [h(0,8,30,30,1.5,80),h(5,8,30,30,1.5,80),h(10,8,30,30,1.5,80)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 3: Regen+Wind > Test 2', t3.rawInsulation > t2.rawInsulation, t2.rawInsulation.toFixed(1)+' vs '+t3.rawInsulation.toFixed(1));
    const t4c = computeBlanketRecommendation({ hourly: [h(0,7,25),h(5,7,25),h(10,7,25)], sunset, sunrise, housing: 'closed', horse: baseHorse() });
    const t4p = computeBlanketRecommendation({ hourly: [h(0,7,25),h(5,7,25),h(10,7,25)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 4: geschlossene Box < Paddockbox bei Wind', t4c.rawInsulation < t4p.rawInsulation, t4c.rawInsulation.toFixed(1)+' vs '+t4p.rawInsulation.toFixed(1));
    const t5 = computeBlanketRecommendation({ hourly: [h(0,5,25,25,2,90),h(5,5,25,25,2,90),h(10,5,25,25,2,90)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 5: kälter+nass > Test 4 Paddock', t5.rawInsulation > t4p.rawInsulation, t4p.rawInsulation.toFixed(1)+' vs '+t5.rawInsulation.toFixed(1));
    const t6 = computeBlanketRecommendation({ hourly: [h(0,10,8),h(4,10,8),h(4.75,6,8),h(5.25,6,8),h(6,9,8),h(10,9,8)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 6: kurze Kältespitze löst nicht dickste Decke aus', t6.blanket.range[1] < 250, 'raw=' + t6.rawInsulation.toFixed(1));
    const t7 = computeBlanketRecommendation({ hourly: [h(0,7,25),h(5,7,25),h(10,7,25)], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST 7: ganze Nacht kalt+windig > kurze Spitze', t7.rawInsulation > t6.rawInsulation, t6.rawInsulation.toFixed(1)+' vs '+t7.rawInsulation.toFixed(1));
    const isoHorse = baseHorse({ coat: 'normal' });
    const rSpike = computeBlanketRecommendation({ hourly: [h(0,11,10),h(3,11,10),h(3.75,4,10),h(4.5,4,10),h(5,11,10),h(10,11,10)], sunset, sunrise, housing: 'paddock', horse: isoHorse });
    const rSustained = computeBlanketRecommendation({ hourly: [h(0,11,10),h(3,11,10),h(3,4,10),h(5,4,10),h(5,11,10),h(10,11,10)], sunset, sunrise, housing: 'paddock', horse: isoHorse });
    assert('TEST I: 45-Min-Spitze deutlich < echte 2h-Kälteperiode', rSpike.rawInsulation < rSustained.rawInsulation * 0.7, rSpike.rawInsulation.toFixed(1)+' vs '+rSustained.rawInsulation.toFixed(1));
    const rDiluted = computeBlanketRecommendation({ hourly: [h(0,20,10),h(2,20,10),h(2,4,10),h(4,4,10),h(4,20,10),h(10,20,10)], sunset, sunrise, housing: 'paddock', horse: isoHorse });
    assert('TEST J: 2h-Kälteperiode schlägt durch, auch bei mildem Umfeld (20°C)', rDiluted.rawInsulation >= rSustained.rawInsulation * 0.95, rDiluted.rawInsulation.toFixed(1)+' vs '+rSustained.rawInsulation.toFixed(1));
    const near = mapToBlanketRange(102, 'high');
    assert('TEST K: hohe Konfidenz nahe an der Stufe bleibt eine Zahl', near.point === 100, JSON.stringify(near));
    const mid = mapToBlanketRange(124, 'high');
    assert('TEST L: klare Nacht nennt auch zwischen zwei Stufen eine Decke', mid.point === 100 && mid.range[0] === 100 && mid.range[1] === 100, JSON.stringify(mid));
    const closerUpper = mapToBlanketRange(140, 'medium');
    assert('TEST L2: mittlere Konfidenz nennt die nähere Decke', closerUpper.point === 150, JSON.stringify(closerUpper));
    const unsure = mapToBlanketRange(125, 'low');
    assert('TEST M: nur eine unklare Nacht zwischen zwei Decken bleibt eine Spanne', unsure.point === null && unsure.range[0] === 100 && unsure.range[1] === 150, JSON.stringify(unsure));
    const unsureNear = mapToBlanketRange(108, 'low');
    assert('TEST M2: nahe an einer Stufe bleibt es auch bei niedriger Konfidenz eine Zahl', unsureNear.point === 100, JSON.stringify(unsureNear));
    const dryStill = computeBlanketRecommendation({ hourly: [h(0,2,0,0,0,0,70),h(5,2,0,0,0,0,70),h(10,2,0,0,0,0,70)], sunset, sunrise, housing: 'paddock', horse: baseHorse({ coat: 'normal' }) });
    const wetStill = computeBlanketRecommendation({ hourly: [h(0,2,0,0,3,100,70),h(5,2,0,0,3,100,70),h(10,2,0,0,3,100,70)], sunset, sunrise, housing: 'paddock', horse: baseHorse({ coat: 'normal' }) });
    assert('TEST N: Regen bei Windstille erhöht die Grammzahl', wetStill.rawInsulation > dryStill.rawInsulation + 10, dryStill.rawInsulation.toFixed(1)+' vs '+wetStill.rawInsulation.toFixed(1));
    const bodyBase = baseHorse({ coat: 'normal', bodyCondition: 'normal' });
    const bodyRobust = baseHorse({ coat: 'normal', bodyCondition: 'robust' });
    const coldHours = [h(0,4,8),h(5,4,8),h(10,4,8)];
    const asNormal = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'paddock', horse: bodyBase });
    const asRobust = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'paddock', horse: bodyRobust });
    assert('TEST O: kräftiger Körperzustand senkt die Grammzahl gegenüber normal', asRobust.rawInsulation < asNormal.rawInsulation - 10, asNormal.rawInsulation.toFixed(1)+' vs '+asRobust.rawInsulation.toFixed(1));
    const mildThenCold = [h(0,18,8),h(2,18,8),h(3,2,8),h(7,2,8),h(8,18,8),h(10,18,8)];
    const unclipped = computeBlanketRecommendation({ hourly: mildThenCold, sunset, sunrise, housing: 'paddock', horse: baseHorse({ coat: 'normal', clipping: 'none' }) });
    const clipped = computeBlanketRecommendation({ hourly: mildThenCold, sunset, sunrise, housing: 'paddock', horse: baseHorse({ coat: 'normal', clipping: 'full' }) });
    assert('TEST P: Schur-Zuschlag folgt der kalten Phase, nicht nur dem Nachtmittel', clipped.rawInsulation - unclipped.rawInsulation >= 40, (clipped.rawInsulation - unclipped.rawInsulation).toFixed(1));
    const lowConf = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'closed', horse: bodyBase, modelSpreadDegrees: 10, forecastDays: 3 });
    assert('TEST Q: niedrige Konfidenz springt nicht auf eine dritte Deckenstufe', lowConf.confidence.level === 'low' && lowConf.blanket.range[1] - lowConf.blanket.range[0] <= 50, lowConf.confidence.level+' '+JSON.stringify(lowConf.blanket));
    const openWind = computeBlanketRecommendation({ hourly: [h(0,7,25),h(5,7,25),h(10,7,25)], sunset, sunrise, housing: 'open', horse: bodyBase });
    const paddockWind = computeBlanketRecommendation({ hourly: [h(0,7,25),h(5,7,25),h(10,7,25)], sunset, sunrise, housing: 'paddock', horse: bodyBase });
    assert('TEST R: Offen/Weide gewichtet Wind stärker als die Paddockbox', openWind.rawInsulation > paddockWind.rawInsulation, paddockWind.rawInsulation.toFixed(1)+' vs '+openWind.rawInsulation.toFixed(1));
    const withOffset = baseHorse({ coat: 'normal', blanketOffset: 25 });
    const noOffset = baseHorse({ coat: 'normal', blanketOffset: 0 });
    const offA = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'paddock', horse: noOffset });
    const offB = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'paddock', horse: withOffset });
    assert('TEST U: persönlicher Offset hebt nur dieses Pferd an', offB.rawInsulation === offA.rawInsulation + 25, offA.rawInsulation.toFixed(1)+' vs '+offB.rawInsulation.toFixed(1));
    assert('TEST V: fehlende Regenwahrscheinlichkeit zählt nicht als 0 %', rainMultiplier(3, null) > rainMultiplier(3, 0), rainMultiplier(3, null).toFixed(2)+' vs '+rainMultiplier(3, 0).toFixed(2));
    const berlin = parseMeteoTime('2026-01-15T18:00', 3600);
    assert('TEST S: Stallzeit mit Offset ist kein UTC-Zeitstempel', berlin === Date.parse('2026-01-15T18:00+01:00') && berlin !== Date.parse('2026-01-15T18:00Z'), String(berlin));
    assert('TEST T: Speicherschlüssel bleiben stabil', AppStorage.KEYS.horses === 'pd_horses' && AppStorage.KEYS.selected === 'pd_selectedHorseId' && AppStorage.KEYS.settings === 'pd_settings' && AppStorage.KEYS.weatherCache === 'pd_weatherCache', JSON.stringify(AppStorage.KEYS));
    const normalized = WeatherNormalizer.normalizeOpenMeteo({ utc_offset_seconds: 0, hourly: { time: ['2026-01-15T00:00','2026-01-15T01:00','2026-01-15T02:00'], temperature_2m: [1, null, 3], precipitation: [0, 1, 0], precipitation_probability: [null, 10, 0], wind_speed_10m: [5, 5, 5] } });
    assert('TEST W: fehlende Temperatur wird verworfen, 0 % Regen bleibt 0', normalized.length === 2 && normalized[1].precipitationProbability === 0 && normalized.droppedHours === 1, JSON.stringify(normalized.map(p => p.temperature)));
    const nulled = computeBlanketRecommendation({ hourly: [{ t: 0, temperature: null }, { t: 3600000, temperature: null }], sunset, sunrise, housing: 'paddock', horse: baseHorse() });
    assert('TEST X: null-Temperatur wird nicht zu 0 °C und nicht zu einer Grammzahl', nulled.curve.min === null && nulled.blanket.point === null && nulled.confidence.level === 'low', JSON.stringify({ min: nulled.curve.min, blanket: nulled.blanket }));
    assert('TEST Y: Vorhersage holt die laufende Nacht mit past_days=1', forecastSearchParams(49.14, 9.21, 'temperature_2m', 'icon_seamless').get('past_days') === '1', forecastSearchParams(49.14, 9.21, 'temperature_2m', 'icon_seamless').toString());
    const mem = {};
    globalThis.localStorage = {
      fail: false,
      getItem(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
      setItem(k, v) { if (this.fail) throw new Error('quota'); mem[k] = String(v); },
    };
    assert('TEST Z: Speichern meldet Erfolg', AppStorage.saveHorses([{ id: 'h1', name: 'Luna', coat: 'low' }]) === true, 'save');
    localStorage.fail = true;
    const blocked = AppStorage.saveHorses([{ id: 'h1', name: 'Weg' }]);
    localStorage.fail = false;
    assert('TEST AA: voller Speicher liefert false und behält Luna', blocked === false && AppStorage.getHorses()[0].name === 'Luna', JSON.stringify(AppStorage.getHorses()));
    const validNino = { id: 'h2', name: 'Nino', housing: 'paddock', clipping: 'none', coat: 'high', ageGroup: 'senior', bodyCondition: 'normal', sensitivity: 'normal' };
    const imported = AppStorage.importBundle({ app: 'stalllaterne', version: 1, horses: [validNino] });
    const names = AppStorage.getHorses().map((h) => h.name).sort().join(',');
    assert('TEST AB: Import ergänzt und löscht kein vorhandenes Pferd', imported.ok === true && names === 'Luna,Nino', names);
    const rejected = AppStorage.importBundle({ app: 'andere', horses: [] });
    assert('TEST AC: ungültiger Import schreibt nicht', rejected.ok === false && AppStorage.getHorses().length === 2, rejected.message);
    const warmHours = [h(0, 18, 5), h(5, 18, 5), h(10, 18, 5)];
    const warmBase = baseHorse({ coat: 'normal' });
    const warm0 = computeBlanketRecommendation({ hourly: warmHours, sunset, sunrise, housing: 'paddock', horse: { ...warmBase, blanketOffset: 0 } });
    const warm100 = computeBlanketRecommendation({ hourly: warmHours, sunset, sunrise, housing: 'paddock', horse: { ...warmBase, blanketOffset: 100 } });
    assert('TEST AD: persönlicher Offset wirkt bei 18 °C nicht', warm100.rawInsulation === warm0.rawInsulation && warm100.blanket.point !== 100, warm0.rawInsulation.toFixed(1) + ' vs ' + warm100.rawInsulation.toFixed(1));
    const frostHours = [];
    for (let hr = -2; hr <= 11; hr++) frostHours.push(h(hr, -7, 5));
    const frost = computeBlanketRecommendation({ hourly: frostHours, sunset, sunrise, housing: 'closed', horse: baseHorse({ coat: 'normal' }) });
    assert('TEST AE: Frost um −7 °C ist keine ungewöhnliche Lage und bleibt hohe Konfidenz', frost.confidence.level === 'high' && !frost.warnings.some((w) => /ungewöhnlich|Unsicherheit/.test(w)), frost.confidence.level + ' ' + frost.warnings.join(' | '));
    const severeHours = frostHours.map((p) => ({ ...p, temperature: -16 }));
    const severe = computeBlanketRecommendation({ hourly: severeHours, sunset, sunrise, housing: 'closed', horse: baseHorse({ coat: 'normal' }) });
    assert('TEST AF: erst unter −15 °C gibt es einen Frosthinweis ohne Unsicherheitsabzug', severe.warnings.some((w) => w.includes('strenger Frost')) && !severe.warnings.some((w) => w.includes('Unsicherheit')) && severe.confidence.level === 'high', severe.warnings.join(' | ') + ' ' + severe.confidence.level);
    const gap = interpolatePointAt([
      { t: 0, temperature: 5, windSpeed: 5, windGust: 5, precipitation: 1, precipitationProbability: null, humidity: 70 },
      { t: 3600000, temperature: 4, windSpeed: 5, windGust: 5, precipitation: 1, precipitationProbability: null, humidity: 70 },
    ], 1800000);
    assert('TEST AG: fehlende Regenwahrscheinlichkeit wird beim Interpolieren nicht zu 0', gap.precipitationProbability === null, String(gap.precipitationProbability));
    const explained = computeConfidence({ missingHours: 9, modelSpreadDegrees: 4, forecastDays: 2, isExtreme: false });
    assert('TEST AH: niedrige Konfidenz nennt den Grund', explained.level !== 'high' && explained.reasons.some((r) => r.includes('fehlen')) && explained.reasons.some((r) => r.includes('Wettermodelle')), explained.level + ' ' + explained.reasons.join(' / '));
    const sparse = [h(0, 2, 5), h(10, 1, 5)];
    const unreliableNight = computeBlanketRecommendation({ hourly: sparse, sunset, sunrise, housing: 'paddock', horse: baseHorse(), unreliable: true });
    assert('TEST AI: zu wenige Stunden bleiben auch nach Neuberechnung als Hinweis', unreliableNight.warnings.some((w) => w.includes('Zu wenige')) && unreliableNight.confidence.level === 'low', unreliableNight.warnings.join(' | '));
    assert('TEST AJ: Passend behält den Offset, Zurücksetzen löscht ihn', nextBlanketOffset(50, 'fit') === 50 && nextBlanketOffset(50, 'too-cold') === 75 && nextBlanketOffset(50, 'too-warm') === 25 && nextBlanketOffset(50, 'reset') === 0, '');
    const legacy = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: undefined, horse: { clipping: 'none', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal' } });
    assert('TEST AK: Profil ohne neue Felder bleibt berechenbar', Number.isFinite(legacy.rawInsulation) && legacy.blanket && !('blanketOffset' in { clipping: 'none' }), legacy.rawInsulation.toFixed(1));
    assert('TEST AL: unbekannte Haltung rechnet mit der Paddockbox weiter', windMultiplierForHousing('closd') === windMultiplierForHousing('paddock'));
    const missingHorse = computeBlanketRecommendation({ hourly: coldHours, sunset, sunrise, housing: 'paddock', horse: null });
    assert('TEST AM: fehlendes Pferd bleibt eine endliche Empfehlung', Number.isFinite(missingHorse.rawInsulation), String(missingHorse.rawInsulation));
    let pass = 0;
    results.forEach(r => { console.log('[' + (r.pass ? 'PASS' : 'FAIL') + '] ' + r.name + ' — ' + r.detail); if (r.pass) pass++; });
    console.log(pass + '/' + results.length + ' Tests bestanden.');
    return results;
  }

const results = runCalculationTests();
const failed = results.filter((r) => !r.pass);
if (failed.length) {
  console.error(failed.length + ' Engine-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Engine-Tests grün: ' + results.length);

import { AppStorage, sanitizeImportedHorse } from '../js/storage.js';
import { escapeHtml } from '../js/html.js';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const mem = {};
globalThis.localStorage = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
  setItem(k, v) { mem[k] = String(v); },
};

const luna = {
  id: 'h_luna', name: 'Luna', housing: 'paddock', clipping: 'none', coat: 'low',
  ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal',
  location: { latitude: 49.14, longitude: 9.21, displayName: 'Stall', shortName: 'Stall' },
};
AppStorage.saveHorses([luna]);

const attack = 'a" autofocus onfocus="alert(1)';
const escaped = escapeHtml(attack);
check('Anführungszeichen werden für Attribute escaped', escaped.includes('&quot;') && !escaped.includes('"'), escaped);
check('Präparierte ID ist ungültig', sanitizeImportedHorse({ ...luna, id: attack }) === null);

const badHousing = AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: [{ ...luna, id: 'h_bad', name: 'Orbit', housing: 'weltraum' }],
});
check('Ungültige Haltungsform wird nicht übernommen', badHousing.ok === false && AppStorage.getHorses().length === 1 && AppStorage.getHorses()[0].name === 'Luna', badHousing.message);

const badCoords = AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: [{ ...luna, id: 'h_coords', name: 'Kurs', location: { latitude: 'abc', longitude: 9 } }],
});
check('Koordinaten aus Text werden abgewiesen', badCoords.ok === false && !AppStorage.getHorses().some((h) => h.name === 'Kurs'));

const mixed = AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: [
    { ...luna, id: attack, name: 'Skript' },
    { ...luna, id: 'h_nino', name: 'Nino', coat: 'high' },
  ],
});
const names = AppStorage.getHorses().map((h) => h.name).sort().join(',');
check('Gültige Profile kommen an, ungültige nicht', mixed.ok === true && mixed.skipped === 1 && names === 'Luna,Nino', names + ' skipped ' + mixed.skipped);
check('Importierte Pferde tragen keine fremden Felder', AppStorage.getHorses().every((h) => !('onfocus' in h)));

const before = JSON.stringify(AppStorage.getHorses());
AppStorage.getHorses();
check('Lesen schreibt die vorhandenen Profile nicht um', JSON.stringify(AppStorage.getHorses()) === before);

const legacy = AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: [{
    id: 'h_alma', name: 'Alma', housing: 'paddock', clipping: 'none', coat: 'low',
    ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal',
    notes: 'Mag keine nassen Decken',
    location: { latitude: 49.1427, longitude: 9.2109, displayName: 'Stall am Waldrand', shortName: 'Stall' },
    createdAt: '2026-10-04T08:00:00.000Z',
  }],
});
const alma = AppStorage.getHorses().find((h) => h.id === 'h_alma');
check('Älteres Profil ohne Offset wird übernommen und behält Fell und Notiz', legacy.ok === true && alma && alma.coat === 'low' && alma.notes === 'Mag keine nassen Decken' && alma.blanketOffset == null, JSON.stringify(alma && { coat: alma.coat, notes: alma.notes, offset: alma.blanketOffset }));

AppStorage.saveHorses(AppStorage.getHorses().map((h) => h.id === 'h_alma' ? { ...h, blanketOffset: 25 } : h));
AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: [{ id: 'h_alma', name: 'Alma', housing: 'paddock', clipping: 'none', coat: 'low', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal', notes: 'Mag keine nassen Decken' }],
});
const almaAgain = AppStorage.getHorses().find((h) => h.id === 'h_alma');
check('Import ohne Offset-Feld löscht eine bestehende Anpassung nicht', almaAgain.blanketOffset === 25 && almaAgain.coat === 'low', String(almaAgain.blanketOffset));

if (failures.length) {
  console.error(failures.length + ' Speicher-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Speicher-Tests grün');

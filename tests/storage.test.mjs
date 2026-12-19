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

const storedBeforeCorrupt = mem.pd_horses;
mem.pd_horses = '{}';
const recovered = AppStorage.getHorses();
check('Kein Array im Speicher legt die Liste nicht lahm', Array.isArray(recovered) && recovered.length === 0 && mem.pd_horses === '{}' && mem.pd_horses_backup === '{}', JSON.stringify(recovered));
mem.pd_horses = storedBeforeCorrupt;
delete mem.pd_horses_backup;
AppStorage.getHorses();

mem.pd_horses = JSON.stringify([null, luna, null]);
const withoutNulls = AppStorage.getHorses();
check('Null-Einträge fallen aus der Liste, der Speicher bleibt bis zum Speichern', withoutNulls.length === 1 && withoutNulls[0].name === 'Luna' && mem.pd_horses.includes('null'), String(withoutNulls.length));
mem.pd_horses = storedBeforeCorrupt;
AppStorage.getHorses();

AppStorage.saveHorses([luna]);
AppStorage.getHorses();
mem.pd_horses = JSON.stringify([luna, { ...luna, id: 'h_tab', name: 'Nino' }]);
AppStorage.saveHorses([{ ...luna, name: 'Luna neu' }]);
const mergedNames = AppStorage.getHorses().map((h) => h.name).sort().join(',');
check('Ein anderer Tab behält ein neu angelegtes Pferd', mergedNames === 'Luna neu,Nino', mergedNames);

const nino = { ...luna, id: 'h_nino', name: 'Nino' };
AppStorage.saveHorses([luna, nino]);
AppStorage.getHorses();
mem.pd_horses = JSON.stringify([luna]);
AppStorage.saveHorses([luna, nino]);
check('Unverändertes Pferd bleibt gelöscht, wenn ein anderer Tab es entfernt hat', AppStorage.getHorses().map((h) => h.name).join(',') === 'Luna', AppStorage.getHorses().map((h) => h.name).join(','));

AppStorage.saveHorses([luna]);
AppStorage.getHorses();
mem.pd_horses = JSON.stringify([{ ...luna, name: 'Luna vom anderen Tab', notes: 'frisch' }]);
AppStorage.saveHorses([luna]);
const keptEdit = AppStorage.getHorses()[0];
check('Unverändertes Pferd behält die Änderung des anderen Tabs', keptEdit && keptEdit.name === 'Luna vom anderen Tab' && keptEdit.notes === 'frisch', JSON.stringify(keptEdit && { name: keptEdit.name, notes: keptEdit.notes }));

AppStorage.saveHorses([luna, nino]);
AppStorage.getHorses();
mem.pd_horses = JSON.stringify([{ ...luna, notes: 'von nebenan' }]);
AppStorage.saveHorses([{ ...luna, name: 'Luna hier' }, nino]);
const afterLocalEdit = AppStorage.getHorses().map((h) => h.name).join(',');
check('Eigene Änderung bleibt, die fremde Löschung auch', afterLocalEdit === 'Luna hier', afterLocalEdit);

AppStorage.saveHorses([luna, nino]);
AppStorage.getHorses();
AppStorage.saveHorses([luna]);
check('Dieser Tab kann ein Pferd weiter selbst löschen', AppStorage.getHorses().map((h) => h.name).join(',') === 'Luna', AppStorage.getHorses().map((h) => h.name).join(','));

mem.pd_weatherCache = 'null';
check('Wettercache „null“ fällt auf ein leeres Objekt zurück', Object.keys(AppStorage.getWeatherCache()).length === 0);
mem.pd_settings = JSON.stringify({ autoRefresh: true, intervalMinutes: 5 });
check('Intervall aus dem Speicher bleibt zwischen 10 und 180 Minuten', AppStorage.getSettings().intervalMinutes === 10, String(AppStorage.getSettings().intervalMinutes));
const tooMany = AppStorage.importBundle({
  app: 'stalllaterne', version: 1,
  horses: Array.from({ length: 201 }, (_, i) => ({ ...luna, id: 'h' + i, name: 'Pferd ' + i })),
});
check('Mehr als 200 Profile werden nicht importiert', tooMany.ok === false && !AppStorage.getHorses().some((h) => h.name === 'Pferd 0'), tooMany.message);

if (failures.length) {
  console.error(failures.length + ' Speicher-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Speicher-Tests grün');

// Browser checks for Stalllaterne. Run from the repo root:
//   NODE_PATH=/tmp/pw-test/node_modules node tests/ui.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

let stall = false;
let longCache = false;
const overrides = new Map();
function cacheHeader(rel) {
  if (!longCache || rel === '/sw.js') return 'no-store';
  return 'max-age=600';
}
const server = createServer((req, res) => {
  if (stall) return;
  let path;
  try { path = decodeURIComponent((req.url || '/').split('?')[0]); }
  catch { res.writeHead(400); res.end(); return; }
  const rel = path === '/' ? '/index.html' : path;
  if (overrides.has(rel)) {
    const body = overrides.get(rel);
    const ext = rel.slice(rel.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': types[ext] || 'text/plain; charset=utf-8', 'cache-control': cacheHeader(rel) });
    res.end(body);
    return;
  }
  if (rel.includes('..')) { res.writeHead(400); res.end(); return; }
  const file = new URL('.' + rel, root);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  const ext = rel.slice(rel.lastIndexOf('.'));
  res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream', 'cache-control': cacheHeader(rel) });
  res.end(readFileSync(file));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

const luna = {
  id: 'h_luna',
  name: 'Luna',
  housing: 'paddock',
  clipping: 'none',
  coat: 'low',
  ageGroup: 'adult',
  bodyCondition: 'normal',
  sensitivity: 'normal',
  notes: 'Mag keine nassen Decken',
  location: { latitude: 49.1427, longitude: 9.2109, displayName: 'Stall am Waldrand', shortName: 'Stall' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const nino = { ...luna, id: 'h_nino', name: 'Nino', notes: 'Senior', coat: 'high' };

function seed(page, horses, selected) {
  return page.addInitScript(({ horses, selected }) => {
    localStorage.setItem('pd_horses', JSON.stringify(horses));
    localStorage.setItem('pd_selectedHorseId', JSON.stringify(selected));
    localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
  }, { horses, selected });
}

const failures = [];
function check(name, cond, detail) {
  const ok = !!cond;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures.push(name + (detail ? ': ' + detail : ''));
}

const browser = await chromium.launch({ headless: true });

async function openPage(viewport, horses) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  if (horses) await seed(page, horses, horses[0].id);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(150);
  return { page, errors };
}

try {
  const desktop = { width: 1280, height: 800 };
  const mobile = { width: 390, height: 844 };

  for (const [label, viewport] of [['desktop', desktop], ['mobile', mobile]]) {
    const { page, errors } = await openPage(viewport, [luna, nino]);
    const box = await page.locator('#view-wetter').boundingBox();
    const shown = await page.locator('#view-wetter').evaluate((el) => getComputedStyle(el).display !== 'none');
    check(label + ': Wetter ist ohne weiteren Tipp sichtbar', shown && box && box.height > 40, 'display/box');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(label + ': kein horizontales Überlaufen', overflow <= 1, 'overflow ' + overflow);
    check(label + ': keine Seitenfehler', errors.length === 0, errors.join(' | '));
    await page.screenshot({ path: `/tmp/stall-${label}.png`, fullPage: true });
    check(label + ': beide Pferde stehen in der Liste', (await page.locator('#horseList').innerText()).includes('Luna') && (await page.locator('#horseList').innerText()).includes('Nino'));
    await page.close();
  }

  {
    const { page, errors } = await openPage(desktop, [luna, nino]);
    const html = await page.content();
    check('Zoom ist nicht gesperrt', !html.includes('maximum-scale'), '');
    check('Keine Google-Fonts', !html.includes('fonts.googleapis'), '');
    check('Dialog ist als Dialog markiert', await page.locator('#horseModalBackdrop .modal').getAttribute('role') === 'dialog');
    await page.getByRole('tab', { name: 'Decken' }).click();
    const decken = await page.locator('#view-decken').innerText();
    check('Decken-Tab sagt Füllung', decken.includes('Füllung') && !decken.includes('Fütterung'), decken.slice(0, 80));
    check('Seite ohne Fehler geladen', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ horses, selected }) => {
      localStorage.setItem('pd_horses', JSON.stringify(horses));
      localStorage.setItem('pd_selectedHorseId', JSON.stringify(selected));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, { horses: [luna, nino], selected: luna.id });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const stored = await page.evaluate(() => localStorage.getItem('pd_horses'));
    const parsed = JSON.parse(stored);
    check('Reload behält beide Profile', parsed.length === 2 && parsed[0].name === 'Luna' && parsed[1].notes === 'Senior' && parsed[0].coat === 'low');
    check('Schlüssel pd_horses bleibt', stored.startsWith('[{'));
    const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('pd_')).sort().join(','));
    check('Nur die bekannten pd_-Schlüssel', keys === 'pd_horses,pd_selectedHorseId,pd_settings', keys);
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: mobile });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ horses, selected }) => {
      localStorage.setItem('pd_horses', JSON.stringify(horses));
      localStorage.setItem('pd_selectedHorseId', JSON.stringify(selected));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, { horses: [luna], selected: luna.id });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: 'Pferde' }).click();
    await page.getByRole('button', { name: 'Pferd hinzufügen' }).click();
    const coat = await page.locator('#horseForm .seg[data-field="coat"] button.active').getAttribute('data-value');
    check('Neues Pferd startet mit normalem Winterfell', coat === 'normal', coat);
    const housingCount = await page.locator('#horseForm .seg[data-field="housing"] button').count();
    check('Haltungsform hat Offen/Weide', housingCount === 3, String(housingCount));
    await page.locator('#hName').fill('Milo');
    await page.locator('#horseForm button[type="submit"]').click();
    await page.getByText('Milo').waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    const names = await page.evaluate(() => JSON.parse(localStorage.getItem('pd_horses')).map((h) => h.name).sort().join(','));
    const lunaCoat = await page.evaluate(() => JSON.parse(localStorage.getItem('pd_horses')).find((h) => h.name === 'Luna').coat);
    check('Neues Pferd bleibt nach Reload, Luna unverändert', names === 'Luna,Milo' && lunaCoat === 'low', names + ' coat ' + lunaCoat);
    await page.screenshot({ path: '/tmp/stall-mobile-horses.png', fullPage: true });
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await seed(page, [luna, nino], luna.id);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: 'Pferde' }).click();
    await page.locator('#horseList .row', { hasText: 'Luna' }).click();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('#btnDeleteHorse').click();
    let names = await page.evaluate(() => JSON.parse(localStorage.getItem('pd_horses')).map((h) => h.name).sort().join(','));
    check('Löschen abbrechen behält das Profil', names === 'Luna,Nino', names);
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#btnDeleteHorse').click();
    names = await page.evaluate(() => JSON.parse(localStorage.getItem('pd_horses')).map((h) => h.name).join(','));
    const ninoNotes = await page.evaluate(() => JSON.parse(localStorage.getItem('pd_horses'))[0].notes);
    check('Löschen entfernt nur das bestätigte Pferd', names === 'Nino' && ninoNotes === 'Senior', names);
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await page.addInitScript(({ horses }) => {
      localStorage.setItem('pd_horses', JSON.stringify(horses));
      localStorage.setItem('pd_selectedHorseId', JSON.stringify(horses[0].id));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: true, intervalMinutes: 30 }));
      const night = { blanket: { point: 100, range: [100, 100] }, confidence: { level: 'high', score: 90 }, warnings: [], curve: { min: 3, mean: 4, max: 5, median: 4, maxCoolingRate: 0 }, rawInsulation: 100 };
      const raw = { sunset: Date.now() - 3600000, sunrise: Date.now() + 8 * 3600000, minActualNight: 3, minApparentNight: 1, maxWindNight: 10, maxGustNight: 12, precipProbNight: 0, modelSpreadDegrees: 0.4, chartPoints: [{ t: Date.now(), temperature: 3, apparentTemperature: 1 }, { t: Date.now() + 3600000, temperature: 2, apparentTemperature: 0 }] };
      const entry = { updatedAt: Date.now(), failed: false, result: night, rawWeather: raw, nights: [{ sunset: raw.sunset, sunrise: raw.sunrise, result: night, rawWeather: raw }] };
      localStorage.setItem('pd_weatherCache', JSON.stringify({ h_luna: entry, h_nino: entry }));
    }, { horses: [luna, nino] });
    let hits = 0;
    await page.route('**://api.open-meteo.com/**', (route) => { hits += 1; return route.abort(); });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#horseSwitcher button', { hasText: 'Nino' }).click();
    await page.waitForTimeout(500);
    check('Pferdewechsel mit frischem Cache ruft kein Wetter ab', hits === 0, String(hits));
    const grams = await page.locator('.hero__grams').innerText();
    check('Konfidenz ohne Scheingenauigkeit', !(await page.locator('.confidence-badge').innerText()).includes('/99'), await page.locator('.confidence-badge').innerText());
    check('Empfehlung bleibt sichtbar', grams.includes('100'), grams);
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: mobile });
    await page.addInitScript(() => {
      const horse = { id: 'h_luna', name: 'Luna', housing: 'paddock', clipping: 'none', coat: 'low', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal', location: { latitude: 49.14, longitude: 9.21, displayName: 'Stall', shortName: 'Stall' } };
      const night = { blanket: { point: null, range: [150, 200] }, confidence: { level: 'low', score: 40, reasons: ['Für 9 Stunden der Nacht fehlen Wetterdaten.'] }, warnings: [], curve: { min: -3, mean: 0, max: 2, median: 0, maxCoolingRate: 0 }, rawInsulation: 170 };
      const raw = { sunset: Date.now() - 3600000, sunrise: Date.now() + 8 * 3600000, minActualNight: -3, minApparentNight: -5, maxWindNight: 10, precipProbNight: null, chartPoints: [{ t: Date.now(), temperature: -1, apparentTemperature: -3 }, { t: Date.now() + 3600000, temperature: -3, apparentTemperature: -5 }] };
      localStorage.setItem('pd_horses', JSON.stringify([horse]));
      localStorage.setItem('pd_selectedHorseId', JSON.stringify(horse.id));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
      localStorage.setItem('pd_weatherCache', JSON.stringify({ h_luna: { updatedAt: Date.now(), failed: false, result: night, rawWeather: raw, nights: [{ sunset: raw.sunset, sunrise: raw.sunrise, result: night, rawWeather: raw }] } }));
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const grams = page.locator('.hero__grams');
    const fit = await grams.evaluate((el) => getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollWidth <= el.clientWidth + 1);
    check('Spanne in der Hero-Karte bleibt in einer Zeile', fit, await grams.innerText());
    check('Niedrige Konfidenz nennt den Grund', (await page.locator('.confidence-why').innerText()).includes('fehlen'));
    await page.locator('#tab-wetter').focus();
    await page.keyboard.press('ArrowRight');
    const selected = await page.locator('#tab-pferde').getAttribute('aria-selected');
    check('Pfeil rechts wechselt den Tab', selected === 'true', selected);
    await page.close();
  }

  {
    const legacyHorse = {
      id: 'h_alma',
      name: 'Alma',
      location: { displayName: 'Stall am Waldrand', shortName: 'Stall', latitude: 49.1427, longitude: 9.2109 },
      housing: 'paddock',
      clipping: 'none',
      coat: 'low',
      ageGroup: 'adult',
      bodyCondition: 'normal',
      sensitivity: 'normal',
      notes: 'Mag keine nassen Decken',
      createdAt: '2026-10-04T08:00:00.000Z',
      updatedAt: '2026-10-04T08:00:00.000Z',
    };
    const legacyJson = JSON.stringify([legacyHorse]);
    const legacyCache = {
      h_alma: {
        updatedAt: Date.now() - 60000,
        failed: false,
        result: {
          blanket: { point: 100, range: [100, 100] },
          confidence: { level: 'high', score: 90 },
          curve: { min: 3, mean: 4, max: 6, median: 4, maxCoolingRate: 0 },
          rawInsulation: 100,
        },
        rawWeather: {
          sunset: Date.now() - 3600000,
          sunrise: Date.now() + 8 * 3600000,
          minActualNight: 3,
          minApparentNight: 1,
          maxWindNight: 8,
          precipProbNight: 0,
          chartPoints: [{ t: Date.now(), temperature: 3, apparentTemperature: 1 }, { t: Date.now() + 3600000, temperature: 2, apparentTemperature: 0 }],
        },
      },
    };
    for (const [label, viewport] of [['desktop', desktop], ['handy', mobile]]) {
      const page = await browser.newPage({ viewport });
      const errors = [];
      page.on('pageerror', (err) => errors.push(String(err)));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.evaluate(({ horses, cache }) => {
        localStorage.setItem('pd_horses', horses);
        localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_alma'));
        localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
        localStorage.setItem('pd_weatherCache', JSON.stringify(cache));
      }, { horses: legacyJson, cache: legacyCache });
      await page.reload({ waitUntil: 'domcontentloaded' });
      const stored = await page.evaluate(() => localStorage.getItem('pd_horses'));
      check(label + ': vorhandenes Profil bleibt bytegleich', stored === legacyJson, stored);
      const wetterText = await page.locator('#view-wetter').innerText();
      check(label + ': Alma und 100 g ohne neues Anlegen', wetterText.includes('Alma') && (await page.locator('.hero__grams').innerText()).includes('100'), wetterText);
      check(label + ': trockene Nacht ohne Nässehinweis', !wetterText.includes('Wasser abhält'), '');
      check(label + ': altes Profil ohne Seitenfehler', errors.length === 0, errors.join(' | '));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(label + ': altes Profil ohne horizontales Überlaufen', overflow <= 1, String(overflow));
      await page.locator('[data-offset="fit"]').click();
      await page.waitForTimeout(80);
      const toastClass = await page.locator('.toast').getAttribute('class');
      const afterFit = await page.evaluate(() => localStorage.getItem('pd_horses'));
      check(label + ': Passend bleibt dezent und schreibt das Profil nicht', toastClass === 'toast toast--quiet' && afterFit === legacyJson, toastClass + ' ' + afterFit);
      await page.screenshot({ path: `/tmp/stall-legacy-${label}.png`, fullPage: true });
      await page.close();
    }
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await page.addInitScript(() => {
      localStorage.setItem('pd_horses', '{kaputt');
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(100);
    const raw = await page.evaluate(() => localStorage.getItem('pd_horses'));
    check('Beschädigter Speicher wird beim Öffnen nicht überschrieben', raw === '{kaputt', raw);
    await page.close();
  }

  const lunaJson = JSON.stringify([luna]);
  for (const [label, viewport] of [['desktop', desktop], ['handy', mobile]]) {
    const page = await browser.newPage({ viewport });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((horses) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, lunaJson);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.route('**/api.open-meteo.com/**', () => new Promise(() => {}));
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    await page.locator('#btnRefreshWeather').click();
    await page.waitForSelector('#weatherLoading', { timeout: 1000 });
    const loading = await page.locator('#weatherLoading').innerText();
    const during = await page.evaluate(() => localStorage.getItem('pd_horses'));
    check(label + ': Ladehinweis erscheint sofort', loading.includes('12 Sekunden'), loading);
    check(label + ': Laden lässt das Profil bytegleich', during === before, during);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(label + ': Ladehinweis ohne horizontales Überlaufen', overflow <= 1, String(overflow));
    await page.screenshot({ path: `/tmp/stall-loading-${label}.png` });
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((horses) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, lunaJson);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    await page.locator('#btnSettings').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#btnExportHorses').click(),
    ]);
    check('Export lädt stalllaterne-pferde.json', download.suggestedFilename() === 'stalllaterne-pferde.json', download.suggestedFilename());
    const after = await page.evaluate(() => localStorage.getItem('pd_horses'));
    check('Export lässt das Profil bytegleich', after === before, after);
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((horses) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, lunaJson);
    await page.reload({ waitUntil: 'domcontentloaded' });
    try {
      await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 8000 });
    } catch (err) {
      check('Service Worker übernimmt die Seite', false, String(err));
    }
    const controlled = await page.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller));
    if (controlled) check('Service Worker übernimmt die Seite', true, '');
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    stall = true;
    const started = Date.now();
    let loaded = false;
    let elapsed = 0;
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 });
      elapsed = Date.now() - started;
      loaded = (await page.locator('body').innerText()).includes('Stalllaterne');
    } catch (err) {
      elapsed = Date.now() - started;
      check('Lie-Fi zeigt die gespeicherte Seite', false, elapsed + ' ms ' + err);
    }
    stall = false;
    if (loaded) check('Lie-Fi zeigt die gespeicherte Seite', elapsed < 3000, elapsed + ' ms');
    const after = await page.evaluate(() => localStorage.getItem('pd_horses')).catch(() => null);
    check('Lie-Fi lässt das Profil bytegleich', after === before, after);
    await page.close();
  }

  for (const [label, viewport] of [['desktop', desktop], ['handy', mobile]]) {
    const page = await browser.newPage({ viewport });
    const horses = JSON.stringify([luna]);
    const cache = {
      h_luna: {
        updatedAt: Date.now(),
        failed: false,
        result: {
          blanket: { point: 100, range: [100, 100] },
          confidence: { level: 'high', score: 90 },
          curve: { min: 3, mean: 4, max: 6, median: 4, maxCoolingRate: 0 },
          rawInsulation: 100,
        },
        rawWeather: {
          sunset: Date.now() - 3600000,
          sunrise: Date.now() + 8 * 3600000,
          minActualNight: 3,
          minApparentNight: 1,
          maxWindNight: 28,
          precipProbNight: 80,
          chartPoints: [
            { t: Date.now(), temperature: 3, apparentTemperature: 1, precipitation: 1.2 },
            { t: Date.now() + 3600000, temperature: 2, apparentTemperature: 0, precipitation: 0.4 },
          ],
        },
      },
    };
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ horses, cache }) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
      localStorage.setItem('pd_weatherCache', JSON.stringify(cache));
    }, { horses, cache });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    const text = await page.locator('.hero__rain').innerText();
    check(label + ': Nässehinweis in der Hero-Karte', text.includes('Wasser abhält') && text.includes('mm/h') && text.includes('gegen'), text);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(label + ': Nässehinweis ohne horizontales Überlaufen', overflow <= 1, String(overflow));
    const after = await page.evaluate(() => localStorage.getItem('pd_horses'));
    check(label + ': Nässehinweis schreibt das Profil nicht', after === before, after);
    await page.screenshot({ path: `/tmp/stall-rain-${label}.png` });
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: desktop });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    const horses = JSON.stringify([luna]);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((horses) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, horses);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 8000 });
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    overrides.set('/js/engine.js', 'export const broken = 1;\n');
    errors.length = 0;
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 });
    const text = await page.locator('body').innerText();
    const cachedEngine = await page.evaluate(async () => {
      const names = await caches.keys();
      const cache = await caches.open(names[names.length - 1]);
      const res = await cache.match('./js/engine.js');
      return res ? res.text() : '';
    });
    check('Kaputtes engine.js im Netz startet die App weiter', text.includes('Stalllaterne') && errors.length === 0 && cachedEngine.includes('computeBlanketRecommendation'), errors.join(' | '));
    const after = await page.evaluate(() => localStorage.getItem('pd_horses'));
    check('Kaputtes Update lässt das Profil bytegleich', after === before, after);
    overrides.delete('/js/engine.js');
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: mobile });
    const horses = JSON.stringify([luna]);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.evaluate((horses) => {
      localStorage.setItem('pd_horses', horses);
      localStorage.setItem('pd_selectedHorseId', JSON.stringify('h_luna'));
      localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
    }, horses);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 8000 });
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    const swText = readFileSync(new URL('../sw.js', import.meta.url), 'utf8').replace(/const CACHE = 'stalllaterne-([^']+)'/, "const CACHE = 'stalllaterne-$1b'");
    overrides.set('/sw.js', swText);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    await page.waitForSelector('#updateBanner', { timeout: 8000 });
    const banner = await page.locator('#updateBanner').innerText();
    check('Neue Version bietet neu laden an', banner.includes('Neue Version verfügbar') && banner.includes('Neu laden'), banner);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('handy: Update-Hinweis ohne horizontales Überlaufen', overflow <= 1, String(overflow));
    check('Update-Hinweis schreibt das Profil nicht', (await page.evaluate(() => localStorage.getItem('pd_horses'))) === before, '');
    await page.screenshot({ path: '/tmp/stall-update-handy.png' });
    await page.locator('#btnSettings').click();
    await page.locator('#btnReloadApp').click();
    const guarded = await page.locator('#updateBanner').innerText();
    const dialogOpen = await page.locator('#settingsModalBackdrop').isVisible();
    check('Neu laden wartet, solange ein Fenster offen ist', guarded.includes('Fenster') && dialogOpen, guarded);
    await page.keyboard.press('Escape');
    overrides.delete('/sw.js');
    await page.locator('#btnReloadApp').click();
    await page.waitForLoadState('domcontentloaded');
    check('Neu laden lässt das Profil bytegleich', (await page.evaluate(() => localStorage.getItem('pd_horses'))) === before, '');
    await page.close();
  }

  {
    const context = await browser.newContext();
    const page = await context.newPage({ viewport: desktop });
    longCache = true;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 8000 });
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace('<title>Stalllaterne', '<title>Stalllaterne-neu');
    overrides.set('/index.html', html);
    const swText = readFileSync(new URL('../sw.js', import.meta.url), 'utf8').replace(/const CACHE = 'stalllaterne-[^']+'/, "const CACHE = 'stalllaterne-httptest'");
    overrides.set('/sw.js', swText);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    let fresh = false;
    try {
      await page.waitForFunction(async () => {
        if (!(await caches.keys()).includes('stalllaterne-httptest')) return false;
        const cache = await caches.open('stalllaterne-httptest');
        const res = await cache.match('./index.html');
        return !!(res && (await res.text()).includes('Stalllaterne-neu'));
      }, null, { timeout: 8000 });
      fresh = true;
    } catch (err) {
      fresh = false;
    }
    check('Neue Version holt Dateien am HTTP-Cache vorbei', fresh, '');
    const horses = JSON.stringify([luna]);
    await page.evaluate((stored) => localStorage.setItem('pd_horses', stored), horses);
    const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    check('Frischer Cache lässt das Profil bytegleich', (await page.evaluate(() => localStorage.getItem('pd_horses'))) === before, '');
    overrides.delete('/index.html');
    overrides.delete('/sw.js');
    longCache = false;
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

if (failures.length) {
  console.error('\n' + failures.length + ' fehlgeschlagen');
  process.exit(1);
}
console.log('\nAlle Browser-Prüfungen bestanden.');

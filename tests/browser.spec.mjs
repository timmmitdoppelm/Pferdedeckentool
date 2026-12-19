import { test, expect } from 'playwright/test';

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

async function openWith(page, horses) {
  await page.addInitScript((stored) => {
    localStorage.setItem('pd_horses', JSON.stringify(stored));
    localStorage.setItem('pd_selectedHorseId', JSON.stringify(stored[0].id));
    localStorage.setItem('pd_settings', JSON.stringify({ autoRefresh: false, intervalMinutes: 30 }));
  }, horses);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
}

test('Impressum ist von der Fußzeile aus erreichbar', async ({ page }) => {
  await openWith(page, [luna]);
  await page.locator('#openImpressum').click();
  await expect(page.locator('#impressum')).toBeVisible();
  const grundlagen = page.locator('#view-grundlagen');
  await expect(grundlagen).toContainText('Rechtsgrundlage');
  await expect(grundlagen).toContainText('Speicherdauer');
  await expect(grundlagen).toContainText('Betroffenenrechte');
});

test('Tastatur wechselt Tabs und öffnet ein Pferd', async ({ page }) => {
  await openWith(page, [luna, nino]);
  await page.getByRole('tab', { name: 'Wetter' }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Grundlagen' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Wetter' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Pferde' }).click();
  await page.locator('#horseList .row', { hasText: 'Luna' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#horseModalBackdrop')).toBeVisible();
  await expect(page.locator('#hName')).toHaveValue('Luna');
  const before = await page.evaluate(() => localStorage.getItem('pd_horses'));
  await page.keyboard.press('Escape');
  await expect(page.locator('#horseModalBackdrop')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('pd_horses'))).toBe(before);
});

test('Eingabetaste sucht über Nominatim, Tippen nicht', async ({ page }) => {
  const calls = [];
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('nominatim.openstreetmap.org')) {
      calls.push('nominatim');
      await route.fulfill({ json: [{ lat: '49.14', lon: '9.21', display_name: 'Stall am Waldrand', name: 'Stall' }] });
      return;
    }
    if (url.includes('photon.komoot.io')) {
      calls.push('photon');
      await route.fulfill({ json: { features: [] } });
      return;
    }
    if (url.includes('geocoding-api.open-meteo.com')) {
      calls.push('meteo');
      await route.fulfill({ json: { results: [] } });
      return;
    }
    await route.continue();
  });
  await openWith(page, [luna]);
  await page.getByRole('tab', { name: 'Pferde' }).click();
  await page.locator('#horseList .row', { hasText: 'Luna' }).click();
  await page.locator('#hLocationQuery').fill('Waldrand Hof');
  await page.waitForTimeout(800);
  expect(calls.filter((name) => name === 'nominatim')).toHaveLength(0);
  await page.locator('#hLocationQuery').press('Enter');
  await expect.poll(() => calls.filter((name) => name === 'nominatim').length).toBe(1);
  await expect(page.locator('#geoResults')).toContainText('Stall');
});

test('Speicherereignis übernimmt Löschung und wartet bei offenem Formular', async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  const second = await context.newPage();
  await openWith(first, [luna, nino]);
  await openWith(second, [luna, nino]);
  await first.getByRole('tab', { name: 'Pferde' }).click();
  await second.getByRole('tab', { name: 'Pferde' }).click();
  await second.evaluate(() => {
    const horses = JSON.parse(localStorage.getItem('pd_horses')).filter((horse) => horse.id !== 'h_nino');
    localStorage.setItem('pd_horses', JSON.stringify(horses));
  });
  await expect(first.locator('#horseList')).not.toContainText('Nino');
  await first.locator('#horseList .row', { hasText: 'Luna' }).click();
  await first.locator('#hName').fill('Luna Entwurf');
  await second.evaluate(() => {
    const horses = JSON.parse(localStorage.getItem('pd_horses'));
    horses[0].name = 'Luna vom Stall';
    localStorage.setItem('pd_horses', JSON.stringify(horses));
  });
  await first.waitForTimeout(200);
  await expect(first.locator('#hName')).toHaveValue('Luna Entwurf');
  await first.keyboard.press('Escape');
  await expect(first.locator('#horseList')).toContainText('Luna vom Stall');
  await context.close();
});

test('Sichtbarkeit liest verpasste Änderungen nach', async ({ page }) => {
  await openWith(page, [luna, nino]);
  await page.getByRole('tab', { name: 'Pferde' }).click();
  await page.locator('#horseList .row', { hasText: 'Luna' }).click();
  await page.locator('#hName').fill('Luna Entwurf');
  await page.evaluate(() => {
    const horses = JSON.parse(localStorage.getItem('pd_horses')).filter((horse) => horse.id !== 'h_nino');
    horses[0].name = 'Luna vom Stall';
    localStorage.setItem('pd_horses', JSON.stringify(horses));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#hName')).toHaveValue('Luna Entwurf');
  await expect(page.locator('#horseList')).toContainText('Nino');
  await page.keyboard.press('Escape');
  await expect(page.locator('#horseList')).not.toContainText('Nino');
  await expect(page.locator('#horseList')).toContainText('Luna vom Stall');
});

test('Neuer Standort wird nach dem laufenden Abruf geholt', async ({ page }) => {
  const pending = [];
  await page.route('**://api.open-meteo.com/**', async (route) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    pending.push({ url: route.request().url(), release });
    await gate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ hourly: { time: [] }, daily: {} }),
    });
  });
  await openWith(page, [luna]);
  await page.locator('#btnRefreshWeather').click();
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  await page.getByRole('tab', { name: 'Pferde' }).click();
  await page.locator('#horseList .row', { hasText: 'Luna' }).click();
  await page.locator('#horseForm summary').click();
  await page.locator('#hLat').fill('52.52');
  await page.locator('#hLon').fill('13.405');
  await page.locator('#horseForm button[type="submit"]').click();
  const firstWave = pending.splice(0, pending.length);
  for (const item of firstWave) item.release();
  await expect.poll(() => pending.some((item) => item.url.includes('latitude=52.52'))).toBe(true);
  for (const item of pending.splice(0, pending.length)) item.release();
  const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('pd_horses')));
  expect(stored).toHaveLength(1);
  expect(stored[0].name).toBe('Luna');
  expect(stored[0].location.latitude).toBe(52.52);
});

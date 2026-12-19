import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cacheNameFor } from '../scripts/cache-stamp.mjs';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const headers = readFileSync(new URL('../_headers', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
const strategy = readFileSync(new URL('../js/sw-cache.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
const ui = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check('Service Worker nutzt relative Assets', !sw.includes("'/") && sw.includes("'./css/app.css'"), '');
check('Manifest startet relativ', manifest.start_url === './' && manifest.scope === './', manifest.start_url);
check('Registrierung ist relativ', ui.includes("register('sw.js'") && !ui.includes("register('/sw.js'"), '');
check('Cache-Schreiben bleibt an waitUntil gebunden', strategy.includes('waitUntil(') && strategy.includes('cache.put('), '');
check('Vorhandene Dateien kommen aus dem Cache, sonst gilt eine Drei-Sekunden-Frist', strategy.includes('NETWORK_RACE_MS = 3000') && strategy.includes('if (cached)'), '');
check('Apple-Touch-Icon ist ein PNG', html.includes('apple-touch-icon" href="icon-180.png"') && !html.includes('apple-touch-icon" href="icon.svg"'), '');
check('Export auf dem iPhone kann die Datei teilen', ui.includes('navigator.share') && ui.includes('canShare'), '');
const anyIcons = new Map(manifest.icons.filter((icon) => icon.purpose === 'any' && icon.sizes !== 'any').map((icon) => [icon.sizes, icon.src]));
const maskable = manifest.icons.find((icon) => icon.purpose === 'maskable');
check('Manifest nennt PNG in 192 und 512', anyIcons.get('192x192') === 'icon-192.png' && anyIcons.get('512x512') === 'icon-512.png', JSON.stringify([...anyIcons]));
check('Maskable-Symbol ist ein PNG mit Rand', maskable && maskable.src === 'icon-maskable-512.png' && maskable.sizes === '512x512', JSON.stringify(maskable));
check('Favicon ist die Laterne', readFileSync(new URL('../icon.svg', import.meta.url), 'utf8').includes('#E3A857') && !readFileSync(new URL('../icon.svg', import.meta.url), 'utf8').includes('🐴'), '');
check('Hinweis auf eine neue Version', ui.includes('Neue Version verfügbar.') && ui.includes('Neu laden'), '');
check('mobile-web-app-capable steht neben dem Apple-Eintrag', html.includes('name="mobile-web-app-capable"') && html.includes('name="apple-mobile-web-app-capable"'), '');
check('App-Dateien werden beim Abruf nicht einzeln ersetzt', sw.includes('canUpdateCache: (request) => !isPrecached(request)'), '');
check('Installation umgeht den HTTP-Cache', sw.includes("cache: 'reload'") && !sw.includes('addAll('), '');
const expectedCache = cacheNameFor(sw);
check('Cache-Name folgt dem Inhalt der App-Dateien', sw.includes("const CACHE = '" + expectedCache + "'"), expectedCache);
check('Wurzelpfad setzt Cache-Control', headers.includes('\n/\n  Cache-Control: no-cache\n'), '');
check('Antwortheader nennen CSP, nosniff, Referrer und Standort', headers.includes('Content-Security-Policy:') && headers.includes('X-Content-Type-Options: nosniff') && headers.includes('Referrer-Policy: strict-origin-when-cross-origin') && headers.includes('Permissions-Policy: geolocation=(self)'), '');
const modalCss = css.slice(css.indexOf('.modal{'), css.indexOf('.modal__handle'));
check('Dialoghöhe hat vh vor dvh', modalCss.indexOf('max-height:85vh;') !== -1 && modalCss.indexOf('max-height:85vh;') < modalCss.indexOf('max-height:85dvh;'), modalCss);
check('Action liest nur Inhalte und pinnt die Actions per Commit', workflow.includes('contents: read') && workflow.includes('actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2') && workflow.includes('actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0') && !workflow.includes('actions/checkout@v4') && !workflow.includes('actions/setup-node@v4'), '');
check('Impressum nennt Grundlage, Speicherdauer und Betroffenenrechte', html.includes('id="impressum"') && html.includes('Rechtsgrundlage') && html.includes('Speicherdauer') && html.includes('Betroffenenrechte'), '');
for (const [name, size] of [['icon-180.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512]]) {
  const buf = readFileSync(new URL('../' + name, import.meta.url));
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  check(name + ' hat ' + size + ' Pixel', buf[0] === 0x89 && width === size && height === size, width + 'x' + height);
}

function statusAt(port, path) {
  return new Promise((resolve) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
}
const serverPort = 4187;
const child = spawn(process.execPath, [fileURLToPath(new URL('./static-server.mjs', import.meta.url))], {
  env: { ...process.env, PORT: String(serverPort) },
  stdio: 'ignore',
});
let up = 0;
for (let i = 0; i < 40 && up !== 200; i++) {
  up = await statusAt(serverPort, '/');
  if (up !== 200) await new Promise((resolve) => setTimeout(resolve, 50));
}
const bad = await statusAt(serverPort, '/%');
const still = await statusAt(serverPort, '/');
child.kill();
check('Ungültige Prozent-Kodierung beendet den Testserver nicht', up === 200 && bad === 400 && still === 200, up + '/' + bad + '/' + still);

if (failures.length) {
  console.error(failures.length + ' Struktur-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Struktur-Tests grün');

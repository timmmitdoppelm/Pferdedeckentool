import { readFileSync } from 'node:fs';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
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
const icons = new Map(manifest.icons.map((icon) => [icon.sizes, icon.src]));
check('Manifest nennt PNG in 192 und 512', icons.get('192x192') === 'icon-192.png' && icons.get('512x512') === 'icon-512.png', JSON.stringify([...icons]));
for (const [name, size] of [['icon-180.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  const buf = readFileSync(new URL('../' + name, import.meta.url));
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  check(name + ' hat ' + size + ' Pixel', buf[0] === 0x89 && width === size && height === size, width + 'x' + height);
}

if (failures.length) {
  console.error(failures.length + ' Struktur-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Struktur-Tests grün');

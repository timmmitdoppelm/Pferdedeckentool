import { readFileSync } from 'node:fs';

const failures = [];
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!cond) failures.push(name);
}

const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
const ui = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');
check('Service Worker nutzt relative Assets', !sw.includes("'/") && sw.includes("'./css/app.css'"), '');
check('Manifest startet relativ', manifest.start_url === './' && manifest.scope === './', manifest.start_url);
check('Registrierung ist relativ', ui.includes("register('sw.js'") && !ui.includes("register('/sw.js'"), '');

if (failures.length) {
  console.error(failures.length + ' Struktur-Tests fehlgeschlagen');
  process.exit(1);
}
console.log('Struktur-Tests grün');

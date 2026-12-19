import { clamp, computeBlanketRecommendation, nextBlanketOffset } from './engine.js';
import { escapeHtml } from './html.js';
import { AppStorage, SAVE_FAILED_MESSAGE } from './storage.js';
import { searchLocation, coordsInRange } from './geo.js';
import { loadHorsesWeather } from './weather.js';

function moonPhase(date) {
  const synodic = 29.530588853;
  const known = Date.UTC(2000, 0, 6, 18, 14); // bekannter Neumond
  const days = (date.getTime() - known) / 86400000;
  const phase = ((days % synodic) + synodic) % synodic / synodic; // 0..1
  const icons = ['🌑','🌒','🌓','🌔','🌕','🌖','🌗','🌘'];
  const names = ['Neumond','Zunehmende Sichel','Erstes Viertel','Zunehmender Mond','Vollmond','Abnehmender Mond','Letztes Viertel','Abnehmende Sichel'];
  const idx = Math.round(phase * 8) % 8;
  return { icon: icons[idx], name: names[idx] };
}

/* =========================================================================
   TEIL 6 — UI-ZUSTAND & HILFSFUNKTIONEN
   ========================================================================= */
const App = {
  horses: [],
  selectedHorseId: null,
  settings: { autoRefresh: true, intervalMinutes: 30 },
  editingHorseId: null,
  nightIdx: 0,
  formLocation: null,
  refreshTimer: null,
  charts: {},
};

function uid() { return 'h_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function showToast(message, tone) {
  const host = document.getElementById('toastHost');
  host.setAttribute('aria-live', 'polite');
  const el = document.createElement('div');
  el.className = tone === 'quiet' ? 'toast toast--quiet' : 'toast';
  el.textContent = message;
  host.innerHTML = '';
  host.appendChild(el);
  setTimeout(() => { if (el.parentNode) el.remove(); }, tone === 'quiet' ? 2200 : 4000);
}

function fmtTime(ts) {
  return new Date(ts).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function fmtTemp(t) {
  if (typeof t !== 'number' || !Number.isFinite(t)) return '—';
  return (Math.round(t * 10) / 10).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' °C';
}

const HOUSING_LABEL = { closed: 'Geschlossene Box', paddock: 'Paddockbox', open: 'Offen / Weide' };
const CLIPPING_LABEL = { none: 'Nicht geschoren', partial: 'Teilgeschoren', full: 'Vollständig geschoren' };
const COAT_LABEL = { low: 'Wenig', normal: 'Normal', high: 'Stark' };
function housingLabel(value) { return HOUSING_LABEL[value] || 'Haltungsform prüfen'; }

/* =========================================================================
   TEIL 7 — TABS
   ========================================================================= */
function switchTab(tab) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById('view-' + tab).classList.add('active');
  document.querySelectorAll('.tabbar button').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
    b.removeAttribute('aria-current');
  });
}
document.querySelector('.tabbar').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || !btn.dataset.tab) return;
  switchTab(btn.dataset.tab);
});
document.getElementById('openImpressum').addEventListener('click', () => {
  switchTab('grundlagen');
  const target = document.getElementById('impressum');
  if (target) target.scrollIntoView();
});
document.querySelector('.tabbar').addEventListener('keydown', (e) => {
  const tabs = [...document.querySelectorAll('.tabbar button')];
  const index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  let nextIndex = -1;
  if (e.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
  else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
  else if (e.key === 'Home') nextIndex = 0;
  else if (e.key === 'End') nextIndex = tabs.length - 1;
  if (nextIndex < 0) return;
  e.preventDefault();
  const next = tabs[nextIndex];
  next.focus();
  switchTab(next.dataset.tab);
});

/* =========================================================================
   TEIL 8 — PFERDE-TAB
   ========================================================================= */
function renderHorseList() {
  const list = document.getElementById('horseList');
  if (App.horses.length === 0) {
    list.innerHTML = '<div class="empty"><span class="ic">🐴</span>Noch kein Pferd angelegt.<br>Lege dein erstes Pferd an, um Wetterempfehlungen zu erhalten.</div>';
    return;
  }
  list.innerHTML = '';
  const weather = AppStorage.getWeatherCache();
  App.horses.forEach((horse) => {
    const cache = weather[horse.id];
    let valueText = '—';
    let accent = '';
    if (cache && cache.result && cache.result.blanket) {
      const b = cache.result.blanket;
      valueText = fmtBlanket(b);
      const level = cache.result.confidence && cache.result.confidence.level;
      accent = level === 'low' ? 'row--accent-ember' : (b.point === 0 && b.range && b.range[1] === 0 ? 'row--accent-moss' : 'row--accent-straw');
    }
    const row = document.createElement('div');
    row.className = 'row ' + accent;
    row.innerHTML =
      '<div class="row__main">' +
        '<div class="row__title">🐴 ' + escapeHtml(horse.name) + '</div>' +
        '<div class="row__sub">' + housingLabel(horse.housing) + (horse.location ? ' · ' + escapeHtml(horse.location.displayName || horse.location.shortName || '') : ' · Kein Standort hinterlegt') + '</div>' +
      '</div>' +
      '<div class="row__value">' + valueText + '</div>';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.addEventListener('click', () => openHorseModal(horse.id));
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      openHorseModal(horse.id);
    });
    list.appendChild(row);
  });
}

function openHorseModal(horseId) {
  App.editingHorseId = horseId;
  const form = document.getElementById('horseForm');
  form.reset();
  document.getElementById('geoResults').innerHTML = '';
  const horse = horseId ? App.horses.find((h) => h.id === horseId) : null;
  document.getElementById('horseModalTitle').textContent = horse ? 'Pferd bearbeiten' : 'Neues Pferd';
  document.getElementById('btnDeleteHorse').style.display = horse ? 'inline-flex' : 'none';

  const defaults = { housing: 'paddock', clipping: 'none', coat: 'normal', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal' };
  const values = horse ? { housing: horse.housing, clipping: horse.clipping, coat: horse.coat, ageGroup: horse.ageGroup, bodyCondition: horse.bodyCondition, sensitivity: horse.sensitivity } : defaults;
  document.querySelectorAll('#horseForm .seg').forEach((seg) => {
    const field = seg.dataset.field;
    seg.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.value === values[field];
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  });

  document.getElementById('hName').value = horse ? horse.name : '';
  document.getElementById('hNotes').value = horse ? (horse.notes || '') : '';
  App.formLocation = horse ? horse.location : null;
  document.getElementById('hLocationQuery').value = '';
  document.getElementById('hLat').value = horse && horse.location ? horse.location.latitude : '';
  document.getElementById('hLon').value = horse && horse.location ? horse.location.longitude : '';
  document.getElementById('hLocationSelected').textContent = horse && horse.location ? '📍 ' + (horse.location.displayName || horse.location.shortName) : '';

  openDialog(document.getElementById('horseModalBackdrop'));
}
function closeHorseModal() {
  closeDialog(document.getElementById('horseModalBackdrop'));
  App.editingHorseId = null;
}

document.getElementById('btnAddHorse').addEventListener('click', () => openHorseModal(null));
document.getElementById('btnCancelHorse').addEventListener('click', closeHorseModal);
document.querySelectorAll('#horseForm .seg').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const btn = e.target.closest('button'); if (!btn) return;
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');
  });
});

let geoDebounce = null;
let geoSeq = 0;
function chooseLocation(result, box) {
  App.formLocation = result;
  document.getElementById('hLocationSelected').textContent = '📍 ' + result.displayName;
  document.getElementById('hLat').value = result.latitude;
  document.getElementById('hLon').value = result.longitude;
  box.innerHTML = '';
  document.getElementById('hLocationQuery').value = '';
}
async function runLocationSearch(q, explicit) {
  const seq = ++geoSeq;
  if (q.trim().length < 3) { document.getElementById('geoResults').innerHTML = ''; return; }
  try {
    const results = await searchLocation(q, { explicit: !!explicit });
    if (seq !== geoSeq) return;
    const box = document.getElementById('geoResults');
    box.innerHTML = '';
    results.forEach((r) => {
      const el = document.createElement('div');
      el.className = 'geo-result';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.innerHTML = '📍 ' + escapeHtml(r.shortName) + '<small>' + escapeHtml(r.displayName) + '</small>';
      const choose = () => chooseLocation(r, box);
      el.addEventListener('click', choose);
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        choose();
      });
      box.appendChild(el);
    });
    if (results.length === 0) box.innerHTML = '<div class="geo-result subtle">Keine Treffer. Mit der Eingabetaste suchst du zusätzlich über OpenStreetMap, oder du trägst Koordinaten ein.</div>';
  } catch (err) {
    if (seq !== geoSeq) return;
    document.getElementById('geoResults').innerHTML = '<div class="geo-result subtle">⚠️ ' + (err.allFailed ? 'Standortsuche derzeit nicht erreichbar.' : 'Kein Treffer gefunden.') +
      ' Versuche „PLZ Ort", füge Koordinaten ein (z. B. 49.1427, 9.2109) oder nutze „Aktuellen Standort verwenden".<small>' + escapeHtml(err.message) + '</small></div>';
  }
}
document.getElementById('hLocationQuery').addEventListener('input', (e) => {
  clearTimeout(geoDebounce);
  const q = e.target.value;
  geoDebounce = setTimeout(() => runLocationSearch(q, false), 450);
});
document.getElementById('hLocationQuery').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  clearTimeout(geoDebounce);
  runLocationSearch(e.target.value, true);
});


document.getElementById('btnUseGeo').addEventListener('click', () => {
  const box = document.getElementById('geoResults');
  if (!navigator.geolocation) { box.innerHTML = '<div class="geo-result subtle">⚠️ Dieser Browser unterstützt keine Standortabfrage.</div>'; return; }
  box.innerHTML = '<div class="geo-result subtle">Standort wird ermittelt …</div>';
  navigator.geolocation.getCurrentPosition((pos) => {
    const lat = pos.coords.latitude, lon = pos.coords.longitude;
    App.formLocation = { displayName: 'Aktueller Standort: ' + lat.toFixed(5) + ', ' + lon.toFixed(5), shortName: 'Aktueller Standort', latitude: lat, longitude: lon };
    document.getElementById('hLat').value = lat; document.getElementById('hLon').value = lon;
    document.getElementById('hLocationSelected').textContent = '📍 ' + App.formLocation.displayName;
    box.innerHTML = '';
  }, (e) => {
    box.innerHTML = '<div class="geo-result subtle">⚠️ Standort konnte nicht ermittelt werden (' + (e.code === 1 ? 'Zugriff verweigert' : 'nicht verfügbar') + '). Bitte Ort suchen oder Koordinaten eingeben.</div>';
  }, { enableHighAccuracy: false, maximumAge: 300000, timeout: 10000 });
});

function getSegValue(field, previous) {
  const seg = document.querySelector('#horseForm .seg[data-field="' + field + '"]');
  const active = seg.querySelector('button.active');
  if (active) return active.dataset.value;
  if (previous && typeof previous[field] === 'string' && previous[field]) return previous[field];
  return seg.querySelector('button').dataset.value;
}

function samePlace(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return Math.abs(Number(a.latitude) - Number(b.latitude)) < 1e-4 && Math.abs(Number(a.longitude) - Number(b.longitude)) < 1e-4;
}
document.getElementById('horseForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = document.getElementById('hName').value.trim();
  if (!name) return;
  const latRaw = document.getElementById('hLat').value.trim();
  const lonRaw = document.getElementById('hLon').value.trim();
  const lat = parseFloat(latRaw);
  const lon = parseFloat(lonRaw);
  if ((latRaw || lonRaw) && !coordsInRange(lat, lon)) {
    showToast('Koordinaten außerhalb des Bereichs. Breite von −90 bis 90, Länge von −180 bis 180.');
    return;
  }
  let location = App.formLocation;
  const coordsDiffer = !location || !Number.isFinite(location.latitude) || Math.abs(location.latitude - lat) > 1e-4 || Math.abs(location.longitude - lon) > 1e-4;
  if (coordsInRange(lat, lon) && coordsDiffer) {
    location = { displayName: 'Manuell: ' + lat.toFixed(4) + ', ' + lon.toFixed(4), shortName: 'Manuelle Koordinaten', latitude: lat, longitude: lon };
  }
  const now = new Date().toISOString();
  const previous = App.editingHorseId ? App.horses.find((h) => h.id === App.editingHorseId) : null;
  const horseData = {
    ...(previous || {}),
    id: App.editingHorseId || uid(),
    name, location,
    housing: getSegValue('housing', previous),
    clipping: getSegValue('clipping', previous),
    coat: getSegValue('coat', previous),
    ageGroup: getSegValue('ageGroup', previous),
    bodyCondition: getSegValue('bodyCondition', previous),
    sensitivity: getSegValue('sensitivity', previous),
    notes: document.getElementById('hNotes').value.trim(),
    updatedAt: now,
    createdAt: previous ? previous.createdAt : now,
  };
  const snapshot = App.horses.map((h) => ({ ...h }));
  if (previous) {
    const idx = App.horses.findIndex((h) => h.id === App.editingHorseId);
    App.horses[idx] = horseData;
  } else {
    App.horses.push(horseData);
    if (!App.selectedHorseId) { App.selectedHorseId = horseData.id; AppStorage.setSelectedId(horseData.id); }
  }
  if (!AppStorage.saveHorses(App.horses)) {
    App.horses = snapshot;
    showToast(SAVE_FAILED_MESSAGE);
    return;
  }
  App.horses = AppStorage.getHorses();
  const locationChanged = !samePlace(previous && previous.location, horseData.location);
  if (locationChanged) invalidateHorseWeather(horseData.id);
  else {
    try { recomputeCachedNights(horseData); } catch (err) { console.error(err); }
  }
  closeHorseModal();
  renderHorseList();
  if (locationChanged) refreshHorses([horseData], App.selectedHorseId === horseData.id);
  else if (App.selectedHorseId === horseData.id) renderWetterTab();
  showToast('Pferd gespeichert.');
});

document.getElementById('btnDeleteHorse').addEventListener('click', () => {
  if (!App.editingHorseId) return;
  const horse = App.horses.find((h) => h.id === App.editingHorseId);
  const name = horse && horse.name ? horse.name : 'Dieses Pferd';
  if (!window.confirm(name + ' wirklich löschen? Das Profil liegt nur in diesem Browser und ist danach weg.')) return;
  const snapshot = App.horses.map((h) => ({ ...h }));
  const removedId = App.editingHorseId;
  App.horses = App.horses.filter((h) => h.id !== removedId);
  if (!AppStorage.saveHorses(App.horses)) {
    App.horses = snapshot;
    showToast(SAVE_FAILED_MESSAGE);
    return;
  }
  App.horses = AppStorage.getHorses();
  AppStorage.deleteHorseData(removedId);
  if (App.selectedHorseId === App.editingHorseId) {
    App.selectedHorseId = App.horses[0] ? App.horses[0].id : null;
    AppStorage.setSelectedId(App.selectedHorseId);
  }
  closeHorseModal();
  renderHorseList();
  renderWetterTab();
  showToast('Pferd gelöscht.');
});

/* =========================================================================
   TEIL 9 — WETTER-TAB (Hauptansicht)
   ========================================================================= */
function renderWetterTab() {
  const el = document.getElementById('wetterContent');
  if (App.horses.length === 0) {
    el.innerHTML = '<div class="empty"><span class="ic">🌡️</span>Noch kein Pferd angelegt.<br>Lege im Tab „Pferde" dein erstes Pferd an, um eine Empfehlung für die kommende Nacht zu sehen.</div>';
    return;
  }
  if (!App.selectedHorseId || !App.horses.find((h) => h.id === App.selectedHorseId)) {
    App.selectedHorseId = App.horses[0].id; AppStorage.setSelectedId(App.selectedHorseId);
  }
  const horse = App.horses.find((h) => h.id === App.selectedHorseId);
  const switcher = App.horses.length > 1
    ? '<div class="seg" id="horseSwitcher" style="margin-bottom:16px;">' +
        App.horses.map((h) => '<button type="button" data-id="' + escapeHtml(h.id) + '" class="' + (h.id === horse.id ? 'active' : '') + '">🐴 ' + escapeHtml(h.name) + '</button>').join('') +
      '</div>'
    : '';

  if (!horse.location) {
    el.innerHTML = switcher + '<div class="empty"><span class="ic">📍</span>Für <b style="color:var(--ink)">' + escapeHtml(horse.name) + '</b> ist noch kein Stallstandort hinterlegt.<br><br><button class="btn primary" id="btnGoSetLocation" type="button" style="width:auto;display:inline-flex;">Standort hinzufügen</button></div>';
    attachSwitcher();
    document.getElementById('btnGoSetLocation').addEventListener('click', () => openHorseModal(horse.id));
    return;
  }

  const cache = AppStorage.getWeatherCache()[horse.id];
  el.innerHTML = switcher + renderResultBlock(horse, cache);
  attachSwitcher();

  const refreshBtn = document.getElementById('btnRefreshWeather');
  if (refreshBtn) refreshBtn.addEventListener('click', () => refreshWeatherForSelected(true));

  el.querySelectorAll('[data-night]').forEach((row) => {
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    const openNight = () => { App.nightIdx = parseInt(row.dataset.night, 10); renderWetterTab(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    row.addEventListener('click', openNight);
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      openNight();
    });
  });
  el.querySelectorAll('[data-offset]').forEach((btn) => btn.addEventListener('click', () => adjustBlanketOffset(horse.id, btn.dataset.offset)));
  if (cache && cache.result) { try { const sel = getSelectedNight(cache); drawChart(horse.id, { rawWeather: sel.rawWeather }); } catch (e) { console.error('Diagramm konnte nicht gezeichnet werden:', e); } }

  function attachSwitcher() {
    const sw = document.getElementById('horseSwitcher');
    if (!sw) return;
    sw.addEventListener('click', (e) => {
      const btn = e.target.closest('button'); if (!btn) return;
      App.selectedHorseId = btn.dataset.id;
      App.nightIdx = 0;
      AppStorage.setSelectedId(App.selectedHorseId);
      renderWetterTab();
      const selected = App.horses.find((h) => h.id === App.selectedHorseId);
      if (selected && !horseCacheIsFresh(selected)) refreshWeatherForSelected(false);
    });
  }
}

const MONTHS = ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];
/** "21. auf 22. September" (bzw. "30. September auf 1. Oktober" über Monatsgrenzen) */
function fmtNightDate(sunset, sunrise) {
  const a = new Date(sunset), b = new Date(sunrise);
  if (a.getMonth() === b.getMonth()) return a.getDate() + '. auf ' + b.getDate() + '. ' + MONTHS[b.getMonth()];
  return a.getDate() + '. ' + MONTHS[a.getMonth()] + ' auf ' + b.getDate() + '. ' + MONTHS[b.getMonth()];
}
function nightLabel(sunset) {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const d1 = new Date(sunset); d1.setHours(0, 0, 0, 0);
  const diff = Math.round((d1 - d0) / 86400000);
  if (diff < 0) return 'Diese Nacht';
  return ['Heute Nacht', 'Morgen Nacht', 'Übermorgen Nacht'][diff] || new Date(sunset).toLocaleDateString('de-DE', { weekday: 'long' }) + ' Nacht';
}
function getSelectedNight(cache) {
  if (cache && cache.nights && cache.nights.length) return cache.nights[Math.min(App.nightIdx, cache.nights.length - 1)];
  return cache && cache.result ? { sunset: cache.rawWeather && cache.rawWeather.sunset, sunrise: cache.rawWeather && cache.rawWeather.sunrise, result: cache.result, rawWeather: cache.rawWeather } : null;
}
function fmtBlanket(b) {
  if (!b) return '—';
  if (typeof b.point === 'number' && Number.isFinite(b.point)) return b.point + ' g';
  if (Array.isArray(b.range) && b.range.length >= 2 && typeof b.range[0] === 'number' && typeof b.range[1] === 'number' && Number.isFinite(b.range[0]) && Number.isFinite(b.range[1])) {
    return b.range[0] + '–' + b.range[1] + ' g';
  }
  return '—';
}

function renderNightList(cache) {
  if (!cache.nights || cache.nights.length < 2) return '';
  let h = '<h3 style="margin:18px 0 10px;font-size:1.05rem;">Die nächsten Nächte</h3>';
  cache.nights.forEach((n, i) => {
    const r = n.result, w = n.rawWeather;
    if (!r || !r.blanket || !r.confidence || !w) return;
    const accent = r.confidence.level === 'low' ? 'row--accent-ember' : (r.blanket.range && r.blanket.range[1] === 0 ? 'row--accent-moss' : 'row--accent-straw');
    const dot = { high: '🟢', medium: '🟡', low: '🔴' }[r.confidence.level];
    h += '<div class="row ' + accent + '" data-night="' + i + '" style="' + (i === App.nightIdx ? 'background:var(--dusk-2);outline:1px solid var(--straw);' : '') + '">' +
      '<div class="row__main">' +
        '<div class="row__title">' + nightLabel(n.sunset) + '</div>' +
        '<div class="row__sub">' + fmtNightDate(n.sunset, n.sunrise) + '</div>' +
        '<div class="row__sub">🌡️ ' + fmtTemp(w.minActualNight) + ' · 🥶 ' + fmtTemp(w.minApparentNight) + ' · 💨 max ' + Math.round(w.maxWindNight || 0) + ' km/h · 🌧️ ' + fmtPrecip(w.precipProbNight) + '</div>' +
      '</div>' +
      '<div class="row__value">' + fmtBlanket(r.blanket) + '<div class="row__sub" style="text-align:right;">' + dot + '</div></div>' +
    '</div>';
  });
  return h;
}

function renderResultBlock(horse, cache) {
  const now = Date.now();
  const stale = cache && cache.updatedAt && (now - cache.updatedAt > App.settings.intervalMinutes * 60000 * 2);
  const failed = cache && cache.failed;

  let html = '';

  if (failed && !cache.result) {
    html += '<div class="warning-banner"><b>⚠️ Wetterdaten konnten nicht aktualisiert werden.</b><br>' +
      (cache.updatedAt ? 'Letzte erfolgreiche Aktualisierung: ' + fmtTime(cache.updatedAt) : 'Es liegen noch keine Wetterdaten vor.') +
      (cache.errorMessage ? '<br><span class="subtle">Fehlerdetail: ' + escapeHtml(cache.errorMessage) + '</span>' : '') + '</div>';
  }
  const night = cache && cache.result ? getSelectedNight(cache) : null;
  const r = night && night.result;
  if (!cache || !r || !r.blanket || !r.confidence || !r.curve) {
    html += '<div class="empty"><span class="ic">🔄</span>Lade Wetterdaten für die kommende Nacht ...</div>';
    html += '<button class="btn ghost" id="btnRefreshWeather" type="button">🔄 Wetter aktualisieren</button>';
    return html;
  }
  const rawW = night.rawWeather;
  const b = r.blanket;
  const gramsText = fmtBlanket(b).replace(/ g$/, '');
  const gramsClass = b.point == null && b.range ? 'hero__grams is-range' : 'hero__grams';
  const moon = moonPhase(night.sunset ? new Date(night.sunset) : new Date());

  if (stale) html += '<div class="stale-banner">⚠️ Diese Daten sind möglicherweise veraltet (Stand: ' + fmtTime(cache.updatedAt) + ').</div>';
  if (failed) html += '<div class="stale-banner">⚠️ Letzte Aktualisierung fehlgeschlagen — es werden die zuletzt erfolgreich geladenen Daten angezeigt.' +
    (cache.errorMessage ? '<br><span class="subtle">Fehlerdetail: ' + escapeHtml(cache.errorMessage) + '</span>' : '') + '</div>';

  (Array.isArray(r.warnings) ? r.warnings : []).forEach((w) => { html += '<div class="warning-banner">⚠️ ' + escapeHtml(w) + '</div>'; });

  html += '<div class="hero">' +
    '<div class="hero__eyebrow">' + (night.sunset ? nightLabel(night.sunset) + ' · ' + fmtNightDate(night.sunset, night.sunrise) : 'Heute Nacht') + '</div>' +
    '<div class="hero__horse">🐴 ' + escapeHtml(horse.name) + '</div>' +
    '<div class="' + gramsClass + '">🧥 ' + gramsText + '<span class="unit">g</span></div>';
  if (b.point === null) html += '<div class="hero__range">Nicht eindeutig. Zwischen ' + b.range[0] + ' und ' + b.range[1] + ' g kann eine Decke passen.</div>';
  else html += '<div class="hero__range">Passend wäre eine Decke mit ' + b.point + ' g.</div>';
  const rainHint = rainBlanketHint(rawW);
  if (rainHint) html += '<p class="hero__rain">' + escapeHtml(rainHint) + '</p>';

  html += '<div class="hero__chips">' +
    '<div class="chip"><span class="lab">🌡️ Tatsächlich</span>' + fmtTemp(r.curve.min) + '</div>' +
    (rawW ? '<div class="chip"><span class="lab">🥶 Gefühlt</span>' + fmtTemp(rawW.minApparentNight) + '</div>' : '') +
    '<div class="chip"><span class="lab">🏠</span>' + housingLabel(horse.housing) + '</div>' +
    '<div class="chip"><span class="lab">🌙</span>' + moon.icon + ' ' + moon.name + '</div>' +
  '</div>';

  const confLabel = { high: '🟢 Hoch', medium: '🟡 Mittel', low: '🔴 Niedrig' }[r.confidence.level];
  html += '<div class="confidence-badge ' + r.confidence.level + '">Konfidenz ' + confLabel + '</div>';
  if (r.confidence.level !== 'high' && r.confidence.reasons && r.confidence.reasons.length) {
    html += '<p class="subtle confidence-why">' + escapeHtml(r.confidence.reasons.join(' ')) + '</p>';
  }

  const offset = Number.isFinite(Number(horse.blanketOffset)) ? Number(horse.blanketOffset) : 0;
  html += '<div class="feedback">' +
    '<p class="subtle">' + (offset === 0 ? 'Keine persönliche Anpassung.' : 'Persönliche Anpassung: ' + (offset > 0 ? '+' : '') + offset + ' g.') + '</p>' +
    '<div class="seg">' +
      '<button type="button" data-offset="too-warm">Zu warm gedeckt</button>' +
      '<button type="button" data-offset="fit">Passend</button>' +
      '<button type="button" data-offset="too-cold">Zu kalt gedeckt</button>' +
    '</div>' +
    (offset !== 0 ? '<button type="button" class="reset" data-offset="reset">Anpassung zurücksetzen</button>' : '') +
    '</div>';

  html += renderWhyBlock(horse, r, rawW);

  html += '</div>';

  html += '<div class="chart-wrap" id="tempChart"></div>';
  html += renderNightList(cache);

  html += '<p class="subtle" style="margin-top:14px;">Beobachte dein Pferd und passe die Decke an sein tatsächliches Wärmeempfinden an. Diese App ersetzt keine tiermedizinische Beratung.</p>';

  html += '<button class="btn ghost" id="btnRefreshWeather" type="button" style="margin-top:10px;">🔄 Wetter aktualisieren</button>' +
    '<p class="subtle" style="text-align:center;margin-top:8px;">Letzte Aktualisierung: ' + (cache.updatedAt ? fmtTime(cache.updatedAt) : '—') + '</p>';

  return html;
}

function renderWhyBlock(horse, r, rawWeather) {
  const clippingLabel = CLIPPING_LABEL[horse.clipping] || 'Schur nicht angegeben';
  const coatLabel = COAT_LABEL[horse.coat] || 'Fell nicht angegeben';
  const rainNote = rawWeather ? (typeof rawWeather.precipProbNight === 'number' ? ((rawWeather.precipProbNight > 30 ? 'erhöht' : 'gering') + ', höchste Stunde ' + Math.round(rawWeather.precipProbNight) + ' %') : 'keine Wahrscheinlichkeit gemeldet') : '—';
  return '<details class="why">' +
    '<summary>Warum ' + (r.blanket.point !== null ? r.blanket.point + ' g' : r.blanket.range.join('–') + ' g') + '?</summary>' +
    '<div class="why-grid">' +
      '<div class="why-item"><span class="ic">🌡️</span><div class="lab">Tatsächliche Tiefsttemperatur</div><div class="val">' + fmtTemp(r.curve.min) + '</div></div>' +
      '<div class="why-item"><span class="ic">🥶</span><div class="lab">Gefühlte Tiefsttemperatur</div><div class="val">' + (rawWeather ? fmtTemp(rawWeather.minApparentNight) : '—') + '</div></div>' +
      '<div class="why-item"><span class="ic">📊</span><div class="lab">Mittelwert der Nacht (tatsächlich)</div><div class="val">' + fmtTemp(r.curve.mean) + '</div></div>' +
      (rawWeather && typeof rawWeather.modelSpreadDegrees === 'number' ? '<div class="why-item"><span class="ic">🛰️</span><div class="lab">Abweichung der Leitmodelle</div><div class="val">Ø ' + rawWeather.modelSpreadDegrees.toFixed(1).replace('.', ',') + ' °C</div></div>' : '') +
      '<div class="why-item"><span class="ic">💨</span><div class="lab">Wind (Maximum)</div><div class="val">' + (rawWeather ? Math.round(rawWeather.maxWindNight) + ' km/h' : '—') + '</div></div>' +
      '<div class="why-item"><span class="ic">🏠</span><div class="lab">Haltung</div><div class="val">' + housingLabel(horse.housing) + '</div></div>' +
      '<div class="why-item"><span class="ic">🌧️</span><div class="lab">Niederschlag</div><div class="val">' + rainNote + '</div></div>' +
      '<div class="why-item"><span class="ic">🐴</span><div class="lab">Fell / Schur</div><div class="val">' + coatLabel + ' · ' + clippingLabel + '</div></div>' +
    '</div>' +
    '<p class="why-note">Berechnungsgrundlage: zeitgewichtete Kältebelastung über die gesamte Nacht (nicht nur der Tiefstwert), verstärkt durch Wind, Böen und Nässe, angepasst an Haltungsform und individuelle Pferdeeigenschaften. Rohwert vor Rundung: ' + Math.round(r.rawInsulation) + ' g. Die „gefühlte Temperatur" ist ein menschliches Empfindungsmaß (Wind, Feuchtigkeit, Sonneneinstrahlung) und fließt nicht direkt in die Deckenberechnung ein — Pferde haben ein anderes Fell und eine andere Thermoregulation als Menschen (siehe Grundlagen-Tab).</p>' +
  '</details>';
}

function drawChart(horseId, cache) {
  const host = document.getElementById('tempChart');
  if (!host || !cache.rawWeather || !cache.rawWeather.chartPoints || cache.rawWeather.chartPoints.length < 2) return;
  const pts = cache.rawWeather.chartPoints;
  const { sunset, sunrise } = cache.rawWeather;
  const W = 640, H = 240, padL = 40, padR = 12, padT = 14, padB = 30;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const allT = pts.flatMap((p) => [p.temperature, p.apparentTemperature]);
  const yMin = Math.floor(Math.min(...allT) - 1);
  const yMax = Math.max(yMin + 1, Math.ceil(Math.max(...allT) + 1));
  const x = (t) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - yMin) / (yMax - yMin)) * (H - padT - padB);
  const line = (key) => pts.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p[key]).toFixed(1)).join(' ');
  const fmtH = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

  // Horizontale Hilfslinien
  const step = (yMax - yMin) > 12 ? 4 : 2;
  let grid = '';
  for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) {
    grid += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="rgba(255,255,255,.07)"/>' +
      '<text x="' + (padL - 6) + '" y="' + (y(v) + 4) + '" fill="#9BA3B0" font-size="11" text-anchor="end">' + v + '°</text>';
  }
  // Zeitachse (ca. 6 Beschriftungen)
  let xl = '';
  const every = Math.max(1, Math.round(pts.length / 6));
  pts.forEach((p, i) => { if (i % every === 0) xl += '<text x="' + x(p.t) + '" y="' + (H - 10) + '" fill="#9BA3B0" font-size="11" text-anchor="middle">' + fmtH(p.t) + '</text>'; });
  // Nachtfläche (Sonnenuntergang bis Sonnenaufgang)
  const nx0 = Math.max(padL, x(sunset)), nx1 = Math.min(W - padR, x(sunrise));
  const night = nx1 > nx0 ? '<rect x="' + nx0 + '" y="' + padT + '" width="' + (nx1 - nx0) + '" height="' + (H - padT - padB) + '" fill="rgba(127,178,206,.07)"/>' : '';
  const marker = (t, label) => (t >= t0 && t <= t1)
    ? '<line x1="' + x(t) + '" x2="' + x(t) + '" y1="' + padT + '" y2="' + (H - padB) + '" stroke="#7FB2CE" stroke-dasharray="3 4" opacity=".7"/>' +
      '<text x="' + (x(t) + 4) + '" y="' + (padT + 11) + '" fill="#7FB2CE" font-size="10">' + label + '</text>' : '';
  // Tiefpunkt
  const minPt = pts.reduce((a, b) => (b.temperature < a.temperature ? b : a));
  const minMark = '<circle cx="' + x(minPt.t) + '" cy="' + y(minPt.temperature) + '" r="4.5" fill="#E3A857"/>' +
    '<text x="' + Math.min(W - padR - 30, Math.max(padL + 30, x(minPt.t))) + '" y="' + (y(minPt.temperature) + 18) + '" fill="#E3A857" font-size="11" text-anchor="middle">' +
    fmtTemp(minPt.temperature) + ' · ' + fmtH(minPt.t) + '</text>';

  const summary = 'Tiefstwert ' + fmtTemp(minPt.temperature) + ' um ' + fmtH(minPt.t) + '.';
  host.innerHTML =
    '<p class="chart-summary">' + summary + '</p>' +
    '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + escapeHtml('Temperaturverlauf der Nacht. ' + summary) + '">' +
      night + grid + xl + marker(sunset, 'Sonnenuntergang') + marker(sunrise, 'Sonnenaufgang') +
      '<path d="' + line('apparentTemperature') + '" fill="none" stroke="#7FB2CE" stroke-width="2" stroke-dasharray="5 4"/>' +
      '<path d="' + line('temperature') + '" fill="none" stroke="#E3A857" stroke-width="2.5"/>' +
      minMark +
    '</svg>' +
    '<div class="chart-legend"><span><i style="border-color:#E3A857"></i>Tatsächlich</span><span><i style="border-color:#7FB2CE;border-top-style:dashed"></i>Gefühlt</span><span>Getönt: Nacht</span></div>';
}

/* =========================================================================
   TEIL 10 — WETTER LADEN & ENGINE AUFRUFEN
   ========================================================================= */
let refreshInFlight = false;
let refreshQueued = new Map();
let refreshQueuedManual = false;
let weatherToken = 0;
const horseWeatherToken = new Map();

function invalidateHorseWeather(id) {
  weatherToken += 1;
  horseWeatherToken.set(id, weatherToken);
  AppStorage.deleteHorseData(id);
}
function setWeatherLoading(on) {
  document.querySelectorAll('#btnRefreshWeather').forEach((btn) => {
    btn.disabled = on;
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
    btn.textContent = on ? 'Wetter wird geladen …' : '🔄 Wetter aktualisieren';
  });
  const host = document.getElementById('wetterContent');
  if (!host) return;
  let note = document.getElementById('weatherLoading');
  if (on && !note) {
    note = document.createElement('p');
    note.id = 'weatherLoading';
    note.className = 'subtle weather-loading';
    note.setAttribute('role', 'status');
    note.textContent = 'Wetterdaten werden geladen. Bei schwachem Empfang bricht der Abruf nach etwa 12 Sekunden ab.';
    host.prepend(note);
  } else if (!on && note) {
    note.remove();
  }
}
async function refreshHorses(horses, manual) {
  const list = (horses || []).filter((h) => h && h.location);
  if (!list.length) return;
  if (refreshInFlight) {
    for (const horse of list) refreshQueued.set(horse.id, horse);
    if (manual) refreshQueuedManual = true;
    if (manual) showToast('Ein Wetterabruf läuft noch. Die übrigen Pferde folgen direkt danach.');
    return;
  }
  refreshInFlight = true;
  const tokens = new Map(list.map((horse) => [horse.id, horseWeatherToken.get(horse.id) || 0]));
  setWeatherLoading(true);
  let anyFailed = false;
  try {
    const loaded = await loadHorsesWeather(list);
    for (const item of loaded) {
      if ((horseWeatherToken.get(item.id) || 0) !== tokens.get(item.id)) continue;
      if (item.ok) {
        AppStorage.saveWeatherCacheFor(item.id, item.cache);
        continue;
      }
      anyFailed = true;
      console.error(item.error);
      const existing = AppStorage.getWeatherCache()[item.id];
      const message = item.error && item.error.message ? item.error.message : String(item.error);
      AppStorage.saveWeatherCacheFor(item.id, { result: existing ? existing.result : null, rawWeather: existing ? existing.rawWeather : null, nights: existing ? existing.nights : null, updatedAt: existing ? existing.updatedAt : null, failed: true, errorMessage: message });
    }
  } finally {
    refreshInFlight = false;
    setWeatherLoading(false);
  }
  safeRender();
  if (manual) showToast(anyFailed ? '⚠️ Wetterdaten konnten nicht vollständig geladen werden.' : 'Wetter aktualisiert.');
  if (refreshQueued.size) {
    const next = [...refreshQueued.values()];
    const nextManual = refreshQueuedManual;
    refreshQueued = new Map();
    refreshQueuedManual = false;
    await refreshHorses(next, nextManual);
  }
}

async function refreshWeatherForSelected(manual) {
  if (manual) {
    await refreshHorses(App.horses, true);
    return;
  }
  const horse = App.horses.find((h) => h.id === App.selectedHorseId);
  if (!horse || !horse.location) return;
  await refreshHorses([horse], false);
}

/** Darstellung getrennt vom Datenabruf: ein Zeichenfehler darf nie als
 * "Wetterdaten fehlgeschlagen" gemeldet werden. */
function safeRender() {
  try { renderWetterTab(); } catch (e) { console.error('Darstellungsfehler (Wetter-Tab):', e); }
  try { renderHorseList(); } catch (e) { console.error('Darstellungsfehler (Pferdeliste):', e); }
}

function fmtPrecip(p) {
  return typeof p === 'number' && Number.isFinite(p) ? 'max ' + Math.round(p) + ' %' : 'keine Angabe';
}
function rainBlanketHint(raw) {
  if (!raw) return '';
  const prob = typeof raw.precipProbNight === 'number' && Number.isFinite(raw.precipProbNight) ? raw.precipProbNight : null;
  const wind = typeof raw.maxWindNight === 'number' && Number.isFinite(raw.maxWindNight) ? raw.maxWindNight : 0;
  let peak = null;
  if (Array.isArray(raw.chartPoints)) {
    raw.chartPoints.forEach((p) => {
      if (p && typeof p.precipitation === 'number' && (peak === null || p.precipitation > peak.mm)) peak = { mm: p.precipitation, t: p.t };
    });
  }
  const mm = peak ? peak.mm : 0;
  const rainy = (prob !== null && prob >= 60) || mm >= 1;
  const windAndRain = wind >= 20 && ((prob !== null && prob >= 40) || mm >= 0.3);
  if (!rainy && !windAndRain) return '';
  let detail = '';
  if (peak && peak.mm >= 0.1) {
    const amount = peak.mm.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const when = Number.isFinite(peak.t) ? ' gegen ' + new Date(peak.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '';
    detail = ' Bis ' + amount + ' mm/h' + when + '.';
  } else if (prob !== null) {
    detail = ' Regenwahrscheinlichkeit bis ' + Math.round(prob) + ' %.';
  }
  return 'Es kann nass werden. Ob die Decke Wasser abhält, zählt hier oft mehr als die Grammzahl.' + detail;
}
function horseCacheIsFresh(horse) {
  const cache = AppStorage.getWeatherCache()[horse.id];
  if (!cache || !cache.updatedAt || (cache.failed && !cache.result)) return false;
  return (Date.now() - cache.updatedAt) / 60000 < App.settings.intervalMinutes;
}
function recomputeCachedNights(horse) {
  const cache = AppStorage.getWeatherCache()[horse.id];
  if (!cache || !cache.nights) return;
  cache.nights = cache.nights.map((n, idx) => {
    const hourly = n.rawWeather && n.rawWeather.chartPoints;
    if (!hourly || hourly.length < 2) return n;
    const result = computeBlanketRecommendation({
      hourly, sunset: n.sunset, sunrise: n.sunrise, housing: horse.housing, horse,
      modelSpreadDegrees: n.rawWeather.modelSpreadDegrees || 0, forecastDays: idx + 1, unreliable: !!n.rawWeather.unreliable,
    });
    return { ...n, result };
  });
  cache.result = cache.nights[0].result;
  cache.rawWeather = cache.nights[0].rawWeather;
  AppStorage.saveWeatherCacheFor(horse.id, cache);
}
function adjustBlanketOffset(horseId, mode) {
  const idx = App.horses.findIndex((h) => h.id === horseId);
  if (idx < 0) return;
  const horse = { ...App.horses[idx] };
  const current = Number.isFinite(Number(horse.blanketOffset)) ? Number(horse.blanketOffset) : 0;
  const next = nextBlanketOffset(current, mode);
  if (mode === 'fit') {
    showToast('Passt so.', 'quiet');
    return;
  }
  horse.blanketOffset = next;
  horse.updatedAt = new Date().toISOString();
  const snapshot = App.horses.map((h) => ({ ...h }));
  App.horses[idx] = horse;
  if (!AppStorage.saveHorses(App.horses)) {
    App.horses = snapshot;
    showToast(SAVE_FAILED_MESSAGE);
    return;
  }
  App.horses = AppStorage.getHorses();
  const savedHorse = App.horses.find((h) => h.id === horseId) || horse;
  try { recomputeCachedNights(savedHorse); }
  catch (err) {
    console.error(err);
    showToast('Die Anpassung ist gespeichert. Die Empfehlung konnte gerade nicht neu gerechnet werden.');
  }
  renderWetterTab();
  showToast(mode === 'reset' ? 'Persönliche Anpassung zurückgesetzt.' : 'Persönliche Anpassung: ' + (next > 0 ? '+' : '') + next + ' g.');
}
function maybeAutoRefresh() {
  if (!App.settings.autoRefresh) return;
  const due = App.horses.filter((h) => {
    if (!h.location) return false;
    const cache = AppStorage.getWeatherCache()[h.id];
    const ageMinutes = cache && cache.updatedAt ? (Date.now() - cache.updatedAt) / 60000 : Infinity;
    return ageMinutes >= App.settings.intervalMinutes;
  });
  if (due.length) refreshHorses(due, false);
}

/* =========================================================================
   TEIL 11 — EINSTELLUNGEN
   ========================================================================= */
let modalReturnFocus = null;
function openDialog(backdrop) {
  modalReturnFocus = document.activeElement;
  backdrop.classList.remove('hidden');
  backdrop.setAttribute('aria-hidden', 'false');
  const dialog = backdrop.querySelector('[role="dialog"]');
  if (dialog) dialog.focus();
}
function dialogIsOpen() {
  return !!document.querySelector('.modal-backdrop:not(.hidden)');
}
let profileReloadPending = false;
function reloadProfilesFromStorage() {
  if (dialogIsOpen()) {
    profileReloadPending = true;
    return;
  }
  profileReloadPending = false;
  App.horses = AppStorage.getHorses();
  App.selectedHorseId = AppStorage.getSelectedId();
  App.settings = AppStorage.getSettings();
  safeRender();
}
function closeDialog(backdrop) {
  backdrop.classList.add('hidden');
  backdrop.setAttribute('aria-hidden', 'true');
  if (modalReturnFocus && typeof modalReturnFocus.focus === 'function') modalReturnFocus.focus();
  modalReturnFocus = null;
  if (profileReloadPending) reloadProfilesFromStorage();
}
document.getElementById('btnSettings').addEventListener('click', () => {
  document.getElementById('setAutoRefresh').checked = App.settings.autoRefresh;
  document.getElementById('setInterval').value = App.settings.intervalMinutes;
  openDialog(document.getElementById('settingsModalBackdrop'));
});
document.getElementById('btnCloseSettings').addEventListener('click', () => {
  const next = {
    autoRefresh: document.getElementById('setAutoRefresh').checked,
    intervalMinutes: clamp(parseInt(document.getElementById('setInterval').value, 10) || 30, 10, 180),
  };
  if (!AppStorage.saveSettings(next)) { showToast(SAVE_FAILED_MESSAGE); return; }
  App.settings = next;
  closeDialog(document.getElementById('settingsModalBackdrop'));
  scheduleAutoRefresh();
});
function isIos() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
document.getElementById('btnExportHorses').addEventListener('click', async () => {
  const json = JSON.stringify(AppStorage.exportBundle(), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const file = new File([blob], 'stalllaterne-pferde.json', { type: 'application/json' });
  if (isIos() && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Stalllaterne' });
      showToast('Profile geteilt. Bewahre die Datei außerhalb des Browsers auf.');
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'stalllaterne-pferde.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast('Profile exportiert. Bewahre die Datei außerhalb des Browsers auf.');
});
document.getElementById('importHorses').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 1024 * 1024) { showToast('Die Datei ist größer als 1 MB. Nichts wurde geändert.'); return; }
  let data;
  try { data = JSON.parse(await file.text()); }
  catch (err) { showToast('Die Datei ist kein gültiges JSON. Nichts wurde geändert.'); return; }
  const result = AppStorage.importBundle(data);
  if (!result.ok) { showToast(result.message); return; }
  App.horses = AppStorage.getHorses();
  App.selectedHorseId = AppStorage.getSelectedId();
  App.settings = AppStorage.getSettings();
  renderHorseList();
  renderWetterTab();
  showToast(result.skipped
    ? result.imported + ' Profile übernommen, ' + result.skipped + ' ungültige Einträge übersprungen. Vorhandene Pferde bleiben erhalten.'
    : result.imported + ' Profile übernommen. Vorhandene Pferde bleiben erhalten.');
});
document.querySelectorAll('.modal-backdrop').forEach((bd) => bd.addEventListener('click', (e) => {
  if (e.target !== bd) return;
  if (bd.id === 'horseModalBackdrop') closeHorseModal();
  else closeDialog(bd);
}));
document.addEventListener('keydown', (e) => {
  const open = document.querySelector('.modal-backdrop:not(.hidden)');
  if (!open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (open.id === 'horseModalBackdrop') closeHorseModal();
    else closeDialog(open);
    return;
  }
  if (e.key !== 'Tab') return;
  const nodes = [...open.querySelectorAll('button, [href], input, select, textarea')].filter((el) => !el.disabled && el.offsetParent !== null);
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

function scheduleAutoRefresh() {
  if (App.refreshTimer) clearInterval(App.refreshTimer);
  App.refreshTimer = setInterval(maybeAutoRefresh, 5 * 60000);
}

/* =========================================================================
   TEIL 12 — INIT (Abschnitt 37)
   ========================================================================= */
function init() {
  App.horses = AppStorage.getHorses();
  App.selectedHorseId = AppStorage.getSelectedId();
  App.settings = AppStorage.getSettings();
  renderHorseList();
  renderWetterTab();
  switchTab('wetter');
  maybeAutoRefresh();
  scheduleAutoRefresh();
  window.addEventListener('online', () => {
    if (document.visibilityState === 'visible') maybeAutoRefresh();
  });
  window.addEventListener('storage', (event) => {
    if (event.key && !String(event.key).startsWith('pd_')) return;
    reloadProfilesFromStorage();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    reloadProfilesFromStorage();
    maybeAutoRefresh();
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then((reg) => { if (reg) reg.update(); }).catch(() => {});
    }
  });
  if ('serviceWorker' in navigator) {
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      showUpdateBanner();
    });
    navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});
  }
}
function showUpdateBanner() {
  if (document.getElementById('updateBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBanner';
  bar.className = 'update-banner';
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = 'Neue Version verfügbar.';
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'btnReloadApp';
  button.textContent = 'Neu laden';
  button.addEventListener('click', () => {
    if (document.querySelector('.modal-backdrop:not(.hidden)')) {
      text.textContent = 'Speichere oder schließe zuerst das offene Fenster. Danach neu laden.';
      return;
    }
    location.reload();
  });
  bar.append(text, button);
  document.body.prepend(bar);
}
init();

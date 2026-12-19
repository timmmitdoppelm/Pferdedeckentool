// Pferdeprofile bleiben unter diesen festen Schlüsseln.
// Ein fehlgeschlagenes Lesen darf sie nicht mit einer leeren Liste überschreiben.

let horseStorageUnreadable = false;
// Signaturen vom letzten erfolgreichen Lesen. Damit unterscheidet das Speichern
// eigene Änderungen von Löschungen und Änderungen eines anderen Tabs.
let horsesAtRead = null;

export const SAVE_FAILED_MESSAGE = 'Speichern fehlgeschlagen. Im privaten Fenster oder bei vollem Speicher bleiben die bisherigen Profile unverändert.';

function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') navigator.storage.persist();
  } catch (e) { /* Browser verweigert den Antrag, die Daten bleiben trotzdem lokal. */ }
}

const HORSE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHOICES = {
  housing: ['closed', 'paddock', 'open'],
  clipping: ['none', 'partial', 'full'],
  coat: ['low', 'normal', 'high'],
  ageGroup: ['young', 'adult', 'senior'],
  bodyCondition: ['thin', 'normal', 'robust'],
  sensitivity: ['coldEasily', 'normal', 'robust'],
};

function textField(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

export const PROFILE_DEFAULTS = {
  housing: 'paddock', clipping: 'none', coat: 'normal', ageGroup: 'adult', bodyCondition: 'normal', sensitivity: 'normal',
};

export function sanitizeImportedHorse(horse) {
  if (!horse || typeof horse !== 'object') return null;
  if (typeof horse.id !== 'string' || !HORSE_ID.test(horse.id)) return null;
  const name = textField(horse.name, 80);
  if (!name) return null;
  const clean = { id: horse.id, name };
  for (const [field, allowed] of Object.entries(CHOICES)) {
    if (horse[field] == null || horse[field] === '') continue;
    if (!allowed.includes(horse[field])) return null;
    clean[field] = horse[field];
  }
  if ('location' in horse) {
    if (horse.location == null) clean.location = null;
    else {
      if (typeof horse.location !== 'object') return null;
      const lat = Number(horse.location.latitude);
      const lon = Number(horse.location.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
      clean.location = {
        displayName: textField(horse.location.displayName, 200),
        shortName: textField(horse.location.shortName, 80),
        latitude: lat,
        longitude: lon,
      };
    }
  }
  if ('notes' in horse) clean.notes = textField(horse.notes, 500);
  if ('createdAt' in horse) clean.createdAt = textField(horse.createdAt, 40);
  if ('updatedAt' in horse) clean.updatedAt = textField(horse.updatedAt, 40);
  const offset = Number(horse.blanketOffset);
  if (Number.isFinite(offset)) clean.blanketOffset = Math.max(-100, Math.min(100, offset));
  return clean;
}

const HORSES_BACKUP = 'pd_horses_backup';
const MAX_IMPORTED_HORSES = 200;

function backupHorsesRaw(raw) {
  try {
    if (raw && !localStorage.getItem(HORSES_BACKUP)) localStorage.setItem(HORSES_BACKUP, raw);
  } catch (e) { /* Backup ist nur ein Schutz, kein zweiter Speicherort. */ }
}

function horseSignature(horse) {
  const clean = sanitizeImportedHorse(horse);
  return clean ? JSON.stringify(clean) : '';
}

function mergeHorseLists(incoming, freshHorses, snapshot) {
  const freshById = new Map(freshHorses.map((horse) => [horse.id, horse]));
  const keep = new Map();
  for (const horse of freshHorses) {
    if (!snapshot.has(horse.id)) keep.set(horse.id, horse);
  }
  for (const horse of incoming) {
    const snap = snapshot.get(horse.id);
    if (!snap) {
      keep.set(horse.id, horse);
      continue;
    }
    if (horseSignature(horse) === snap) {
      if (freshById.has(horse.id)) keep.set(horse.id, freshById.get(horse.id));
      continue;
    }
    keep.set(horse.id, horse);
  }
  const merged = [];
  const placed = new Set();
  for (const horse of [...freshHorses, ...incoming]) {
    if (!keep.has(horse.id) || placed.has(horse.id)) continue;
    merged.push(keep.get(horse.id));
    placed.add(horse.id);
  }
  return merged;
}

function horseListFromRaw(raw) {
  if (!raw) return { horses: [], deviant: false, unreadable: false };
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) { return { horses: [], deviant: false, unreadable: true }; }
  if (!Array.isArray(parsed)) return { horses: [], deviant: true, unreadable: false };
  const horses = [];
  let deviant = false;
  for (const entry of parsed) {
    const clean = sanitizeImportedHorse(entry);
    if (!clean) { deviant = true; continue; }
    horses.push(clean);
  }
  if (horses.length !== parsed.length) deviant = true;
  return { horses, deviant, unreadable: false };
}

export const AppStorage = {
  KEYS: { horses: 'pd_horses', selected: 'pd_selectedHorseId', settings: 'pd_settings', weatherCache: 'pd_weatherCache' },
  read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      if (key === this.KEYS.horses) horseStorageUnreadable = true;
      return fallback;
    }
  },
  write(key, value) {
    try {
      const encoded = JSON.stringify(value);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    } catch (e) {
      console.error('Speichern fehlgeschlagen', e);
      return false;
    }
  },
  getHorses() {
    let raw = null;
    try { raw = localStorage.getItem(this.KEYS.horses); } catch (e) { raw = null; }
    const parsed = horseListFromRaw(raw);
    if (parsed.unreadable) horseStorageUnreadable = true;
    if (parsed.deviant) backupHorsesRaw(raw);
    horsesAtRead = new Map(parsed.horses.map((horse) => [horse.id, horseSignature(horse)]));
    return parsed.horses;
  },
  saveHorses(horses) {
    const incoming = Array.isArray(horses) ? horses.filter((h) => h && h.id) : [];
    if (horseStorageUnreadable && incoming.length === 0) return false;
    let merged = incoming;
    if (horsesAtRead) {
      let raw = null;
      try { raw = localStorage.getItem(this.KEYS.horses); } catch (e) { raw = null; }
      const fresh = horseListFromRaw(raw);
      if (fresh.unreadable) {
        if (!incoming.length) return false;
        merged = incoming;
      } else {
        if (fresh.deviant) backupHorsesRaw(raw);
        merged = mergeHorseLists(incoming, fresh.horses, horsesAtRead);
      }
    }
    if (merged.length) horseStorageUnreadable = false;
    const ok = this.write(this.KEYS.horses, merged);
    if (ok) {
      horsesAtRead = new Map(merged.map((horse) => [horse.id, horseSignature(horse)]));
      requestPersistentStorage();
    }
    return ok;
  },
  getSelectedId() { return this.read(this.KEYS.selected, null); },
  setSelectedId(id) { return this.write(this.KEYS.selected, id); },
  getSettings() {
    const defaults = { autoRefresh: true, intervalMinutes: 30 };
    const stored = this.read(this.KEYS.settings, defaults);
    if (!stored || typeof stored !== 'object') return defaults;
    const interval = Number(stored.intervalMinutes);
    return { autoRefresh: stored.autoRefresh !== false, intervalMinutes: Number.isFinite(interval) ? Math.max(10, Math.min(180, interval)) : defaults.intervalMinutes };
  },
  saveSettings(s) { return this.write(this.KEYS.settings, s); },
  getWeatherCache() {
    const stored = this.read(this.KEYS.weatherCache, {});
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return stored;
  },
  saveWeatherCacheFor(horseId, entry) {
    const all = this.getWeatherCache();
    all[horseId] = entry;
    return this.write(this.KEYS.weatherCache, all);
  },
  deleteHorseData(horseId) {
    const all = this.getWeatherCache();
    delete all[horseId];
    return this.write(this.KEYS.weatherCache, all);
  },
  exportBundle() {
    return {
      app: 'stalllaterne',
      version: 1,
      exportedAt: new Date().toISOString(),
      horses: this.getHorses(),
      selectedHorseId: this.getSelectedId(),
      settings: this.getSettings(),
    };
  },
  importBundle(data) {
    if (!data || data.app !== 'stalllaterne' || data.version !== 1 || !Array.isArray(data.horses)) {
      return { ok: false, message: 'Diese Datei ist kein Stalllaterne-Export.' };
    }
    if (data.horses.length > MAX_IMPORTED_HORSES) {
      return { ok: false, message: 'Die Datei enthält mehr als ' + MAX_IMPORTED_HORSES + ' Profile. Nichts wurde übernommen.' };
    }
    if (horseStorageUnreadable) return { ok: false, message: 'Die vorhandenen Profile konnten nicht gelesen werden. Import abgebrochen, nichts wurde überschrieben.' };
    const accepted = [];
    let skipped = 0;
    for (const horse of data.horses) {
      const clean = sanitizeImportedHorse(horse);
      if (!clean) { skipped++; continue; }
      accepted.push(clean);
    }
    if (!accepted.length) return { ok: false, message: 'Die Datei enthält keine gültigen Pferdeprofile. Nichts wurde übernommen.' };
    const byId = new Map(this.getHorses().map((h) => [h.id, h]));
    for (const horse of accepted) {
      const prev = byId.get(horse.id) || {};
      const mergedHorse = { ...PROFILE_DEFAULTS, ...prev, ...horse };
      if (!mergedHorse.createdAt) mergedHorse.createdAt = new Date().toISOString();
      byId.set(horse.id, mergedHorse);
    }
    const merged = [...byId.values()];
    if (!this.saveHorses(merged)) return { ok: false, message: SAVE_FAILED_MESSAGE };
    const stored = this.getHorses();
    if (typeof data.selectedHorseId === 'string' && HORSE_ID.test(data.selectedHorseId) && merged.some((h) => h.id === data.selectedHorseId)) {
      this.setSelectedId(data.selectedHorseId);
    }
    if (data.settings && typeof data.settings === 'object') {
      const current = this.getSettings();
      const interval = Number(data.settings.intervalMinutes);
      this.saveSettings({
        autoRefresh: typeof data.settings.autoRefresh === 'boolean' ? data.settings.autoRefresh : current.autoRefresh,
        intervalMinutes: Number.isFinite(interval) ? Math.max(10, Math.min(180, interval)) : current.intervalMinutes,
      });
    }
    return { ok: true, imported: accepted.length, skipped, total: stored.length };
  },
};

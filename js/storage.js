// Pferdeprofile bleiben unter diesen festen Schlüsseln.
// Ein fehlgeschlagenes Lesen darf sie nicht mit einer leeren Liste überschreiben.

let horseStorageUnreadable = false;

export const SAVE_FAILED_MESSAGE = 'Speichern fehlgeschlagen. Im privaten Fenster oder bei vollem Speicher bleiben die bisherigen Profile unverändert.';

function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') navigator.storage.persist();
  } catch (e) { /* Browser verweigert den Antrag, die Daten bleiben trotzdem lokal. */ }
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
  getHorses() { return this.read(this.KEYS.horses, []); },
  saveHorses(horses) {
    if (horseStorageUnreadable && (!horses || horses.length === 0)) return false;
    if (horses && horses.length) horseStorageUnreadable = false;
    const ok = this.write(this.KEYS.horses, horses);
    if (ok) requestPersistentStorage();
    return ok;
  },
  getSelectedId() { return this.read(this.KEYS.selected, null); },
  setSelectedId(id) { return this.write(this.KEYS.selected, id); },
  getSettings() {
    const defaults = { autoRefresh: true, intervalMinutes: 30 };
    const stored = this.read(this.KEYS.settings, defaults);
    if (!stored || typeof stored !== 'object') return defaults;
    return { autoRefresh: stored.autoRefresh !== false, intervalMinutes: Number.isFinite(stored.intervalMinutes) ? stored.intervalMinutes : defaults.intervalMinutes };
  },
  saveSettings(s) { return this.write(this.KEYS.settings, s); },
  getWeatherCache() { return this.read(this.KEYS.weatherCache, {}); },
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
    const incoming = data.horses.filter((h) => h && typeof h.id === 'string' && h.id && typeof h.name === 'string' && h.name.trim());
    if (!incoming.length) return { ok: false, message: 'Die Datei enthält keine Pferdeprofile.' };
    if (horseStorageUnreadable) return { ok: false, message: 'Die vorhandenen Profile konnten nicht gelesen werden. Import abgebrochen, nichts wurde überschrieben.' };
    const byId = new Map(this.getHorses().map((h) => [h.id, h]));
    for (const horse of incoming) {
      const prev = byId.get(horse.id) || {};
      byId.set(horse.id, { ...prev, ...horse, name: String(horse.name).trim() });
    }
    const merged = [...byId.values()];
    if (!this.saveHorses(merged)) return { ok: false, message: SAVE_FAILED_MESSAGE };
    if (typeof data.selectedHorseId === 'string' && merged.some((h) => h.id === data.selectedHorseId)) {
      this.setSelectedId(data.selectedHorseId);
    }
    if (data.settings && typeof data.settings === 'object') this.saveSettings({ ...this.getSettings(), ...data.settings });
    return { ok: true, imported: incoming.length, total: merged.length };
  },
};

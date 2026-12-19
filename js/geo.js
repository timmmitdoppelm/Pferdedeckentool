async function fetchJsonWithTimeout(url, ms = 6000, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) {
    if (e && (e.name === 'AbortError' || controller.signal.aborted)) throw new Error('Zeitüberschreitung');
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

let searchAbort = null;
const NOMINATIM_GAP_MS = 1000;
let nominatimNotBefore = 0;

function aborted() {
  const err = new Error('Zeitüberschreitung');
  err.name = 'AbortError';
  return err;
}

function waitForNominatim(signal) {
  const startAt = Math.max(Date.now(), nominatimNotBefore);
  const wait = Math.max(0, startAt - Date.now());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) {
        reject(aborted());
        return;
      }
      nominatimNotBefore = Date.now() + NOMINATIM_GAP_MS;
      resolve();
    }, wait);
    const onAbort = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(aborted());
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

const GEOCODERS = [
  {
    name: 'Photon',
    async run(q, signal) {
      const d = await fetchJsonWithTimeout('https://photon.komoot.io/api/?limit=6&lang=de&q=' + encodeURIComponent(q), 6000, signal);
      return (d.features || []).map((f) => {
        const p = f.properties || {};
        const street = p.street ? p.street + (p.housenumber ? ' ' + p.housenumber : '') : '';
        const place = [p.postcode, p.city || p.town || p.village || p.name].filter(Boolean).join(' ');
        const parts = [p.name && p.name !== p.city ? p.name : '', street, place, p.state, p.country].filter(Boolean);
        return { displayName: [...new Set(parts)].join(', '), shortName: p.name || street || p.city || 'Standort',
          latitude: f.geometry.coordinates[1], longitude: f.geometry.coordinates[0] };
      });
    },
  },
  {
    name: 'Nominatim',
    explicit: true,
    async run(q, signal) {
      await waitForNominatim(signal);
      const d = await fetchJsonWithTimeout('https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=de&q=' + encodeURIComponent(q), 6000, signal);
      return d.map((x) => ({
        displayName: x.display_name,
        shortName: x.name || (x.address && (x.address.village || x.address.town || x.address.city)) || x.display_name.split(',')[0],
        latitude: parseFloat(x.lat), longitude: parseFloat(x.lon),
      }));
    },
  },
  {
    name: 'Open-Meteo',
    async run(q, signal) {
      const d = await fetchJsonWithTimeout('https://geocoding-api.open-meteo.com/v1/search?count=6&language=de&format=json&name=' + encodeURIComponent(q), 6000, signal);
      return (d.results || []).map((x) => ({
        displayName: [x.name, x.postcodes && x.postcodes[0], x.admin2, x.admin1, x.country].filter(Boolean).join(', '),
        shortName: x.name, latitude: x.latitude, longitude: x.longitude,
      }));
    },
  },
];

export function parseCoordinates(q) {
  const m = String(q || '').match(/^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/);
  if (!m) return null;
  const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.'));
  if (!coordsInRange(lat, lon)) return null;
  return { displayName: 'Koordinaten: ' + lat.toFixed(5) + ', ' + lon.toFixed(5), shortName: 'Koordinaten', latitude: lat, longitude: lon };
}

export function coordsInRange(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

export async function searchLocation(query, options = {}) {
  const q = (query || '').trim();
  if (q.length < 2) return [];
  const coords = parseCoordinates(q);
  if (coords) return [coords];
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  const signal = searchAbort.signal;
  const errors = [];
  for (const g of GEOCODERS) {
    if (g.explicit && !options.explicit) continue;
    if (signal.aborted) return [];
    try {
      const results = (await g.run(q, signal)).filter((r) => coordsInRange(r.latitude, r.longitude));
      if (signal.aborted) return [];
      if (results.length) return results;
      errors.push(g.name + ': keine Treffer');
    } catch (e) {
      if (signal.aborted || (e && e.name === 'AbortError')) return [];
      errors.push(g.name + ': ' + (e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message));
    }
  }
  const err = new Error(errors.join(' · '));
  err.allFailed = errors.every((x) => !x.includes('keine Treffer'));
  throw err;
}

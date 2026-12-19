import { computeBlanketRecommendation } from './engine.js';

const FULL_FIELDS = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,rain,snowfall,wind_speed_10m,wind_gusts_10m,relative_humidity_2m,cloud_cover,dew_point_2m,weather_code';
// Leitmodelle für Mitteleuropa: hochaufgelöstes ICON, ECMWF IFS und AIFS,
// ARPEGE Europe und das globale UKMO. GFS bleibt draußen, es liegt für diese
// Region hinter den genannten Modellen.
export const COMPARISON_MODELS = [
  'icon_d2',
  'icon_eu',
  'ecmwf_ifs',
  'ecmwf_aifs025_single',
  'meteofrance_arpege_europe',
  'ukmo_global_deterministic_10km',
];
const COMPARISON_FALLBACK = ['icon_eu', 'ecmwf_ifs', 'ukmo_global_deterministic_10km'];
const MINIMAL_FIELDS = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,wind_speed_10m,wind_gusts_10m,relative_humidity_2m';

export function forecastSearchParams(lat, lon, fields, models) {
  const params = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), hourly: fields,
    daily: 'sunrise,sunset', timezone: 'auto', forecast_days: '5', past_days: '1',
    wind_speed_unit: 'kmh', cell_selection: 'nearest',
  });
  if (models) params.set('models', models);
  return params;
}

export const FETCH_TIMEOUT_MS = 12000;

export async function fetchWithTimeout(url, ms = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { controller.abort(); } catch (e) { /* Abbruch ist nur zusätzlich. */ }
      reject(new Error('Zeitüberschreitung'));
    }, ms);
  });
  try {
    return await Promise.race([fetch(url, { signal: controller.signal }), timeout]);
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Zeitüberschreitung');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function isTimeout(err) {
  return !!(err && err.message === 'Zeitüberschreitung');
}

async function fetchWithRetry(url, attempts = 2, delayMs = 700, timeoutMs = FETCH_TIMEOUT_MS) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchWithTimeout(url, timeoutMs);
      if (res.ok || res.status === 400 || i === attempts - 1) return res;
      lastErr = new Error('HTTP ' + res.status);
    } catch (e) {
      lastErr = e;
      if (isTimeout(e)) break;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw lastErr;
}

function retryAfterMs(res) {
  const header = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 4000);
  return 1500;
}

export const WeatherAPI = {
  async getForecast(lat, lon, timeoutMs = FETCH_TIMEOUT_MS) {
    async function once(fields, models) {
      const params = forecastSearchParams(lat, lon, fields, models);
      const res = await fetchWithTimeout('https://api.open-meteo.com/v1/forecast?' + params.toString(), timeoutMs);
      if (!res.ok) {
        let reason = 'HTTP ' + res.status;
        try { const body = await res.json(); if (body && body.reason) reason = body.reason; } catch (e) { /* Antwort war kein JSON */ }
        const err = new Error('Open-Meteo: ' + reason);
        err.status = res.status;
        err.retryAfterMs = retryAfterMs(res);
        throw err;
      }
      return res.json();
    }
    async function withBackoff(fields, models) {
      try {
        return await once(fields, models);
      } catch (err) {
        if (isTimeout(err) || err.status === 400) throw err;
        if (err.status === 429 || (err.status >= 500 && err.status <= 599)) {
          await new Promise((r) => setTimeout(r, err.retryAfterMs || 1500));
          return once(fields, models);
        }
        if (!err.status) {
          await new Promise((r) => setTimeout(r, 700));
          return once(fields, models);
        }
        throw err;
      }
    }
    try {
      return await withBackoff(FULL_FIELDS, 'icon_seamless');
    } catch (errFull) {
      if (isTimeout(errFull) || errFull.status !== 400) throw errFull;
      console.warn('Vollständige Wetterabfrage fehlgeschlagen, versuche reduzierten Feldsatz:', errFull.message);
      try {
        return await withBackoff(MINIMAL_FIELDS, 'icon_seamless');
      } catch (errMinimal) {
        if (isTimeout(errMinimal) || errMinimal.status !== 400) throw errMinimal;
        console.warn('Auch mit ICON fehlgeschlagen, letzter Versuch ohne Modellvorgabe (best_match):', errMinimal.message);
        return withBackoff(MINIMAL_FIELDS, null);
      }
    }
  },
  async getModelSpread(lat, lon) {
    try {
      const loaded = await this.fetchSpread(lat, lon, COMPARISON_MODELS);
      if (loaded) return loaded;
    } catch (e) {
      if (isTimeout(e)) return null;
    }
    try {
      return await this.fetchSpread(lat, lon, COMPARISON_FALLBACK);
    } catch (e) {
      return null;
    }
  },
  async fetchSpread(lat, lon, models) {
    const params = new URLSearchParams({
      latitude: String(lat), longitude: String(lon), hourly: 'temperature_2m',
      models: models.join(','), timezone: 'auto', forecast_days: '5', past_days: '1', cell_selection: 'nearest',
    });
    const res = await fetchWithTimeout('https://api.open-meteo.com/v1/forecast?' + params.toString());
    if (!res.ok) return null;
    return res.json();
  },
};

function zoneOffsetMs(utcMs, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const hour = parts.hour === '24' ? 0 : Number(parts.hour);
  const asUTC = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute), Number(parts.second));
  return asUTC - utcMs;
}

function zonedLocalToUtc(iso, timeZone) {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m || !timeZone) return NaN;
  const utcGuess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  try {
    const corrected = utcGuess - zoneOffsetMs(utcGuess, timeZone);
    return utcGuess - zoneOffsetMs(corrected, timeZone);
  } catch (e) {
    return NaN;
  }
}

export function parseMeteoTime(iso, offsetSeconds, timeZone) {
  if (iso == null) return NaN;
  const s = String(iso);
  if (/[zZ]$/.test(s) || /[+-]\d{2}:\d{2}$/.test(s) || /[+-]\d{4}$/.test(s)) return new Date(s).getTime();
  if (timeZone) {
    const zoned = zonedLocalToUtc(s, timeZone);
    if (Number.isFinite(zoned)) return zoned;
  }
  const off = Number(offsetSeconds);
  if (!Number.isFinite(off)) return new Date(s).getTime();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(Math.trunc(off));
  const hh = String(Math.floor(abs / 3600)).padStart(2, '0');
  const mm = String(Math.floor((abs % 3600) / 60)).padStart(2, '0');
  return new Date(s + sign + hh + ':' + mm).getTime();
}

function finiteAt(arr, i) {
  if (!arr) return null;
  const v = arr[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function finiteMax(values, fallback = 0) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return nums.length ? Math.max(...nums) : fallback;
}

function finiteMin(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return nums.length ? Math.min(...nums) : null;
}

export const WeatherNormalizer = {
  normalizeOpenMeteo(data) {
    const h = (data && data.hourly) || {};
    const offset = data && data.utc_offset_seconds;
    const times = h.time || [];
    const out = [];
    let droppedHours = 0;
    for (let i = 0; i < times.length; i++) {
      const temperature = finiteAt(h.temperature_2m, i);
      if (temperature == null) { droppedHours++; continue; }
      const wind = finiteAt(h.wind_speed_10m, i);
      out.push({
        t: parseMeteoTime(times[i], offset, data && data.timezone),
        temperature,
        apparentTemperature: finiteAt(h.apparent_temperature, i) ?? temperature,
        precipitation: finiteAt(h.precipitation, i) ?? 0,
        precipitationProbability: finiteAt(h.precipitation_probability, i),
        windSpeed: wind ?? 0,
        windGust: finiteAt(h.wind_gusts_10m, i) ?? wind ?? 0,
        humidity: finiteAt(h.relative_humidity_2m, i),
        cloudCover: finiteAt(h.cloud_cover, i),
        dewPoint: finiteAt(h.dew_point_2m, i),
        weatherCode: finiteAt(h.weather_code, i),
      });
    }
    out.droppedHours = droppedHours;
    return out;
  },
  findNights(data, count = 3, now = Date.now()) {
    const offset = data.utc_offset_seconds;
    const sunsetsRaw = (data.daily.sunset || []).map((x) => parseMeteoTime(x, offset, data.timezone));
    const sunrisesRaw = (data.daily.sunrise || []).map((x) => parseMeteoTime(x, offset, data.timezone));
    const nights = [];
    for (let i = 0; i < sunsetsRaw.length; i++) {
      if (sunrisesRaw[i + 1] !== undefined && Number.isFinite(sunsetsRaw[i]) && Number.isFinite(sunrisesRaw[i + 1])) {
        nights.push({ sunset: sunsetsRaw[i], sunrise: sunrisesRaw[i + 1] });
      }
    }
    const start = nights.findIndex((n) => now <= n.sunrise + 3600000);
    return nights.slice(start < 0 ? Math.max(0, nights.length - 1) : start).slice(0, count);
  },
  computeModelSpreadDegrees(spreadData, sunset, sunrise) {
    if (!spreadData || !spreadData.hourly) return 0;
    const h = spreadData.hourly;
    const keys = Object.keys(h).filter((k) => k.startsWith('temperature_2m'));
    if (keys.length < 2) return 0;
    const offset = spreadData.utc_offset_seconds;
    const spreads = [];
    for (let i = 0; i < h.time.length; i++) {
      const t = parseMeteoTime(h.time[i], offset, spreadData.timezone);
      if (t < sunset - 2 * 3600000 || t > sunrise + 3600000) continue;
      const vals = keys.map((k) => h[k][i]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < 2) continue;
      spreads.push(Math.max(...vals) - Math.min(...vals));
    }
    if (spreads.length === 0) return 0;
    return spreads.reduce((s, v) => s + v, 0) / spreads.length;
  },
};

const MIN_NIGHT_POINTS = 4;

export function locationGroupKey(latitude, longitude) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
  return (Math.round(lat * 100) / 100).toFixed(2) + ',' + (Math.round(lon * 100) / 100).toFixed(2);
}

export async function fetchLocationWeather(lat, lon) {
  const [forecastRaw, spreadRaw] = await Promise.all([
    WeatherAPI.getForecast(lat, lon),
    WeatherAPI.getModelSpread(lat, lon).catch(() => null),
  ]);
  return { forecastRaw, spreadRaw };
}

export function weatherForHorse(horse, bundle) {
  const forecastRaw = bundle.forecastRaw;
  const spreadRaw = bundle.spreadRaw;
  const hourly = WeatherNormalizer.normalizeOpenMeteo(forecastRaw);
  const nightBounds = WeatherNormalizer.findNights(forecastRaw, 3);
  if (nightBounds.length === 0) throw new Error('Keine Sonnenauf-/-untergangszeiten in den Wetterdaten.');
  const nights = nightBounds.map((nb, idx) => {
    const { sunset, sunrise } = nb;
    const modelSpreadDegrees = WeatherNormalizer.computeModelSpreadDegrees(spreadRaw, sunset, sunrise);
    const nightPts = hourly.filter((p) => p.t >= sunset - 2 * 3600000 && p.t <= sunrise + 3600000 && Number.isFinite(p.temperature));
    const unreliable = nightPts.length < MIN_NIGHT_POINTS;
    const result = computeBlanketRecommendation({
      hourly, sunset, sunrise, housing: horse.housing, horse, modelSpreadDegrees, forecastDays: idx + 1, unreliable,
    });
    const probs = nightPts.map((p) => p.precipitationProbability);
    const rawWeather = {
      maxWindNight: finiteMax(nightPts.map((p) => p.windSpeed)),
      maxGustNight: finiteMax(nightPts.map((p) => p.windGust)),
      precipProbNight: probs.some((v) => typeof v === 'number') ? finiteMax(probs, null) : null,
      minActualNight: finiteMin(nightPts.map((p) => p.temperature)),
      minApparentNight: finiteMin(nightPts.map((p) => p.apparentTemperature)),
      chartPoints: nightPts,
      sunset, sunrise, modelSpreadDegrees,
      unreliable,
      droppedHours: hourly.droppedHours || 0,
    };
    return { sunset, sunrise, result, rawWeather };
  });
  return { result: nights[0].result, rawWeather: nights[0].rawWeather, nights, updatedAt: Date.now(), failed: false };
}

export async function loadHorseWeather(horse) {
  const bundle = await fetchLocationWeather(horse.location.latitude, horse.location.longitude);
  return weatherForHorse(horse, bundle);
}

export async function loadHorsesWeather(horses) {
  const groups = new Map();
  for (const horse of horses || []) {
    if (!horse || !horse.location) continue;
    const key = locationGroupKey(horse.location.latitude, horse.location.longitude);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(horse);
  }
  const queue = [...groups.values()];
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const group = queue[cursor];
      cursor += 1;
      const origin = group[0];
      let bundle = null;
      let fetchError = null;
      try {
        bundle = await fetchLocationWeather(origin.location.latitude, origin.location.longitude);
      } catch (error) {
        fetchError = error;
      }
      for (const horse of group) {
        if (fetchError) {
          results.push({ id: horse.id, ok: false, error: fetchError });
          continue;
        }
        try {
          results.push({ id: horse.id, ok: true, cache: weatherForHorse(horse, bundle) });
        } catch (error) {
          results.push({ id: horse.id, ok: false, error });
        }
      }
    }
  }
  const workers = Math.min(3, queue.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

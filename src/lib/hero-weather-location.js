import { geocodeUsZip5 } from './zip-geocode.js';

const DEFAULT_LAT = 37.848;
const DEFAULT_LON = -122.253;

const ZIP_RETRY_MS = 5 * 60 * 1000;

/**
 * @typedef {{ lat: number, lon: number, zip: string | null, city: string | null, place: string | null, stateAbbrev: string | null, stateName: string | null }} DashboardPoint
 */

/** @type {{ key: string, value: DashboardPoint } | null} */
let resolved = null;
/** @type {{ key: string, value: DashboardPoint, until: number } | null} */
let zipRetry = null;
/** @type {Promise<DashboardPoint> | null} */
let inflight = null;
/** @type {string} */
let inflightKey = '';

function envLocationKey(env) {
  return [
    String(env.WEATHER_ZIP || ''),
    String(env.WEATHER_LAT || ''),
    String(env.WEATHER_LON || ''),
  ].join('|');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ lat: number, lon: number, zip: string | null, city: string | null, place: string | null, stateAbbrev: string | null, stateName: string | null }>}
 */
async function resolveDashboardWeatherLatLonUncached(env = process.env) {
  const zipRaw = String(env.WEATHER_ZIP || '').replace(/\D/g, '');
  if (zipRaw.length === 5) {
    const g = await geocodeUsZip5(zipRaw).catch((err) => {
      console.warn('[weather-location] ZIP geocode failed:', err?.message || err);
      return null;
    });
    if (g) {
      return {
        lat: g.lat,
        lon: g.lon,
        zip: zipRaw,
        city: g.city || null,
        place: g.place || null,
        stateAbbrev: g.stateAbbrev,
        stateName: g.stateName,
      };
    }
  }
  const lat = parseFloat(env.WEATHER_LAT ?? String(DEFAULT_LAT));
  const lon = parseFloat(env.WEATHER_LON ?? String(DEFAULT_LON));
  return {
    lat: Number.isFinite(lat) ? lat : DEFAULT_LAT,
    lon: Number.isFinite(lon) ? lon : DEFAULT_LON,
    zip: null,
    city: null,
    place: null,
    stateAbbrev: null,
    stateName: null,
  };
}

/**
 * Primary dashboard map point: optional WEATHER_ZIP overrides WEATHER_LAT/LON.
 * Coalesces concurrent callers so a page-load fan-out shares one resolution.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ lat: number, lon: number, zip: string | null, city: string | null, place: string | null, stateAbbrev: string | null, stateName: string | null }>}
 */
export async function resolveDashboardWeatherLatLon(env = process.env) {
  const key = envLocationKey(env);
  if (resolved?.key === key) return resolved.value;
  if (zipRetry?.key === key && Date.now() < zipRetry.until) return zipRetry.value;
  if (inflight && inflightKey === key) return inflight;

  const zipConfigured = String(env.WEATHER_ZIP || '').replace(/\D/g, '').length === 5;
  const promise = resolveDashboardWeatherLatLonUncached(env)
    .then((value) => {
      if (!zipConfigured || value.zip) {
        resolved = { key, value };
        if (zipRetry?.key === key) zipRetry = null;
      } else {
        resolved = resolved?.key === key ? null : resolved;
        zipRetry = { key, value, until: Date.now() + ZIP_RETRY_MS };
      }
      return value;
    })
    .finally(() => {
      if (inflight === promise) {
        inflight = null;
        inflightKey = '';
      }
    });
  inflight = promise;
  inflightKey = key;
  return promise;
}

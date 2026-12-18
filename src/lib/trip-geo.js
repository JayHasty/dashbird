/**
 * Place lookup and geometry for Trip. Home events stay on the dashboard ZIP;
 * this module is only for a trip's own map and date window.
 */
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** @type {Map<string, object>} */
const cache = new Map();

/**
 * @param {unknown} place
 * @returns {string}
 */
export function placeKey(place) {
  const head = String(place || '').split(',')[0];
  return head
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * @param {string} place
 * @param {string} startDate
 * @returns {string}
 */
export function tripFingerprint(place, startDate) {
  return `${placeKey(place).slice(0, 48)}|${startDate}`;
}

/**
 * @param {string} aStart
 * @param {string} aEnd
 * @param {string} bStart
 * @param {string} bEnd
 * @returns {boolean}
 */
export function datesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
export function ymd(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/**
 * Event overlaps the trip when its start day (or end day) falls inside the window.
 * @param {{ start?: unknown, end?: unknown }} event
 * @param {string} startDate
 * @param {string} endDate
 * @returns {boolean}
 */
export function eventOverlapsWindow(event, startDate, endDate) {
  const start = ymd(event?.start);
  if (!start) return false;
  const end = ymd(event?.end) || start;
  return datesOverlap(start, end, startDate, endDate);
}

/**
 * Ray cast. Ring points are [lat, lon].
 * @param {number} lat
 * @param {number} lon
 * @param {Array<[number, number]>} ring
 * @returns {boolean}
 */
export function pointInRing(lat, lon, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = Number(ring[i][0]);
    const xi = Number(ring[i][1]);
    const yj = Number(ring[j][0]);
    const xj = Number(ring[j][1]);
    if (![yi, xi, yj, xj].every(Number.isFinite)) continue;
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * @param {number | null | undefined} lat
 * @param {number | null | undefined} lon
 * @param {Array<{ ring: Array<[number, number]> }>} polygons
 * @returns {boolean | null} null when the event has no pin
 */
export function eventInsidePolygons(lat, lon, polygons) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const rings = Array.isArray(polygons) ? polygons : [];
  if (!rings.length) return null;
  return rings.some((poly) => pointInRing(lat, lon, poly?.ring));
}

/**
 * @param {string} value
 * @returns {string}
 */
export function slugPart(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Eventbrite destination slug. US uses state (`ca--oakland`). Other countries
 * use the country name (`mexico--mexico-city`).
 * @param {{ city?: string | null, stateAbbrev?: string | null, countryCode?: string | null, countryName?: string | null }} geo
 * @returns {string | null}
 */
export function eventbriteSlugFromGeo(geo) {
  const city = slugPart(geo?.city);
  if (!city) return null;
  const cc = String(geo?.countryCode || '').trim().toLowerCase();
  if (cc === 'us' || cc === 'usa') {
    const st = String(geo?.stateAbbrev || '').trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(st)) return null;
    return `${st}--${city}`;
  }
  const country = slugPart(geo?.countryName || '');
  if (!country) return null;
  return `${country}--${city}`;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function dashboardToday(env = process.env) {
  const tz = String(env.WEATHER_TIME_ZONE || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
}

/**
 * @param {string} query
 * @returns {Promise<{
 *   lat: number,
 *   lon: number,
 *   displayName: string,
 *   city: string | null,
 *   stateAbbrev: string | null,
 *   countryCode: string | null,
 *   countryName: string | null,
 * } | null>}
 */
export async function geocodePlace(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return null;
  const key = q.toLowerCase();
  if (cache.has(key)) return cache.get(key);

  const url = new URL(NOMINATIM);
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'json');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '1');

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  try {
    const r = await fetch(url.toString(), {
      signal: ac.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Dashbird/1.0 (trip geocode; local dashboard)',
      },
    });
    if (!r.ok) return null;
    const rows = await r.json();
    const hit = Array.isArray(rows) ? rows[0] : null;
    if (!hit) return null;
    const lat = Number.parseFloat(hit.lat);
    const lon = Number.parseFloat(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const address = hit.address && typeof hit.address === 'object' ? hit.address : {};
    const iso = String(address['ISO3166-2-lvl4'] || address['ISO3166-2-lvl6'] || '');
    const isoState = iso.match(/-([A-Za-z]{2})$/);
    const city =
      address.city ||
      address.town ||
      address.village ||
      address.municipality ||
      address.hamlet ||
      address.county ||
      null;
    const out = {
      lat,
      lon,
      displayName: typeof hit.display_name === 'string' ? hit.display_name : q,
      city: city ? String(city).slice(0, 80) : null,
      stateAbbrev: isoState ? isoState[1].toUpperCase() : null,
      countryCode: address.country_code ? String(address.country_code).toLowerCase() : null,
      countryName: address.country ? String(address.country).slice(0, 80) : null,
    };
    cache.set(key, out);
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

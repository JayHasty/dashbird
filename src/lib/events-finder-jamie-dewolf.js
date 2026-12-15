/**
 * Events finder — Jamie DeWolf / The Ruckus Revival (Ruckus and Rumpus).
 *
 * Oakland variety show (formerly Tourettes Without Regrets). The public site
 * https://theruckusrevival.com/upcoming-shows is an empty Squarespace page.
 * Tickets are published on Eventbrite organizer 68396526553 ("The Ruckus Revival").
 * Poll the destination events JSON, not the vanity host ruckusshow.eventbrite.com
 * (that redirects to whichever single event Eventbrite last featured).
 *
 * Pin notes: docs/jamie-dewolf-events.md
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { utcInstantFromOpenMeteoWallClock } from './open-meteo-wall-clock.js';
import { assertPublicHttpUrl, looksLikePublicHttpUrl } from './public-http-url.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

export const JAMIE_DEWOLF_ORGANIZER_ID = '68396526553';
export const JAMIE_DEWOLF_ORGANIZER_NAME = 'The Ruckus Revival';
export const JAMIE_DEWOLF_SITE_URL = 'https://theruckusrevival.com/';
/** Human organizer profile. */
export const JAMIE_DEWOLF_ORGANIZER_PAGE_URL =
  'https://www.eventbrite.com/o/the-ruckus-revival-68396526553';
/**
 * Public Eventbrite destination list (no API token). Confirmed HTTP 200.
 * `events` is the upcoming set; an empty array means nothing is on sale.
 */
export const JAMIE_DEWOLF_EVENTS_URL =
  'https://www.eventbrite.com/api/v3/destination/organizers/68396526553/events/?page_size=20';

const DEFAULT_CACHE_MS = 6 * 60 * 60 * 1000;
const PAST_GRACE_MS = 12 * 60 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; DashbirdEvents/1.0; +https://github.com/local/dashbird)';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function jamieDeWolfEventsUrl(env = process.env) {
  const override = String(env.JAMIE_DEWOLF_EVENTS_URL || '').trim();
  return override || JAMIE_DEWOLF_EVENTS_URL;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function jamieDeWolfEventsCachePath(env = process.env) {
  const override = String(env.JAMIE_DEWOLF_EVENTS_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'jamie-dewolf-events-cache.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function cacheMs(env = process.env) {
  const n = Number(env.JAMIE_DEWOLF_EVENTS_CACHE_MS);
  if (Number.isFinite(n) && n >= 60_000) return Math.min(n, 7 * 24 * 60 * 60 * 1000);
  return DEFAULT_CACHE_MS;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readCache(env = process.env) {
  try {
    const raw = await readFile(jamieDeWolfEventsCachePath(env), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !Array.isArray(data.events)) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * @param {object} payload
 * @param {NodeJS.ProcessEnv} [env]
 */
async function writeCache(payload, env = process.env) {
  const p = jamieDeWolfEventsCachePath(env);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function publicUrlOrNull(value) {
  const s = String(value || '').trim();
  if (!s || !looksLikePublicHttpUrl(s)) return null;
  return s;
}

/**
 * @param {unknown} node
 * @returns {number | null}
 */
function moneyAmount(node) {
  if (!node || typeof node !== 'object') return null;
  const obj = /** @type {Record<string, unknown>} */ (node);
  const major = Number(obj.major_value);
  if (Number.isFinite(major) && major >= 0) return major;
  const minor = Number(obj.value);
  if (Number.isFinite(minor) && minor >= 0) return minor / 100;
  return null;
}

/**
 * @param {string} date
 * @param {string} time
 */
function wallClock(date, time) {
  const d = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  let t = String(time || '').trim();
  if (!t) t = '12:00';
  if (/^\d{2}:\d{2}$/.test(t)) t = `${t}:00`;
  if (!/^\d{2}:\d{2}:\d{2}$/.test(t)) return null;
  return `${d}T${t}`;
}

/**
 * @param {Record<string, any>} raw
 * @returns {{ start: string | null, end: string | null }}
 */
function startEndIso(raw) {
  const tz = String(
    raw.timezone
    || raw.startDate?.timezone
    || raw.start?.timezone
    || 'America/Los_Angeles',
  ).trim() || 'America/Los_Angeles';

  const utcStart = raw.startDate?.utc || raw.start?.utc;
  if (typeof utcStart === 'string' && !Number.isNaN(Date.parse(utcStart))) {
    const utcEnd = raw.endDate?.utc || raw.end?.utc;
    const end = typeof utcEnd === 'string' && !Number.isNaN(Date.parse(utcEnd))
      ? new Date(utcEnd).toISOString()
      : null;
    return { start: new Date(utcStart).toISOString(), end };
  }

  const startWall = wallClock(
    raw.start_date || raw.startDate?.local?.slice?.(0, 10),
    raw.start_time || (typeof raw.startDate?.local === 'string' ? raw.startDate.local.slice(11, 19) : ''),
  );
  const endWall = wallClock(
    raw.end_date || raw.endDate?.local?.slice?.(0, 10),
    raw.end_time || (typeof raw.endDate?.local === 'string' ? raw.endDate.local.slice(11, 19) : ''),
  );
  const startDate = startWall ? utcInstantFromOpenMeteoWallClock(startWall, tz) : null;
  const endDate = endWall ? utcInstantFromOpenMeteoWallClock(endWall, tz) : null;
  return {
    start: startDate && !Number.isNaN(startDate.getTime()) ? startDate.toISOString() : null,
    end: endDate && !Number.isNaN(endDate.getTime()) ? endDate.toISOString() : null,
  };
}

/**
 * @param {Record<string, any>} raw
 */
function venueFrom(raw) {
  const v = raw.primary_venue || raw.venue || null;
  if (!v || typeof v !== 'object') {
    return { venue: null, city: null, lat: null, lon: null, location: null };
  }
  const addr = v.address && typeof v.address === 'object' ? v.address : {};
  const name = String(v.name || '').trim();
  const line1 = String(addr.address_1 || addr.address1 || addr.line1 || '').trim();
  const city = String(addr.city || addr.addressLocality || '').trim() || null;
  const region = String(addr.region || addr.addressRegion || '').trim();
  const venue = [name, line1].filter(Boolean).join(', ') || null;
  const latN = Number(addr.latitude ?? addr.lat ?? v.latitude);
  const lonN = Number(addr.longitude ?? addr.lng ?? v.longitude);
  const lat = Number.isFinite(latN) ? latN : null;
  const lon = Number.isFinite(lonN) ? lonN : null;
  const location = [venue, [city, region].filter(Boolean).join(', ')].filter(Boolean).join(', ') || null;
  return { venue, city, lat, lon, location };
}

/**
 * First https URL in free text that is safe to keep as a link (not fetched).
 * @param {string} text
 */
function externalTicketUrl(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const hit of matches) {
    const url = hit.replace(/[*).,;]+$/g, '');
    if (!looksLikePublicHttpUrl(url)) continue;
    let host = '';
    try {
      host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      continue;
    }
    if (host === 'eventbrite.com' || host.endsWith('.eventbrite.com')) continue;
    return url;
  }
  return null;
}

/**
 * @param {unknown} raw
 * @returns {object | null}
 */
export function normalizeJamieDeWolfEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ev = /** @type {Record<string, any>} */ (raw);
  const org = String(
    ev.primary_organizer_id || ev.organizer_id || ev.organizer?.id || '',
  ).trim();
  if (org && org !== JAMIE_DEWOLF_ORGANIZER_ID) return null;

  const status = String(ev.status || '').trim().toLowerCase();
  if (status === 'draft' || status === 'canceled' || status === 'cancelled') return null;
  if (ev.is_cancelled === true) return null;

  const title = String(ev.name || ev.title || '').trim();
  if (!title) return null;

  const { start, end } = startEndIso(ev);
  if (!start) return null;

  const id = String(ev.eventbrite_event_id || ev.id || '').trim();
  if (!id) return null;

  const place = venueFrom(ev);
  const summary = String(ev.summary || ev.description || '').replace(/\s+/g, ' ').trim();
  const ticket = ev.ticket_availability && typeof ev.ticket_availability === 'object'
    ? ev.ticket_availability
    : null;
  let priceMin = null;
  let priceMax = null;
  if (ticket?.is_free === true) {
    priceMin = 0;
    priceMax = 0;
  } else if (ticket) {
    priceMin = moneyAmount(ticket.minimum_ticket_price);
    priceMax = moneyAmount(ticket.maximum_ticket_price);
  }
  if (priceMax != null && priceMin != null && priceMax === priceMin) priceMax = null;

  const imageCandidate = ev.image && typeof ev.image === 'object' ? ev.image.url : ev.image;
  const online = ev.is_online_event === true || ev.isOnline === true;
  const url = publicUrlOrNull(ev.url) || JAMIE_DEWOLF_ORGANIZER_PAGE_URL;
  const offsite = externalTicketUrl(summary);

  return {
    id: `jamie-dewolf:${id}`,
    title: title.slice(0, 500),
    start,
    end,
    venue: place.venue,
    city: place.city,
    lat: place.lat,
    lon: place.lon,
    url,
    source: 'jamie-dewolf',
    online,
    isOnline: online,
    location: place.location,
    description: summary.slice(0, 400) || null,
    imageUrl: publicUrlOrNull(imageCandidate),
    price: priceMin,
    priceMin,
    priceMax,
    ticketPrice: priceMin,
    calendarName: JAMIE_DEWOLF_ORGANIZER_NAME,
    raw: {
      organizerId: JAMIE_DEWOLF_ORGANIZER_ID,
      status: status || null,
      externalTicketUrl: offsite,
      pageUrl: JAMIE_DEWOLF_ORGANIZER_PAGE_URL,
    },
  };
}

/**
 * @param {object} event
 * @param {number} nowMs
 */
export function jamieDeWolfEventIsUpcoming(event, nowMs) {
  const endMs = Date.parse(String(event?.end || event?.start || ''));
  if (!Number.isFinite(endMs)) return false;
  return endMs > nowMs - PAST_GRACE_MS;
}

/**
 * Destination list JSON, a bare event array, or one event object.
 * @param {unknown} data
 * @param {{ now?: number, includePast?: boolean }} [opts]
 * @returns {object[]}
 */
export function parseJamieDeWolfEventsPayload(data, opts = {}) {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const includePast = opts.includePast === true;
  /** @type {unknown[]} */
  let rows = [];
  if (Array.isArray(data)) rows = data;
  else if (data && typeof data === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (data);
    if (Array.isArray(obj.events)) rows = obj.events;
    else if (obj.name || obj.title) rows = [obj];
  }

  /** @type {object[]} */
  const events = [];
  const seen = new Set();
  for (const row of rows) {
    const ev = normalizeJamieDeWolfEvent(row);
    if (!ev) continue;
    if (!includePast && !jamieDeWolfEventIsUpcoming(ev, now)) continue;
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    events.push(ev);
  }
  events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return events;
}

/**
 * Organizer profile HTML (`__NEXT_DATA__.props.pageProps.upcomingEvents`).
 * @param {string} html
 * @param {{ now?: number, includePast?: boolean }} [opts]
 * @returns {object[]}
 */
export function parseJamieDeWolfOrganizerHtml(html, opts = {}) {
  const text = String(html || '');
  const m = text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return [];
  try {
    const data = JSON.parse(m[1]);
    const upcoming = data?.props?.pageProps?.upcomingEvents;
    return parseJamieDeWolfEventsPayload({ events: Array.isArray(upcoming) ? upcoming : [] }, opts);
  } catch {
    return [];
  }
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ forceRefresh?: boolean, now?: number }} [opts]
 */
export async function loadJamieDeWolfEvents(env = process.env, opts = {}) {
  const pageUrl = JAMIE_DEWOLF_ORGANIZER_PAGE_URL;
  const requestUrl = jamieDeWolfEventsUrl(env);
  const force = opts.forceRefresh === true;
  const cache = await readCache(env);
  if (!force && cache?.cachedAt) {
    const age = Date.now() - Date.parse(cache.cachedAt);
    if (Number.isFinite(age) && age >= 0 && age < cacheMs(env)) {
      return {
        ok: true,
        events: cache.events,
        fromCache: true,
        stale: false,
        cachedAt: cache.cachedAt,
        count: cache.events.length,
        pageUrl,
        apiUrl: requestUrl,
        error: null,
      };
    }
  }

  if (!looksLikePublicHttpUrl(requestUrl)) {
    return {
      ok: false,
      events: [],
      fromCache: false,
      pageUrl,
      apiUrl: requestUrl,
      error: 'url_not_public',
    };
  }

  let text = '';
  try {
    const safe = await assertPublicHttpUrl(requestUrl);
    const r = await fetch(safe, {
      headers: { Accept: 'application/json', 'User-Agent': UA },
      signal: AbortSignal.timeout(25_000),
    });
    if (!r.ok) {
      if (cache?.events) {
        return {
          ok: true,
          events: cache.events,
          fromCache: true,
          stale: true,
          cachedAt: cache.cachedAt,
          count: cache.events.length,
          pageUrl,
          apiUrl: safe,
          error: `http_${r.status}`,
        };
      }
      return {
        ok: false,
        events: [],
        fromCache: false,
        pageUrl,
        apiUrl: safe,
        error: `http_${r.status}`,
      };
    }
    text = await r.text();
  } catch (e) {
    if (cache?.events) {
      return {
        ok: true,
        events: cache.events,
        fromCache: true,
        stale: true,
        cachedAt: cache.cachedAt,
        count: cache.events.length,
        pageUrl,
        apiUrl: requestUrl,
        error: String(e?.message || e),
      };
    }
    return {
      ok: false,
      events: [],
      fromCache: false,
      pageUrl,
      apiUrl: requestUrl,
      error: String(e?.message || e),
    };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      ok: false,
      events: cache?.events || [],
      fromCache: Boolean(cache?.events),
      stale: Boolean(cache?.events),
      pageUrl,
      apiUrl: requestUrl,
      error: 'invalid_json',
    };
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.events)) {
    return {
      ok: false,
      events: [],
      fromCache: false,
      pageUrl,
      apiUrl: requestUrl,
      error: 'invalid_payload',
    };
  }

  const events = parseJamieDeWolfEventsPayload(data, { now: opts.now });
  const cachedAt = new Date().toISOString();
  await writeCache(
    {
      cachedAt,
      pageUrl,
      apiUrl: requestUrl,
      count: events.length,
      events,
    },
    env,
  );

  return {
    ok: true,
    events,
    fromCache: false,
    stale: false,
    cachedAt,
    count: events.length,
    pageUrl,
    apiUrl: requestUrl,
    error: null,
  };
}

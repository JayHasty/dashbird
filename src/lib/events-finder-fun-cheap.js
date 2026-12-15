/**
 * Events finder — Funcheap / Hella Secret Comedy Show on Eventbrite.
 *
 * Organizer: https://www.eventbrite.com/o/funcheap-474182202
 * City /d/ and category /b/ first pages do not list this organizer. The public
 * series event page's JSON-LD startDate is the series origin (2020 for
 * HellaSecret Speakeasy), and organizer JSON also carries published/created/
 * changed timestamps. The next performance is upcomingEvents start_date +
 * start_time, or each occurrence's start.utc on the public organizer events API.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPublicHttpUrl } from './public-http-url.js';
import { utcInstantFromOpenMeteoWallClock } from './open-meteo-wall-clock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

export const FUNCHEAP_ORGANIZER_ID = '474182202';
export const FUNCHEAP_ORGANIZER_URL = 'https://www.eventbrite.com/o/funcheap-474182202';
/** Public organizer events list. No token. Occurrences, not the series parent. */
export const FUNCHEAP_EVENTS_API_URL =
  'https://www.eventbrite.com/api/v3/organizers/474182202/events/';

const DEFAULT_CACHE_MS = 6 * 60 * 60 * 1000;
const GRACE_MS = 12 * 60 * 60 * 1000;
const HORIZON_MS = 120 * 24 * 60 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; DashbirdEvents/1.0; +https://github.com/local/dashbird)';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function funCheapEventsCachePath(env = process.env) {
  const override = String(env.FUNCHEAP_EVENTS_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'funcheap-events-cache.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function cacheMs(env = process.env) {
  const n = Number(env.FUNCHEAP_EVENTS_CACHE_MS);
  if (Number.isFinite(n) && n >= 60_000) return Math.min(n, 7 * 24 * 60 * 60 * 1000);
  return DEFAULT_CACHE_MS;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function maxApiPages(env = process.env) {
  const n = Number(env.FUNCHEAP_EVENTBRITE_MAX_PAGES);
  if (Number.isFinite(n) && n >= 1) return Math.min(Math.trunc(n), 8);
  return 6;
}

/**
 * @param {number} page
 * @returns {string}
 */
export function funCheapOrganizerEventsApiUrl(page = 1) {
  const n = Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1;
  const u = new URL(FUNCHEAP_EVENTS_API_URL);
  u.searchParams.set('status', 'live');
  u.searchParams.set('order_by', 'start_asc');
  u.searchParams.set('expand', 'venue');
  u.searchParams.set('page', String(n));
  return u.href;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readCache(env = process.env) {
  try {
    const raw = await readFile(funCheapEventsCachePath(env), 'utf8');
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
  const p = funCheapEventsCachePath(env);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {unknown} href
 * @returns {string}
 */
export function canonicalFunCheapEventUrl(href) {
  const raw = String(href || '').trim();
  if (!raw) return '';
  let u;
  try {
    u = new URL(raw, 'https://www.eventbrite.com');
  } catch {
    return '';
  }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (host !== 'eventbrite.com' && !host.endsWith('.eventbrite.com')) return '';
  if (!/^\/e\//i.test(u.pathname)) return '';
  u.protocol = 'https:';
  u.hostname = 'www.eventbrite.com';
  u.search = '';
  u.hash = '';
  return u.toString();
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function eventTitle(raw) {
  if (!raw || typeof raw !== 'object') return '';
  const name = /** @type {{ name?: unknown }} */ (raw).name;
  let text = '';
  if (typeof name === 'string') text = name;
  else if (name && typeof name === 'object') {
    const o = /** @type {{ text?: unknown, html?: unknown }} */ (name);
    text = String(o.text || o.html || '');
  }
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/**
 * Wall-clock date + time in an IANA zone → UTC ISO.
 * Does not read published / created / changed.
 * @param {string} ymd
 * @param {string} hms
 * @param {string} [timeZone]
 * @returns {string | null}
 */
export function funCheapWallClockIso(ymd, hms, timeZone = 'America/Los_Angeles') {
  const date = String(ymd || '').trim();
  const clock = String(hms || '').trim().match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !clock) return null;
  const local = `${date}T${clock[1]}:${clock[2]}:${clock[3] || '00'}`;
  const instant = utcInstantFromOpenMeteoWallClock(local, timeZone || 'America/Los_Angeles');
  return instant ? instant.toISOString() : null;
}

/**
 * Next performance instant.
 * API occurrences: start.utc.
 * Organizer profile cards: start_date + start_time + timezone.
 * Never published, created, changed, or a page dateModified.
 * @param {Record<string, any>} raw
 * @returns {string | null}
 */
export function funCheapShowStartIso(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = raw.start;
  if (start && typeof start === 'object') {
    const utc = String(start.utc || '').trim();
    if (utc) {
      const t = Date.parse(utc);
      if (Number.isFinite(t)) return new Date(t).toISOString();
    }
    const local = String(start.local || '').trim();
    const localMatch = local.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/);
    if (localMatch) {
      const iso = funCheapWallClockIso(
        localMatch[1],
        localMatch[2],
        String(start.timezone || raw.timezone || 'America/Los_Angeles'),
      );
      if (iso) return iso;
    }
  }
  if (raw.start_date && raw.start_time) {
    return funCheapWallClockIso(
      String(raw.start_date),
      String(raw.start_time),
      String(raw.timezone || 'America/Los_Angeles'),
    );
  }
  return null;
}

/**
 * @param {Record<string, any>} raw
 * @param {string | null} startIso
 * @returns {string | null}
 */
function funCheapShowEndIso(raw, startIso) {
  if (!raw || typeof raw !== 'object') return null;
  /** @type {string | null} */
  let endIso = null;
  const end = raw.end;
  if (end && typeof end === 'object') {
    const utc = String(end.utc || '').trim();
    if (utc && Number.isFinite(Date.parse(utc))) endIso = new Date(utc).toISOString();
    if (!endIso) {
      const local = String(end.local || '').trim();
      const localMatch = local.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/);
      if (localMatch) {
        endIso = funCheapWallClockIso(
          localMatch[1],
          localMatch[2],
          String(end.timezone || raw.timezone || 'America/Los_Angeles'),
        );
      }
    }
  }
  if (!endIso && raw.end_date && raw.end_time) {
    endIso = funCheapWallClockIso(
      String(raw.end_date),
      String(raw.end_time),
      String(raw.timezone || 'America/Los_Angeles'),
    );
  }
  if (!endIso || !startIso) return endIso;
  if (Date.parse(endIso) <= Date.parse(startIso)) return null;
  return endIso;
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function imageUrlOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const o = /** @type {Record<string, any>} */ (raw);
  const candidates = [
    o.image?.url,
    o.logo?.url,
    typeof o.logo === 'string' ? o.logo : null,
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (/^https:\/\//i.test(s)) return s.slice(0, 2000);
  }
  return null;
}

/**
 * Profile cards put 0 in major_value and the real amount in display ("22.85 USD").
 * @param {Record<string, any>} raw
 * @returns {{ ticketPrice: number | null, price: number | null, priceMax: number | null }}
 */
function pricesOf(raw) {
  const empty = { ticketPrice: null, price: null, priceMax: null };
  if (raw.is_free === true) return { ticketPrice: 0, price: 0, priceMax: 0 };
  const ta = raw.ticket_availability;
  if (!ta || typeof ta !== 'object') return empty;
  if (ta.is_free === true) return { ticketPrice: 0, price: 0, priceMax: 0 };
  /** @type {number[]} */
  const nums = [];
  for (const key of [
    'available_minimum_ticket_price',
    'available_maximum_ticket_price',
    'minimum_ticket_price',
    'maximum_ticket_price',
  ]) {
    const p = ta[key];
    if (!p || typeof p !== 'object') continue;
    const major = Number(p.major_value);
    if (Number.isFinite(major) && major > 0) {
      nums.push(major);
      continue;
    }
    const display = String(p.display || '');
    const n = Number(display.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(n) && n > 0 && /usd|\$/i.test(display)) nums.push(n);
  }
  if (!nums.length) return empty;
  const ticketPrice = Math.min(...nums);
  const priceMax = Math.max(...nums);
  return { ticketPrice, price: ticketPrice, priceMax };
}

/**
 * @param {unknown} raw
 * @param {{ via?: string }} [opts]
 * @returns {object | null}
 */
export function funCheapOrganizerEventToNormalized(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const ev = /** @type {Record<string, any>} */ (raw);
  const status = String(ev.status || '').trim().toLowerCase();
  if (status && status !== 'live' && status !== 'started') return null;
  if (ev.is_cancelled === true) return null;

  const title = eventTitle(ev);
  const url = canonicalFunCheapEventUrl(ev.url);
  if (!title || !url) return null;

  // Show clock only. published / created / changed and series JSON-LD startDate
  // are listing metadata, not the next performance.
  const start = funCheapShowStartIso(ev);
  if (!start) return null;
  const end = funCheapShowEndIso(ev, start);

  const venueObj = ev.primary_venue || ev.venue;
  const venue =
    venueObj && typeof venueObj === 'object'
      ? String(venueObj.name || '').trim().slice(0, 200) || null
      : typeof venueObj === 'string'
        ? venueObj.trim().slice(0, 200) || null
        : null;
  const addr = venueObj && typeof venueObj === 'object' ? venueObj.address : null;
  const city =
    addr && typeof addr === 'object'
      ? String(addr.city || addr.addressLocality || '').trim().slice(0, 120) || null
      : null;
  const lat = addr && typeof addr === 'object' ? Number(addr.latitude ?? addr.lat) : NaN;
  const lon = addr && typeof addr === 'object' ? Number(addr.longitude ?? addr.lon) : NaN;

  const summary =
    typeof ev.summary === 'string'
      ? ev.summary
      : ev.description && typeof ev.description === 'object'
        ? ev.description.text
        : '';
  const description = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 400) || null;

  const external = String(ev.id || ev.eid || ev.eventbrite_event_id || '').trim();
  const id = external
    ? `eventbrite:${external.slice(0, 80)}`
    : `eventbrite:${Buffer.from(url).toString('base64url').slice(0, 48)}`;

  const prices = pricesOf(ev);
  const online = ev.is_online_event === true || ev.online_event === true;

  return {
    id,
    title,
    start,
    end,
    venue,
    city,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    url,
    source: 'eventbrite',
    online,
    isOnline: online,
    location: venue,
    description,
    imageUrl: imageUrlOf(ev),
    ticketPrice: prices.ticketPrice,
    price: prices.price,
    priceMax: prices.priceMax,
    raw: {
      via: opts.via || 'funcheap_organizer',
      organizerId: FUNCHEAP_ORGANIZER_ID,
      organizerUrl: FUNCHEAP_ORGANIZER_URL,
      seriesId: ev.series_id ? String(ev.series_id) : null,
    },
  };
}

/**
 * @param {unknown} node
 * @param {number} [depth]
 * @returns {object[] | null}
 */
function findUpcomingEvents(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(/** @type {{ upcomingEvents?: unknown }} */ (node).upcomingEvents)) {
    return /** @type {object[]} */ (
      /** @type {{ upcomingEvents: object[] }} */ (node).upcomingEvents
    );
  }
  const values = Array.isArray(node) ? node : Object.values(node);
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const found = findUpcomingEvents(value, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Organizer profile HTML (Next.js pageProps.upcomingEvents).
 * Ignores JSON-LD Event startDate — on series pages that is the series origin.
 * @param {string} html
 * @returns {object[]}
 */
export function parseFunCheapOrganizerHtml(html) {
  const scripts = [...String(html || '').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  /** @type {object[]} */
  let upcoming = [];
  for (const match of scripts) {
    const body = String(match[1] || '').trim();
    if (!body.includes('upcomingEvents')) continue;
    try {
      const found = findUpcomingEvents(JSON.parse(body));
      if (found?.length) {
        upcoming = found;
        break;
      }
    } catch {
      /* next script */
    }
  }
  return dedupeNormalized(
    upcoming
      .map((ev) => funCheapOrganizerEventToNormalized(ev, { via: 'funcheap_organizer_profile' }))
      .filter(Boolean),
  );
}

/**
 * Public organizer events API payload (`{ events: [...] }`).
 * @param {unknown} data
 * @returns {object[]}
 */
export function parseFunCheapOrganizerApi(data) {
  const events = data && typeof data === 'object'
    ? /** @type {{ events?: unknown }} */ (data).events
    : null;
  if (!Array.isArray(events)) return [];
  return dedupeNormalized(
    events
      .map((ev) => funCheapOrganizerEventToNormalized(ev, { via: 'funcheap_organizer_api' }))
      .filter(Boolean),
  );
}

/**
 * @param {object[]} events
 * @returns {object[]}
 */
function dedupeNormalized(events) {
  /** @type {Map<string, object>} */
  const byKey = new Map();
  for (const ev of events) {
    if (!ev) continue;
    const key = `${String(ev.url || '').toLowerCase()}|${ev.start || ''}`;
    if (!key || byKey.has(key)) continue;
    byKey.set(key, ev);
  }
  return [...byKey.values()];
}

/**
 * Prefer occurrence rows (API) over the series-parent profile card when URLs match.
 * @param {object[][]} lists
 * @returns {object[]}
 */
export function mergeFunCheapEvents(lists) {
  /** @type {Map<string, object>} */
  const byKey = new Map();
  for (const list of lists) {
    for (const ev of list || []) {
      if (!ev) continue;
      const key = `${String(ev.url || ev.id || '').toLowerCase()}|${ev.start || ''}`;
      if (!key) continue;
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, ev);
        continue;
      }
      const prevApi = prev.raw?.via === 'funcheap_organizer_api';
      const nextApi = ev.raw?.via === 'funcheap_organizer_api';
      if (nextApi && !prevApi) byKey.set(key, ev);
    }
  }
  return [...byKey.values()];
}

/**
 * @param {object} ev
 * @param {number} [now]
 * @returns {boolean}
 */
function inFetchWindow(ev, now = Date.now()) {
  const t = Date.parse(String(ev?.start || ''));
  if (!Number.isFinite(t)) return false;
  if (t < now - GRACE_MS) return false;
  if (t > now + HORIZON_MS) return false;
  return true;
}

/**
 * @param {string} url
 * @param {string} accept
 * @param {number} [timeoutMs]
 */
async function fetchText(url, accept, timeoutMs = 20000) {
  const safe = await assertPublicHttpUrl(url);
  const res = await fetch(safe, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': UA, accept },
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ forceRefresh?: boolean }} [opts]
 */
export async function fetchFunCheapEvents(env = process.env, opts = {}) {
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
        pageUrl: FUNCHEAP_ORGANIZER_URL,
        pagesOk: cache.pagesOk ?? 0,
        pagesFailed: cache.pagesFailed ?? 0,
        error: null,
      };
    }
  }

  /** @type {object[]} */
  const profileEvents = [];
  /** @type {object[]} */
  const apiEvents = [];
  let pagesOk = 0;
  let pagesFailed = 0;
  /** @type {string | null} */
  let error = null;

  try {
    const page = await fetchText(FUNCHEAP_ORGANIZER_URL, 'text/html,application/xhtml+xml');
    if (page.ok) {
      pagesOk += 1;
      profileEvents.push(...parseFunCheapOrganizerHtml(page.text));
    } else {
      pagesFailed += 1;
      error = `http_${page.status}`;
    }
  } catch (e) {
    pagesFailed += 1;
    error = String(e?.message || e);
  }

  const pages = maxApiPages(env);
  for (let page = 1; page <= pages; page += 1) {
    const url = funCheapOrganizerEventsApiUrl(page);
    try {
      const res = await fetchText(url, 'application/json');
      if (!res.ok) {
        pagesFailed += 1;
        if (!error) error = `api_http_${res.status}`;
        break;
      }
      const data = JSON.parse(res.text);
      pagesOk += 1;
      apiEvents.push(...parseFunCheapOrganizerApi(data));
      if (!data?.pagination?.has_more_items) break;
    } catch (e) {
      pagesFailed += 1;
      if (!error) error = String(e?.message || e);
      break;
    }
  }

  const now = Date.now();
  const events = mergeFunCheapEvents([profileEvents, apiEvents]).filter((ev) => inFetchWindow(ev, now));

  if (!events.length && cache?.events?.length) {
    return {
      ok: true,
      events: cache.events,
      fromCache: true,
      stale: true,
      cachedAt: cache.cachedAt,
      count: cache.events.length,
      pageUrl: FUNCHEAP_ORGANIZER_URL,
      pagesOk,
      pagesFailed,
      error: error || 'fetch_failed',
    };
  }

  const cachedAt = new Date().toISOString();
  if (events.length) {
    try {
      await writeCache(
        {
          cachedAt,
          pageUrl: FUNCHEAP_ORGANIZER_URL,
          count: events.length,
          pagesOk,
          pagesFailed,
          events,
        },
        env,
      );
    } catch (e) {
      console.warn('[events-finder] funcheap cache write failed:', String(e?.message || e).slice(0, 160));
    }
  }

  return {
    ok: events.length > 0 || pagesOk > 0,
    events,
    fromCache: false,
    stale: false,
    cachedAt: events.length ? cachedAt : null,
    count: events.length,
    pageUrl: FUNCHEAP_ORGANIZER_URL,
    pagesOk,
    pagesFailed,
    error: events.length || pagesOk ? null : error || 'no_funcheap_events',
  };
}

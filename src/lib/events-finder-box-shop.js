/**
 * Events finder — The Box Shop (https://boxshopsf.org/).
 *
 * Bayview–Hunters Point arts space at 951 Hudson Ave, San Francisco.
 * Public calendar is the Squarespace /events page (`?format=json` is the
 * full upcoming list). HTML rows are tagged `eventlist-event--past` as soon
 * as Squarespace decides they started, and the JSON map pin is the empty
 * Squarespace template in lower Manhattan when the address fields are blank.
 * This module keeps the published SF address and ignores that pin.
 *
 * Luma (https://luma.com/boxshop) and Facebook (facebook.com/boxshopsf) are
 * complementary. They are not fetched here.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPublicHttpUrl } from './public-http-url.js';
import { utcInstantFromOpenMeteoWallClock } from './open-meteo-wall-clock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

export const BOX_SHOP_SITE_URL = 'https://boxshopsf.org/';
export const BOX_SHOP_EVENTS_URL = 'https://boxshopsf.org/events';
/** Squarespace collection JSON. Literal so fetch does not build a URL from page HTML. */
export const BOX_SHOP_EVENTS_JSON_URL = 'https://boxshopsf.org/events?format=json';
export const BOX_SHOP_LUMA_CALENDAR_URL = 'https://luma.com/boxshop';
export const BOX_SHOP_FACEBOOK_URL = 'https://www.facebook.com/boxshopsf';
/** Host to add to webpage-listing skip list once this source is wired. */
export const BOX_SHOP_WEBPAGE_SKIP_HOST = 'boxshopsf.org';

export const BOX_SHOP_VENUE = 'The Box Shop';
/** Published footer address. Events JSON leaves location blank. */
export const BOX_SHOP_ADDRESS = '951 Hudson Ave, San Francisco, CA 94124';
export const BOX_SHOP_CITY = 'San Francisco';

/**
 * Squarespace's empty-location map marker (lower Manhattan). Not the venue.
 * Seen on boxshopsf.org/events?format=json when address fields are blank.
 */
const SQUARESPACE_DEFAULT_LAT = 40.7207559;
const SQUARESPACE_DEFAULT_LNG = -74.0007613;

const DEFAULT_CACHE_MS = 6 * 60 * 60 * 1000;
const GRACE_MS = 12 * 60 * 60 * 1000;
const HORIZON_MS = 120 * 24 * 60 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; DashbirdEvents/1.0; +https://github.com/local/dashbird)';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function boxShopEventsCachePath(env = process.env) {
  const override = String(env.BOXSHOP_EVENTS_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'boxshop-events-cache.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function cacheMs(env = process.env) {
  const n = Number(env.BOXSHOP_EVENTS_CACHE_MS);
  if (Number.isFinite(n) && n >= 60_000) return Math.min(n, 7 * 24 * 60 * 60 * 1000);
  return DEFAULT_CACHE_MS;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readCache(env = process.env) {
  try {
    const raw = await readFile(boxShopEventsCachePath(env), 'utf8');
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
  const p = boxShopEventsCachePath(env);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {string} key
 */
function hashKey(key) {
  return createHash('sha1').update(String(key || '')).digest('hex').slice(0, 12);
}

/**
 * @param {string} raw
 */
function decodeHtml(raw) {
  return String(raw || '')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u202f/g, ' ')
    .replace(/\u00a0/g, ' ');
}

/**
 * @param {string} raw
 */
function plainText(raw) {
  return decodeHtml(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {number} n
 * @returns {number}
 */
function epochMs(n) {
  if (!Number.isFinite(n) || n <= 0) return NaN;
  // Squarespace usually sends ms. Values under 1e11 are seconds.
  if (n < 1e11) return n * 1000;
  return n;
}

/**
 * Empty-address template pin, or any non-finite pair.
 * @param {number} lat
 * @param {number} lon
 */
export function isBoxShopUsablePin(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01) return false;
  if (
    Math.abs(lat - SQUARESPACE_DEFAULT_LAT) < 0.0002
    && Math.abs(lon - SQUARESPACE_DEFAULT_LNG) < 0.0002
  ) {
    return false;
  }
  return true;
}

/**
 * @param {string} line
 * @returns {string | null}
 */
function cityFromAddressLine(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  const head = s.split(',')[0].trim();
  if (!head || /^\d/.test(head)) return null;
  if (/^(usa|united states|ca|california)$/i.test(head)) return null;
  return head;
}

/**
 * @param {Record<string, unknown> | null | undefined} loc
 */
function placeFromSquarespace(loc) {
  const title = String(loc?.addressTitle || '').trim();
  const line1 = String(loc?.addressLine1 || '').trim();
  const line2 = String(loc?.addressLine2 || '').trim();
  const filled = [title, line1, line2].filter(Boolean);
  const lat = Number(loc?.markerLat);
  const lon = Number(loc?.markerLng);
  const pinOk = isBoxShopUsablePin(lat, lon);

  if (!filled.length) {
    return {
      venue: BOX_SHOP_VENUE,
      city: BOX_SHOP_CITY,
      lat: null,
      lon: null,
      location: `${BOX_SHOP_VENUE}, ${BOX_SHOP_ADDRESS}`,
      droppedDefaultPin: Number.isFinite(lat) || Number.isFinite(lon),
    };
  }

  const city = cityFromAddressLine(line2) || cityFromAddressLine(line1) || BOX_SHOP_CITY;
  const venue = title || BOX_SHOP_VENUE;
  const bits = [];
  for (const bit of [venue, line1, line2]) {
    if (bit && !bits.includes(bit)) bits.push(bit);
  }
  return {
    venue,
    city,
    lat: pinOk ? lat : null,
    lon: pinOk ? lon : null,
    location: bits.join(', '),
    droppedDefaultPin: !pinOk && (Number.isFinite(lat) || Number.isFinite(lon)),
  };
}

/**
 * @param {string} html
 * @returns {string | null}
 */
function firstLumaUrl(html) {
  const m = String(html || '').match(
    /https?:\/\/(?:www\.)?(?:luma\.com|lu\.ma)\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/i,
  );
  if (!m) return null;
  return m[0].replace(/[),.;]+$/g, '');
}

/**
 * @param {string} text
 * @returns {number | null}
 */
function priceFromText(text) {
  if (/\b(?:this event is free|free with rsvp|free rsvp)\b/i.test(text)) return 0;
  return null;
}

/**
 * @param {string} href
 * @param {string} [origin]
 * @returns {string | null}
 */
function absoluteEventUrl(href, origin = 'https://boxshopsf.org') {
  const raw = String(href || '').trim();
  if (!raw) return null;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.hash = '';
      return u.toString();
    }
    if (raw.startsWith('//')) return absoluteEventUrl(`https:${raw}`, origin);
    if (raw.startsWith('/')) return absoluteEventUrl(`${origin}${raw}`, origin);
    return absoluteEventUrl(`${origin}/events/${raw.replace(/^\/+/, '')}`, origin);
  } catch {
    return null;
  }
}

/**
 * @param {string} dateIso YYYY-MM-DD
 * @param {number} hours
 * @param {number} minutes
 * @param {string} timeZone
 * @returns {string | null}
 */
function wallToIso(dateIso, hours, minutes, timeZone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  const wall = `${dateIso}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00`;
  const instant = utcInstantFromOpenMeteoWallClock(wall, timeZone);
  return instant && !Number.isNaN(instant.getTime()) ? instant.toISOString() : null;
}

/**
 * "4:00 PM" / "4:00\u202fPM" → hours/minutes, or null.
 * @param {string} label
 * @returns {{ hours: number, minutes: number } | null}
 */
export function parseBoxShopClockLabel(label) {
  const t = decodeHtml(label).replace(/\s+/g, ' ').trim();
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = m[2] != null ? Number(m[2]) : 0;
  const ap = m[3].toUpperCase();
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  if (hours < 1 || hours > 12 || minutes < 0 || minutes > 59) return null;
  if (ap === 'PM' && hours < 12) hours += 12;
  if (ap === 'AM' && hours === 12) hours = 0;
  return { hours, minutes };
}

/**
 * @param {object} fields
 */
function toEvent(fields) {
  const title = String(fields.title || '').replace(/\s+/g, ' ').trim();
  const url = fields.url;
  const start = fields.start;
  if (!title || !url || !start) return null;
  const startMs = Date.parse(start);
  if (!Number.isFinite(startMs)) return null;
  const price = fields.price == null ? null : Number(fields.price);
  const description = fields.description ? String(fields.description).slice(0, 400) : null;
  return {
    id: `boxshop:${hashKey(`${url}|${startMs}`)}`,
    title: title.slice(0, 500),
    start,
    end: fields.end || null,
    venue: fields.venue || BOX_SHOP_VENUE,
    city: fields.city || BOX_SHOP_CITY,
    lat: fields.lat ?? null,
    lon: fields.lon ?? null,
    url,
    source: 'boxshop',
    sourceLabel: BOX_SHOP_VENUE,
    online: false,
    isOnline: false,
    location: fields.location || `${BOX_SHOP_VENUE}, ${BOX_SHOP_ADDRESS}`,
    description,
    imageUrl: fields.imageUrl || null,
    price: Number.isFinite(price) ? price : null,
    priceMin: Number.isFinite(price) ? price : null,
    calendarName: BOX_SHOP_VENUE,
    raw: {
      via: fields.via,
      pageUrl: BOX_SHOP_EVENTS_URL,
      label: BOX_SHOP_VENUE,
      ticketUrl: fields.ticketUrl || null,
      droppedDefaultPin: fields.droppedDefaultPin === true,
      squarespacePast: fields.squarespacePast === true,
    },
  };
}

/**
 * Squarespace `?format=json` upcoming items.
 * @param {unknown} data
 * @param {{ timeZone?: string }} [opts]
 * @returns {object[]}
 */
export function parseBoxShopEventsJson(data, opts = {}) {
  void opts;
  if (!data || typeof data !== 'object') return [];
  const upcoming = /** @type {{ upcoming?: unknown }} */ (data).upcoming;
  if (!Array.isArray(upcoming)) return [];
  /** @type {object[]} */
  const events = [];
  const seen = new Set();

  for (const item of upcoming) {
    if (!item || typeof item !== 'object') continue;
    const it = /** @type {Record<string, any>} */ (item);
    const title = plainText(it.title);
    if (!title) continue;
    const startMs = epochMs(Number(it.startDate ?? it.structuredContent?.startDate));
    if (!Number.isFinite(startMs)) continue;
    let endMs = epochMs(Number(it.endDate ?? it.structuredContent?.endDate));
    if (!Number.isFinite(endMs) || endMs - startMs > 7 * 24 * 60 * 60 * 1000 || endMs <= startMs) {
      endMs = NaN;
    }
    const url = absoluteEventUrl(String(it.fullUrl || it.urlId || ''));
    if (!url) continue;
    const key = `${url}|${startMs}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const place = placeFromSquarespace(it.location);
    const body = String(it.body || '');
    const excerpt = plainText(it.excerpt || '');
    const description = excerpt || plainText(body).slice(0, 400) || null;
    const blob = `${excerpt} ${plainText(body)}`;
    let imageUrl = null;
    const asset = String(it.assetUrl || '').trim();
    if (/^https?:\/\//i.test(asset)) imageUrl = asset;
    else if (asset.startsWith('//')) imageUrl = `https:${asset}`;

    const ev = toEvent({
      title,
      url,
      start: new Date(startMs).toISOString(),
      end: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null,
      venue: place.venue,
      city: place.city,
      lat: place.lat,
      lon: place.lon,
      location: place.location,
      description,
      imageUrl,
      price: priceFromText(blob),
      ticketUrl: firstLumaUrl(body) || firstLumaUrl(excerpt),
      via: 'squarespace_json',
      droppedDefaultPin: place.droppedDefaultPin,
    });
    if (ev) events.push(ev);
  }
  return events;
}

/**
 * Squarespace eventlist HTML, including rows tagged `--past`.
 * The past class is recorded; the time window is applied later.
 * @param {string} html
 * @param {{ timeZone?: string, pageUrl?: string }} [opts]
 * @returns {object[]}
 */
export function parseBoxShopEventsHtml(html, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const pageUrl = String(opts.pageUrl || BOX_SHOP_EVENTS_URL);
  let origin = 'https://boxshopsf.org';
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    origin = 'https://boxshopsf.org';
  }
  const articles = String(html || '').match(
    /<article[^>]*class="[^"]*eventlist-event[^"]*"[\s\S]*?<\/article>/gi,
  ) || [];
  /** @type {object[]} */
  const events = [];
  const seen = new Set();

  for (const article of articles) {
    const hrefMatch = article.match(
      /eventlist-title[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!hrefMatch) continue;
    const url = absoluteEventUrl(hrefMatch[1], origin);
    const title = plainText(hrefMatch[2]);
    if (!url || !title) continue;

    const times = [...article.matchAll(/<time[^>]*datetime=["']([^"']+)["'][^>]*>([^<]*)<\/time>/gi)]
      .map((x) => ({ datetime: x[1], label: decodeHtml(x[2]).replace(/\s+/g, ' ').trim() }));
    const dateOnly = times.find((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.datetime));
    const clocks = times
      .map((t) => ({ ...t, clock: parseBoxShopClockLabel(t.label) }))
      .filter((t) => t.clock);
    const dateIso = dateOnly?.datetime || null;
    if (!dateIso || !clocks.length) continue;
    const start = wallToIso(dateIso, clocks[0].clock.hours, clocks[0].clock.minutes, timeZone);
    if (!start) continue;
    let end = null;
    if (clocks[1]) {
      end = wallToIso(dateIso, clocks[1].clock.hours, clocks[1].clock.minutes, timeZone);
      if (end && Date.parse(end) <= Date.parse(start)) end = null;
    }
    const key = `${url}|${start}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const img = article.match(/data-src=["'](https?:\/\/[^"']+)["']/i)
      || article.match(/\ssrc=["'](https?:\/\/[^"']+)["']/i);
    const text = plainText(article);
    const ev = toEvent({
      title,
      url,
      start,
      end,
      venue: BOX_SHOP_VENUE,
      city: BOX_SHOP_CITY,
      lat: null,
      lon: null,
      location: `${BOX_SHOP_VENUE}, ${BOX_SHOP_ADDRESS}`,
      description: text.slice(0, 400) || null,
      imageUrl: img ? img[1] : null,
      price: priceFromText(text),
      ticketUrl: firstLumaUrl(article),
      via: 'squarespace_html',
      droppedDefaultPin: false,
      squarespacePast: /eventlist-event--past/i.test(article),
    });
    if (ev) events.push(ev);
  }
  return events;
}

/**
 * Keep shows that have not ended their grace window and are inside the horizon.
 * @param {object[]} events
 * @param {number} [nowMs]
 * @returns {object[]}
 */
export function selectBoxShopWindow(events, nowMs = Date.now()) {
  const now = Number(nowMs);
  const min = now - GRACE_MS;
  const max = now + HORIZON_MS;
  return (Array.isArray(events) ? events : []).filter((ev) => {
    const ms = Date.parse(String(ev?.start || ''));
    return Number.isFinite(ms) && ms >= min && ms <= max;
  });
}

/**
 * @param {string} url
 * @param {string} accept
 */
async function fetchText(url, accept) {
  const safe = await assertPublicHttpUrl(url);
  const r = await fetch(safe, {
    headers: { Accept: accept, 'User-Agent': UA },
    signal: AbortSignal.timeout(25_000),
    redirect: 'follow',
  });
  const text = await r.text();
  return { ok: r.ok, status: r.status, text };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ forceRefresh?: boolean }} [opts]
 */
export async function fetchBoxShopEvents(env = process.env, opts = {}) {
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
        pageUrl: BOX_SHOP_EVENTS_URL,
        via: cache.via || null,
        error: null,
      };
    }
  }

  const tz = String(env.WEATHER_TIME_ZONE || env.EVENTS_FINDER_TIME_ZONE || 'America/Los_Angeles').trim()
    || 'America/Los_Angeles';

  /** @type {object[]} */
  let parsed = [];
  /** @type {string | null} */
  let via = null;
  /** @type {string | null} */
  let error = null;

  try {
    const jsonRes = await fetchText(BOX_SHOP_EVENTS_JSON_URL, 'application/json,text/html,*/*');
    if (jsonRes.ok) {
      try {
        const data = JSON.parse(jsonRes.text);
        const fromJson = parseBoxShopEventsJson(data, { timeZone: tz });
        if (Array.isArray(data?.upcoming)) {
          parsed = fromJson;
          via = 'squarespace_json';
        }
      } catch {
        error = 'bad_json';
      }
    } else {
      error = `http_${jsonRes.status}`;
    }
  } catch (e) {
    error = String(e?.message || e);
  }

  if (!via) {
    try {
      const htmlRes = await fetchText(BOX_SHOP_EVENTS_URL, 'text/html,*/*');
      if (!htmlRes.ok) {
        error = error || `http_${htmlRes.status}`;
      } else {
        parsed = parseBoxShopEventsHtml(htmlRes.text, { timeZone: tz, pageUrl: BOX_SHOP_EVENTS_URL });
        via = 'squarespace_html';
        error = null;
      }
    } catch (e) {
      error = String(e?.message || e);
    }
  }

  if (!via) {
    if (cache?.events?.length) {
      return {
        ok: true,
        events: cache.events,
        fromCache: true,
        stale: true,
        cachedAt: cache.cachedAt,
        count: cache.events.length,
        pageUrl: BOX_SHOP_EVENTS_URL,
        via: cache.via || null,
        error,
      };
    }
    return {
      ok: false,
      events: [],
      fromCache: false,
      stale: false,
      pageUrl: BOX_SHOP_EVENTS_URL,
      via: null,
      error: error || 'fetch_failed',
    };
  }

  const events = selectBoxShopWindow(parsed, Date.now());
  const cachedAt = new Date().toISOString();
  await writeCache(
    {
      cachedAt,
      pageUrl: BOX_SHOP_EVENTS_URL,
      jsonUrl: BOX_SHOP_EVENTS_JSON_URL,
      via,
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
    pageUrl: BOX_SHOP_EVENTS_URL,
    via,
    error: null,
  };
}

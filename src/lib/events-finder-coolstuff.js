/**
 * Events finder — Cool Happenings (https://coolstuff.ju.mp/).
 * Richie Rhombus's curated Bay Area arts & culture list (under $30 / free).
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPublicHttpUrl } from './public-http-url.js';
import { fetchHtml, parsePublicEventHtml } from './events-finder-public-pages.js';
import { normalizeEventImageUrl, openEventsFinderDb, upsertEventsFinderEvents } from './events-finder-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

export const COOLSTUFF_SITE_URL = 'https://coolstuff.ju.mp/';

const DEFAULT_CACHE_MS = 3 * 60 * 60 * 1000;
const DEFAULT_SCRAPE_MS = 3 * 60 * 60 * 1000;
const DEFAULT_FOLLOW_MAX = 40;
const FOLLOW_CONCURRENCY = 3;
const UA = 'Mozilla/5.0 (compatible; DashbirdEvents/1.0; +https://github.com/local/dashbird)';

const SKIP_HOSTS = new Set(['coolstuff.ju.mp', 'richierhombus.space']);

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function coolstuffEventsCachePath(env = process.env) {
  const override = String(env.COOLSTUFF_EVENTS_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'coolstuff-events-cache.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function cacheMs(env = process.env) {
  const n = Number(env.COOLSTUFF_EVENTS_CACHE_MS);
  if (Number.isFinite(n) && n >= 60_000) return Math.min(n, 7 * 24 * 60 * 60 * 1000);
  return DEFAULT_CACHE_MS;
}

/**
 * How often the dashboard process re-reads coolstuff.ju.mp and follows its links.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function coolstuffScrapeIntervalMs(env = process.env) {
  const n = Number(env.COOLSTUFF_SCRAPE_MS);
  if (Number.isFinite(n) && n >= 30 * 60 * 1000) return Math.min(n, 24 * 60 * 60 * 1000);
  return DEFAULT_SCRAPE_MS;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function coolstuffScrapeEnabled(env = process.env) {
  return String(env.COOLSTUFF_SCRAPE ?? '1').trim() !== '0';
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function followMax(env = process.env) {
  const n = Number(env.COOLSTUFF_FOLLOW_MAX);
  if (Number.isFinite(n) && n >= 0) return Math.min(Math.round(n), 80);
  return DEFAULT_FOLLOW_MAX;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readCache(env = process.env) {
  try {
    const raw = await readFile(coolstuffEventsCachePath(env), 'utf8');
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
  const p = coolstuffEventsCachePath(env);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(payload, null, 2), 'utf8');
}

/**
 * @param {string} raw
 */
function decodeHtml(raw) {
  return String(raw || '')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} url
 */
function urlKey(url) {
  return String(url || '').trim().toLowerCase().replace(/\/+$/, '').split('#')[0];
}

/**
 * @param {string} key
 */
function hashKey(key) {
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}

/**
 * @param {string} ctx
 * @param {string} timeZone
 * @returns {string | null}
 */
function parseCoolstuffDate(ctx, timeZone) {
  const text = String(ctx || '');
  const year = new Date().getFullYear();

  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    let y = slash[3] ? Number(slash[3]) : year;
    if (y < 100) y += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T20:00:00`;
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) return new Date(ms).toISOString();
    }
  }

  const named = text.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:\s*[-–]\s*(?:\w+\.?\s+)?(\d{1,2}))?/i);
  if (named) {
    const month = MONTHS[String(named[1]).toLowerCase().replace(/\./g, '')];
    const day = Number(named[2]);
    if (month && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T20:00:00`;
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) return new Date(ms).toISOString();
    }
  }

  void timeZone;
  return null;
}

/**
 * @param {string} ctx
 */
function parseCity(ctx) {
  const m = String(ctx || '').match(/\b(Oakland|San Francisco|SF|Berkeley|Richmond|Alameda|Emeryville|Hayward|San Jose|Marin)\b/i);
  if (!m) return null;
  const c = m[1];
  if (/^sf$/i.test(c)) return 'San Francisco';
  return c.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * @param {string} html
 * @param {{ timeZone?: string }} [opts]
 * @returns {object[]}
 */
export function parseCoolstuffHtml(html, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles');
  const stripped = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  /** @type {object[]} */
  const events = [];
  const seen = new Set();
  const re = /<a[^>]+href="(https?:[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(stripped))) {
    const rawUrl = m[1].trim();
    let url;
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      url = urlKey(u.href);
    } catch {
      continue;
    }
    if (!url) continue;
    let host;
    try {
      host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
      continue;
    }
    if (SKIP_HOSTS.has(host)) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const title = decodeHtml(m[2].replace(/<[^>]+>/g, ' '));
    if (!title || title.length < 4) continue;
    if (/^(submit|join|listed by)/i.test(title)) continue;

    const ctxStart = Math.max(0, m.index - 500);
    const ctxEnd = Math.min(stripped.length, m.index + m[0].length + 300);
    const ctx = decodeHtml(stripped.slice(ctxStart, ctxEnd).replace(/<[^>]+>/g, ' '));
    const start = parseCoolstuffDate(ctx, timeZone);
    const city = parseCity(ctx);

    events.push({
      id: `coolstuff:${hashKey(url)}`,
      source: 'coolstuff',
      title: title.slice(0, 200),
      url,
      start,
      city,
      description: ctx.slice(0, 360) || null,
      raw: { listUrl: COOLSTUFF_SITE_URL, context: ctx.slice(0, 500) },
    });
  }
  return events;
}

/**
 * @param {string} html
 * @param {string} key
 */
function metaContent(html, key) {
  const name = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`, 'i'),
  ];
  for (const re of patterns) {
    const m = String(html || '').match(re);
    if (m?.[1]) return decodeHtml(m[1]);
  }
  return null;
}

/**
 * @param {string} title
 */
function unusableDestinationTitle(title) {
  const t = String(title || '').trim();
  if (t.length < 8) return true;
  if (/^[^A-Za-z0-9]+/.test(t)) return true;
  return /^(log ?in|login|sign up|facebook|instagram|just a moment|attention required|access denied|cool happenings)$/i.test(t)
    || /log in to (facebook|instagram)/i.test(t);
}

/**
 * Absolute http(s) picture. Favicons and relative icon paths are not card art.
 * @param {unknown} url
 * @param {string} pageUrl
 */
function usableCardImage(url, pageUrl) {
  let raw = String(url || '').trim();
  if (!raw) return null;
  if (raw.startsWith('//')) raw = `https:${raw}`;
  if (!/^https?:\/\//i.test(raw)) {
    try {
      raw = new URL(raw, pageUrl).href;
    } catch {
      return null;
    }
  }
  if (/favicon|apple-touch-icon|\/logo\.(svg|png|ico)|\/icon\.(svg|png|ico)/i.test(raw)) return null;
  const normalized = normalizeEventImageUrl(raw);
  if (!normalized || !/^https?:\/\//i.test(normalized)) return null;
  return normalized;
}

/**
 * Card fields from the page a Cool Happenings link lands on.
 * A directory of many events does not replace the list card's title or time.
 * @param {string} html
 * @param {string} pageUrl
 */
export function cardAssetsFromDestinationHtml(html, pageUrl) {
  const parsed = parsePublicEventHtml(String(html || ''), 'coolstuff', pageUrl);
  const pageKey = urlKey(pageUrl);
  const exact = parsed.find((ev) => urlKey(ev.url) === pageKey) || null;
  const single = parsed.length === 1 ? parsed[0] : null;
  const chosen = exact || single;
  const ogImage = metaContent(html, 'og:image') || metaContent(html, 'twitter:image');
  const ogTitle = metaContent(html, 'og:title');
  const ogDesc = metaContent(html, 'og:description') || metaContent(html, 'description');
  const title = chosen?.title || ogTitle || null;
  const imageUrl = usableCardImage(chosen?.imageUrl, pageUrl) || usableCardImage(ogImage, pageUrl);
  return {
    title: title && !unusableDestinationTitle(title) ? title.slice(0, 200) : null,
    start: chosen?.start || null,
    end: chosen?.end || null,
    venue: chosen?.venue || null,
    city: chosen?.city || null,
    description: (chosen?.description || ogDesc || '').slice(0, 400) || null,
    imageUrl,
    url: pageUrl,
    via: chosen ? 'destination' : (ogImage || ogTitle ? 'open_graph' : null),
  };
}

/**
 * @param {object} event
 * @param {ReturnType<typeof cardAssetsFromDestinationHtml> | null} assets
 */
export function applyDestinationAssets(event, assets) {
  if (!assets) return event;
  const next = { ...event, raw: { ...(event.raw || {}) } };
  if (assets.title) next.title = assets.title;
  if (assets.start) next.start = assets.start;
  if (assets.end) next.end = assets.end;
  if (assets.venue) next.venue = assets.venue;
  if (assets.city) next.city = assets.city;
  if (assets.description) next.description = assets.description;
  if (assets.imageUrl) next.imageUrl = assets.imageUrl;
  next.raw.followedUrl = assets.url;
  next.raw.assetVia = assets.via;
  return next;
}

/**
 * @param {object[]} events
 * @param {NodeJS.ProcessEnv} [env]
 */
async function followCoolstuffDestinations(events, env = process.env) {
  const list = Array.isArray(events) ? events : [];
  const max = followMax(env);
  const targets = list.filter((ev) => ev?.url).slice(0, max);
  if (!targets.length || max === 0) {
    return { events: list, followed: 0, withImage: 0 };
  }

  /** @type {Map<string, object>} */
  const byId = new Map();
  let cursor = 0;
  let followed = 0;
  let withImage = 0;

  async function worker() {
    while (cursor < targets.length) {
      const ev = targets[cursor];
      cursor += 1;
      try {
        const page = await fetchHtml(String(ev.url), 12_000);
        if (!page.ok || !page.html) continue;
        const finalUrl = page.finalUrl || ev.url;
        const assets = cardAssetsFromDestinationHtml(page.html, finalUrl);
        const merged = applyDestinationAssets(ev, assets);
        byId.set(ev.id, merged);
        followed += 1;
        if (merged.imageUrl) withImage += 1;
      } catch (e) {
        console.warn(
          '[coolstuff] follow failed',
          String(ev.url || '').slice(0, 120),
          String(e?.message || e).slice(0, 160),
        );
      }
    }
  }

  const workers = Math.min(FOLLOW_CONCURRENCY, targets.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  const mergedEvents = list.map((ev) => byId.get(ev.id) || ev);
  if (list.length > max) {
    console.log(`[coolstuff] followed ${max} of ${list.length} links`);
  }
  return { events: mergedEvents, followed, withImage };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ forceRefresh?: boolean }} [opts]
 */
export async function fetchCoolstuffEvents(env = process.env, opts = {}) {
  const cache = await readCache(env);
  const cachedAt = Date.parse(String(cache?.cachedAt || ''));
  const fresh =
    !opts.forceRefresh
    && cache
    && Number.isFinite(cachedAt)
    && Date.now() - cachedAt < cacheMs(env);

  if (fresh) {
    return {
      ok: true,
      events: cache.events,
      fromCache: true,
      stale: false,
      cachedAt: cache.cachedAt,
      count: cache.events.length,
      pageUrl: COOLSTUFF_SITE_URL,
    };
  }

  let html = '';
  try {
    const safeUrl = await assertPublicHttpUrl(COOLSTUFF_SITE_URL);
    const r = await fetch(safeUrl, {
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(25_000),
    });
    if (!r.ok) {
      if (cache?.events?.length) {
        return {
          ok: true,
          events: cache.events,
          fromCache: true,
          stale: true,
          cachedAt: cache.cachedAt,
          count: cache.events.length,
          pageUrl: COOLSTUFF_SITE_URL,
          error: `http_${r.status}`,
        };
      }
      return {
        ok: false,
        events: [],
        fromCache: false,
        pageUrl: COOLSTUFF_SITE_URL,
        error: `http_${r.status}`,
      };
    }
    html = await r.text();
  } catch (e) {
    if (cache?.events?.length) {
      return {
        ok: true,
        events: cache.events,
        fromCache: true,
        stale: true,
        cachedAt: cache.cachedAt,
        count: cache.events.length,
        pageUrl: COOLSTUFF_SITE_URL,
        error: String(e?.message || e),
      };
    }
    return {
      ok: false,
      events: [],
      fromCache: false,
      pageUrl: COOLSTUFF_SITE_URL,
      error: String(e?.message || e),
    };
  }

  const tz = String(env.WEATHER_TIME_ZONE || env.EVENTS_FINDER_TIME_ZONE || 'America/Los_Angeles');
  const parsed = parseCoolstuffHtml(html, { timeZone: tz });
  const horizonMs = 120 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const windowed = parsed.filter((ev) => {
    if (!ev.start) return true;
    const ms = Date.parse(ev.start);
    return Number.isFinite(ms) && ms > now - 12 * 60 * 60 * 1000 && ms < now + horizonMs;
  });
  const followed = await followCoolstuffDestinations(windowed, env);
  const events = followed.events;
  console.log(
    `[coolstuff] ${events.length} listings, followed ${followed.followed}, images ${followed.withImage}`,
  );

  const payload = {
    cachedAt: new Date().toISOString(),
    pageUrl: COOLSTUFF_SITE_URL,
    count: events.length,
    followed: followed.followed,
    withImage: followed.withImage,
    events,
  };
  await writeCache(payload, env);

  return {
    ok: events.length > 0,
    events,
    fromCache: false,
    stale: false,
    cachedAt: payload.cachedAt,
    count: events.length,
    followed: followed.followed,
    withImage: followed.withImage,
    pageUrl: COOLSTUFF_SITE_URL,
  };
}

/** @type {ReturnType<typeof setInterval> | null} */
let scrapeTimer = null;
let scrapeInFlight = false;

/**
 * One Cool Happenings pass: list page, follow each posting, write the catalog.
 * @param {NodeJS.ProcessEnv} [env]
 */
function scrubCardImage(event) {
  const image = event?.imageUrl;
  if (!image) return event;
  if (usableCardImage(image, event.url || COOLSTUFF_SITE_URL)) return event;
  return { ...event, imageUrl: null };
}

function clearLeftoverCardIcons(env = process.env) {
  const db = openEventsFinderDb(env);
  db.prepare(`
    UPDATE events
    SET image_url = NULL
    WHERE source = 'coolstuff'
      AND image_url IS NOT NULL
      AND (
        image_url NOT LIKE 'http%'
        OR image_url LIKE '%favicon%'
        OR image_url LIKE '%apple-touch-icon%'
      )
  `).run();
}

export async function runCoolstuffScrape(env = process.env) {
  const result = await fetchCoolstuffEvents(env, { forceRefresh: true });
  const events = (Array.isArray(result.events) ? result.events : []).map(scrubCardImage);
  let upserted = 0;
  if (events.length) {
    try {
      upserted = upsertEventsFinderEvents(events, env).upserted;
      clearLeftoverCardIcons(env);
    } catch (e) {
      console.warn('[coolstuff] upsert failed:', String(e?.message || e).slice(0, 200));
    }
  }
  console.log(
    `[coolstuff] scrape done count=${events.length} followed=${result.followed ?? 0}`
      + ` images=${result.withImage ?? 0} upserted=${upserted}`,
  );
  return { ...result, upserted };
}

async function scrapeTick(env = process.env) {
  if (!coolstuffScrapeEnabled(env)) return;
  if (scrapeInFlight) return;
  scrapeInFlight = true;
  try {
    await runCoolstuffScrape(env);
  } catch (e) {
    console.warn('[coolstuff] scrape failed:', String(e?.message || e).slice(0, 200));
  } finally {
    scrapeInFlight = false;
  }
}

/**
 * Re-read https://coolstuff.ju.mp/ every 3 hours inside the dashboard process.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function startCoolstuffScrapeScheduler(env = process.env) {
  if (!coolstuffScrapeEnabled(env)) {
    console.log('[coolstuff] scheduler disabled (COOLSTUFF_SCRAPE=0)');
    return;
  }
  if (scrapeTimer) return;
  const intervalMs = coolstuffScrapeIntervalMs(env);
  const hours = Math.round((intervalMs / (60 * 60 * 1000)) * 10) / 10;
  console.log(`[coolstuff] scheduler every ${hours}h — follow links on ${COOLSTUFF_SITE_URL}`);
  const kick = setTimeout(() => {
    void scrapeTick(env);
  }, 30_000);
  if (typeof kick.unref === 'function') kick.unref();
  scrapeTimer = setInterval(() => {
    void scrapeTick(env);
  }, intervalMs);
  if (typeof scrapeTimer.unref === 'function') scrapeTimer.unref();
}

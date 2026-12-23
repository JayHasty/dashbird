/**
 * Server-side Instagram flyer discovery for Trips.
 * Runs independently on Dashbird (no Cursor/driver needed) when triggered via
 * `POST /api/trips/:id/instagram`.
 *
 * Guardrails:
 * - Hard stop-date cutoff (defaults to trip.startDate) so pilot scans stop automatically.
 * - Strict Apify spend cap (`maxTotalChargeUsd = 0.35`) + 24h raw-post cache per city.
 * - Free OpenRouter vision chain (`freeModelChat`, $0).
 * - All scraped image URLs checked with `assertPublicHttpUrl` before fetch.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { apifyToken, fetchApifyMonthlyBudget } from './events-finder-facebook.js';
import { freeModelChat, freeModelConfigured } from './free-model-chat.js';
import { assertPublicHttpUrl } from './public-http-url.js';
import {
  citySlugForTrip,
  discoverNewAreasForTrip,
  recordCityInstagramOutcome,
  safeCitySlug,
} from './trip-city-memory.js';
import { dashboardToday, eventInsidePolygons, eventOverlapsWindow, ymd } from './trip-geo.js';
import { loadTrips, tripEventMatchesSkip, updateTrips } from './trips-store.js';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const APIFY_ACTOR = 'apify~instagram-post-scraper';
const MAX_CHARGE_USD = 0.35;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_VISION_POSTS = 28;

const EVENT_CUE_RE =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|navidad|nochebuena|fin de a[nñ]o|new year|s[aá]bado|domingo|viernes|jueves|mi[eé]rcoles|martes|lunes|saturday|sunday|friday|thursday|wednesday|tuesday|monday|tonight|tomorrow|esta noche|ma[nñ]ana|this week|esta semana|weekend|fin de semana|evento|event|concierto|concert|show|live music|m[uú]sica en vivo|dj|lineup|boletos|tickets?|rsvp|puertas|doors|cover|gratis|free|bazar|mercado|market|festival|fiesta|party|parranda|plena|bomba|salsa|jazz|taller|workshop|exposici[oó]n|gallery|open mic|brunch|rooftop|schedule|calendario|agenda|presenta|presents)\b/i;

const FLYER_SYSTEM_PROMPT = `You extract dated in-person events from Instagram posts (captions + flyer images/carousel slides).
Posts may be in any local language (including Spanish or English), and a single post or schedule flyer may list 0, 1, or MULTIPLE events.

Return JSON ONLY in this exact format:
{
  "events": [
    {
      "title": "Short event name",
      "start": "YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS±HH:MM",
      "end": "YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS±HH:MM or null",
      "venue": "Venue name and/or street address if shown, or null",
      "neighborhood": "Neighborhood if shown, or null",
      "city": "City name",
      "price": "e.g. Free, $15, Cover $10, or null",
      "url": "ticket or info URL if explicitly shown, else null",
      "summary": "1-2 concise English sentences describing what it is (music, artist, vibe, activities, age/dress rules). Do NOT repeat the date, day of week, start/end time, venue name, address, or neighborhood — those are already in the structured fields.",
      "confidence": 0.0
    }
  ]
}

Rules:
- Read ALL text inside the flyer images carefully (dates, days of week, times, venue names, DJ/band lineups, prices).
- Resolve relative dates ("hoy", "mañana", "tomorrow", "este sábado", "this Friday") strictly against the post's published timestamp provided below.
- Do NOT invent dates. If the post is just food/drinks/scenery/recap/merch with NO dated upcoming event, return {"events": []}.
- Keep confidence between 0 and 1 (0.8+ only when date and event are clearly stated).`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function todayInTz(tz, env = process.env) {
  if (!tz) return dashboardToday(env);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return dashboardToday(env);
  }
}

function lookbackDate(tripStartDate) {
  const ms = Date.parse(`${tripStartDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return new Date(Date.now() - 18 * 86_400_000).toISOString().slice(0, 10);
  return new Date(ms - 18 * 86_400_000).toISOString().slice(0, 10);
}

/**
 * @param {string} slug
 * @param {NodeJS.ProcessEnv} [env]
 */
function rawCachePathFor(slug, env = process.env) {
  const dir = String(env.TRIP_CITIES_DIR || '').trim() || path.join(PKG_ROOT, 'data', 'trip-cities');
  return path.join(dir, `${slug}-ig-cache.json`);
}

async function apifyFetch(token, apiPath, init = {}) {
  const url = `https://api.apify.com/v2${apiPath}${apiPath.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  const r = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: r.ok, status: r.status, json, text };
}

/**
 * @param {string} token
 * @param {string[]} usernames
 * @param {{ limit: number, since: string, maxCharge: number }} opts
 */
async function runApifyScrape(token, usernames, { limit, since, maxCharge }) {
  const input = {
    username: usernames,
    resultsLimit: limit,
    skipPinnedPosts: false,
    includeMusicData: false,
    onlyPostsNewerThan: since,
  };
  const startPath =
    `/acts/${encodeURIComponent(APIFY_ACTOR)}/runs`
    + `?waitForFinish=60&timeout=240&maxTotalChargeUsd=${encodeURIComponent(String(maxCharge))}`;

  const startRes = await apifyFetch(token, startPath, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  let run = startRes.json?.data || startRes.json;
  if (!startRes.ok || !run?.id) {
    throw new Error(`Apify start failed (${startRes.status})`);
  }

  const terminal = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && !terminal.has(String(run.status || '').toUpperCase())) {
    const poll = await apifyFetch(token, `/actor-runs/${encodeURIComponent(run.id)}?waitForFinish=45`);
    if (poll.json?.data) run = poll.json.data;
  }

  if (String(run.status || '').toUpperCase() === 'SUCCEEDED' && !(Number(run.usageTotalUsd) > 0)) {
    await sleep(3000);
    const refresh = await apifyFetch(token, `/actor-runs/${encodeURIComponent(run.id)}`);
    if (refresh.json?.data) run = refresh.json.data;
  }

  if (!run.defaultDatasetId) {
    throw new Error(`Apify run ended ${run.status} with no dataset`);
  }
  const itemsRes = await apifyFetch(
    token,
    `/datasets/${encodeURIComponent(run.defaultDatasetId)}/items?format=json&clean=1`,
  );
  if (!itemsRes.ok) throw new Error(`Apify dataset read failed (${itemsRes.status})`);
  const items = Array.isArray(itemsRes.json) ? itemsRes.json : [];

  return {
    runId: String(run.id),
    status: String(run.status || 'UNKNOWN'),
    usageTotalUsd: Number.isFinite(Number(run.usageTotalUsd)) ? Number(run.usageTotalUsd) : null,
    scrapedAt: new Date().toISOString(),
    since,
    usernames,
    items,
  };
}

function postImageUrls(post) {
  /** @type {string[]} */
  const urls = [];
  const push = (u) => {
    const s = String(u || '').trim();
    if (/^https?:\/\//i.test(s) && !urls.includes(s)) urls.push(s);
  };
  if (Array.isArray(post.childPosts)) {
    for (const c of post.childPosts) push(c?.displayUrl);
  }
  if (Array.isArray(post.images)) {
    for (const u of post.images) push(u);
  }
  push(post.displayUrl);
  return urls.slice(0, 2);
}

function scorePost(post) {
  const caption = String(post.caption || '').trim();
  const hasImages = postImageUrls(post).length > 0;
  let score = 0;
  if (EVENT_CUE_RE.test(caption)) score += 4;
  if (/\b\d{1,2}\s*(de\s*)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic)/i.test(caption)) {
    score += 5;
  }
  if (post.type === 'Sidecar' || (Array.isArray(post.images) && post.images.length > 1)) score += 2;
  if (hasImages && caption.length < 220) score += 2;
  if (post.type === 'Image') score += 1;
  return score;
}

async function fetchImageAsDataUrl(rawUrl) {
  try {
    const safeUrl = await assertPublicHttpUrl(rawUrl);
    const r = await fetch(safeUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/jpeg,image/png,image/webp,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) return null;
    const ct = (r.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 4 * 1024 * 1024) return null;
    return `data:${ct};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function extractJsonObject(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * @param {object} post
 * @param {object | null} wl
 * @param {object} trip
 * @param {string | null} timeZone
 * @param {NodeJS.ProcessEnv} env
 */
async function extractPostEvents(post, wl, trip, timeZone, env) {
  const imageUrls = postImageUrls(post);
  /** @type {string[]} */
  const dataUrls = [];
  for (const u of imageUrls) {
    const d = await fetchImageAsDataUrl(u);
    if (d) dataUrls.push(d);
  }

  const caption = String(post.caption || '').trim().slice(0, 2400);
  const metaText = [
    `Destination city: ${trip.place}${timeZone ? ` (timezone: ${timeZone})` : ''}`,
    `Instagram account: @${post.ownerUsername || wl?.username || ''}${wl?.area ? ` (${wl.area})` : ''}`,
    wl?.defaultVenue ? `Account physical venue: ${wl.defaultVenue}` : '',
    `Post published timestamp (UTC): ${post.timestamp || 'unknown'}`,
    post.locationName ? `Instagram location tag: ${post.locationName}` : '',
    caption ? `Caption:\n${caption}` : 'Caption: (none)',
  ]
    .filter(Boolean)
    .join('\n');

  const userContent = dataUrls.length
    ? [
        { type: 'text', text: metaText },
        ...dataUrls.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : metaText;

  const messages = [
    { role: 'system', content: FLYER_SYSTEM_PROMPT },
    { role: 'user', content: userContent },
  ];

  let res = await freeModelChat(env, messages, {
    maxTokens: 1500,
    temperature: 0.1,
    timeoutMs: 60_000,
    json: true,
    ignoreRateLimit: true,
    xTitle: 'dashbird-trip-instagram',
  });
  if (!res.ok && res.error === 'openrouter_http_429') {
    await sleep(5000);
    res = await freeModelChat(env, messages, {
      maxTokens: 1500,
      temperature: 0.1,
      timeoutMs: 60_000,
      json: true,
      ignoreRateLimit: true,
      xTitle: 'dashbird-trip-instagram',
    });
  }
  if (!res.ok) return [];
  const parsed = extractJsonObject(res.content);
  return Array.isArray(parsed?.events) ? parsed.events : [];
}

/** @type {Map<string, { lat: number, lon: number } | null>} */
const geoCache = new Map();
let lastNomMs = 0;

/**
 * Bounded Nominatim geocode near the trip's polygons.
 * @param {string} query
 * @param {object} trip
 */
export async function geocodeNearTrip(query, trip, locality = '') {
  const q = String(query || '').trim();
  if (!q) return null;
  const area = String(locality || '').trim();
  const key = `${trip.id}|${area.toLowerCase()}|${q.toLowerCase()}`;
  if (geoCache.has(key)) return geoCache.get(key);

  const pts = (trip.polygons || []).flatMap((p) => p?.ring || []);
  let viewbox = null;
  if (pts.length) {
    const lats = pts.map((p) => Number(p[0])).filter(Number.isFinite);
    const lons = pts.map((p) => Number(p[1])).filter(Number.isFinite);
    if (lats.length && lons.length) {
      const pad = 0.08;
      viewbox = `${(Math.min(...lons) - pad).toFixed(4)},${(Math.max(...lats) + pad).toFixed(4)},${(Math.max(...lons) + pad).toFixed(4)},${(Math.min(...lats) - pad).toFixed(4)}`;
    }
  }

  const wait = Math.max(0, 1080 - (Date.now() - lastNomMs));
  if (wait > 0) await sleep(wait);
  lastNomMs = Date.now();

  const region = [trip.stateAbbrev, trip.countryName].filter(Boolean).join(', ');
  // A venue in a newly drawn area (for example Vieques on a San Juan trip) must
  // not be searched as if it were in the trip's original city.
  const cityTail = area
    ? [area, region].filter(Boolean).join(', ')
    : String(trip.place || trip.city || '').trim();
  const skipAppend = area
    ? q.toLowerCase().includes(area.toLowerCase())
    : q.toLowerCase().includes(String(trip.city || '').toLowerCase());
  const fullQuery = cityTail && !skipAppend ? `${q}, ${cityTail}` : q;

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', fullQuery);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  if (viewbox) {
    url.searchParams.set('viewbox', viewbox);
    url.searchParams.set('bounded', '1');
  }

  try {
    const r = await fetch(url.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Dashbird/1.0 (trip-venue-geocode)',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      geoCache.set(key, null);
      return null;
    }
    const rows = await r.json();
    const hit = Array.isArray(rows) ? rows[0] : null;
    const lat = Number.parseFloat(hit?.lat);
    const lon = Number.parseFloat(hit?.lon);
    const val = Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    geoCache.set(key, val);
    return val;
  } catch {
    geoCache.set(key, null);
    return null;
  }
}

function titleDayKey(ev) {
  const t = String(ev?.title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${t}|${ymd(ev?.start) || ''}`;
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} patch
 * @param {NodeJS.ProcessEnv} [env]
 */
async function patchTrip(id, patch, env = process.env) {
  await updateTrips((state) => {
    const row = state.trips.find((t) => t.id === id);
    if (!row) return;
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
  }, env);
}

/**
 * Run Instagram flyer discovery for one trip and merge matching events into `trip.events`.
 * @param {string} id
 * @param {{ force?: boolean, stopAfter?: string }} [opts]
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function searchTripInstagram(id, opts = {}, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  if (trip.status === 'ended') return { ok: false, error: 'That trip is already over.' };
  if (!trip.polygons?.length) return { ok: false, error: 'Draw at least one area on the map.' };

  if (!freeModelConfigured(env)) {
    return { ok: false, error: 'OpenRouter is not configured for flyer vision.' };
  }

  await patchTrip(
    id,
    {
      researchStatus: 'running',
      researchError: null,
      researchMessage: `Loading ${trip.city || trip.place} Instagram watchlist…`,
    },
    env,
  );

  try {
    const areaRes = await discoverNewAreasForTrip(trip, env, {
      onProgress: async (msg) => {
        await patchTrip(id, { researchMessage: msg }, env);
      },
    });
    const cityMem = areaRes.memory;
    const slug = citySlugForTrip(trip);
    const tz = cityMem?.timeZone || null;
    const today = todayInTz(tz, env);
    const stopAfter = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.stopAfter || ''))
      ? String(opts.stopAfter)
      : trip.instagramScan?.stopAfter || trip.startDate;

    const onlyHandlesSet = Array.isArray(opts.onlyHandles) && opts.onlyHandles.length
      ? new Set(opts.onlyHandles.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean))
      : null;
    const areaTag = String(opts.areaLabel || '').trim();
    const cacheKey = onlyHandlesSet && areaTag ? `${slug}-${safeCitySlug(areaTag)}` : slug;

    // Check 24h raw-post cache before hitting Apify
    const cachePath = rawCachePathFor(cacheKey, env);
    let cached = null;
    try {
      const raw = JSON.parse(await fs.readFile(cachePath, 'utf8'));
      const age = Date.now() - Date.parse(raw?.scrapedAt || raw?.savedAt || '');
      if (raw && Array.isArray(raw.items) && Number.isFinite(age) && age < CACHE_TTL_MS) {
        cached = raw;
      }
    } catch {
      cached = null;
    }

    const useCache = Boolean(cached && !opts.force);
    if (!useCache && today > stopAfter) {
      const msg = `Instagram flyer scan stopped after ${stopAfter} (lead-up window ended).`;
      await patchTrip(
        id,
        {
          researchStatus: 'done',
          researchError: null,
          researchMessage: msg,
          instagramScan: {
            ...(trip.instagramScan || {}),
            citySlug: slug,
            stopAfter,
            stopped: true,
          },
        },
        env,
      );
      return { ok: false, error: msg, stopped: true };
    }

    const fullWatchlist = [
      ...(cityMem?.instagramWatchlist?.active || []),
      ...(cityMem?.instagramWatchlist?.collabDiscovered || []),
    ];
    const watchlist = (onlyHandlesSet
      ? fullWatchlist.filter((w) => onlyHandlesSet.has(String(w?.username || '').toLowerCase()))
      : fullWatchlist
    ).slice(0, 22);

    if (!watchlist.length) {
      const msg = `No Instagram accounts found yet for ${areaTag || trip.city || trip.place}.`;
      await patchTrip(id, { researchStatus: 'done', researchMessage: msg }, env);
      return { ok: false, error: msg };
    }

    let scrapeData = cached;
    let usedCache = useCache;

    if (!useCache) {
      const token = apifyToken(env);
      if (!token || token.startsWith('REPLACE')) {
        const msg = 'APIFY_TOKEN is not configured.';
        await patchTrip(id, { researchStatus: 'error', researchError: msg, researchMessage: msg }, env);
        return { ok: false, error: msg };
      }
      const budget = await fetchApifyMonthlyBudget(token);
      if (budget.ok && budget.remainingUsd != null && budget.remainingUsd < 0.15) {
        const msg = 'Apify monthly free credits are nearly exhausted (< $0.15 left).';
        await patchTrip(id, { researchStatus: 'error', researchError: msg, researchMessage: msg }, env);
        return { ok: false, error: msg };
      }

      await patchTrip(
        id,
        { researchMessage: `Scraping ${watchlist.length} ${areaTag || trip.city || trip.place} Instagram accounts…` },
        env,
      );

      scrapeData = await runApifyScrape(
        token,
        watchlist.map((w) => w.username),
        { limit: 8, since: lookbackDate(trip.startDate), maxCharge: MAX_CHARGE_USD },
      );
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify(scrapeData), 'utf8');
      usedCache = false;
    }

    const rawItems = Array.isArray(scrapeData?.items) ? scrapeData.items : [];
    const byUser = new Map(watchlist.map((w) => [String(w.username || '').toLowerCase(), w]));

    // Auto-record restricted/dead handles & newly discovered Collab handles into city memory
    const newlySkipped = [];
    const collabsDiscovered = [];
    const validPosts = [];
    const seenPosts = new Set();

    for (const item of rawItems) {
      if (!item) continue;
      if (item.error) {
        const u = String(item.username || item.inputUrl || '')
          .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
          .replace(/\/.*$/, '')
          .trim()
          .toLowerCase();
        if (u && /restricted|not_found/i.test(String(item.error))) {
          newlySkipped.push({
            username: u,
            reason: `${item.error}${item.errorDescription ? `: ${item.errorDescription}` : ''}`,
          });
        }
        continue;
      }
      const key = String(item.shortCode || item.id || item.url || '').trim();
      if (!key || seenPosts.has(key)) continue;
      seenPosts.add(key);
      validPosts.push(item);

      const owner = String(item.ownerUsername || '').trim().toLowerCase();
      if (owner && !byUser.has(owner) && collabsDiscovered.length < 10) {
        if (!collabsDiscovered.some((c) => c.username === owner)) {
          collabsDiscovered.push({ username: owner, area: trip.city || trip.place, discoveredVia: 'collab' });
        }
      }
    }

    if (newlySkipped.length || collabsDiscovered.length) {
      await recordCityInstagramOutcome(trip, { newlySkipped, collabsDiscovered }, env).catch(() => {});
    }

    const candidates = validPosts
      .map((p) => ({ post: p, score: scorePost(p) }))
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score || String(b.post.timestamp || '').localeCompare(String(a.post.timestamp || '')))
      .slice(0, MAX_VISION_POSTS);

    await patchTrip(
      id,
      { researchMessage: `Reading ${candidates.length} Instagram flyers with vision…` },
      env,
    );

    /** @type {object[]} */
    const extracted = [];
    for (const { post } of candidates) {
      const uname = String(post.ownerUsername || '').toLowerCase();
      const wl = byUser.get(uname) || null;
      const rows = await extractPostEvents(post, wl, trip, tz, env);
      for (const ev of rows) {
        if (!ev || typeof ev !== 'object' || !ev.title) continue;
        extracted.push({
          ...ev,
          postUrl: post.url || null,
          imageUrl: post.displayUrl || null,
          handle: post.ownerUsername || wl?.username || 'instagram',
          wl,
        });
      }
      await sleep(350);
    }

    const inWindow = extracted.filter((ev) => eventOverlapsWindow(ev, trip.startDate, trip.endDate));
    /** @type {object[]} */
    const matched = [];
    for (const ev of inWindow) {
      const wl = ev.wl;
      const venueStr = String(ev.venue || '').trim();
      const hoodStr = String(ev.neighborhood || '').trim();
      let lat = null;
      let lon = null;

      const matchesDefault =
        wl?.kind === 'venue'
        && Number.isFinite(wl?.defaultLat)
        && Number.isFinite(wl?.defaultLon)
        && (!venueStr || venueStr.toLowerCase().includes(String(wl.defaultVenue || '').split(',')[0].toLowerCase().slice(0, 8)));

      if (matchesDefault) {
        lat = wl.defaultLat;
        lon = wl.defaultLon;
      } else {
        for (const q of [
          venueStr && hoodStr ? `${venueStr}, ${hoodStr}` : '',
          venueStr,
          hoodStr,
        ].filter(Boolean)) {
          const hit = await geocodeNearTrip(q, trip);
          if (hit) {
            lat = hit.lat;
            lon = hit.lon;
            break;
          }
        }
        if (lat == null && wl?.kind === 'venue' && Number.isFinite(wl?.defaultLat) && Number.isFinite(wl?.defaultLon)) {
          lat = wl.defaultLat;
          lon = wl.defaultLon;
        }
      }

      if (eventInsidePolygons(lat, lon, trip.polygons) !== true) continue;

      matched.push({
        id: `instagram:${randomUUID()}`,
        title: String(ev.title).trim().slice(0, 180),
        start: ev.start || null,
        end: ev.end || null,
        venue: (venueStr || wl?.defaultVenue || '').slice(0, 160) || null,
        city: String(ev.city || trip.city || '').slice(0, 80) || null,
        lat,
        lon,
        url: /^https?:\/\//i.test(String(ev.url || ''))
          ? String(ev.url).slice(0, 400)
          : /^https?:\/\//i.test(String(ev.postUrl || ''))
            ? String(ev.postUrl).slice(0, 400)
            : null,
        source: `Instagram (@${ev.handle})`,
        instagram: true,
        online: false,
        isOnline: false,
        location: (venueStr || wl?.defaultVenue || '').slice(0, 160) || null,
        imageUrl: /^https?:\/\//i.test(String(ev.imageUrl || '')) ? String(ev.imageUrl).slice(0, 500) : null,
        description: ev.summary ? String(ev.summary).slice(0, 500) : null,
        blurb: ev.summary ? String(ev.summary).slice(0, 320) : null,
        priceLabel: ev.price ? String(ev.price).slice(0, 60) : null,
        unmapped: false,
      });
    }

    // Merge into trip.events: replace previous Instagram events, keep other sources + pinned
    const keptOther = (Array.isArray(trip.events) ? trip.events : []).filter(
      (ev) => !ev?.instagram && !/^instagram\b/i.test(String(ev?.source || '')),
    );
    const seenKeys = new Set(keptOther.map(titleDayKey));
    const merged = keptOther.slice();
    let addedCount = 0;
    for (const ev of matched) {
      const k = titleDayKey(ev);
      if (seenKeys.has(k)) continue;
      if (tripEventMatchesSkip(ev, trip.skippedEvents)) continue;
      seenKeys.add(k);
      merged.push(ev);
      addedCount += 1;
      if (merged.length >= 220) break;
    }
    merged.sort((a, b) => String(a.start || '9999').localeCompare(String(b.start || '9999')));

    const spend = usedCache ? 0 : scrapeData?.usageTotalUsd ?? null;
    const msg = addedCount
      ? `${addedCount} Instagram flyer event${addedCount === 1 ? '' : 's'} matched your areas${usedCache ? ' (cached)' : spend != null ? ` ($${spend.toFixed(2)} Apify)` : ''}.`
      : `Checked ${candidates.length} Instagram flyers. No new matches inside your areas.`;

    await patchTrip(
      id,
      {
        events: merged,
        researchStatus: 'done',
        researchError: null,
        researchMessage: msg,
        instagramScan: {
          citySlug: slug,
          lastRunAt: new Date().toISOString(),
          stopAfter,
          stopped: false,
          postsScraped: validPosts.length,
          flyersInspected: candidates.length,
          eventsAdded: addedCount,
          lastChargeUsd: spend,
          fromCache: usedCache,
        },
      },
      env,
    );

    console.log(`[trips-ig] ${trip.place} slug=${slug} posts=${validPosts.length} added=${addedCount} cached=${usedCache}`);
    return { ok: true, added: addedCount, inspected: candidates.length, fromCache: usedCache, chargeUsd: spend };
  } catch (e) {
    const message = String(e?.message || e).slice(0, 180) || 'Instagram scan failed.';
    await patchTrip(
      id,
      {
        researchStatus: 'error',
        researchError: message,
        researchMessage: 'Instagram scan failed. Try again.',
      },
      env,
    );
    console.warn('[trips-ig] error', message);
    return { ok: false, error: message };
  }
}

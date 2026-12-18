/**
 * Per-city Trip discovery memory.
 * Seeds live in `docs/trip-cities/<slug>.json` (tracked in git, e.g. puerto-rico.json).
 * Runtime updates persist in `data/trip-cities/<slug>.json` so learned venues, Collab
 * promoters, and blocked Instagram handles survive deploys without overwriting seeds.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchWeb } from './events-finder-event-url.js';
import { openRouterChatJson } from './openrouter-chat-json.js';
import { looksLikePublicHttpUrl } from './public-http-url.js';
import { slugPart } from './trip-geo.js';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const SEED_DIR = path.join(PKG_ROOT, 'docs', 'trip-cities');
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function runtimeDir(env = process.env) {
  const override = String(env.TRIP_CITIES_DIR || '').trim();
  if (override) return override;
  return path.join(PKG_ROOT, 'data', 'trip-cities');
}

/**
 * Strict filename-safe slug.
 * @param {string} raw
 * @returns {string}
 */
export function safeCitySlug(raw) {
  const s = slugPart(raw).replace(/[^a-z0-9-]+/g, '').slice(0, 64);
  return s || 'city';
}

/**
 * Map a trip to a stable city-memory slug.
 * All Puerto Rico trips share `puerto-rico` so San Juan / PR venues stay unified.
 * @param {object} trip
 * @returns {string}
 */
export function citySlugForTrip(trip) {
  const place = String(trip?.place || '').trim();
  const state = String(trip?.stateAbbrev || '').trim().toUpperCase();
  const country = String(trip?.countryCode || '').trim().toLowerCase();
  if (state === 'PR' || /puerto\s+rico|\bsan\s+juan\b/i.test(place)) {
    return 'puerto-rico';
  }
  const city = slugPart(trip?.city || place.split(',')[0] || '');
  const tail = state ? slugPart(state) : slugPart(country || trip?.countryName || '');
  return safeCitySlug(tail && city && !city.endsWith(tail) ? `${city}-${tail}` : city || place);
}

/**
 * @param {string} filePath
 */
async function readJsonOrNull(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * @param {unknown} handle
 * @returns {string}
 */
function cleanHandle(handle) {
  return String(handle || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
    .split(/[/?#]/)[0]
    .trim()
    .toLowerCase();
}

/**
 * Merge seed city memory with runtime updates (runtime wins on conflicts, arrays deduped).
 * @param {object | null} seed
 * @param {object | null} runtime
 * @param {string} slug
 */
function mergeCityMemory(seed, runtime, slug) {
  if (!seed && !runtime) return null;
  const base = { ...(seed || {}), ...(runtime || {}), slug };

  const dedupeByHandle = (list) => {
    /** @type {Map<string, object>} */
    const map = new Map();
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const u = cleanHandle(row.username);
      if (!u) continue;
      map.set(u, { ...(map.get(u) || {}), ...row, username: u });
    }
    return [...map.values()];
  };

  const skipList = dedupeByHandle([
    ...(seed?.instagramWatchlist?.skipOnInstagram || []),
    ...(runtime?.instagramWatchlist?.skipOnInstagram || []),
  ]);
  const skipSet = new Set(skipList.map((s) => s.username));

  const activeList = dedupeByHandle([
    ...(seed?.instagramWatchlist?.active || []),
    ...(runtime?.instagramWatchlist?.active || []),
  ]).filter((row) => !skipSet.has(row.username));
  const activeSet = new Set(activeList.map((a) => a.username));

  const collabList = dedupeByHandle([
    ...(seed?.instagramWatchlist?.collabDiscovered || []),
    ...(runtime?.instagramWatchlist?.collabDiscovered || []),
  ]).filter((row) => !skipSet.has(row.username) && !activeSet.has(row.username));

  /** @type {Map<string, object>} */
  const calMap = new Map();
  for (const cal of [
    ...(seed?.fallbackCalendars || []),
    ...(runtime?.fallbackCalendars || []),
  ]) {
    if (!cal || typeof cal !== 'object' || !looksLikePublicHttpUrl(cal.url)) continue;
    const key = String(cal.url).trim().replace(/\/+$/, '').toLowerCase();
    calMap.set(key, { ...(calMap.get(key) || {}), ...cal });
  }

  return {
    slug,
    place: String(base.place || '').trim(),
    region: String(base.region || '').trim(),
    timeZone: String(base.timeZone || '').trim() || null,
    languages: Array.isArray(base.languages) ? base.languages : ['en'],
    lastVerifiedAt: base.lastVerifiedAt || null,
    coveredAreas: [...new Set([
      ...(Array.isArray(seed?.coveredAreas) ? seed.coveredAreas : []),
      ...(Array.isArray(runtime?.coveredAreas) ? runtime.coveredAreas : []),
    ].map((a) => String(a || '').trim()).filter(Boolean))],
    notes: String(base.notes || '').slice(0, 400),
    knownNeighborhoods: [...new Set([
      ...(Array.isArray(seed?.knownNeighborhoods) ? seed.knownNeighborhoods : []),
      ...(Array.isArray(runtime?.knownNeighborhoods) ? runtime.knownNeighborhoods : []),
    ].filter(Boolean))],
    instagramWatchlist: {
      active: activeList,
      collabDiscovered: collabList,
      skipOnInstagram: skipList,
    },
    fallbackCalendars: [...calMap.values()],
    discoveryQueriesForNewVenues: [...new Set([
      ...(Array.isArray(seed?.discoveryQueriesForNewVenues) ? seed.discoveryQueriesForNewVenues : []),
      ...(Array.isArray(runtime?.discoveryQueriesForNewVenues) ? runtime.discoveryQueriesForNewVenues : []),
    ].filter(Boolean))],
  };
}

/**
 * Load city memory (seed + runtime overlay) without making network requests.
 * @param {object} trip
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function loadCityMemoryForTrip(trip, env = process.env) {
  const slug = citySlugForTrip(trip);
  const seed = await readJsonOrNull(path.join(SEED_DIR, `${slug}.json`));
  const runtime = await readJsonOrNull(path.join(runtimeDir(env), `${slug}.json`));
  return mergeCityMemory(seed, runtime, slug);
}

/**
 * Atomic write to `data/trip-cities/<slug>.json`.
 * @param {string} slug
 * @param {object} data
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function saveCityMemory(slug, data, env = process.env) {
  const clean = safeCitySlug(slug);
  const dir = runtimeDir(env);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${clean}.json`);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ ...data, slug: clean }, null, 2), 'utf8');
  await fs.rename(tmp, file);
  return file;
}

/**
 * Reverse-geocode drawn polygon centroids into neighborhood names (for brand-new cities).
 * @param {Array<{ ring?: Array<[number, number]> }>} polygons
 * @returns {Promise<string[]>}
 */
async function polygonNeighborhoods(polygons) {
  /** @type {string[]} */
  const out = [];
  for (const poly of (polygons || []).slice(0, 6)) {
    const ring = Array.isArray(poly?.ring) ? poly.ring : [];
    if (ring.length < 3) continue;
    const lat = ring.reduce((s, p) => s + Number(p[0] || 0), 0) / ring.length;
    const lon = ring.reduce((s, p) => s + Number(p[1] || 0), 0) / ring.length;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    try {
      const url = new URL(NOMINATIM_REVERSE);
      url.searchParams.set('format', 'json');
      url.searchParams.set('lat', String(lat));
      url.searchParams.set('lon', String(lon));
      url.searchParams.set('zoom', '15');
      const r = await fetch(url.toString(), {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Dashbird/1.0 (trip-city-memory)',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const a = j?.address || {};
      const name = String(a.neighbourhood || a.suburb || a.quarter || a.city_district || a.town || '').trim();
      if (name && !out.includes(name)) out.push(name);
    } catch {
      /* non-fatal */
    }
    await new Promise((res) => setTimeout(res, 1050));
  }
  return out;
}

/**
 * Extract valid Instagram handles from search results (excluding non-profile paths).
 * @param {Array<{ url?: string, title?: string }>} hits
 */
function instagramHandlesFromHits(hits) {
  const skip = new Set([
    'p', 'reel', 'reels', 'explore', 'stories', 'tv', 'popular', 'accounts', 'about', 'legal', 'directory',
  ]);
  /** @type {Array<{ username: string, title: string }>} */
  const out = [];
  const seen = new Set();
  for (const h of hits || []) {
    const raw = String(h?.url || '');
    const m = raw.match(/instagram\.com\/([A-Za-z0-9._]{2,30})(?:\/|$|\?)/i);
    if (!m) continue;
    const u = m[1].toLowerCase();
    if (skip.has(u) || seen.has(u)) continue;
    seen.add(u);
    out.push({ username: u, title: String(h?.title || '').slice(0, 120) });
  }
  return out;
}

/**
 * Discover NEW Instagram handles or fallback calendars for a city (either seeding a brand-new
 * city or finding newly opened spots for a repeat city without re-adding known ones).
 * @param {object} trip
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ findNewOnly?: boolean }} [opts]
 */
export async function ensureCityMemoryForTrip(trip, env = process.env, opts = {}) {
  const slug = citySlugForTrip(trip);
  const existing = await loadCityMemoryForTrip(trip, env);
  if (existing && !opts.findNewOnly) {
    return existing;
  }

  const place = String(trip?.place || trip?.city || slug).trim();
  const cityName = String(trip?.city || place.split(',')[0] || place).trim();
  const hoods = existing?.knownNeighborhoods?.length
    ? existing.knownNeighborhoods
    : await polygonNeighborhoods(trip?.polygons || []);

  const knownHandles = new Set([
    ...(existing?.instagramWatchlist?.active || []).map((a) => cleanHandle(a.username)),
    ...(existing?.instagramWatchlist?.collabDiscovered || []).map((a) => cleanHandle(a.username)),
    ...(existing?.instagramWatchlist?.skipOnInstagram || []).map((a) => cleanHandle(a.username)),
  ]);
  const knownCalUrls = new Set(
    (existing?.fallbackCalendars || []).map((c) => String(c.url || '').replace(/\/+$/, '').toLowerCase()),
  );

  const areaPhrase = hoods.slice(0, 3).map((h) => `"${h}"`).join(' OR ') || `"${cityName}"`;
  const igQueries = [
    `site:instagram.com "${cityName}" (events OR "live music" OR nightlife OR calendar OR guide)`,
    `site:instagram.com (${areaPhrase}) "${cityName}" (bar OR club OR venue OR music OR flyers)`,
  ];
  const calQueries = [
    `${cityName} local events calendar concerts tickets`,
    `best local website to find events in ${place}`,
  ];

  /** @type {Array<{ url: string, title: string }>} */
  const igHits = [];
  for (const q of igQueries) {
    try {
      const found = await searchWeb(q);
      for (const h of (found || []).slice(0, 10)) igHits.push(h);
    } catch {
      /* ignore individual search error */
    }
  }

  /** @type {Array<{ url: string, title: string }>} */
  const calHits = [];
  for (const q of calQueries) {
    try {
      const found = await searchWeb(q);
      for (const h of (found || []).slice(0, 10)) {
        if (h?.url && looksLikePublicHttpUrl(h.url) && !/instagram\.com|facebook\.com|reddit\.com|youtube\.com|wikipedia\.org/i.test(h.url)) {
          calHits.push(h);
        }
      }
    } catch {
      /* ignore */
    }
  }

  const rawHandles = instagramHandlesFromHits(igHits).filter((h) => !knownHandles.has(h.username));
  const rawCals = calHits.filter((c) => !knownCalUrls.has(String(c.url).replace(/\/+$/, '').toLowerCase()));

  let pickedHandles = rawHandles.slice(0, 12).map((h) => ({
    username: h.username,
    area: cityName,
    kind: 'aggregator',
    notes: h.title || 'Discovered via web search.',
  }));
  let pickedCals = [];

  if (rawHandles.length || rawCals.length) {
    const ai = await openRouterChatJson(
      env,
      [
        {
          role: 'system',
          content: `You curate local event discovery sources for a travel destination.
From the candidate Instagram handles and web pages, pick ONLY real local venues, cultural centers, promoters, ticketing platforms, or local event calendars for this city.
Skip personal influencer accounts, hotels with no events, news articles, and generic travel blogs.
Reply JSON only:
{
  "instagram": [{"username": "handle", "area": "neighborhood or city", "kind": "venue|aggregator", "notes": "short reason"}],
  "calendars": [{"name": "Site Name", "url": "https://...", "kind": "local-guide|ticketing|venue", "priority": "high|medium", "notes": "short reason"}]
}
Use ONLY usernames and URLs from the provided lists.`,
        },
        {
          role: 'user',
          content: [
            `Destination: ${place}`,
            hoods.length ? `Target neighborhoods: ${hoods.join(', ')}` : '',
            rawHandles.length
              ? `Candidate Instagram handles:\n${rawHandles.slice(0, 18).map((h) => `- @${h.username}: ${h.title}`).join('\n')}`
              : 'Candidate Instagram handles: (none)',
            rawCals.length
              ? `Candidate web calendars:\n${rawCals.slice(0, 15).map((c) => `- ${c.title} | ${c.url}`).join('\n')}`
              : 'Candidate web calendars: (none)',
          ].filter(Boolean).join('\n\n'),
        },
      ],
      { xTitle: 'dashbird-trip-city-seed', maxTokens: 1200, timeoutMs: 45_000 },
    );

    if (ai.ok && ai.parsed) {
      const allowedHandles = new Set(rawHandles.map((h) => h.username));
      const allowedUrls = new Set(rawCals.map((c) => String(c.url).trim()));
      if (Array.isArray(ai.parsed.instagram)) {
        const filtered = ai.parsed.instagram
          .map((row) => ({
            username: cleanHandle(row?.username),
            area: String(row?.area || cityName).slice(0, 80),
            kind: row?.kind === 'venue' ? 'venue' : 'aggregator',
            notes: String(row?.notes || '').slice(0, 200),
          }))
          .filter((row) => row.username && allowedHandles.has(row.username) && !knownHandles.has(row.username));
        if (filtered.length) pickedHandles = filtered.slice(0, 14);
      }
      if (Array.isArray(ai.parsed.calendars)) {
        pickedCals = ai.parsed.calendars
          .filter((c) => c && allowedUrls.has(String(c.url || '').trim()) && looksLikePublicHttpUrl(c.url))
          .map((c) => ({
            name: String(c.name || '').trim().slice(0, 80) || new URL(c.url).hostname.replace(/^www\./, ''),
            url: String(c.url).trim().slice(0, 400),
            kind: ['local-guide', 'ticketing', 'venue'].includes(String(c.kind)) ? String(c.kind) : 'local-guide',
            priority: c.priority === 'high' ? 'high' : 'medium',
            area: cityName,
            notes: String(c.notes || '').slice(0, 240),
          }))
          .slice(0, 8);
      }
    }
  }

  const merged = mergeCityMemory(
    existing,
    {
      place: existing?.place || place,
      region: existing?.region || trip?.countryName || trip?.stateAbbrev || '',
      timeZone: existing?.timeZone || null,
      languages: existing?.languages || ['en'],
      lastVerifiedAt: new Date().toISOString().slice(0, 10),
      knownNeighborhoods: hoods,
      instagramWatchlist: {
        active: pickedHandles,
        collabDiscovered: [],
        skipOnInstagram: [],
      },
      fallbackCalendars: pickedCals,
      discoveryQueriesForNewVenues: existing?.discoveryQueriesForNewVenues?.length
        ? existing.discoveryQueriesForNewVenues
        : igQueries,
    },
    slug,
  );

  if (merged) await saveCityMemory(slug, merged, env);
  return merged;
}

/**
 * Persist newly discovered Collab handles and auto-skip handles that returned
 * `Restricted profile` / `not_found` / `no_items` so future runs never waste Apify credits.
 * @param {object} trip
 * @param {{
 *   collabsDiscovered?: Array<{ username: string, area?: string, discoveredVia?: string }>,
 *   newlySkipped?: Array<{ username: string, reason: string }>,
 * }} update
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function recordCityInstagramOutcome(trip, update = {}, env = process.env) {
  const slug = citySlugForTrip(trip);
  const existing = (await loadCityMemoryForTrip(trip, env)) || {
    slug,
    place: String(trip?.place || ''),
    instagramWatchlist: { active: [], collabDiscovered: [], skipOnInstagram: [] },
    fallbackCalendars: [],
  };

  const next = mergeCityMemory(
    existing,
    {
      lastVerifiedAt: new Date().toISOString().slice(0, 10),
      instagramWatchlist: {
        active: existing.instagramWatchlist?.active || [],
        collabDiscovered: Array.isArray(update.collabsDiscovered) ? update.collabsDiscovered : [],
        skipOnInstagram: Array.isArray(update.newlySkipped) ? update.newlySkipped : [],
      },
      fallbackCalendars: [],
    },
    slug,
  );
  if (next) await saveCityMemory(slug, next, env);
  return next;
}

/** @type {Map<string, string>} */
const REVERSE_TOWN_CACHE = new Map();

/**
 * Accent-insensitive canonical key for town/municipality matching.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeAreaKey(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(municipio|municipality|ciudad|city)\s+de\s+/gi, '')
    .replace(/\b(municipality|county|barrio)\b/gi, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Reverse-geocode every drawn polygon centroid into its town / city / municipality name
 * (e.g. "San Juan", "Carolina", "Cabo Rojo"). Results are cached in memory by rounded coords.
 * @param {Array<{ ring?: Array<[number, number]> }>} polygons
 * @returns {Promise<string[]>}
 */
export async function detectPolygonTowns(polygons) {
  /** @type {string[]} */
  const out = [];
  const seenKeys = new Set();
  let networkCalls = 0;

  for (const poly of (polygons || []).slice(0, 12)) {
    const ring = Array.isArray(poly?.ring) ? poly.ring : [];
    if (ring.length < 3) continue;
    const lat = ring.reduce((s, p) => s + Number(p[0] || 0), 0) / ring.length;
    const lon = ring.reduce((s, p) => s + Number(p[1] || 0), 0) / ring.length;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    let town = REVERSE_TOWN_CACHE.get(cacheKey) || '';

    if (!town) {
      if (networkCalls > 0) await new Promise((res) => setTimeout(res, 1050));
      networkCalls += 1;
      try {
        const url = new URL(NOMINATIM_REVERSE);
        url.searchParams.set('format', 'json');
        url.searchParams.set('lat', String(lat));
        url.searchParams.set('lon', String(lon));
        url.searchParams.set('zoom', '12');
        const r = await fetch(url.toString(), {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Dashbird/1.0 (trip-city-memory)',
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (r.ok) {
          const j = await r.json();
          const a = j?.address || {};
          town = String(
            a.city || a.town || a.municipality || a.village || a.county || a.suburb || '',
          )
            .replace(/^Municipio\s+de\s+/i, '')
            .replace(/\s+Municipality$/i, '')
            .trim();
          if (town) REVERSE_TOWN_CACHE.set(cacheKey, town);
        }
      } catch {
        /* non-fatal */
      }
    }

    const key = normalizeAreaKey(town);
    if (town && key && !seenKeys.has(key)) {
      seenKeys.add(key);
      out.push(town);
    }
  }
  return out;
}

/**
 * Inspect all drawn polygons on a trip; if any polygon lands in a town/region not yet in
 * `memory.coveredAreas` (e.g., circling Cabo Rojo on a San Juan trip), discover local
 * Instagram venues + web event calendars ONLY for that new town and persist them.
 * @param {object} trip
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ onProgress?: (msg: string) => Promise<void> | void }} [opts]
 */
export async function discoverNewAreasForTrip(trip, env = process.env, opts = {}) {
  const slug = citySlugForTrip(trip);
  let memory = await ensureCityMemoryForTrip(trip, env);
  const towns = await detectPolygonTowns(trip?.polygons || []);

  const coveredKeys = new Set(
    (memory?.coveredAreas || []).map((a) => normalizeAreaKey(a)).filter(Boolean),
  );
  // Seed primary trip city into coveredKeys if coveredAreas wasn't populated yet
  if (!coveredKeys.size && trip?.city) {
    coveredKeys.add(normalizeAreaKey(trip.city));
  }

  const uncovered = towns.filter((t) => {
    const k = normalizeAreaKey(t);
    return k && !coveredKeys.has(k);
  });

  if (!uncovered.length) {
    return { towns, newAreas: [], addedHandles: [], addedCalendars: [], memory };
  }

  const region = String(memory?.region || trip?.countryName || trip?.stateAbbrev || '').trim();
  const knownHandles = new Set([
    ...(memory?.instagramWatchlist?.active || []).map((a) => cleanHandle(a.username)),
    ...(memory?.instagramWatchlist?.collabDiscovered || []).map((a) => cleanHandle(a.username)),
    ...(memory?.instagramWatchlist?.skipOnInstagram || []).map((a) => cleanHandle(a.username)),
  ]);
  const knownCalUrls = new Set(
    (memory?.fallbackCalendars || []).map((c) => String(c.url || '').replace(/\/+$/, '').toLowerCase()),
  );

  /** @type {object[]} */
  const addedHandles = [];
  /** @type {object[]} */
  const addedCalendars = [];

  for (const area of uncovered) {
    if (opts.onProgress) {
      await opts.onProgress(`New map area detected: ${area} — finding local venues & calendars…`);
    }
    const loc = region ? `"${area}" "${region}"` : `"${area}"`;
    const igQueries = [
      `site:instagram.com ${loc} (events OR "live music" OR bar OR nightlife OR venue OR eventos)`,
      `site:instagram.com "${area}" (musica en vivo OR bar OR club OR festival OR eventos)`,
    ];
    const calQueries = [
      `${area} ${region} events calendar live music concerts`.trim(),
      `${area} ${region} eventos agenda musica en vivo`.trim(),
    ];

    /** @type {Array<{ url: string, title: string }>} */
    const igHits = [];
    for (const q of igQueries) {
      try {
        const found = await searchWeb(q);
        for (const h of (found || []).slice(0, 10)) igHits.push(h);
      } catch {
        /* ignore */
      }
    }

    /** @type {Array<{ url: string, title: string }>} */
    const calHits = [];
    for (const q of calQueries) {
      try {
        const found = await searchWeb(q);
        for (const h of (found || []).slice(0, 10)) {
          if (h?.url && looksLikePublicHttpUrl(h.url) && !/instagram\.com|facebook\.com|reddit\.com|youtube\.com|wikipedia\.org/i.test(h.url)) {
            calHits.push(h);
          }
        }
      } catch {
        /* ignore */
      }
    }

    const rawHandles = instagramHandlesFromHits(igHits).filter((h) => !knownHandles.has(h.username));
    const rawCals = calHits.filter((c) => !knownCalUrls.has(String(c.url).replace(/\/+$/, '').toLowerCase()));

    let areaHandles = rawHandles.slice(0, 8).map((h) => ({
      username: h.username,
      area,
      kind: 'venue',
      notes: h.title || `Discovered when ${area} was circled on map.`,
    }));
    /** @type {object[]} */
    let areaCals = [];

    if (rawHandles.length || rawCals.length) {
      const ai = await openRouterChatJson(
        env,
        [
          {
            role: 'system',
            content: `You curate local event sources for a newly circled trip area.
Pick ONLY real local bars, venues, cultural spots, promoters, or local event calendars for this specific town/area.
Skip generic news articles, Wikipedia, real estate, and unrelated cities.
Reply JSON only:
{
  "instagram": [{"username": "handle", "kind": "venue|aggregator", "notes": "short reason"}],
  "calendars": [{"name": "Site Name", "url": "https://...", "kind": "local-guide|ticketing|venue", "priority": "high|medium", "notes": "short reason"}]
}
Use ONLY usernames and URLs from the provided lists.`,
          },
          {
            role: 'user',
            content: [
              `Target area: ${area}${region ? `, ${region}` : ''}`,
              rawHandles.length
                ? `Candidate Instagram handles:\n${rawHandles.slice(0, 16).map((h) => `- @${h.username}: ${h.title}`).join('\n')}`
                : 'Candidate Instagram handles: (none)',
              rawCals.length
                ? `Candidate web calendars:\n${rawCals.slice(0, 14).map((c) => `- ${c.title} | ${c.url}`).join('\n')}`
                : 'Candidate web calendars: (none)',
            ].join('\n\n'),
          },
        ],
        { xTitle: 'dashbird-trip-area-discover', maxTokens: 1000, timeoutMs: 45_000 },
      );

      if (ai.ok && ai.parsed) {
        const allowedHandles = new Set(rawHandles.map((h) => h.username));
        const allowedUrls = new Set(rawCals.map((c) => String(c.url).trim()));
        if (Array.isArray(ai.parsed.instagram)) {
          const picked = ai.parsed.instagram
            .map((row) => ({
              username: cleanHandle(row?.username),
              area,
              kind: row?.kind === 'aggregator' ? 'aggregator' : 'venue',
              notes: String(row?.notes || `Discovered for ${area}.`).slice(0, 200),
            }))
            .filter((row) => row.username && allowedHandles.has(row.username) && !knownHandles.has(row.username));
          if (picked.length) areaHandles = picked.slice(0, 10);
        }
        if (Array.isArray(ai.parsed.calendars)) {
          areaCals = ai.parsed.calendars
            .filter((c) => c && allowedUrls.has(String(c.url || '').trim()) && looksLikePublicHttpUrl(c.url))
            .map((c) => ({
              name: String(c.name || '').trim().slice(0, 80) || new URL(c.url).hostname.replace(/^www\./, ''),
              url: String(c.url).trim().slice(0, 400),
              kind: ['local-guide', 'ticketing', 'venue'].includes(String(c.kind)) ? String(c.kind) : 'local-guide',
              priority: c.priority === 'high' ? 'high' : 'medium',
              area,
              notes: String(c.notes || `Discovered for ${area}.`).slice(0, 240),
            }))
            .slice(0, 5);
        }
      }
    }

    for (const h of areaHandles) {
      knownHandles.add(h.username);
      addedHandles.push(h);
    }
    for (const c of areaCals) {
      knownCalUrls.add(String(c.url).replace(/\/+$/, '').toLowerCase());
      addedCalendars.push(c);
    }
  }

  const nextCovered = [...new Set([
    ...(memory?.coveredAreas || []),
    ...(trip?.city ? [trip.city] : []),
    ...uncovered,
  ].filter(Boolean))];

  memory = mergeCityMemory(
    memory,
    {
      lastVerifiedAt: new Date().toISOString().slice(0, 10),
      coveredAreas: nextCovered,
      knownNeighborhoods: uncovered,
      instagramWatchlist: {
        active: addedHandles,
        collabDiscovered: [],
        skipOnInstagram: [],
      },
      fallbackCalendars: addedCalendars,
    },
    slug,
  );
  if (memory) await saveCityMemory(slug, memory, env);

  return { towns, newAreas: uncovered, addedHandles, addedCalendars, memory };
}

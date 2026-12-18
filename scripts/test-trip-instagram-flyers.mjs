#!/usr/bin/env node
/**
 * Pilot script: Discover upcoming trip events from curated local Instagram accounts
 * by scraping recent posts via Apify (`apify/instagram-post-scraper`), running free
 * OpenRouter vision OCR on flyers + captions, and filtering by the trip's dates and
 * mapped polygons in `data/trips.json`.
 *
 * Guardrails:
 * - Hard stop-date gate (`--stop-after`, defaults to trip.startDate) so pilot runs stop automatically.
 * - Strict Apify spend cap (`--max-charge`, default $0.35).
 * - Raw Apify dataset cached to `tmp/san-juan-ig-raw.json` (`--from-cache` re-parses at $0).
 * - All scraped image URLs checked with `assertPublicHttpUrl` before fetch.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { freeModelChat, freeModelConfigured } from '../src/lib/free-model-chat.js';
import { assertPublicHttpUrl } from '../src/lib/public-http-url.js';
import { eventInsidePolygons, eventOverlapsWindow, ymd } from '../src/lib/trip-geo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const APIFY_ACTOR = 'apify~instagram-post-scraper';
const DEFAULT_CITY_SLUG = 'puerto-rico';

function parseArgs(argv) {
  const out = {
    citySlug: DEFAULT_CITY_SLUG,
    tripQuery: null,
    stopAfter: null,
    since: null,
    limit: 8,
    maxCharge: 0.35,
    maxVision: 50,
    includeCollabs: true,
    fromCache: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--from-cache') out.fromCache = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-collabs') out.includeCollabs = false;
    else if (a === '--city' && argv[i + 1]) out.citySlug = argv[++i].toLowerCase().replace(/[^a-z0-9-]+/g, '');
    else if (a === '--trip' && argv[i + 1]) out.tripQuery = argv[++i];
    else if (a === '--stop-after' && argv[i + 1]) out.stopAfter = argv[++i];
    else if (a === '--since' && argv[i + 1]) out.since = argv[++i];
    else if (a === '--limit' && argv[i + 1]) out.limit = Math.max(1, Math.min(20, Number(argv[++i]) || 8));
    else if (a === '--max-charge' && argv[i + 1]) out.maxCharge = Math.max(0.05, Math.min(1.5, Number(argv[++i]) || 0.35));
    else if (a === '--max-vision' && argv[i + 1]) out.maxVision = Math.max(1, Math.min(120, Number(argv[++i]) || 50));
  }
  return out;
}

async function loadCityMemory(slug) {
  const filePath = path.join(ROOT, 'docs', 'trip-cities', `${slug}.json`);
  const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
  const active = Array.isArray(raw?.instagramWatchlist?.active) ? raw.instagramWatchlist.active : [];
  const collabs = Array.isArray(raw?.instagramWatchlist?.collabDiscovered)
    ? raw.instagramWatchlist.collabDiscovered.map((c) => ({
        username: c.username,
        area: c.area || 'Collab',
        kind: 'aggregator',
      }))
    : [];
  const skipped = new Set(
    (raw?.instagramWatchlist?.skipOnInstagram || []).map((s) => String(s.username || '').toLowerCase()),
  );
  return { filePath, raw, active, collabs, skipped };
}

function defaultSinceDate(tripStartDate) {
  const ms = Date.parse(`${tripStartDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '2026-12-01';
  const d = new Date(ms - 18 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function todayInTz(tz = 'America/Puerto_Rico') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function checkApifyBudget(token) {
  const res = await apifyFetch(token, '/users/me/limits');
  const d = res.json?.data;
  if (!res.ok || !d) return { ok: false, error: `HTTP ${res.status}` };
  const usage = Number(d.current?.monthlyUsageUsd ?? 0);
  const max = Number(d.limits?.maxMonthlyUsageUsd ?? 5);
  return {
    ok: true,
    usageUsd: Math.round(usage * 1000) / 1000,
    maxUsd: Math.round(max * 1000) / 1000,
    remainingUsd: Math.max(0, Math.round((max - usage) * 1000) / 1000),
    cycleEndAt: d.monthlyUsageCycle?.endAt || null,
  };
}

async function runApifyInstagramScrape(token, usernames, { limit, since, maxCharge }) {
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

  console.log(`[apify] starting ${APIFY_ACTOR} for ${usernames.length} accounts (limit=${limit}, since=${since}, cap=$${maxCharge})…`);
  const startRes = await apifyFetch(token, startPath, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  let run = startRes.json?.data || startRes.json;
  if (!startRes.ok || !run?.id) {
    throw new Error(`Apify start failed (${startRes.status}): ${startRes.text.slice(0, 240)}`);
  }

  const terminal = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && !terminal.has(String(run.status || '').toUpperCase())) {
    const poll = await apifyFetch(token, `/actor-runs/${encodeURIComponent(run.id)}?waitForFinish=45`);
    if (poll.json?.data) run = poll.json.data;
    console.log(`[apify] run ${run.id} status=${run.status}`);
  }

  // Brief wait for usageTotalUsd to settle
  if (String(run.status || '').toUpperCase() === 'SUCCEEDED' && !(Number(run.usageTotalUsd) > 0)) {
    await sleep(3500);
    const refresh = await apifyFetch(token, `/actor-runs/${encodeURIComponent(run.id)}`);
    if (refresh.json?.data) run = refresh.json.data;
  }

  if (!run.defaultDatasetId) {
    throw new Error(`Apify run ${run.id} ended ${run.status} with no dataset`);
  }
  const itemsRes = await apifyFetch(
    token,
    `/datasets/${encodeURIComponent(run.defaultDatasetId)}/items?format=json&clean=1`,
  );
  if (!itemsRes.ok) {
    throw new Error(`Apify dataset read failed (${itemsRes.status})`);
  }
  const items = Array.isArray(itemsRes.json) ? itemsRes.json : [];
  return {
    runId: run.id,
    status: run.status,
    usageTotalUsd: run.usageTotalUsd ?? null,
    scrapedAt: new Date().toISOString(),
    input,
    items,
  };
}

const EVENT_CUE_RE =
  /\b(dec|dic|diciembre|december|enero|jan|navidad|nochebuena|despedida|fin de a[nñ]o|new year|s[aá]bado|domingo|viernes|jueves|mi[eé]rcoles|martes|lunes|saturday|sunday|friday|thursday|wednesday|tuesday|monday|tonight|tomorrow|esta noche|ma[nñ]ana|this week|esta semana|weekend|fin de semana|evento|event|concierto|concert|show|live music|m[uú]sica en vivo|dj|lineup|boletos|tickets?|rsvp|puertas|doors|cover|gratis|free|bazar|mercado|market|festival|fiesta|party|parranda|plena|bomba|salsa|jazz|taller|workshop|exposici[oó]n|gallery|open mic|brunch|rooftop|happy hour|schedule|calendario|agenda|itinerario|presenta|presents)\b/i;

const DATE_NUM_RE = /\b(1[89]|2[0-9]|3[01])\s*(de\s*)?(dic|dec|diciembre|december)\b|\b(dic|dec|diciembre|december)\.?\s*(1[89]|2[0-9]|3[01])\b|\b12\/(1[89]|2[0-9]|3[01])\b/i;

function postImageUrls(post) {
  /** @type {string[]} */
  const urls = [];
  const push = (u) => {
    const s = String(u || '').trim();
    if (/^https?:\/\//i.test(s) && !urls.includes(s)) urls.push(s);
  };
  if (Array.isArray(post.childPosts) && post.childPosts.length) {
    for (const c of post.childPosts) push(c?.displayUrl);
  }
  if (Array.isArray(post.images) && post.images.length) {
    for (const u of post.images) push(u);
  }
  push(post.displayUrl);
  return urls.slice(0, 3);
}

/**
 * Prioritize posts most likely to contain upcoming event flyers.
 */
function scorePostForEvents(post) {
  const caption = String(post.caption || '').trim();
  const hasImages = postImageUrls(post).length > 0;
  let score = 0;
  if (DATE_NUM_RE.test(caption)) score += 6;
  if (EVENT_CUE_RE.test(caption)) score += 3;
  if (post.type === 'Sidecar' || (Array.isArray(post.images) && post.images.length > 1)) score += 2;
  if (hasImages && caption.length < 220) score += 2; // pure flyer with short caption
  if (post.type === 'Image') score += 1;
  // Slightly prefer newer posts (closer to Dec 18)
  const ts = post.timestamp ? Date.parse(post.timestamp) : 0;
  if (Number.isFinite(ts) && ts >= Date.parse('2026-12-10T00:00:00Z')) score += 2;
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

const FLYER_SYSTEM_PROMPT = `You extract dated in-person events from Instagram posts (captions + flyer images/carousel slides) in San Juan, Puerto Rico.
Posts may be in Spanish or English, and a single post or schedule flyer may list 0, 1, or MULTIPLE events.

Return JSON ONLY in this exact format:
{
  "events": [
    {
      "title": "Short event name",
      "start": "YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS-04:00",
      "end": "YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS-04:00 or null",
      "venue": "Venue name and/or street address if shown, or null",
      "neighborhood": "e.g. Viejo San Juan, Isla Verde, Río Piedras, Condado, Santurce, or null",
      "city": "San Juan (or Carolina, etc.)",
      "price": "e.g. Free, $15, Cover $10, or null",
      "url": "ticket or info URL if explicitly shown, else null",
      "summary": "1 concise sentence describing what it is (music, artist, vibe, hours)",
      "confidence": 0.0
    }
  ]
}

Rules:
- Read ALL text inside the flyer images carefully (dates, days of week, times, venue names, DJ/band lineups, prices).
- Puerto Rico uses Atlantic Standard Time (America/Puerto_Rico, UTC-04:00) year-round.
- Resolve relative dates ("hoy", "mañana", "tomorrow", "este sábado", "this Friday") strictly against the post's published timestamp provided below.
- If a flyer gives a recurring schedule with specific dates or days in December 2026 (e.g. "Every Thursday in December" or "Dec 20, 22, 26"), emit one event entry per specific date in December 2026.
- Do NOT invent dates. If the post is just food/drinks/scenery/recap/merch with NO dated upcoming event, return {"events": []}.
- Keep confidence between 0 and 1 (0.8+ only when date and event are clearly stated in the flyer or caption).`;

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

async function extractEventsFromPost(post, watchlistEntry) {
  const imageUrls = postImageUrls(post);
  /** @type {string[]} */
  const dataUrls = [];
  for (const u of imageUrls) {
    const d = await fetchImageAsDataUrl(u);
    if (d) dataUrls.push(d);
    if (dataUrls.length >= 2) break; // keep payload light for free vision models
  }

  const caption = String(post.caption || '').trim().slice(0, 2500);
  const postedAt = post.timestamp || 'unknown';
  const username = String(post.ownerUsername || watchlistEntry?.username || '').trim();
  const locName = String(post.locationName || '').trim();
  const metaText = [
    `Instagram account: @${username}${watchlistEntry?.area ? ` (${watchlistEntry.area})` : ''}`,
    watchlistEntry?.defaultVenue ? `Account physical venue: ${watchlistEntry.defaultVenue}` : '',
    `Post published timestamp (UTC): ${postedAt}`,
    `Post URL: ${post.url || ''}`,
    locName ? `Instagram location tag: ${locName}` : '',
    caption ? `Caption:\n${caption}` : 'Caption: (none)',
  ]
    .filter(Boolean)
    .join('\n');

  /** @type {Array<Record<string, unknown>>} */
  const userContent = [{ type: 'text', text: metaText }];
  for (const dataUrl of dataUrls) {
    userContent.push({ type: 'image_url', image_url: { url: dataUrl } });
  }

  const messages = [
    { role: 'system', content: FLYER_SYSTEM_PROMPT },
    { role: 'user', content: dataUrls.length ? userContent : metaText },
  ];

  let res = await freeModelChat(process.env, messages, {
    maxTokens: 1600,
    temperature: 0.1,
    timeoutMs: 65_000,
    json: true,
    ignoreRateLimit: true,
    xTitle: 'dashbird-ig-flyer-pilot',
  });

  if (!res.ok && res.error === 'openrouter_http_429') {
    await sleep(6000);
    res = await freeModelChat(process.env, messages, {
      maxTokens: 1600,
      temperature: 0.1,
      timeoutMs: 65_000,
      json: true,
      ignoreRateLimit: true,
      xTitle: 'dashbird-ig-flyer-pilot',
    });
  }

  if (!res.ok) {
    return { ok: false, error: res.error, detail: res.detail, events: [], imagesUsed: dataUrls.length };
  }
  const parsed = extractJsonObject(res.content);
  const rows = Array.isArray(parsed?.events) ? parsed.events : [];
  return { ok: true, model: res.model, events: rows, imagesUsed: dataUrls.length };
}

/** @type {Map<string, { lat: number, lon: number, displayName: string } | null>} */
const geoCache = new Map();
let lastNominatimMs = 0;

async function geocodeSanJuan(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  const key = q.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);

  const wait = Math.max(0, 1100 - (Date.now() - lastNominatimMs));
  if (wait > 0) await sleep(wait);
  lastNominatimMs = Date.now();

  const fullQuery = /puerto rico|\bpr\b/i.test(q) ? q : `${q}, San Juan, Puerto Rico`;
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', fullQuery);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  // Viewbox around San Juan metro (Puerto Rico)
  url.searchParams.set('viewbox', '-66.22,18.50,-65.92,18.33');
  url.searchParams.set('bounded', '1');

  try {
    const r = await fetch(url.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Dashbird/1.0 (san-juan-ig-pilot)',
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) {
      geoCache.set(key, null);
      return null;
    }
    const rows = await r.json();
    const hit = Array.isArray(rows) ? rows[0] : null;
    if (!hit) {
      geoCache.set(key, null);
      return null;
    }
    const lat = Number.parseFloat(hit.lat);
    const lon = Number.parseFloat(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      geoCache.set(key, null);
      return null;
    }
    const val = { lat, lon, displayName: String(hit.display_name || fullQuery) };
    geoCache.set(key, val);
    return val;
  } catch {
    geoCache.set(key, null);
    return null;
  }
}

function normalizeTitleKey(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function polygonLabelFor(trip, lat, lon) {
  const names = [
    'Viejo San Juan / Puerta de Tierra',
    'Old San Juan North / La Perla / Condado West',
    'Río Piedras',
    'Isla Verde',
  ];
  for (let i = 0; i < (trip.polygons || []).length; i += 1) {
    if (eventInsidePolygons(lat, lon, [trip.polygons[i]]) === true) {
      return names[i] || `Polygon ${i + 1}`;
    }
  }
  return null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cityMem = await loadCityMemory(args.citySlug);
  const tripQuery = args.tripQuery || String(cityMem.raw.place || '').split(',')[0] || args.citySlug;
  const tz = String(cityMem.raw.timeZone || 'America/Puerto_Rico');

  const seenHandles = new Set();
  const watchlist = [];
  const candidates = args.includeCollabs
    ? [...cityMem.active, ...cityMem.collabs]
    : [...cityMem.active];
  for (const w of candidates) {
    const key = String(w?.username || '').trim().toLowerCase();
    if (!key || seenHandles.has(key) || cityMem.skipped.has(key)) continue;
    seenHandles.add(key);
    watchlist.push(w);
  }

  const tripsPath = path.join(ROOT, 'data', 'trips.json');
  const rawTrips = JSON.parse(await fs.readFile(tripsPath, 'utf8'));
  const trip = (rawTrips.trips || []).find((t) =>
    String(t.place || '').toLowerCase().includes(tripQuery.toLowerCase()),
  );
  if (!trip) {
    console.error(`No trip matching "${tripQuery}" found in data/trips.json.`);
    process.exit(1);
  }

  const today = todayInTz(tz);
  const stopAfter = args.stopAfter || trip.startDate;
  const since = args.since || defaultSinceDate(trip.startDate);

  console.log(`=== Instagram Flyer Pilot: ${trip.place} (city memory: ${args.citySlug}) ===`);
  console.log(`Trip dates:   ${trip.startDate} → ${trip.endDate}`);
  console.log(`Mapped areas: ${trip.polygons?.length || 0} polygons`);
  console.log(`Today (${tz}): ${today} | Stop scraping after: ${stopAfter}`);
  console.log(
    `Watchlist:    ${watchlist.length} active handles (skipping ${cityMem.skipped.size} known blocked/dead) | since=${since} | limit=${args.limit}/acct`,
  );

  const token = String(process.env.APIFY_TOKEN || process.env.APIFY_API_TOKEN || '').trim();
  if (!args.fromCache) {
    if (today > stopAfter) {
      console.log(`[STOPPED] Today (${today}) is past stop-after cutoff (${stopAfter}). Refusing to scrape Apify.`);
      console.log('Pass --from-cache to inspect previously cached posts at $0.');
      return;
    }
    if (!token) {
      console.error('APIFY_TOKEN is not set in .env.');
      process.exit(1);
    }
    const budget = await checkApifyBudget(token);
    console.log(`Apify budget: ${JSON.stringify(budget)}`);
    if (budget.ok && budget.remainingUsd < 0.15) {
      console.error('Apify remaining monthly budget is too low (< $0.15). Aborting.');
      process.exit(1);
    }
  }

  if (args.dryRun) {
    console.log('[dry-run] Watchlist handles:', watchlist.map((w) => `@${w.username}`).join(', '));
    console.log('[dry-run] Skipped known blocked/dead:', [...cityMem.skipped].map((u) => `@${u}`).join(', '));
    console.log('[dry-run] Exiting without calling Apify or OpenRouter.');
    return;
  }

  if (!freeModelConfigured(process.env)) {
    console.error('OPENROUTER_API_KEY is not set in .env.');
    process.exit(1);
  }

  const tmpDir = path.join(ROOT, 'tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  const rawCachePath = path.join(tmpDir, `${args.citySlug}-ig-raw.json`);
  const eventsOutPath = path.join(tmpDir, `${args.citySlug}-ig-events.json`);
  const reportOutPath = path.join(tmpDir, `${args.citySlug}-ig-report.md`);

  let scrapeData;
  if (args.fromCache) {
    scrapeData = JSON.parse(await fs.readFile(rawCachePath, 'utf8'));
    console.log(`[cache] Loaded ${scrapeData.items?.length || 0} raw posts from ${path.relative(ROOT, rawCachePath)}`);
  } else {
    scrapeData = await runApifyInstagramScrape(
      token,
      watchlist.map((w) => w.username),
      { limit: args.limit, since, maxCharge: args.maxCharge },
    );
    await fs.writeFile(rawCachePath, JSON.stringify(scrapeData, null, 2), 'utf8');
    console.log(
      `[apify] Done: status=${scrapeData.status}, posts=${scrapeData.items.length}, charge=$${scrapeData.usageTotalUsd ?? 'n/a'}`,
    );
  }

  const byUser = new Map(watchlist.map((w) => [w.username.toLowerCase(), w]));
  const rawItems = Array.isArray(scrapeData.items) ? scrapeData.items : [];

  // Dedupe posts by shortcode/url and filter out any error stubs Apify emits
  const validPosts = [];
  const seenPosts = new Set();
  for (const item of rawItems) {
    if (!item || item.error) continue;
    const key = String(item.shortCode || item.id || item.url || '').trim();
    if (!key || seenPosts.has(key)) continue;
    seenPosts.add(key);
    validPosts.push(item);
  }

  const perAccountCounts = {};
  for (const p of validPosts) {
    const u = String(p.ownerUsername || 'unknown').toLowerCase();
    perAccountCounts[u] = (perAccountCounts[u] || 0) + 1;
  }
  console.log(`[posts] ${validPosts.length} valid posts across ${Object.keys(perAccountCounts).length} accounts:`, perAccountCounts);

  // Rank posts by likelihood of being an event flyer / schedule, then run vision extraction
  const ranked = validPosts
    .map((p) => ({ post: p, score: scorePostForEvents(p) }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score || String(b.post.timestamp || '').localeCompare(String(a.post.timestamp || '')));

  const toInspect = ranked.slice(0, args.maxVision);
  console.log(`[vision] Inspecting top ${toInspect.length}/${validPosts.length} candidate posts via OpenRouter free vision…`);

  /** @type {object[]} */
  const allExtracted = [];
  let visionFailures = 0;

  for (let i = 0; i < toInspect.length; i += 1) {
    const { post, score } = toInspect[i];
    const uname = String(post.ownerUsername || '').toLowerCase();
    const wl = byUser.get(uname) || null;
    const res = await extractEventsFromPost(post, wl);
    if (!res.ok) {
      visionFailures += 1;
      console.log(`  [${i + 1}/${toInspect.length}] @${uname} FAILED (${res.error})`);
    } else if (res.events.length) {
      console.log(
        `  [${i + 1}/${toInspect.length}] @${uname} (score=${score}, imgs=${res.imagesUsed}, ${res.model}) -> ${res.events.length} event(s)`,
      );
      for (const ev of res.events) {
        if (!ev || typeof ev !== 'object' || !ev.title) continue;
        allExtracted.push({
          ...ev,
          postUrl: post.url || null,
          postTimestamp: post.timestamp || null,
          instagramHandle: post.ownerUsername || wl?.username || null,
          watchlistArea: wl?.area || null,
          watchlistKind: wl?.kind || null,
          defaultVenue: wl?.defaultVenue || null,
          defaultLat: wl?.defaultLat ?? null,
          defaultLon: wl?.defaultLon ?? null,
          flyerImageUrl: post.displayUrl || null,
        });
      }
    } else if ((i + 1) % 10 === 0 || i === toInspect.length - 1) {
      console.log(`  [${i + 1}/${toInspect.length}] processed… (extracted so far: ${allExtracted.length})`);
    }
    // Polite pacing for free-tier rate limits
    await sleep(600);
  }

  // Filter to trip dates deterministically & geocode
  const inWindowRaw = allExtracted.filter((ev) => eventOverlapsWindow(ev, trip.startDate, trip.endDate));
  console.log(`\n[filter] Extracted ${allExtracted.length} total dated event(s); ${inWindowRaw.length} fall within ${trip.startDate}..${trip.endDate}.`);

  /** @type {object[]} */
  const enriched = [];
  for (const ev of inWindowRaw) {
    let lat = null;
    let lon = null;
    let geoSource = null;

    // 1. Try geocoding explicit venue/neighborhood if provided and different from default venue
    const venueStr = String(ev.venue || '').trim();
    const hoodStr = String(ev.neighborhood || '').trim();
    const cityStr = String(ev.city || '').trim();

    const venueMatchesDefault =
      ev.watchlistKind === 'venue'
      && ev.defaultLat != null
      && ev.defaultLon != null
      && (!venueStr || venueStr.toLowerCase().includes(String(ev.defaultVenue || '').split(',')[0].toLowerCase().slice(0, 8)));

    if (venueMatchesDefault) {
      lat = ev.defaultLat;
      lon = ev.defaultLon;
      geoSource = 'watchlist-venue';
    } else {
      const queries = [
        venueStr && hoodStr ? `${venueStr}, ${hoodStr}, San Juan, Puerto Rico` : '',
        venueStr ? `${venueStr}, ${cityStr || 'San Juan'}, Puerto Rico` : '',
        hoodStr ? `${hoodStr}, San Juan, Puerto Rico` : '',
      ].filter(Boolean);
      for (const q of queries) {
        const hit = await geocodeSanJuan(q);
        if (hit) {
          lat = hit.lat;
          lon = hit.lon;
          geoSource = `nominatim:${q}`;
          break;
        }
      }
      if (lat == null && ev.watchlistKind === 'venue' && ev.defaultLat != null) {
        lat = ev.defaultLat;
        lon = ev.defaultLon;
        geoSource = 'watchlist-venue-fallback';
      }
    }

    const inside = eventInsidePolygons(lat, lon, trip.polygons);
    const matchedPolygon = inside === true ? polygonLabelFor(trip, lat, lon) : null;

    enriched.push({
      title: String(ev.title).trim(),
      start: ev.start || null,
      end: ev.end || null,
      startDay: ymd(ev.start),
      venue: venueStr || (ev.watchlistKind === 'venue' ? ev.defaultVenue : null),
      neighborhood: hoodStr || null,
      city: cityStr || 'San Juan',
      price: ev.price || null,
      url: ev.url || ev.postUrl || null,
      postUrl: ev.postUrl || null,
      instagramHandle: ev.instagramHandle,
      summary: ev.summary || null,
      confidence: Number(ev.confidence) || 0,
      lat,
      lon,
      geoSource,
      insideMappedArea: inside === true,
      matchedPolygon,
    });
  }

  // Dedupe by normalized title + startDay
  const deduped = [];
  const seenKey = new Set();
  for (const ev of enriched.sort((a, b) => (b.confidence || 0) - (a.confidence || 0))) {
    const key = `${normalizeTitleKey(ev.title)}|${ev.startDay || ''}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    deduped.push(ev);
  }
  deduped.sort((a, b) => String(a.start || '9999').localeCompare(String(b.start || '9999')));

  const insideEvents = deduped.filter((e) => e.insideMappedArea);
  const nearbyEvents = deduped.filter((e) => !e.insideMappedArea);

  // Track seed accounts that returned errors, 0 posts, or 0 in-window events so
  // we can check their fallback calendars (website, Facebook, Ticketera, etc.).
  /** @type {Array<{ username: string, area: string, postsScraped: number, errors: string[], eventsAll: number, eventsInWindow: number }>} */
  const zeroYieldAccounts = [];
  for (const wl of watchlist) {
    const key = wl.username.toLowerCase();
    const matchedItems = rawItems.filter((it) => {
      const owner = String(it?.ownerUsername || it?.username || '').toLowerCase();
      const inputU = String(it?.inputUrl || '')
        .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
      return owner === key || inputU === key;
    });
    const errors = matchedItems
      .filter((it) => it?.error)
      .map((it) => `${it.error}${it.errorDescription ? `: ${it.errorDescription}` : ''}`);
    const postsScraped = matchedItems.filter((it) => it && !it.error).length;
    const eventsAll = allExtracted.filter((e) => String(e.instagramHandle || '').toLowerCase() === key).length;
    const eventsInWindow = deduped.filter((e) => String(e.instagramHandle || '').toLowerCase() === key).length;
    if (eventsInWindow === 0) {
      zeroYieldAccounts.push({
        username: wl.username,
        area: wl.area,
        postsScraped,
        errors,
        eventsAll,
        eventsInWindow,
      });
    }
  }

  const summary = {
    trip: {
      id: trip.id,
      place: trip.place,
      startDate: trip.startDate,
      endDate: trip.endDate,
      polygonCount: trip.polygons.length,
    },
    pilot: {
      ranAt: new Date().toISOString(),
      stopAfter,
      fromCache: args.fromCache,
      apifyRunId: scrapeData.runId || null,
      apifyUsageUsd: scrapeData.usageTotalUsd ?? null,
      rawPosts: validPosts.length,
      inspectedPosts: toInspect.length,
      visionFailures,
      totalExtractedDated: allExtracted.length,
      inWindowCount: deduped.length,
      insideMappedCount: insideEvents.length,
      nearbyOrUnpinnedCount: nearbyEvents.length,
      zeroYieldAccountCount: zeroYieldAccounts.length,
    },
    insideEvents,
    nearbyEvents,
    zeroYieldAccounts,
    allExtracted,
  };

  await fs.writeFile(eventsOutPath, JSON.stringify(summary, null, 2), 'utf8');

  const mdLines = [
    `# San Juan Instagram Flyer Pilot Results`,
    ``,
    `- **Trip dates:** ${trip.startDate} → ${trip.endDate}`,
    `- **Run time:** ${summary.pilot.ranAt}`,
    `- **Stop-after cutoff:** ${stopAfter}`,
    `- **Apify spend:** $${summary.pilot.apifyUsageUsd ?? 'n/a'} (${validPosts.length} posts across ${Object.keys(perAccountCounts).length} accounts)`,
    `- **Vision inspected:** ${toInspect.length} candidate posts (OpenRouter free tier, $0)`,
    `- **Matches:** **${insideEvents.length}** inside your mapped areas, **${nearbyEvents.length}** in-date nearby/unpinned`,
    ``,
    `## Inside Your Mapped Areas (${insideEvents.length})`,
    ``,
  ];
  if (!insideEvents.length) {
    mdLines.push('_No flyers matched both your Dec 20–30 dates and inside a drawn polygon._', '');
  } else {
    for (const e of insideEvents) {
      mdLines.push(
        `- **${e.start || e.startDay}** — **${e.title}** (@${e.instagramHandle})`,
        `  - Area: ${e.matchedPolygon} · Venue: ${e.venue || 'TBD'}${e.price ? ` · ${e.price}` : ''}`,
        e.summary ? `  - ${e.summary}` : '',
        `  - Post: ${e.postUrl || e.url || ''}`,
      );
    }
    mdLines.push('');
  }

  mdLines.push(`## In-Date Nearby or Unpinned (${nearbyEvents.length})`, '');
  if (!nearbyEvents.length) {
    mdLines.push('_None._', '');
  } else {
    for (const e of nearbyEvents) {
      mdLines.push(
        `- **${e.start || e.startDay}** — **${e.title}** (@${e.instagramHandle})`,
        `  - Venue: ${e.venue || e.neighborhood || 'Unspecified'} (${e.lat != null ? `${e.lat.toFixed(4)}, ${e.lon.toFixed(4)}` : 'unpinned'})${e.price ? ` · ${e.price}` : ''}`,
        e.summary ? `  - ${e.summary}` : '',
        `  - Post: ${e.postUrl || e.url || ''}`,
      );
    }
    mdLines.push('');
  }

  mdLines.push(`## Zero-Yield Seed Accounts (${zeroYieldAccounts.length})`, '');
  if (!zeroYieldAccounts.length) {
    mdLines.push('_Every seed account yielded at least one in-window event._', '');
  } else {
    for (const z of zeroYieldAccounts) {
      const reason = z.errors.length
        ? `IG error: ${z.errors.join('; ')}`
        : z.postsScraped === 0
          ? '0 recent posts'
          : `${z.postsScraped} posts scraped, 0 in-window events`;
      mdLines.push(`- **@${z.username}** (${z.area}) — ${reason}`);
    }
    mdLines.push('');
  }

  await fs.writeFile(reportOutPath, mdLines.filter((l) => l !== undefined).join('\n'), 'utf8');

  console.log(`\n=== SUMMARY ===`);
  console.log(`Apify spend:          $${summary.pilot.apifyUsageUsd ?? 'n/a'}`);
  console.log(`Inside mapped areas:  ${insideEvents.length}`);
  console.log(`Nearby / unpinned:    ${nearbyEvents.length}`);
  console.log(`Saved JSON:           ${path.relative(ROOT, eventsOutPath)}`);
  console.log(`Saved Report:         ${path.relative(ROOT, reportOutPath)}`);
  console.log('\n' + mdLines.join('\n'));
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});

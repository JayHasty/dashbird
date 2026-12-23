/**
 * Trip records: dates, place, drawn areas, and the event sites we searched.
 * Events found for a trip are cleared after the end date. The sites stay.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { looksLikePublicHttpUrl } from './public-http-url.js';
import {
  dashboardToday,
  datesOverlap,
  geocodePlace,
  placeKey,
  tripFingerprint,
} from './trip-geo.js';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function storePath(env = process.env) {
  const override = String(env.TRIPS_PATH || '').trim();
  if (override) return override;
  return path.join(PKG_ROOT, 'data', 'trips.json');
}

/**
 * @returns {{ version: number, lastGmailScanAt: string | null, dismissed: string[], trips: object[] }}
 */
function emptyState() {
  return { version: 1, lastGmailScanAt: null, dismissed: [], trips: [] };
}

let chain = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function locked(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readState(env = process.env) {
  try {
    const raw = await fs.readFile(storePath(env), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyState();
    return {
      version: 1,
      lastGmailScanAt: typeof parsed.lastGmailScanAt === 'string' ? parsed.lastGmailScanAt : null,
      dismissed: Array.isArray(parsed.dismissed)
        ? parsed.dismissed.map((s) => String(s || '').slice(0, 80)).filter(Boolean).slice(-200)
        : [],
      trips: Array.isArray(parsed.trips) ? parsed.trips.map(normalizeTrip).filter(Boolean) : [],
    };
  } catch (e) {
    if (e && e.code === 'ENOENT') return emptyState();
    throw e;
  }
}

/**
 * @param {object} state
 * @param {NodeJS.ProcessEnv} [env]
 */
async function writeState(state, env = process.env) {
  const file = storePath(env);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state), 'utf8');
  await fs.rename(tmp, file);
}

/**
 * @param {unknown} n
 * @returns {number | null}
 */
function num(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

/**
 * @param {unknown} raw
 * @returns {object | null}
 */
function normalizeTrip(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const trip = /** @type {Record<string, unknown>} */ (raw);
  const id = String(trip.id || '').trim();
  const place = String(trip.place || '').trim().slice(0, 160);
  const startDate = String(trip.startDate || '').slice(0, 10);
  const endDate = String(trip.endDate || '').slice(0, 10);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (!place || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return null;
  }
  const status = trip.status === 'draft' || trip.status === 'ended' ? trip.status : 'active';
  return {
    id,
    label: String(trip.label || place).trim().slice(0, 160) || place,
    place,
    startDate,
    endDate: endDate < startDate ? startDate : endDate,
    status,
    source: trip.source === 'gmail' ? 'gmail' : 'manual',
    kind: ['flight', 'stay', 'both', 'manual'].includes(String(trip.kind)) ? String(trip.kind) : 'manual',
    summary: String(trip.summary || '').slice(0, 500),
    lat: num(trip.lat),
    lon: num(trip.lon),
    displayName: trip.displayName ? String(trip.displayName).slice(0, 240) : null,
    city: trip.city ? String(trip.city).slice(0, 80) : null,
    stateAbbrev: trip.stateAbbrev ? String(trip.stateAbbrev).slice(0, 8) : null,
    countryCode: trip.countryCode ? String(trip.countryCode).slice(0, 8) : null,
    countryName: trip.countryName ? String(trip.countryName).slice(0, 80) : null,
    polygons: normalizePolygons(trip.polygons),
    platforms: normalizePlatforms(trip.platforms),
    events: Array.isArray(trip.events) ? trip.events.slice(0, 250) : [],
    skippedEvents: normalizeSkipped(trip.skippedEvents),
    whatsappScrape: normalizeWhatsappScrape(trip.whatsappScrape),
    instagramScan: normalizeInstagramScan(trip.instagramScan),
    eventsClearedAt: typeof trip.eventsClearedAt === 'string' ? trip.eventsClearedAt : null,
    researchStatus: ['running', 'done', 'error'].includes(String(trip.researchStatus))
      ? String(trip.researchStatus)
      : 'idle',
    researchMessage: String(trip.researchMessage || '').slice(0, 300),
    researchError: trip.researchError ? String(trip.researchError).slice(0, 200) : null,
    lastSearchAt: typeof trip.lastSearchAt === 'string' ? trip.lastSearchAt : null,
    createdAt: typeof trip.createdAt === 'string' ? trip.createdAt : new Date().toISOString(),
    updatedAt: typeof trip.updatedAt === 'string' ? trip.updatedAt : new Date().toISOString(),
  };
}

/**
 * @param {unknown} raw
 * @returns {object | null}
 */
function normalizeInstagramScan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const stopAfter = /^\d{4}-\d{2}-\d{2}$/.test(String(r.stopAfter || '').slice(0, 10))
    ? String(r.stopAfter).slice(0, 10)
    : null;
  return {
    citySlug: r.citySlug ? String(r.citySlug).slice(0, 64) : null,
    lastRunAt: typeof r.lastRunAt === 'string' ? r.lastRunAt : null,
    stopAfter,
    stopped: r.stopped === true,
    postsScraped: Number.isFinite(Number(r.postsScraped)) ? Number(r.postsScraped) : 0,
    flyersInspected: Number.isFinite(Number(r.flyersInspected)) ? Number(r.flyersInspected) : 0,
    eventsAdded: Number.isFinite(Number(r.eventsAdded)) ? Number(r.eventsAdded) : 0,
    lastChargeUsd: Number.isFinite(Number(r.lastChargeUsd)) ? Number(r.lastChargeUsd) : null,
    fromCache: r.fromCache === true,
  };
}

/**
 * @param {unknown} raw
 * @returns {Array<{ id: string, ring: Array<[number, number]> }>}
 */
function normalizePolygons(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {Array<{ id: string, ring: Array<[number, number]> }>} */
  const out = [];
  for (const poly of raw.slice(0, 12)) {
    if (!poly || typeof poly !== 'object') continue;
    const ringRaw = /** @type {{ ring?: unknown }} */ (poly).ring;
    if (!Array.isArray(ringRaw)) continue;
    /** @type {Array<[number, number]>} */
    const ring = [];
    for (const pt of ringRaw.slice(0, 40)) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lat = Number(pt[0]);
      const lon = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      ring.push([Math.round(lat * 1e6) / 1e6, Math.round(lon * 1e6) / 1e6]);
    }
    if (ring.length < 3) continue;
    const id = String(/** @type {{ id?: unknown }} */ (poly).id || randomUUID());
    out.push({ id: id.slice(0, 40), ring });
  }
  return out;
}

/**
 * Skip records stay on the trip, the same way Home keeps a skipped event out of the feed.
 * @param {unknown} raw
 * @returns {object[]}
 */
function normalizeSkipped(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {object[]} */
  const out = [];
  for (const row of raw.slice(0, 200)) {
    if (!row || typeof row !== 'object') continue;
    const item = /** @type {Record<string, unknown>} */ (row);
    const id = String(item.id || '').trim().slice(0, 120);
    if (!id) continue;
    const event = item.event && typeof item.event === 'object' ? item.event : null;
    out.push({
      id,
      url: String(item.url || '').trim().slice(0, 400) || null,
      title: String(item.title || '').trim().slice(0, 180) || null,
      start: item.start != null ? String(item.start).slice(0, 40) : null,
      source: item.source != null ? String(item.source).slice(0, 80) : null,
      venue: item.venue != null ? String(item.venue).slice(0, 160) : null,
      seriesKey: item.seriesKey != null ? String(item.seriesKey).slice(0, 120) || null : null,
      skippedAt: typeof item.skippedAt === 'string' ? item.skippedAt : new Date().toISOString(),
      event,
    });
  }
  return out;
}

/**
 * @param {string} title
 */
function skipTitleKey(title) {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Same match Home uses: id, series, url, or title plus day.
 * @param {object | null | undefined} event
 * @param {object[]} skipped
 */
export function tripEventMatchesSkip(event, skipped) {
  const list = Array.isArray(skipped) ? skipped : [];
  if (!event || !list.length) return false;
  const id = String(event.id || '').trim();
  const url = String(event.url || '').trim().toLowerCase();
  const title = String(event.title || '').trim().toLowerCase();
  const day = event.start != null ? String(event.start).slice(0, 10) : '';
  const seriesKey = String(event.seriesKey || '').trim();
  const source = String(event.source || '').trim().toLowerCase();
  const fuzzy = skipTitleKey(event.title);
  const fuzzyKey = fuzzy.length >= 24 && source ? `${source}|${fuzzy}` : '';
  for (const row of list) {
    if (id && String(row?.id || '') === id) return true;
    const rowSeries = String(row?.seriesKey || '').trim();
    if (seriesKey && rowSeries && seriesKey === rowSeries) return true;
    const rowUrl = String(row?.url || '').trim().toLowerCase();
    if (url && rowUrl && (url === rowUrl || url.includes(rowUrl) || rowUrl.includes(url))) return true;
    const rowTitle = String(row?.title || '').trim().toLowerCase();
    const rowDay = row?.start != null ? String(row.start).slice(0, 10) : '';
    if (title && rowTitle && title === rowTitle && day && rowDay && day === rowDay) return true;
    if (fuzzyKey) {
      const rowSource = String(row?.source || '').trim().toLowerCase();
      const rowFuzzy = skipTitleKey(row?.title);
      if (rowSource && rowFuzzy.length >= 24 && `${rowSource}|${rowFuzzy}` === fuzzyKey) return true;
    }
  }
  return false;
}

/**
 * @param {object} event
 */
function skipRecordFromEvent(event) {
  const id = String(event?.id || '').trim().slice(0, 120);
  if (!id) return null;
  return {
    id,
    url: String(event.url || '').trim().slice(0, 400) || null,
    title: String(event.title || '').trim().slice(0, 180) || null,
    start: event.start != null ? String(event.start).slice(0, 40) : null,
    source: event.source != null ? String(event.source).slice(0, 80) : null,
    venue: String(event.venue || event.location || '').trim().slice(0, 160) || null,
    seriesKey: event.seriesKey != null ? String(event.seriesKey).slice(0, 120) || null : null,
    skippedAt: new Date().toISOString(),
    event,
  };
}

/**
 * Hide one trip event. A later search will not bring the same event back.
 * @param {string} id
 * @param {object} event
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function skipTripEvent(id, event, env = process.env) {
  const record = skipRecordFromEvent(event);
  if (!record) return { ok: false, error: 'That event is gone.' };
  let found = false;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) return;
    found = true;
    const prev = Array.isArray(trip.skippedEvents) ? trip.skippedEvents : [];
    trip.skippedEvents = [record, ...prev.filter((row) => String(row?.id || '') !== record.id)];
  }, env);
  if (!found) return { ok: false, error: 'That trip is gone.' };
  return { ok: true, skipped: record };
}

/**
 * @param {string} id
 * @param {string} eventId
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function unskipTripEvent(id, eventId, env = process.env) {
  const target = String(eventId || '').trim();
  if (!target) return { ok: false, error: 'That event is gone.' };
  let found = false;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) return;
    found = true;
    trip.skippedEvents = (trip.skippedEvents || []).filter((row) => String(row?.id || '') !== target);
  }, env);
  if (!found) return { ok: false, error: 'That trip is gone.' };
  return { ok: true };
}

/**
 * @param {unknown} raw
 * @returns {object[]}
 */
function normalizePlatforms(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {object[]} */
  const out = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const name = String(/** @type {{ name?: unknown }} */ (item).name || '').trim().slice(0, 80);
    const url = String(/** @type {{ url?: unknown }} */ (item).url || '').trim().slice(0, 400);
    if (!name || !/^https?:\/\//i.test(url)) continue;
    const area = String(/** @type {{ area?: unknown }} */ (item).area || '').trim().slice(0, 80);
    out.push({
      id: String(/** @type {{ id?: unknown }} */ (item).id || randomUUID()).slice(0, 40),
      name,
      url,
      why: String(/** @type {{ why?: unknown }} */ (item).why || '').slice(0, 240),
      ...(area ? { area } : {}),
      eventCount: Number(/** @type {{ eventCount?: unknown }} */ (item).eventCount) || 0,
      lastSearchedAt:
        typeof /** @type {{ lastSearchedAt?: unknown }} */ (item).lastSearchedAt === 'string'
          ? /** @type {{ lastSearchedAt: string }} */ (item).lastSearchedAt
          : null,
    });
  }
  return out;
}

/**
 * Drop events after the trip ends. Keep polygons and platforms.
 * @param {ReturnType<typeof emptyState>} state
 * @param {string} today
 * @returns {boolean}
 */
function pruneEnded(state, today) {
  let changed = false;
  const keep = [];
  for (const trip of state.trips) {
    if (trip.status === 'draft' && trip.endDate < today) {
      const fp = tripFingerprint(trip.place, trip.startDate);
      if (!state.dismissed.includes(fp)) state.dismissed.push(fp);
      changed = true;
      continue;
    }
    if (trip.endDate < today && trip.status !== 'ended') {
      trip.status = 'ended';
      changed = true;
    }
    if (trip.status === 'ended' && Array.isArray(trip.events) && trip.events.length) {
      trip.events = [];
      trip.eventsClearedAt = new Date().toISOString();
      trip.researchStatus = trip.researchStatus === 'running' ? 'done' : trip.researchStatus;
      changed = true;
    }
    keep.push(trip);
  }
  if (keep.length !== state.trips.length) changed = true;
  state.trips = keep.slice(-40);
  state.dismissed = state.dismissed.slice(-200);
  return changed;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function loadTrips(env = process.env) {
  return locked(async () => {
    const state = await readState(env);
    if (pruneEnded(state, dashboardToday(env))) await writeState(state, env);
    return state;
  });
}

/**
 * @param {(state: ReturnType<typeof emptyState>) => Promise<void> | void} mutator
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function updateTrips(mutator, env = process.env) {
  return locked(async () => {
    const state = await readState(env);
    pruneEnded(state, dashboardToday(env));
    await mutator(state);
    pruneEnded(state, dashboardToday(env));
    await writeState(state, env);
    return state;
  });
}

/**
 * @param {string} startDate
 * @param {string} endDate
 * @param {string} today
 * @returns {string | null}
 */
export function validateTripDates(startDate, endDate, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return 'Use a start date and an end date.';
  }
  if (endDate < startDate) return 'The end date is before the start.';
  if (endDate < today) return 'That trip is already over.';
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  const days = Math.round((end - start) / 86_400_000);
  if (days > 90) return 'Keep a trip to 90 days or fewer.';
  return null;
}

/**
 * @param {object} geo
 * @param {string} place
 */
function applyGeo(trip, geo, place) {
  const cityChanged = trip.city && geo?.city && placeKey(trip.city) !== placeKey(geo.city);
  trip.place = place;
  trip.label = place.split(',')[0].trim().slice(0, 160) || place;
  trip.lat = geo?.lat ?? null;
  trip.lon = geo?.lon ?? null;
  trip.displayName = geo?.displayName || null;
  trip.city = geo?.city || trip.label;
  trip.stateAbbrev = geo?.stateAbbrev || null;
  trip.countryCode = geo?.countryCode || null;
  trip.countryName = geo?.countryName || null;
  if (cityChanged) {
    trip.polygons = [];
    trip.events = [];
    trip.platforms = [];
    trip.researchStatus = 'idle';
    trip.researchMessage = '';
    trip.lastSearchAt = null;
  }
}

/**
 * @param {{ place?: unknown, startDate?: unknown, endDate?: unknown }} body
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function createManualTrip(body, env = process.env) {
  const place = String(body?.place || '').trim().slice(0, 160);
  const startDate = String(body?.startDate || '').slice(0, 10);
  const endDate = String(body?.endDate || '').slice(0, 10);
  const today = dashboardToday(env);
  if (place.length < 2) return { ok: false, error: 'Add a city or neighborhood.' };
  const dateError = validateTripDates(startDate, endDate, today);
  if (dateError) return { ok: false, error: dateError };
  const geo = await geocodePlace(place);
  if (!geo) return { ok: false, error: 'Could not find that place. Try a city name.' };

  const now = new Date().toISOString();
  const trip = normalizeTrip({
    id: randomUUID(),
    place,
    startDate,
    endDate,
    status: 'active',
    source: 'manual',
    kind: 'manual',
    createdAt: now,
    updatedAt: now,
  });
  applyGeo(trip, geo, place);
  await updateTrips((state) => {
    state.trips.push(trip);
  }, env);
  return { ok: true, trip };
}

/**
 * @param {string} id
 * @param {{ place?: unknown, startDate?: unknown, endDate?: unknown }} body
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function confirmTrip(id, body, env = process.env) {
  const today = dashboardToday(env);
  let saved = null;
  let error = null;
  await updateTrips(async (state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) {
      error = 'That trip is gone.';
      return;
    }
    const place = String(body?.place || trip.place).trim().slice(0, 160);
    const startDate = String(body?.startDate || trip.startDate).slice(0, 10);
    const endDate = String(body?.endDate || trip.endDate).slice(0, 10);
    if (place.length < 2) {
      error = 'Add a city or neighborhood.';
      return;
    }
    const dateError = validateTripDates(startDate, endDate, today);
    if (dateError) {
      error = dateError;
      return;
    }
    const geo = await geocodePlace(place);
    if (!geo) {
      error = 'Could not find that place. Try a city name.';
      return;
    }
    trip.startDate = startDate;
    trip.endDate = endDate;
    trip.status = 'active';
    applyGeo(trip, geo, place);
    trip.updatedAt = new Date().toISOString();
    saved = trip;
  }, env);
  if (error) return { ok: false, error };
  return { ok: true, trip: saved };
}

/**
 * @param {string} id
 * @param {string} place
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function setTripPlace(id, place, env = process.env) {
  const nextPlace = String(place || '').trim().slice(0, 160);
  if (nextPlace.length < 2) return { ok: false, error: 'Add a city or neighborhood.' };
  const geo = await geocodePlace(nextPlace);
  if (!geo) return { ok: false, error: 'Could not find that place. Try a city name.' };
  let saved = null;
  let error = null;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip || trip.status === 'ended') {
      error = 'That trip is gone.';
      return;
    }
    applyGeo(trip, geo, nextPlace);
    trip.updatedAt = new Date().toISOString();
    saved = trip;
  }, env);
  if (error) return { ok: false, error };
  return { ok: true, trip: saved };
}

/**
 * @param {string} id
 * @param {unknown} polygons
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function setTripPolygons(id, polygons, env = process.env) {
  const normalized = normalizePolygons(polygons);
  if (!normalized.length) return { ok: false, error: 'Draw at least one area on the map.' };
  let saved = null;
  let error = null;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip || trip.status === 'ended') {
      error = 'That trip is gone.';
      return;
    }
    trip.polygons = normalized;
    trip.updatedAt = new Date().toISOString();
    saved = trip;
  }, env);
  if (error) return { ok: false, error };
  return { ok: true, trip: saved };
}

/**
 * Forget a draft so mail scan does not bring it back. Active trips are removed entirely.
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function dismissTrip(id, env = process.env) {
  let found = false;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) return;
    found = true;
    const fp = tripFingerprint(trip.place, trip.startDate);
    if (!state.dismissed.includes(fp)) state.dismissed.push(fp);
    state.trips = state.trips.filter((t) => t.id !== id);
  }, env);
  if (!found) return { ok: false, error: 'That trip is gone.' };
  return { ok: true };
}

/**
 * @param {object[]} existing
 * @param {{ place: string, startDate: string, endDate: string }} candidate
 * @param {string[]} dismissed
 */
export function tripAlreadyKnown(existing, candidate, dismissed) {
  const fp = tripFingerprint(candidate.place, candidate.startDate);
  if (dismissed.includes(fp)) return true;
  const key = placeKey(candidate.place);
  if (!key) return true;
  return existing.some((trip) => {
    if (placeKey(trip.place) !== key) return false;
    return datesOverlap(trip.startDate, trip.endDate, candidate.startDate, candidate.endDate);
  });
}

/**
 * @param {object} candidate
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function addGmailDraft(candidate, env = process.env) {
  const place = String(candidate.place || '').trim().slice(0, 160);
  const startDate = String(candidate.startDate || '').slice(0, 10);
  const endDate = String(candidate.endDate || startDate).slice(0, 10);
  const today = dashboardToday(env);
  if (place.length < 2) return { ok: false, error: 'no_place' };
  if (validateTripDates(startDate, endDate, today)) return { ok: false, error: 'bad_dates' };
  const geo = await geocodePlace(place);
  let added = null;
  await updateTrips((state) => {
    if (tripAlreadyKnown(state.trips, { place, startDate, endDate }, state.dismissed)) return;
    const now = new Date().toISOString();
    const trip = normalizeTrip({
      id: randomUUID(),
      place,
      startDate,
      endDate,
      status: 'draft',
      source: 'gmail',
      kind: ['flight', 'stay', 'both'].includes(candidate.kind) ? candidate.kind : 'flight',
      summary: String(candidate.summary || '').slice(0, 500),
      createdAt: now,
      updatedAt: now,
    });
    if (geo) applyGeo(trip, geo, place);
    else trip.place = place;
    trip.status = 'draft';
    state.trips.push(trip);
    added = trip;
  }, env);
  return added ? { ok: true, trip: added } : { ok: false, error: 'duplicate' };
}

/**
 * @param {string} url
 * @returns {string}
 */
function platformHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Save a site the user typed. Search is a separate step.
 * @param {string} id
 * @param {{ url?: unknown, name?: unknown }} input
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function addTripPlatform(id, input = {}, env = process.env) {
  let url = String(input.url || '').trim();
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  url = url.slice(0, 400);
  if (!looksLikePublicHttpUrl(url)) return { ok: false, error: 'Enter a public site link.' };
  let name = String(input.name || '').trim().slice(0, 80);
  if (!name) name = platformHost(url) || 'Site';
  const host = platformHost(url);
  /** @type {object | null} */
  let added = null;
  /** @type {string | null} */
  let error = null;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) {
      error = 'That trip is gone.';
      return;
    }
    if (trip.status === 'ended') {
      error = 'That trip is already over.';
      return;
    }
    const platforms = Array.isArray(trip.platforms) ? trip.platforms : [];
    if (platforms.length >= 24) {
      error = 'This trip already has 24 sites.';
      return;
    }
    if (host && platforms.some((p) => platformHost(p.url) === host)) {
      error = 'That site is already on this trip.';
      return;
    }
    added = {
      id: randomUUID(),
      name,
      url,
      why: 'Added by you.',
      eventCount: 0,
      lastSearchedAt: null,
    };
    trip.platforms = [...platforms, added];
  }, env);
  if (error || !added) return { ok: false, error: error || 'Could not add that site.' };
  return { ok: true, platform: added };
}

/**
 * @param {unknown} raw
 * @returns {object | null}
 */
function normalizeWhatsappScrape(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const item = /** @type {Record<string, unknown>} */ (raw);
  const ymd = (v) => {
    const s = String(v || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  const groups = Array.isArray(item.groups)
    ? item.groups
      .slice(0, 30)
      .map((g) => {
        if (!g || typeof g !== 'object') return null;
        const row = /** @type {Record<string, unknown>} */ (g);
        const name = String(row.name || '').trim().slice(0, 120);
        if (!name) return null;
        return {
          name,
          lastMessageAt: typeof row.lastMessageAt === 'string' ? row.lastMessageAt.slice(0, 40) : null,
          lastNote: String(row.lastNote || '').trim().slice(0, 200),
        };
      })
      .filter(Boolean)
    : [];
  const lastScrapedAt = typeof item.lastScrapedAt === 'string' ? item.lastScrapedAt.slice(0, 40) : null;
  const scrapeFromDate = ymd(item.scrapeFromDate);
  const remindOn = ymd(item.remindOn);
  const remindUntil = ymd(item.remindUntil);
  const cadenceRaw = Number(item.cadenceDays);
  const cadenceDays = Number.isFinite(cadenceRaw) && cadenceRaw >= 1 ? Math.min(14, Math.floor(cadenceRaw)) : 1;
  const dismissedForDate = ymd(item.dismissedForDate);
  const note = String(item.note || '').trim().slice(0, 500);
  if (!lastScrapedAt && !scrapeFromDate && !remindOn && !remindUntil && !note && !groups.length) return null;
  return {
    lastScrapedAt,
    scrapeFromDate,
    remindOn,
    remindUntil,
    cadenceDays,
    dismissedForDate,
    note,
    groups,
  };
}

/**
 * Add or update pinned/manual events on a trip without losing existing events.
 * @param {string} id
 * @param {object[]} incoming
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function upsertTripEvents(id, incoming, env = process.env) {
  const list = Array.isArray(incoming) ? incoming.filter((ev) => ev && typeof ev === 'object') : [];
  if (!list.length) return { ok: false, error: 'Provide at least one event.' };
  let saved = null;
  let error = null;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip || trip.status === 'ended') {
      error = 'That trip is gone.';
      return;
    }
    const existing = Array.isArray(trip.events) ? trip.events.slice() : [];
    const byId = new Map();
    for (const ev of existing) {
      const key = String(ev?.id || '').trim() || randomUUID();
      byId.set(key, { ...ev, id: key });
    }
    for (const raw of list) {
      const title = String(raw.title || '').trim().slice(0, 180);
      const start = String(raw.start || '').trim().slice(0, 40);
      if (!title || !/^\d{4}-\d{2}-\d{2}/.test(start)) continue;
      const evId = String(raw.id || '').trim().slice(0, 120) || randomUUID();
      const prev = byId.get(evId) || {};
      byId.set(evId, {
        ...prev,
        ...raw,
        id: evId,
        title,
        start,
        pinned: raw.pinned !== false,
      });
    }
    const merged = [...byId.values()];
    merged.sort((a, b) => String(a.start || '9999').localeCompare(String(b.start || '9999')));
    trip.events = merged.slice(0, 250);
    trip.updatedAt = new Date().toISOString();
    saved = trip;
  }, env);
  if (error) return { ok: false, error };
  return { ok: true, trip: saved };
}

/**
 * Save or update the WhatsApp scrape checkpoint and reminder on a trip.
 * @param {string} id
 * @param {object} patch
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function setTripWhatsappScrape(id, patch = {}, env = process.env) {
  let saved = null;
  let error = null;
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip || trip.status === 'ended') {
      error = 'That trip is gone.';
      return;
    }
    const prev = trip.whatsappScrape && typeof trip.whatsappScrape === 'object' ? trip.whatsappScrape : {};
    const merged = patch === null ? null : normalizeWhatsappScrape({ ...prev, ...patch });
    trip.whatsappScrape = merged;
    trip.updatedAt = new Date().toISOString();
    saved = trip;
  }, env);
  if (error) return { ok: false, error };
  return { ok: true, trip: saved };
}

/**
 * @param {string | null} scannedAt
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function markGmailScan(scannedAt, env = process.env) {
  await updateTrips((state) => {
    state.lastGmailScanAt = scannedAt;
  }, env);
}

/**
 * Reset a search that was still marked running when the process stopped.
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function clearStuckTripSearch(env = process.env) {
  await updateTrips((state) => {
    for (const trip of state.trips) {
      if (trip.researchStatus !== 'running') continue;
      trip.researchStatus = 'error';
      trip.researchError = 'Search stopped. Run it again.';
      trip.researchMessage = 'Search stopped. Run it again.';
    }
  }, env);
}

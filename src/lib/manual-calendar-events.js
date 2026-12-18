/**
 * Hand-pinned calendar events (annual festivals, etc.) stored in
 * data/manual-calendar-events.json (fallback: src/data/) — merged into
 * Next-on-calendar + Events catalog.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertEventsFinderEvents } from './events-finder-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function manualCalendarEventsPaths(env = process.env) {
  const override = String(env.MANUAL_CALENDAR_EVENTS_PATH || '').trim();
  if (override) {
    return [path.isAbsolute(override) ? override : path.join(root, override)];
  }
  return [
    path.join(root, 'data', 'manual-calendar-events.json'),
    path.join(root, 'src', 'data', 'manual-calendar-events.json'),
  ];
}

/**
 * @param {unknown} raw
 * @returns {object | null}
 */
function normalizeManualEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ev = /** @type {Record<string, unknown>} */ (raw);
  const title = String(ev.title || '').trim();
  const start = String(ev.start || '').trim();
  if (!title || !start || !Number.isFinite(Date.parse(start))) return null;
  const end = ev.end != null && String(ev.end).trim() ? String(ev.end).trim() : null;
  const id = String(ev.id || `manual:${title}`).trim().slice(0, 160);
  const venue = String(ev.venue || '').trim() || null;
  const location = String(ev.location || venue || '').trim() || null;
  const city = String(ev.city || '').trim() || null;
  const lat = Number(ev.lat);
  const lon = Number(ev.lon);
  return {
    id,
    title,
    start,
    end: end && Number.isFinite(Date.parse(end)) ? end : null,
    allDay: ev.allDay === true,
    venue,
    location,
    city,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    url: String(ev.url || '').trim(),
    description: String(ev.description || '').trim().slice(0, 2000) || null,
    calendarName: String(ev.calendarName || 'Manual').trim() || 'Manual',
    source: String(ev.source || 'manual').trim() || 'manual',
    online: ev.online === true,
    imageUrl: String(ev.imageUrl || '').trim() || null,
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<object[]>}
 */
export async function loadManualCalendarEvents(env = process.env) {
  for (const fp of manualCalendarEventsPaths(env)) {
    try {
      const raw = await readFile(fp, 'utf8');
      const j = JSON.parse(raw);
      const list = Array.isArray(j) ? j : Array.isArray(j?.events) ? j.events : [];
      return list.map(normalizeManualEvent).filter(Boolean);
    } catch {
      /* try next path */
    }
  }
  return [];
}

/**
 * Shape for /api/calendar/upcoming merge.
 * @param {object} ev
 */
export function manualEventToUpcoming(ev) {
  const startMs = Date.parse(String(ev.start || ''));
  if (!Number.isFinite(startMs)) return null;
  const endMs = ev.end != null ? Date.parse(String(ev.end)) : null;
  return {
    id: String(ev.id || `manual:${startMs}`),
    title: String(ev.title || 'Event'),
    location: String(ev.location || ev.venue || '').trim(),
    startMs,
    endMs: Number.isFinite(endMs) ? endMs : null,
    allDay: ev.allDay === true,
    calendarName: String(ev.calendarName || 'Manual'),
    url: String(ev.url || '').trim() || undefined,
  };
}

/**
 * Upsert manual events into the Events Finder catalog (idempotent).
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function syncManualCalendarEventsToCatalog(env = process.env) {
  const events = await loadManualCalendarEvents(env);
  if (!events.length) return { upserted: 0, count: 0 };
  try {
    const result = upsertEventsFinderEvents(events, env);
    return { upserted: result.upserted || 0, count: events.length };
  } catch (e) {
    console.warn('[manual-calendar] catalog upsert failed:', e?.message || e);
    return { upserted: 0, count: events.length, error: String(e?.message || e) };
  }
}

/**
 * Hand-added events (and the JSON pins) stay in the feed even when city
 * or distance filters would drop an event that has no coordinates.
 * @param {{ source?: unknown, id?: unknown } | null | undefined} event
 * @returns {boolean}
 */
export function isManualCalendarEvent(event) {
  if (!event || typeof event !== 'object') return false;
  if (String(event.source || '').trim().toLowerCase() === 'manual') return true;
  return String(event.id || '').trim().startsWith('manual:');
}

/**
 * @param {string} title
 * @param {string} startIso
 * @returns {string}
 */
function manualEventId(title, startIso) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'event';
  const stamp = Date.parse(startIso);
  const tail = Number.isFinite(stamp) ? Math.trunc(stamp).toString(36) : Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `manual:${slug}:${tail}:${rand}`.slice(0, 160);
}

/**
 * @param {unknown} raw
 * @returns {string | null} normalized http(s) URL, '' if empty, null if invalid
 */
function optionalHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().slice(0, 2000);
  } catch {
    return null;
  }
}

/**
 * Validate a hand-entered event. Does not write.
 * @param {unknown} input
 * @returns {{ ok: true, event: object } | { ok: false, error: string }}
 */
export function prepareManualCalendarEvent(input) {
  const raw = input && typeof input === 'object' ? /** @type {Record<string, unknown>} */ (input) : {};
  const title = String(raw.title || '').trim();
  if (!title) return { ok: false, error: 'Add a title.' };
  const start = String(raw.start || '').trim();
  const startMs = Date.parse(start);
  if (!start || !Number.isFinite(startMs)) {
    return { ok: false, error: 'Add a start date and time.' };
  }
  const endRaw = raw.end != null ? String(raw.end).trim() : '';
  /** @type {string | null} */
  let end = null;
  if (endRaw) {
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(endMs)) return { ok: false, error: 'End time is not a valid date.' };
    if (endMs < startMs) return { ok: false, error: 'End is before the start.' };
    end = new Date(endMs).toISOString();
  }
  const url = optionalHttpUrl(raw.url);
  if (url == null) return { ok: false, error: 'Link must be an http or https URL.' };
  const venue = String(raw.venue || raw.place || '').trim().slice(0, 300) || null;
  const city = String(raw.city || '').trim().slice(0, 120) || null;
  return {
    ok: true,
    event: {
      id: manualEventId(title, new Date(startMs).toISOString()),
      title: title.slice(0, 500),
      start: new Date(startMs).toISOString(),
      end,
      allDay: false,
      venue,
      location: venue,
      city,
      lat: null,
      lon: null,
      url,
      description: null,
      calendarName: 'Manual',
      source: 'manual',
      imageUrl: null,
    },
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{
 *   path: string | null,
 *   list: object[],
 *   wrapped: boolean,
 *   wrapper: Record<string, unknown> | null,
 * }>}
 */
async function readManualCalendarFile(env = process.env) {
  for (const fp of manualCalendarEventsPaths(env)) {
    /** @type {string} */
    let raw;
    try {
      raw = await readFile(fp, 'utf8');
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') continue;
      throw e;
    }
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const err = new Error('Manual events file is not valid JSON');
      /** @type {NodeJS.ErrnoException} */ (err).code = 'invalid_json';
      throw err;
    }
    if (Array.isArray(parsed)) {
      return { path: fp, list: parsed, wrapped: false, wrapper: null };
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(/** @type {{ events?: unknown }} */ (parsed).events)) {
      return {
        path: fp,
        list: /** @type {{ events: object[] }} */ (parsed).events,
        wrapped: true,
        wrapper: /** @type {Record<string, unknown>} */ (parsed),
      };
    }
    return { path: fp, list: [], wrapped: false, wrapper: null };
  }
  return { path: null, list: [], wrapped: false, wrapper: null };
}

/** @type {Promise<void>} */
let appendQueue = Promise.resolve();

/**
 * Append one hand-entered event to data/manual-calendar-events.json and
 * upsert the manual set into the Events Finder catalog.
 * @param {unknown} input
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ ok: true, event: object, upserted: number, catalogError?: string } | { ok: false, error: string }>}
 */
export function appendManualCalendarEvent(input, env = process.env) {
  const run = appendQueue.then(() => appendManualCalendarEventUnlocked(input, env));
  appendQueue = run.then(
    () => {},
    () => {},
  );
  return run;
}

/**
 * @param {unknown} input
 * @param {NodeJS.ProcessEnv} env
 */
async function appendManualCalendarEventUnlocked(input, env) {
  const prepared = prepareManualCalendarEvent(input);
  if (!prepared.ok) return prepared;
  const writePath = manualCalendarEventsPaths(env)[0];
  const existing = await readManualCalendarFile(env);
  const list = existing.list.slice();
  list.push(prepared.event);
  /** @type {unknown} */
  const payload =
    existing.path === writePath && existing.wrapped && existing.wrapper
      ? { ...existing.wrapper, events: list }
      : existing.wrapped
        ? { events: list }
        : list;
  await mkdir(path.dirname(writePath), { recursive: true });
  const tmp = `${writePath}.tmp`;
  await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tmp, writePath);
  const synced = await syncManualCalendarEventsToCatalog(env);
  return {
    ok: true,
    event: prepared.event,
    upserted: synced.upserted || 0,
    ...(synced.error ? { catalogError: synced.error } : {}),
  };
}

/**
 * Refresh for tracked Big Events. Once per day (default 04:00 local) re-run
 * research so newly-announced dates, ticket prices, and sale windows get picked
 * up. An estimated edition that is still more than the heads-up window away is
 * checked once a week. Inside that window, and for any edition with announced
 * dates, the check is every day. Runs sequentially with small delays.
 */
import { loadEventsFinderCriteria } from './events-finder-criteria-store.js';
import { dataBackupLocalParts } from './data-backup-schedule.js';
import {
  loadConferenceWatchlistStore,
  slugFromQuery,
} from './events-finder-conference-watchlist-store.js';
import {
  CONFERENCE_HEADS_UP_DAYS,
  researchConferenceQuery,
  normalizeConferenceWatchlist,
} from './events-finder-conference-watchlist.js';

const CHECK_MS = 60_000;
const STARTUP_DELAY_MS = 30_000;
const DELAY_BETWEEN_MS = 8_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {string | null | undefined} ymd
 * @returns {number | null}
 */
function parseYmdNoon(ymd) {
  const s = String(ymd || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T12:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Estimated editions more than the heads-up window away refresh weekly.
 * Inside the window, and any edition that is not estimated, refresh daily.
 * The caller runs once a day, so "due" means "include in today's pass."
 * @param {Record<string, unknown> | null | undefined} rec
 * @param {Date} [now]
 */
export function bigEventDueForRefresh(rec, now = new Date()) {
  if (!rec) return true;
  const t = now.getTime();
  const startMs = parseYmdNoon(/** @type {string} */ (rec.eventStart));
  const endMs = parseYmdNoon(/** @type {string} */ (rec.eventEnd)) || startMs;
  const leadMs = CONFERENCE_HEADS_UP_DAYS * DAY_MS;
  const insideWindow = startMs != null && t >= startMs - leadMs && t <= endMs + DAY_MS;
  if (insideWindow) return true;
  const estimated = rec.nextEditionEstimated === true || !rec.eventStart;
  if (!estimated) return true;
  const researched = Date.parse(String(rec.researchedAt || ''));
  if (!Number.isFinite(researched)) return true;
  return t - researched >= WEEK_MS;
}

/** @type {ReturnType<typeof setInterval> | null} */
let timer = null;
/** @type {string | null} */
let lastRunYmd = null;
let inFlight = false;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function bigEventsDailyRefreshEnabled(env = process.env) {
  return String(env.BIG_EVENTS_DAILY_REFRESH ?? '1').trim() !== '0';
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function refreshHour(env = process.env) {
  const n = Number(env.BIG_EVENTS_DAILY_REFRESH_HOUR);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.round(n) : 4;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function refreshTz(env = process.env) {
  return (
    String(env.BIG_EVENTS_DAILY_REFRESH_TZ || env.WEATHER_TIME_ZONE || 'America/Los_Angeles').trim()
    || 'America/Los_Angeles'
  );
}

/**
 * Re-research tracked Big Events that are due.
 * Estimated editions outside the heads-up window are due once a week.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ count: number, ok: number, skippedWeekly: number }>}
 */
export async function runBigEventsDailyRefresh(env = process.env) {
  const criteria = await loadEventsFinderCriteria();
  const names = normalizeConferenceWatchlist([
    ...(Array.isArray(criteria.conferenceWatchlist) ? criteria.conferenceWatchlist : []),
    'Code with Claude 2027',
    'Anthropic The Briefing',
    'Claude meetup San Francisco',
  ]);
  const store = await loadConferenceWatchlistStore(env);
  const now = new Date();
  let ok = 0;
  let skippedWeekly = 0;
  for (const name of names) {
    const rec = store.bySlug?.[slugFromQuery(name)] || null;
    if (!bigEventDueForRefresh(rec, now)) {
      skippedWeekly += 1;
      continue;
    }
    try {
      const r = await researchConferenceQuery(name, env);
      if (r?.ok) ok += 1;
    } catch (e) {
      console.warn('[big-events] daily refresh failed for', name, e?.message || e);
    }
    await new Promise((r) => setTimeout(r, DELAY_BETWEEN_MS));
  }
  if (skippedWeekly) {
    console.log(`[big-events] weekly hold: ${skippedWeekly} estimated event(s) outside the ${CONFERENCE_HEADS_UP_DAYS}-day window`);
  }
  return { count: names.length, ok, skippedWeekly };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function startBigEventsDailyRefreshScheduler(env = process.env) {
  if (!bigEventsDailyRefreshEnabled(env)) {
    console.log('[big-events] daily refresh disabled');
    return;
  }
  if (timer) return;

  const hour = refreshHour(env);
  const zone = refreshTz(env);
  console.log(`[big-events] daily refresh: ${String(hour).padStart(2, '0')}:00 ${zone}`);

  const tick = async () => {
    if (inFlight) return;
    const local = dataBackupLocalParts(new Date(), zone);
    if (local.hour !== hour) return;
    if (lastRunYmd === local.ymd) return;
    inFlight = true;
    lastRunYmd = local.ymd;
    console.log(`[big-events] daily refresh starting (${local.ymd})`);
    try {
      const r = await runBigEventsDailyRefresh(env);
      console.log(`[big-events] daily refresh done (${r.ok} researched, ${r.skippedWeekly || 0} held for weekly, ${r.count} tracked)`);
    } catch (e) {
      console.warn('[big-events] daily refresh failed', e?.message || e);
      lastRunYmd = null;
    } finally {
      inFlight = false;
    }
  };

  timer = setInterval(() => {
    void tick();
  }, CHECK_MS);
  if (typeof timer.unref === 'function') timer.unref();

  setTimeout(() => {
    void tick();
  }, STARTUP_DELAY_MS);
}

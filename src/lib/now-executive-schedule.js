/**
 * 9:00 local morning pass for the Now executive.
 * The first boot also runs once, so the front-page lists move without waiting for morning.
 */
import { dataBackupLocalParts } from './data-backup-schedule.js';
import { loadExecutiveLog, runNowExecutive, touchExecutiveDaily } from './now-executive.js';

const TICK_MS = 30_000;
const START_DELAY_MS = 12_000;

/** @type {ReturnType<typeof setInterval> | null} */
let timer = null;
let inFlight = false;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function nowExecutiveTimeZone(env = process.env) {
  return String(env.NOW_EXEC_TZ || env.WEATHER_TIME_ZONE || 'America/New_York').trim() || 'America/New_York';
}

/**
 * @param {Date} now
 * @param {string} timeZone
 */
function ymd(now, timeZone) {
  const local = dataBackupLocalParts(now, timeZone);
  return `${local.year}-${local.month}-${local.day}`;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ force?: boolean }} [opts]
 */
export async function maybeRunNowExecutive(env = process.env, opts = {}) {
  if (String(env.NOW_EXECUTIVE || '1').trim() === '0') return null;
  if (inFlight) return null;
  inFlight = true;
  try {
    const tz = nowExecutiveTimeZone(env);
    const local = dataBackupLocalParts(new Date(), tz);
    const today = ymd(new Date(), tz);
    const log = await loadExecutiveLog(env);
    const migrated = Boolean(log.migratedAt);
    const due = local.hour > 9 || (local.hour === 9 && local.minute >= 0);
    const missedToday = log.lastDaily !== today && due;
    if (!opts.force && migrated && !missedToday) return null;
    const summary = await runNowExecutive(env);
    if (due) await touchExecutiveDaily(today, env);
    return summary;
  } catch (e) {
    console.warn('[now-executive]', String(e?.message || e).slice(0, 200));
    return null;
  } finally {
    inFlight = false;
  }
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function startNowExecutiveScheduler(env = process.env) {
  if (String(env.NOW_EXECUTIVE || '1').trim() === '0') {
    console.log('[now-executive] disabled (NOW_EXECUTIVE=0)');
    return;
  }
  if (timer) return;
  const kick = setTimeout(() => {
    void maybeRunNowExecutive(env);
  }, START_DELAY_MS);
  if (typeof kick.unref === 'function') kick.unref();
  timer = setInterval(() => {
    void maybeRunNowExecutive(env);
  }, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();
  const tz = nowExecutiveTimeZone(env);
  console.log(`[now-executive] morning pass at 09:00 ${tz}`);
}

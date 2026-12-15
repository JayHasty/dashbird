/**
 * Events finder — Bay Area first-Thursday / first-Friday art nights.
 *
 * San Francisco: Museum of Craft and Design calls the series "Free First Thursdays"
 * (first Thursday, 12:00–5:00 PM, 2569 3rd St). Homepage JSON-LD can still carry the
 * previous month's occurrence, and article datePublished / "Posted …" dates are not
 * the event. Those are ignored; the schedule date or the next first Thursday is used.
 *
 * Oakland: nothing current calls itself First Thursdays. Oakland Art Murmur calls the
 * gallery night "First Friday" and says galleries stay open even when the street
 * festival is cancelled. Oakland First Fridays (Telegraph Ave) is a separate event;
 * while their site says the next date is TBD, this module does not invent one.
 *
 * sffirstthursday.com is a parked domain, not a calendar.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPublicHttpUrl } from './public-http-url.js';
import { nthWeekdayOfMonth } from './events-finder-recurring-dates.js';
import { utcInstantFromOpenMeteoWallClock } from './open-meteo-wall-clock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

export const FIRST_THURSDAYS_SOURCE = 'firstthursdays';

export const MCD_HOME_URL = 'https://sfmcd.org/';
export const MCD_VISIT_URL = 'https://sfmcd.org/visit/';
export const MCD_EVENTS_URL = 'https://sfmcd.org/events/';
export const MCD_TRIBE_EVENTS_URL = 'https://sfmcd.org/wp-json/tribe/events/v1/events';
export const OAKLAND_FIRST_FRIDAYS_URL = 'https://www.oaklandfirstfridays.org/';
export const ART_MURMUR_FIRST_FRIDAY_URL = 'https://oaklandartmurmur.org/first-friday/';

/** Hosts to add to webpage-listing skip list once this source is wired. */
export const FIRST_THURSDAYS_WEBPAGE_SKIP_HOSTS = [
  'sfmcd.org',
  'oaklandfirstfridays.org',
  'oaklandartmurmur.org',
];

const THURSDAY = 4;
const FRIDAY = 5;
const DEFAULT_CACHE_MS = 6 * 60 * 60 * 1000;
const GRACE_MS = 12 * 60 * 60 * 1000;
const HORIZON_DAYS = 100;
const MAX_OCCURRENCES = 2;
const UA = 'Mozilla/5.0 (compatible; DashbirdEvents/1.0; +https://github.com/local/dashbird)';

const MONTH_INDEX = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const MONTH_SRC =
  'September|October|November|December|January|February|August|March|April|June|July|Sept|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Oct|Nov|Dec|May';

const PROSE_DATE_RE = new RegExp(
  `\\b(${MONTH_SRC})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`,
  'gi',
);

const ALLOWED_EVENT_HOSTS = new Set([
  'sfmcd.org',
  'oaklandfirstfridays.org',
  'oaklandartmurmur.org',
]);

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function firstThursdaysEventsCachePath(env = process.env) {
  const override = String(env.FIRST_THURSDAYS_EVENTS_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'first-thursdays-events-cache.json');
}

/**
 * @param {number} n
 */
function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 */
function ymd(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 */
function isValidYmd(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/**
 * @param {string} fromYmd
 * @param {string} toYmd
 */
function daysBetween(fromYmd, toYmd) {
  const parse = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((parse(toYmd) - parse(fromYmd)) / 86400000);
}

/**
 * @param {number} ms
 * @param {string} timeZone
 */
function localParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  let hours = get('hour');
  if (hours === 24) hours = 0;
  const year = get('year');
  const month = get('month');
  const day = get('day');
  return {
    year,
    month,
    day,
    hours,
    minutes: get('minute'),
    ymd: ymd(year, month, day),
  };
}

/**
 * Next calendar day that is the first `weekday` of its month, on or after `nowMs`.
 * weekday: 0=Sunday … 4=Thursday, 5=Friday.
 * @param {number} weekday
 * @param {number} [nowMs]
 * @param {string} [timeZone]
 * @returns {string | null}
 */
export function nextFirstWeekdayYmd(
  weekday,
  nowMs = Date.now(),
  timeZone = 'America/Los_Angeles',
) {
  const today = localParts(nowMs, timeZone);
  let year = today.year;
  let month = today.month;
  for (let i = 0; i < 18; i += 1) {
    const hit = nthWeekdayOfMonth(year, month, weekday, 1);
    if (hit && hit >= today.ymd) return hit;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return null;
}

/**
 * @param {string} day
 * @param {number} weekday
 */
export function isFirstWeekdayYmd(day, weekday) {
  const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  return nthWeekdayOfMonth(Number(m[1]), Number(m[2]), weekday, 1) === day;
}

/**
 * @param {string} dayYmd
 * @param {number} hours
 * @param {number} minutes
 * @param {string} timeZone
 * @returns {string | null}
 */
function wallIso(dayYmd, hours, minutes, timeZone) {
  const local = `${dayYmd}T${pad(hours)}:${pad(minutes)}:00`;
  const instant = utcInstantFromOpenMeteoWallClock(local, timeZone);
  return instant ? instant.toISOString() : null;
}

/**
 * @param {number} hour
 * @param {number} minute
 * @param {string} ap
 */
function to24(hour, minute, ap) {
  let h = hour;
  const mer = String(ap || '').toLowerCase();
  if (mer === 'pm' && h < 12) h += 12;
  if (mer === 'am' && h === 12) h = 0;
  if (h < 0 || h > 23 || minute < 0 || minute > 59) return null;
  return { hours: h, minutes: minute };
}

/**
 * Yearless "January 7" in December means the coming January, not last January.
 * A first Thursday a few weeks ago stays in the past so it can be dropped.
 * @param {number} month
 * @param {number} day
 * @param {number | null} year
 * @param {string} todayYmd
 * @returns {string | null}
 */
export function resolveSeriesYmd(month, day, year, todayYmd) {
  if (year) {
    return isValidYmd(year, month, day) ? ymd(year, month, day) : null;
  }
  const todayYear = Number(todayYmd.slice(0, 4));
  if (!isValidYmd(todayYear, month, day)) return null;
  const thisYear = ymd(todayYear, month, day);
  if (thisYear >= todayYmd) return thisYear;
  if (daysBetween(thisYear, todayYmd) <= 45) return thisYear;
  const nextYear = ymd(todayYear + 1, month, day);
  if (!isValidYmd(todayYear + 1, month, day)) return thisYear;
  if (daysBetween(todayYmd, nextYear) <= 120) return nextYear;
  return thisYear;
}

/**
 * @param {string} html
 */
function stripToText(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h\d|li|tr|td|span)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x27;|&apos;|&rsquo;|&#8217;/gi, "'")
    .replace(/&ndash;|&#8211;|&mdash;|&#8212;/gi, '–')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n');
}

/**
 * @param {string} raw
 * @param {string} timeZone
 * @returns {string | null}
 */
function ymdFromStamp(raw, timeZone) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const dateOnly = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) return dateOnly[1];
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return localParts(ms, timeZone).ymd;
}

/**
 * Publish / "Posted …" stamps. These are not the night the series happens.
 * @param {string} html
 * @param {string} text
 * @param {string} timeZone
 * @returns {Set<string>}
 */
function announcementYmds(html, text, timeZone, todayYmd) {
  /** @type {Set<string>} */
  const out = new Set();
  const add = (raw) => {
    const day = ymdFromStamp(raw, timeZone);
    if (day) out.add(day);
  };

  for (const m of String(html || '').matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/published_time|modified_time|datePublished|dateModified/i.test(tag)) continue;
    const content = tag.match(/content=["']([^"']+)["']/i);
    if (content) add(content[1]);
  }
  for (const m of String(html || '').matchAll(/<time\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/published|posted|entry-date|updated|modified/i.test(tag)) continue;
    const dt = tag.match(/datetime=["']([^"']+)["']/i);
    if (dt) add(dt[1]);
  }

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node.datePublished) add(node.datePublished);
    if (node.dateModified) add(node.dateModified);
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value);
    }
  };
  for (const block of String(html || '').matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      walk(JSON.parse(block[1]));
    } catch {
      /* ignore broken ld+json */
    }
  }

  const posted = new RegExp(
    `\\b(?:posted|published|updated|announced)\\b[^\\n]{0,40}\\b(${MONTH_SRC})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`,
    'gi',
  );
  for (const m of text.matchAll(posted)) {
    const month = MONTH_INDEX[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : null;
    const resolved = resolveSeriesYmd(month, day, year, todayYmd);
    if (resolved) out.add(resolved);
  }
  return out;
}

/**
 * @param {string} html
 * @returns {Array<{ name: string, start: string, end: string | null, url: string | null }>}
 */
function jsonLdEvents(html) {
  /** @type {Array<{ name: string, start: string, end: string | null, url: string | null }>} */
  const events = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const type = [].concat(node['@type'] || []).join(' ');
    if (/Event/i.test(type) && node.startDate && node.name) {
      events.push({
        name: String(node.name),
        start: String(node.startDate),
        end: node.endDate ? String(node.endDate) : null,
        url: node.url ? String(node.url) : null,
      });
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value);
    }
  };
  for (const block of String(html || '').matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      walk(JSON.parse(block[1]));
    } catch {
      /* ignore */
    }
  }
  return events;
}

/**
 * @param {string} text
 * @param {RegExp} seriesRe
 */
function seriesWindows(text, seriesRe) {
  const re = new RegExp(seriesRe.source, seriesRe.flags.includes('g') ? seriesRe.flags : `${seriesRe.flags}g`);
  /** @type {string[]} */
  const windows = [];
  for (const m of text.matchAll(re)) {
    const start = Math.max(0, (m.index || 0) - 90);
    const end = Math.min(text.length, (m.index || 0) + m[0].length + 520);
    windows.push(text.slice(start, end));
  }
  return windows;
}

/**
 * @param {string} name
 * @param {RegExp} seriesRe
 */
function nameMatches(name, seriesRe) {
  seriesRe.lastIndex = 0;
  return seriesRe.test(String(name || ''));
}

/**
 * @param {string} after
 * @returns {{ hours: number, minutes: number, endHours: number | null, endMinutes: number | null } | null}
 */
function clockAfter(after) {
  const m = String(after || '').match(
    /^\s*@?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*[-–—]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/i,
  );
  if (!m) return null;
  const start = to24(Number(m[1]), Number(m[2] || 0), m[3]);
  if (!start) return null;
  let endHours = null;
  let endMinutes = null;
  if (m[4]) {
    const end = to24(Number(m[4]), Number(m[5] || 0), m[6]);
    if (end) {
      endHours = end.hours;
      endMinutes = end.minutes;
    }
  }
  return { ...start, endHours, endMinutes };
}

/**
 * Museum hours line: "Thursday–Sunday: 12:00–5:00 PM".
 * @param {string} text
 * @returns {{ hours: number, minutes: number, endHours: number | null, endMinutes: number | null } | null}
 */
function mcdHoursClock(text) {
  const m = String(text || '').match(
    /thursday\s*[-–—]\s*sunday:\s*(\d{1,2})(?::(\d{2}))?\s*[-–—]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i,
  );
  if (!m) return null;
  const end = to24(Number(m[3]), Number(m[4] || 0), m[5]);
  if (!end) return null;
  const sh = Number(m[1]);
  const sm = Number(m[2] || 0);
  if (sh < 0 || sh > 23 || sm < 0 || sm > 59) return null;
  return { hours: sh, minutes: sm, endHours: end.hours, endMinutes: end.minutes };
}

/**
 * @param {string} text
 * @returns {Set<number>}
 */
function mcdClosedMonths(text) {
  /** @type {Set<number>} */
  const months = new Set();
  const re = /won'?t be a free first thursday in ([a-z]+)/gi;
  for (const m of String(text || '').matchAll(re)) {
    const month = MONTH_INDEX[m[1].toLowerCase()];
    if (month) months.add(month);
  }
  return months;
}

/**
 * @param {string} text
 * @returns {Set<number>}
 */
function cancelledMonths(text) {
  /** @type {Set<number>} */
  const months = new Set();
  const re = new RegExp(
    `\\b(${MONTH_SRC})\\b[^\\n.]{0,80}\\bcancelled\\b`,
    'gi',
  );
  for (const m of String(text || '').matchAll(re)) {
    const month = MONTH_INDEX[m[1].toLowerCase()];
    if (month) months.add(month);
  }
  return months;
}

/**
 * @param {string} html
 * @param {RegExp} seriesRe
 * @param {string} fallback
 */
function seriesPageUrl(html, seriesRe, fallback) {
  let fallbackHost = '';
  try {
    fallbackHost = new URL(fallback).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return fallback;
  }
  const re = new RegExp(seriesRe.source, seriesRe.flags.includes('g') ? seriesRe.flags : `${seriesRe.flags}g`);
  /** @type {string[]} */
  const sameHost = [];
  for (const m of String(html || '').matchAll(re)) {
    const slice = html.slice(Math.max(0, (m.index || 0) - 280), (m.index || 0) + m[0].length + 80);
    for (const href of slice.matchAll(/href=["']([^"']+)["']/gi)) {
      const safe = allowEventUrl(href[1], fallback);
      if (safe === fallback) continue;
      let host = '';
      try {
        host = new URL(safe).hostname.replace(/^www\./i, '').toLowerCase();
      } catch {
        continue;
      }
      if (host === fallbackHost) sameHost.push(safe);
    }
  }
  const listing = sameHost.find((u) => /event-listing|\/event\/|first-friday/i.test(u));
  return listing || fallback;
}

/**
 * @param {string} href
 * @param {string} fallback
 */
function allowEventUrl(href, fallback) {
  try {
    const u = new URL(href, fallback);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return fallback;
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (!ALLOWED_EVENT_HOSTS.has(host)) return fallback;
    u.hash = '';
    return u.toString();
  } catch {
    return fallback;
  }
}

/**
 * @param {object} spec
 */
function buildEvent(spec) {
  const start = wallIso(spec.ymd, spec.hours, spec.minutes, spec.timeZone);
  if (!start) return null;
  const end = spec.endHours == null
    ? null
    : wallIso(spec.ymd, spec.endHours, spec.endMinutes || 0, spec.timeZone);
  return {
    id: `${FIRST_THURSDAYS_SOURCE}:${spec.series}:${spec.ymd}`,
    title: spec.title,
    start,
    end,
    venue: spec.venue,
    city: spec.city,
    lat: null,
    lon: null,
    url: spec.url,
    source: FIRST_THURSDAYS_SOURCE,
    online: false,
    isOnline: false,
    location: spec.location,
    description: spec.description,
    imageUrl: null,
    price: 0,
    priceMin: 0,
    priceMax: 0,
    ticketPrice: 0,
    ticketsInfo: {
      price: 0,
      priceMax: 0,
      subtitle: 'Free',
    },
    raw: {
      series: spec.series,
      date: spec.ymd,
      dateSource: spec.dateSource,
      clockSource: spec.clockSource,
      ignoredAnnouncementDates: spec.ignoredAnnouncementDates,
      staleScheduleDates: spec.staleScheduleDates,
      pageUrl: spec.pageUrl,
    },
  };
}

/**
 * @param {string} html
 * @param {{
 *   seriesRe: RegExp,
 *   weekday: number,
 *   now: number,
 *   timeZone: string,
 *   blockedMonths: Set<number>,
 *   recurrence: (text: string) => boolean,
 *   defaultClock: { hours: number, minutes: number, endHours: number | null, endMinutes: number | null },
 *   maxOccurrences?: number,
 *   horizonDays?: number,
 * }} config
 */
function resolveSeriesDates(html, config) {
  const timeZone = config.timeZone;
  const text = stripToText(html);
  const today = localParts(config.now, timeZone);
  const ignored = announcementYmds(html, text, timeZone, today.ymd);

  /** @type {Array<{ ymd: string, hours: number | null, minutes: number | null, endHours: number | null, endMinutes: number | null, dateSource: string }>} */
  const schedule = [];

  for (const window of seriesWindows(text, config.seriesRe)) {
    for (const m of window.matchAll(PROSE_DATE_RE)) {
      const month = MONTH_INDEX[m[1].toLowerCase()];
      const day = Number(m[2]);
      const year = m[3] ? Number(m[3]) : null;
      const resolved = resolveSeriesYmd(month, day, year, today.ymd);
      if (!resolved || !month) continue;
      const before = window.slice(Math.max(0, (m.index || 0) - 80), m.index || 0);
      if (/\b(?:posted|published|updated|announced)\b/i.test(before) || ignored.has(resolved)) {
        ignored.add(resolved);
        continue;
      }
      if (!isFirstWeekdayYmd(resolved, config.weekday)) continue;
      if (config.blockedMonths.has(Number(resolved.slice(5, 7)))) continue;
      const after = window.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 48);
      const clock = clockAfter(after);
      schedule.push({
        ymd: resolved,
        hours: clock?.hours ?? null,
        minutes: clock?.minutes ?? null,
        endHours: clock?.endHours ?? null,
        endMinutes: clock?.endMinutes ?? null,
        dateSource: 'explicit',
      });
    }
  }

  for (const ev of jsonLdEvents(html)) {
    if (!nameMatches(ev.name, config.seriesRe)) continue;
    const ms = Date.parse(ev.start);
    if (!Number.isFinite(ms)) continue;
    const parts = localParts(ms, timeZone);
    if (ignored.has(parts.ymd)) continue;
    if (!isFirstWeekdayYmd(parts.ymd, config.weekday)) continue;
    if (config.blockedMonths.has(parts.month)) continue;
    let endHours = null;
    let endMinutes = null;
    if (ev.end) {
      const endMs = Date.parse(ev.end);
      if (Number.isFinite(endMs)) {
        const endParts = localParts(endMs, timeZone);
        if (endParts.ymd === parts.ymd) {
          endHours = endParts.hours;
          endMinutes = endParts.minutes;
        }
      }
    }
    schedule.push({
      ymd: parts.ymd,
      hours: parts.hours,
      minutes: parts.minutes,
      endHours,
      endMinutes,
      dateSource: 'explicit',
    });
  }

  /** @type {Map<string, { ymd: string, hours: number | null, minutes: number | null, endHours: number | null, endMinutes: number | null }>} */
  const byDay = new Map();
  for (const item of schedule) {
    const prev = byDay.get(item.ymd);
    if (!prev || (prev.hours == null && item.hours != null)) byDay.set(item.ymd, item);
  }

  /** @type {string[]} */
  const stale = [];
  /** @type {typeof schedule} */
  const upcoming = [];
  for (const item of byDay.values()) {
    const hours = item.hours ?? config.defaultClock.hours;
    const minutes = item.minutes ?? config.defaultClock.minutes;
    const start = wallIso(item.ymd, hours, minutes, timeZone);
    if (start && Date.parse(start) > config.now - GRACE_MS) upcoming.push(item);
    else stale.push(item.ymd);
  }
  upcoming.sort((a, b) => a.ymd.localeCompare(b.ymd));

  const maxN = config.maxOccurrences || MAX_OCCURRENCES;
  const horizon = config.horizonDays || HORIZON_DAYS;
  /** @type {typeof schedule} */
  let chosen = upcoming.slice(0, maxN).map((item) => ({ ...item, dateSource: 'explicit' }));
  let dateSource = chosen.length ? 'explicit' : null;

  const fillFrom = (cursorMs, slots) => {
    /** @type {string[]} */
    const extra = [];
    let cursor = cursorMs;
    for (let i = 0; extra.length < slots && i < 16; i += 1) {
      const day = nextFirstWeekdayYmd(config.weekday, cursor, timeZone);
      if (!day) break;
      const [y, m, d] = day.split('-').map(Number);
      cursor = Date.UTC(y, m - 1, d + 1, 20);
      if (config.blockedMonths.has(m)) continue;
      if (daysBetween(today.ymd, day) > horizon) break;
      if (chosen.some((c) => c.ymd === day) || extra.includes(day)) continue;
      extra.push(day);
    }
    return extra;
  };

  if (!chosen.length && config.recurrence(text)) {
    dateSource = 'next_first_weekday';
    chosen = fillFrom(config.now, maxN).map((day) => ({
      ymd: day,
      hours: null,
      minutes: null,
      endHours: null,
      endMinutes: null,
      dateSource: 'next_first_weekday',
    }));
  } else if (chosen.length && chosen.length < maxN && config.recurrence(text)) {
    const last = chosen[chosen.length - 1].ymd;
    const [y, m, d] = last.split('-').map(Number);
    const cursor = Date.UTC(y, m - 1, d + 1, 20);
    for (const day of fillFrom(cursor, maxN - chosen.length)) {
      chosen.push({
        ymd: day,
        hours: chosen[0].hours,
        minutes: chosen[0].minutes,
        endHours: chosen[0].endHours,
        endMinutes: chosen[0].endMinutes,
        dateSource: 'next_first_weekday',
      });
    }
  }

  return {
    occurrences: chosen,
    dateSource: dateSource || 'next_first_weekday',
    ignoredAnnouncementDates: [...ignored].filter((day) => {
      const delta = daysBetween(today.ymd, day);
      return delta >= -120 && delta <= 200;
    }).sort(),
    staleScheduleDates: [...new Set(stale)].sort(),
    text,
  };
}

/**
 * @param {string} html
 * @param {{ now?: number, timeZone?: string }} [opts]
 */
export function parseMcdFirstThursdaysHtml(html, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
  const text = stripToText(html);
  const hours = mcdHoursClock(text) || {
    hours: 12,
    minutes: 0,
    endHours: 17,
    endMinutes: 0,
  };
  const resolved = resolveSeriesDates(html, {
    seriesRe: /free first thursdays?/i,
    weekday: THURSDAY,
    now,
    timeZone,
    blockedMonths: mcdClosedMonths(text),
    recurrence: (body) =>
      /first thursdays?/i.test(body)
      && /(?:every|each) month|of the month|of every month/i.test(body),
    defaultClock: hours,
  });
  const pageUrl = seriesPageUrl(html, /free first thursdays?/i, MCD_HOME_URL);
  const events = resolved.occurrences
    .map((occ) => {
      const clockHours = occ.hours ?? hours.hours;
      const clockMinutes = occ.minutes ?? hours.minutes;
      const endHours = occ.endHours ?? (occ.hours == null ? hours.endHours : null);
      const endMinutes = occ.endMinutes ?? (occ.hours == null ? hours.endMinutes : null);
      return buildEvent({
        series: 'sf-mcd',
        ymd: occ.ymd,
        hours: clockHours,
        minutes: clockMinutes,
        endHours,
        endMinutes,
        timeZone,
        title: 'Free First Thursdays — Museum of Craft and Design',
        venue: 'Museum of Craft and Design',
        city: 'San Francisco',
        url: occ.dateSource === 'explicit' ? pageUrl : MCD_EVENTS_URL,
        location: 'Museum of Craft and Design, 2569 3rd St, San Francisco, CA',
        description:
          'Free admission on the first Thursday of the month at the Museum of Craft and Design (2569 3rd St, San Francisco). No ticket required.',
        dateSource: occ.dateSource || resolved.dateSource,
        clockSource: occ.hours == null ? 'museum_hours' : 'schedule',
        ignoredAnnouncementDates: resolved.ignoredAnnouncementDates,
        staleScheduleDates: resolved.staleScheduleDates,
        pageUrl: MCD_HOME_URL,
      });
    })
    .filter(Boolean);

  return {
    events,
    ignoredAnnouncementDates: resolved.ignoredAnnouncementDates,
    staleScheduleDates: resolved.staleScheduleDates,
    status: events.length ? 'scheduled' : 'none',
  };
}

/**
 * Telegraph street festival. TBD on the official page means no dated event.
 * @param {string} html
 * @param {{ now?: number, timeZone?: string }} [opts]
 */
export function parseOaklandFirstFridaysHtml(html, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
  const text = stripToText(html);
  const today = localParts(now, timeZone).ymd;
  const ignored = [...announcementYmds(html, text, timeZone, today)].sort();
  const tbd = /next first friday event:\s*tbd/i.test(text) || /\bwhen:\s*tbd\b/i.test(text);
  if (tbd || !/first fridays?/i.test(text)) {
    return {
      events: [],
      ignoredAnnouncementDates: ignored,
      staleScheduleDates: [],
      status: tbd ? 'tbd' : 'none',
    };
  }
  const resolved = resolveSeriesDates(html, {
    seriesRe: /first fridays?/i,
    weekday: FRIDAY,
    now,
    timeZone,
    blockedMonths: cancelledMonths(text),
    recurrence: (body) =>
      /first fridays?/i.test(body) && /every month|each month|of every month/i.test(body),
    defaultClock: { hours: 17, minutes: 0, endHours: null, endMinutes: null },
  });
  const events = resolved.occurrences
    .map((occ) => buildEvent({
      series: 'oakland-first-fridays',
      ymd: occ.ymd,
      hours: occ.hours ?? 17,
      minutes: occ.minutes ?? 0,
      endHours: occ.endHours,
      endMinutes: occ.endMinutes,
      timeZone,
      title: 'Oakland First Fridays',
      venue: 'Telegraph Avenue between West Grand and 27th Street',
      city: 'Oakland',
      url: OAKLAND_FIRST_FRIDAYS_URL,
      location: 'Telegraph Avenue, West Grand to 27th Street, Oakland, CA',
      description:
        'Oakland First Fridays street festival on Telegraph Avenue from West Grand to 27th Street. Free.',
      dateSource: occ.dateSource || resolved.dateSource,
      clockSource: occ.hours == null ? 'series_default_5pm' : 'schedule',
      ignoredAnnouncementDates: resolved.ignoredAnnouncementDates,
      staleScheduleDates: resolved.staleScheduleDates,
      pageUrl: OAKLAND_FIRST_FRIDAYS_URL,
    }))
    .filter(Boolean);
  return {
    events,
    ignoredAnnouncementDates: resolved.ignoredAnnouncementDates.length
      ? resolved.ignoredAnnouncementDates
      : ignored,
    staleScheduleDates: resolved.staleScheduleDates,
    status: events.length ? 'scheduled' : 'none',
  };
}

/**
 * Gallery walk. The program page states galleries stay open on First Friday
 * and does not print a clock; 5:00 PM matches Art Murmur "Open First Friday" listings.
 * @param {string} html
 * @param {{ now?: number, timeZone?: string }} [opts]
 */
export function parseArtMurmurFirstFridayHtml(html, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
  const resolved = resolveSeriesDates(html, {
    seriesRe: /first fridays?/i,
    weekday: FRIDAY,
    now,
    timeZone,
    blockedMonths: new Set(),
    recurrence: (body) =>
      /first fridays?/i.test(body)
      && /always|every month|each month|of every month/i.test(body),
    defaultClock: { hours: 17, minutes: 0, endHours: null, endMinutes: null },
  });
  const events = resolved.occurrences
    .map((occ) => {
      const newYears = occ.ymd.endsWith('-01-01');
      const description = [
        'Oakland Art Murmur First Friday art walk. Galleries in Uptown, Koreatown/Northgate, and downtown Oakland stay open on the first Friday of the month, including when the Telegraph Avenue street festival is cancelled.',
        'The street festival is Oakland First Fridays and publishes its next date separately.',
        newYears ? 'This date falls on New Year\'s Day; confirm gallery hours.' : '',
      ].filter(Boolean).join(' ');
      return buildEvent({
        series: 'oakland-art-murmur',
        ymd: occ.ymd,
        hours: occ.hours ?? 17,
        minutes: occ.minutes ?? 0,
        endHours: occ.endHours,
        endMinutes: occ.endMinutes,
        timeZone,
        title: 'Oakland Art Murmur First Friday',
        venue: 'Oakland Art Murmur galleries (Uptown / KONO / downtown)',
        city: 'Oakland',
        url: seriesPageUrl(html, /first fridays?/i, ART_MURMUR_FIRST_FRIDAY_URL),
        location: 'Uptown, Koreatown/Northgate, and downtown Oakland, CA',
        description,
        dateSource: occ.dateSource || resolved.dateSource,
        clockSource: occ.hours == null ? 'open_first_friday_5pm' : 'schedule',
        ignoredAnnouncementDates: resolved.ignoredAnnouncementDates,
        staleScheduleDates: resolved.staleScheduleDates,
        pageUrl: ART_MURMUR_FIRST_FRIDAY_URL,
      });
    })
    .filter(Boolean);
  return {
    events,
    ignoredAnnouncementDates: resolved.ignoredAnnouncementDates,
    staleScheduleDates: resolved.staleScheduleDates,
    status: events.length ? 'scheduled' : 'none',
  };
}

/**
 * Tribe events API (`start_date` / `end_date` are museum-local wall times, no offset).
 * @param {object | null | undefined} payload
 * @param {{ now?: number, timeZone?: string }} [opts]
 */
export function eventsFromMcdTribePayload(payload, opts = {}) {
  const timeZone = String(opts.timeZone || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
  const rows = Array.isArray(payload?.events) ? payload.events : [];
  /** @type {object[]} */
  const events = [];
  for (const row of rows) {
    const title = String(row?.title || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/free first thursdays?/i.test(title)) continue;
    const start = String(row?.start_date || '');
    const m = start.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) continue;
    const day = m[1];
    if (!isFirstWeekdayYmd(day, THURSDAY)) continue;
    const hours = Number(m[2]);
    const minutes = Number(m[3]);
    const endM = String(row?.end_date || '').match(/^[0-9-]+[ T](\d{2}):(\d{2})/);
    const startIso = wallIso(day, hours, minutes, timeZone);
    if (!startIso || Date.parse(startIso) <= now - GRACE_MS) continue;
    const venue = row?.venue && typeof row.venue === 'object' ? row.venue : {};
    const address = [venue.address, venue.city].filter(Boolean).join(', ');
    const url = allowEventUrl(String(row?.url || ''), MCD_HOME_URL);
    const built = buildEvent({
      series: 'sf-mcd',
      ymd: day,
      hours,
      minutes,
      endHours: endM ? Number(endM[1]) : 17,
      endMinutes: endM ? Number(endM[2]) : 0,
      timeZone,
      title: 'Free First Thursdays — Museum of Craft and Design',
      venue: String(venue.venue || 'Museum of Craft and Design'),
      city: /oakland/i.test(String(venue.city || '')) ? 'Oakland' : 'San Francisco',
      url,
      location: address
        ? `${venue.venue || 'Museum of Craft and Design'}, ${address}`
        : 'Museum of Craft and Design, 2569 3rd St, San Francisco, CA',
      description:
        'Free admission on the first Thursday of the month at the Museum of Craft and Design (2569 3rd St, San Francisco). No ticket required.',
      dateSource: 'tribe_api',
      clockSource: 'tribe_api',
      ignoredAnnouncementDates: [],
      staleScheduleDates: [],
      pageUrl: MCD_HOME_URL,
    });
    if (built) events.push(built);
  }
  events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return events.slice(0, MAX_OCCURRENCES);
}

/**
 * @param {object[]} apiEvents
 * @param {{ events: object[], ignoredAnnouncementDates: string[], staleScheduleDates: string[] }} htmlParsed
 */
function mergeMcdEvents(apiEvents, htmlParsed) {
  if (!apiEvents.length) return htmlParsed.events;
  /** @type {Map<string, object>} */
  const htmlByDay = new Map(
    htmlParsed.events.map((ev) => [String(ev?.raw?.date || ''), ev]),
  );
  /** @type {object[]} */
  const out = [];
  const seen = new Set();
  for (const api of apiEvents) {
    const day = String(api?.raw?.date || '');
    const htmlEv = htmlByDay.get(day);
    out.push({
      ...api,
      raw: {
        ...(api.raw || {}),
        ignoredAnnouncementDates: htmlParsed.ignoredAnnouncementDates,
        staleScheduleDates: htmlParsed.staleScheduleDates,
        dateSource: 'tribe_api',
        htmlDateSource: htmlEv?.raw?.dateSource || null,
      },
    });
    seen.add(day);
  }
  for (const ev of htmlParsed.events) {
    const day = String(ev?.raw?.date || '');
    if (seen.has(day)) continue;
    out.push(ev);
    seen.add(day);
  }
  out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return out.slice(0, MAX_OCCURRENCES);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function cacheMs(env = process.env) {
  const n = Number(env.FIRST_THURSDAYS_EVENTS_CACHE_MS);
  if (Number.isFinite(n) && n >= 60_000) return Math.min(n, 7 * 24 * 60 * 60 * 1000);
  return DEFAULT_CACHE_MS;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function readCache(env = process.env) {
  try {
    const raw = await readFile(firstThursdaysEventsCachePath(env), 'utf8');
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
  const p = firstThursdaysEventsCachePath(env);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {string} url
 */
async function fetchText(url) {
  const safe = await assertPublicHttpUrl(url);
  const response = await fetch(safe, {
    headers: {
      Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      'User-Agent': UA,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response.text();
}

/**
 * @param {string} startYmd
 */
function mcdTribeUrl(startYmd) {
  const u = new URL(MCD_TRIBE_EVENTS_URL);
  u.searchParams.set('search', 'Free First Thursdays');
  u.searchParams.set('per_page', '5');
  u.searchParams.set('start_date', startYmd);
  return u.toString();
}

/**
 * @param {object[]} events
 * @param {number} now
 */
function withinHorizon(events, now) {
  const horizonMs = HORIZON_DAYS * 24 * 60 * 60 * 1000;
  return events.filter((ev) => {
    const ms = Date.parse(String(ev?.start || ''));
    return Number.isFinite(ms) && ms > now - GRACE_MS && ms < now + horizonMs;
  });
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ forceRefresh?: boolean, now?: number }} [opts]
 */
export async function fetchFirstThursdayEvents(env = process.env, opts = {}) {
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
        pageUrl: MCD_HOME_URL,
        sources: cache.sources || null,
        notes: cache.notes || [],
        error: null,
      };
    }
  }

  const timeZone = String(env.WEATHER_TIME_ZONE || 'America/Los_Angeles').trim() || 'America/Los_Angeles';
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
  const today = localParts(now, timeZone).ymd;

  /** @type {Record<string, { ok: boolean, url: string, error: string | null, status?: string }>} */
  const sources = {
    sfMcd: { ok: false, url: MCD_HOME_URL, error: null },
    sfMcdVisit: { ok: false, url: MCD_VISIT_URL, error: null },
    sfMcdTribe: { ok: false, url: MCD_TRIBE_EVENTS_URL, error: null },
    oaklandFirstFridays: { ok: false, url: OAKLAND_FIRST_FRIDAYS_URL, error: null, status: 'none' },
    artMurmur: { ok: false, url: ART_MURMUR_FIRST_FRIDAY_URL, error: null },
  };

  const load = async (key, url) => {
    try {
      const text = await fetchText(url);
      sources[key].ok = true;
      return text;
    } catch (e) {
      sources[key].error = String(e?.message || e);
      return '';
    }
  };

  const [home, visit, oak, murmur, tribeRaw] = await Promise.all([
    load('sfMcd', MCD_HOME_URL),
    load('sfMcdVisit', MCD_VISIT_URL),
    load('oaklandFirstFridays', OAKLAND_FIRST_FRIDAYS_URL),
    load('artMurmur', ART_MURMUR_FIRST_FRIDAY_URL),
    load('sfMcdTribe', mcdTribeUrl(today)),
  ]);

  const anyOk = Object.values(sources).some((s) => s.ok);
  if (!anyOk) {
    if (cache?.events?.length) {
      return {
        ok: true,
        events: cache.events,
        fromCache: true,
        stale: true,
        cachedAt: cache.cachedAt,
        count: cache.events.length,
        pageUrl: MCD_HOME_URL,
        sources,
        notes: cache.notes || [],
        error: 'fetch_failed',
      };
    }
    return {
      ok: false,
      events: [],
      fromCache: false,
      stale: false,
      cachedAt: null,
      count: 0,
      pageUrl: MCD_HOME_URL,
      sources,
      notes: [],
      error: 'fetch_failed',
    };
  }

  const mcdHtml = [home, visit].filter(Boolean).join('\n');
  const mcdParsed = mcdHtml
    ? parseMcdFirstThursdaysHtml(mcdHtml, { now, timeZone })
    : { events: [], ignoredAnnouncementDates: [], staleScheduleDates: [] };

  /** @type {object[]} */
  let apiEvents = [];
  if (tribeRaw) {
    try {
      apiEvents = eventsFromMcdTribePayload(JSON.parse(tribeRaw), { now, timeZone });
    } catch (e) {
      sources.sfMcdTribe.ok = false;
      sources.sfMcdTribe.error = `parse_${String(e?.message || e)}`;
    }
  }

  const oakParsed = oak
    ? parseOaklandFirstFridaysHtml(oak, { now, timeZone })
    : { events: [], status: 'none', ignoredAnnouncementDates: [], staleScheduleDates: [] };
  sources.oaklandFirstFridays.status = oakParsed.status || 'none';

  const murmurParsed = murmur
    ? parseArtMurmurFirstFridayHtml(murmur, { now, timeZone })
    : { events: [] };

  const events = withinHorizon(
    [
      ...mergeMcdEvents(apiEvents, mcdParsed),
      ...oakParsed.events,
      ...murmurParsed.events,
    ],
    now,
  );

  /** @type {string[]} */
  const notes = [];
  if (oakParsed.status === 'tbd') {
    notes.push(
      'Oakland First Fridays (Telegraph street festival) lists its next date as TBD, so no dated street-festival event is emitted.',
    );
  }
  notes.push(
    'Berkeley Art Museum Free First Thursdays is a separate series and is not included.',
  );

  const cachedAt = new Date().toISOString();
  const payload = {
    cachedAt,
    pageUrl: MCD_HOME_URL,
    count: events.length,
    events,
    sources,
    notes,
  };
  await writeCache(payload, env);

  return {
    ok: true,
    events,
    fromCache: false,
    stale: false,
    cachedAt,
    count: events.length,
    pageUrl: MCD_HOME_URL,
    sources,
    notes,
    error: null,
  };
}

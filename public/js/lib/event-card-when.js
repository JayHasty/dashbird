/**
 * When-line for an events-finder card.
 * Start-only matches the existing card format. A real end clock time
 * (endsAt, endDate, or end) is included when the event has one.
 * Date-only ends are not turned into a clock time.
 */

/** @type {Intl.DateTimeFormatOptions} */
const START_FORMAT = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
};

const END_KEYS = ['end', 'endsAt', 'endDate'];

/**
 * @param {unknown} value
 * @returns {number}
 */
function parseWhen(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    if (value > 1e12) return value;
    if (value > 1e9) return value * 1000;
    return NaN;
  }
  const s = String(value ?? '').trim();
  if (!s) return NaN;
  if (/^\d{13}$/.test(s)) return Number(s);
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * True when the value includes a clock time, not a bare calendar date.
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasClockTime(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (typeof value === 'number') return Number.isFinite(parseWhen(value));
  const s = String(value ?? '').trim();
  if (!s) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  if (/^\d{10}$/.test(s) || /^\d{13}$/.test(s)) return true;
  return /(?:T|\s)\d{1,2}:\d{2}/.test(s);
}

/**
 * @param {unknown} iso
 * @param {{ locale?: string, timeZone?: string }} [opts]
 * @returns {string}
 */
export function formatEventStart(iso, opts = {}) {
  if (iso == null || iso === '') return 'Date TBD';
  const ms = parseWhen(iso);
  if (!Number.isFinite(ms)) return 'Date TBD';
  try {
    /** @type {Intl.DateTimeFormatOptions} */
    const options = { ...START_FORMAT };
    if (opts.timeZone) options.timeZone = opts.timeZone;
    return new Date(ms).toLocaleString(opts.locale, options);
  } catch {
    return String(iso);
  }
}

/**
 * @param {object | null | undefined} ev
 * @returns {unknown}
 */
function pickEndRaw(ev) {
  if (!ev || typeof ev !== 'object') return null;
  for (const key of END_KEYS) {
    const value = /** @type {Record<string, unknown>} */ (ev)[key];
    if (hasClockTime(value)) return value;
  }
  return null;
}

/**
 * @param {Date} date
 * @param {string | undefined} timeZone
 * @returns {string}
 */
function calendarDay(date, timeZone) {
  /** @type {Intl.DateTimeFormatOptions} */
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat('en-CA', options).format(date);
}

/**
 * @param {Date} date
 * @param {string | undefined} locale
 * @param {string | undefined} timeZone
 */
function dateTimeParts(date, locale, timeZone) {
  /** @type {Intl.DateTimeFormatOptions} */
  const options = { ...START_FORMAT };
  if (timeZone) options.timeZone = timeZone;
  const parts = new Intl.DateTimeFormat(locale, options).formatToParts(date);
  /** @param {Intl.DateTimeFormatPartTypes} type */
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return {
    hour: get('hour'),
    minute: get('minute'),
    dayPeriod: get('dayPeriod'),
  };
}

/**
 * @param {{ hour: string, minute: string, dayPeriod: string }} parts
 * @param {boolean} includePeriod
 */
function formatClock(parts, includePeriod) {
  const clock = `${parts.hour}:${parts.minute}`;
  if (includePeriod && parts.dayPeriod) return `${clock} ${parts.dayPeriod}`;
  return clock;
}

/**
 * Same-day range, e.g. "7:00–9:30 PM" or "10:00 AM–1:00 PM".
 * @param {{ hour: string, minute: string, dayPeriod: string }} startParts
 * @param {{ hour: string, minute: string, dayPeriod: string }} endParts
 */
function sameDayTimeRange(startParts, endParts) {
  const startPeriod = startParts.dayPeriod;
  const endPeriod = endParts.dayPeriod;
  const samePeriod = startPeriod && endPeriod
    && startPeriod.toLowerCase() === endPeriod.toLowerCase();
  if (samePeriod) {
    return `${formatClock(startParts, false)}–${formatClock(endParts, true)}`;
  }
  return `${formatClock(startParts, true)}–${formatClock(endParts, true)}`;
}

/**
 * Keep the locale date prefix and replace the start clock with a range.
 * @param {string} startLabel
 * @param {string} rangeTime
 */
function withSameDayRange(startLabel, rangeTime) {
  const match = startLabel.match(
    /^(.*?)(\d{1,2}:\d{2}(?:[\s\u202f\u00a0]*[AaPp]\.?\s?[Mm]\.?)?)\s*$/,
  );
  if (!match) return `${startLabel} – ${rangeTime}`;
  return `${match[1]}${rangeTime}`;
}

/**
 * Card when-line. Omits the end when the event has no end clock time.
 * @param {object | null | undefined} ev
 * @param {{ locale?: string, timeZone?: string }} [opts]
 * @returns {string}
 */
export function formatEventCardWhen(ev, opts = {}) {
  const startLabel = formatEventStart(ev?.start, opts);
  const endRaw = pickEndRaw(ev);
  if (endRaw == null) return startLabel;
  const startMs = parseWhen(ev?.start);
  const endMs = parseWhen(endRaw);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return startLabel;
  }
  try {
    const startDate = new Date(startMs);
    const endDate = new Date(endMs);
    const timeZone = opts.timeZone;
    const locale = opts.locale;
    if (calendarDay(startDate, timeZone) !== calendarDay(endDate, timeZone)) {
      return `${startLabel} – ${formatEventStart(endRaw, opts)}`;
    }
    const startParts = dateTimeParts(startDate, locale, timeZone);
    const endParts = dateTimeParts(endDate, locale, timeZone);
    if (
      startParts.hour === endParts.hour
      && startParts.minute === endParts.minute
      && startParts.dayPeriod.toLowerCase() === endParts.dayPeriod.toLowerCase()
    ) {
      return startLabel;
    }
    return withSameDayRange(startLabel, sameDayTimeRange(startParts, endParts));
  } catch {
    return startLabel;
  }
}

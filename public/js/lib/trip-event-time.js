/**
 * Clock times written in a trip event's source text.
 * Listing sites often store the day as midnight and leave the start and stop
 * times in the page text, for example "at 05:00 pm to 11:00 pm".
 */

const PERIOD = String.raw`([ap])\.?\s?m\.?`;
const CLOCK = String.raw`(\d{1,2})(?:(?::|\s)(\d{2}))?\s*${PERIOD}`;
const DATE_BETWEEN = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(?:\d{1,2}\s+[a-z]{3,9},?\s+\d{4}|[a-z]{3,9}\s+\d{1,2},?\s+\d{4})\s+(?:at|a las)\s+`;

const RANGE_RE = new RegExp(
  String.raw`\b${CLOCK}\s*(?:-|–|—|\bto\b|\ba\b|\bhasta\b)\s*(?:${DATE_BETWEEN})?${CLOCK}`,
  'gi',
);
const START_RE = new RegExp(
  String.raw`(?:\bat|\bstarting at|\bstarts at|\bbegins at|\bfrom|\ba las|\bdesde las|\bdesde)\s+${CLOCK}`,
  'gi',
);
const END_RE = new RegExp(
  String.raw`(?:\buntil|\btill|\bhasta(?: las)?)\s+${CLOCK}`,
  'gi',
);
const DAY_SCHEDULE_RE = new RegExp(
  String.raw`\b((?:mon|tue|wed|thu|fri|sat|sun)[a-z]*(?:\s*[–-]\s*(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)?)\s+${CLOCK}\s*(?:-|–|—|\bto\b)\s*${CLOCK}`,
  'gi',
);

/**
 * @param {unknown} value
 */
function decode(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/\\u00([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} hour
 * @param {string | undefined} minute
 * @param {string} period
 * @returns {{ minutes: number, hour: number, minute: number, period: string } | null}
 */
function clock(hour, minute, period) {
  const h = Number(hour);
  const m = minute == null || minute === '' ? 0 : Number(minute);
  if (!Number.isFinite(h) || h < 1 || h > 12 || !Number.isFinite(m) || m > 59) return null;
  const p = period.toLowerCase() === 'a' ? 'AM' : 'PM';
  const h24 = (h % 12) + (p === 'PM' ? 12 : 0);
  return { minutes: h24 * 60 + m, hour: h, minute: m, period: p };
}

/**
 * @param {{ hour: number, minute: number, period: string }} time
 * @param {boolean} includePeriod
 */
function formatClock(time, includePeriod) {
  const base = `${time.hour}:${String(time.minute).padStart(2, '0')}`;
  return includePeriod ? `${base} ${time.period}` : base;
}

/**
 * @param {{ hour: number, minute: number, period: string }} start
 * @param {{ hour: number, minute: number, period: string }} end
 */
function formatRange(start, end) {
  if (start.minutes === end.minutes) return formatClock(start, true);
  if (start.period === end.period) return `${formatClock(start, false)}–${formatClock(end, true)}`;
  return `${formatClock(start, true)}–${formatClock(end, true)}`;
}

/**
 * Venue opening hours are not the event's own start and stop.
 * @param {string} text
 * @param {number} index
 */
function isVenueHours(text, index) {
  const before = text.slice(Math.max(0, index - 70), index);
  return /\b(?:open|opens|opened|abren|abre|abierto|hours)\b[^.;]*$/i.test(before);
}

/**
 * @param {string} text
 * @param {RegExpMatchArray} match
 */
function matchIndex(match) {
  return match.index ?? 0;
}

/**
 * @param {string} day
 */
function formatDayLabel(day) {
  return day
    .replace(/\s*[–-]\s*/, '–')
    .split('–')
    .map((part) => {
      const word = part.trim();
      if (!word) return word;
      return word.slice(0, 1).toUpperCase() + word.slice(1, 3).toLowerCase();
    })
    .join('–');
}

/**
 * @param {string} text
 * @returns {string}
 */
function timesInText(text) {
  if (!text) return '';

  /** @type {string[]} */
  const schedules = [];
  DAY_SCHEDULE_RE.lastIndex = 0;
  for (const match of text.matchAll(DAY_SCHEDULE_RE)) {
    if (isVenueHours(text, matchIndex(match))) continue;
    const start = clock(match[2], match[3], match[4]);
    const end = clock(match[5], match[6], match[7]);
    if (!start || !end) continue;
    schedules.push(`${formatDayLabel(match[1])} ${formatRange(start, end)}`);
  }
  if (schedules.length > 1) return schedules.join('; ');

  RANGE_RE.lastIndex = 0;
  for (const match of text.matchAll(RANGE_RE)) {
    if (isVenueHours(text, matchIndex(match))) continue;
    const start = clock(match[1], match[2], match[3]);
    const end = clock(match[4], match[5], match[6]);
    if (!start || !end) continue;
    return formatRange(start, end);
  }

  START_RE.lastIndex = 0;
  for (const match of text.matchAll(START_RE)) {
    if (isVenueHours(text, matchIndex(match))) continue;
    const start = clock(match[1], match[2], match[3]);
    if (start) return formatClock(start, true);
  }

  END_RE.lastIndex = 0;
  for (const match of text.matchAll(END_RE)) {
    if (isVenueHours(text, matchIndex(match))) continue;
    const end = clock(match[1], match[2], match[3]);
    if (end) return `until ${formatClock(end, true)}`;
  }
  return '';
}

/**
 * Start and/or stop time stated in the event's own listing text.
 * Generated blurbs are skipped because they can describe a different event.
 * @param {object | null | undefined} ev
 * @returns {string}
 */
export function tripEventTextTime(ev) {
  if (!ev || typeof ev !== 'object') return '';
  for (const key of ['pageNotes', 'description']) {
    const found = timesInText(decode(ev[key]));
    if (found) return found;
  }
  return '';
}

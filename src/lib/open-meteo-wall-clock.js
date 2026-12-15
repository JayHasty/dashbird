/**
 * Outlook / Windows TZID names that show up in invite .ics files.
 * Intl only accepts IANA zones, so an unmapped name throws
 * `Invalid time zone specified` and used to abort a whole mailbox ingest.
 * @type {Record<string, string>}
 */
const WINDOWS_TIME_ZONES = {
  'eastern standard time': 'America/New_York',
  'us eastern standard time': 'America/New_York',
  'central standard time': 'America/Chicago',
  'canada central standard time': 'America/Regina',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
  'atlantic standard time': 'America/Halifax',
  'newfoundland standard time': 'America/St_Johns',
  'sa pacific standard time': 'America/Bogota',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'utc': 'UTC',
  'w. europe standard time': 'Europe/Berlin',
  'romance standard time': 'Europe/Paris',
  'central europe standard time': 'Europe/Budapest',
  'e. europe standard time': 'Europe/Bucharest',
  'tokyo standard time': 'Asia/Tokyo',
  'china standard time': 'Asia/Shanghai',
  'india standard time': 'Asia/Kolkata',
  'singapore standard time': 'Asia/Singapore',
  'korea standard time': 'Asia/Seoul',
  'israel standard time': 'Asia/Jerusalem',
  'aus eastern standard time': 'Australia/Sydney',
  'e. australia standard time': 'Australia/Brisbane',
  'cen. australia standard time': 'Australia/Adelaide',
  est: 'America/New_York',
  edt: 'America/New_York',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  mst: 'America/Denver',
  mdt: 'America/Denver',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
};

const IANA_IN_LABEL =
  /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?/;

/**
 * Map ICS / Outlook timezone labels onto an IANA zone Intl can use.
 * @param {string} timeZone
 * @returns {string}
 */
export function normalizeIcalTimeZone(timeZone) {
  let tz = String(timeZone || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!tz) return 'UTC';
  const mapped = WINDOWS_TIME_ZONES[tz.toLowerCase()];
  if (mapped) return mapped;
  const embedded = tz.match(IANA_IN_LABEL);
  if (embedded) return embedded[0];
  return tz;
}

/**
 * @param {string} timeZone
 * @returns {Intl.DateTimeFormat | null}
 */
function dateTimeFormatForZone(timeZone) {
  const tz = normalizeIcalTimeZone(timeZone);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }
}

/**
 * Resolve an Open-Meteo / iCal wall-clock ISO (no offset) in an IANA zone to a UTC Date.
 *
 * Open-Meteo `daily` sunrise/sunset and many TZID ICS values are wall-clock in the
 * requested timezone but omit an offset (e.g. `2026-05-14T20:11`). Using
 * `new Date(iso)` interprets that string in the *runtime default* zone in some
 * engines, so the instant can be wrong. This resolves the string to a real UTC `Date`.
 *
 * @param {string} isoLocal from Open-Meteo daily sunrise/sunset or ICS local time
 * @param {string} timeZone IANA zone (e.g. `America/Los_Angeles`) or a Windows TZID
 * @returns {Date|null}
 */
export function utcInstantFromOpenMeteoWallClock(isoLocal, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(isoLocal).trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const se = m[6] != null ? Number(m[6]) : 0;
  if (![y, mo, d, h, mi, se].every((n) => Number.isFinite(n))) return null;

  const f = dateTimeFormatForZone(timeZone);
  if (!f) return null;

  /** @param {number} utcMs */
  function partsAt(utcMs) {
    const o = {};
    for (const { type, value } of f.formatToParts(new Date(utcMs))) {
      if (type !== 'literal') o[type] = value;
    }
    return {
      y: Number(o.year),
      mo: Number(o.month),
      d: Number(o.day),
      h: Number(o.hour),
      mi: Number(o.minute),
      se: Number(o.second),
    };
  }

  /** Local wall-clock as if it were UTC (for offset arithmetic). */
  function asUtcMs(p) {
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.se);
  }

  const target = { y, mo, d, h, mi, se };
  const desiredAsUtc = asUtcMs(target);

  // Guess: treat wall clock as UTC, then correct by the zone's offset at that instant.
  // One refinement covers DST edges for almost all civil times.
  let guess = desiredAsUtc;
  for (let i = 0; i < 3; i += 1) {
    const shown = partsAt(guess);
    const shownAsUtc = asUtcMs(shown);
    const next = guess + (desiredAsUtc - shownAsUtc);
    if (next === guess) break;
    guess = next;
  }

  const finalParts = partsAt(guess);
  const closeEnough =
    finalParts.y === target.y &&
    finalParts.mo === target.mo &&
    finalParts.d === target.d &&
    finalParts.h === target.h &&
    finalParts.mi === target.mi &&
    Math.abs(finalParts.se - target.se) <= 1;
  if (!closeEnough) return null;
  return new Date(guess);
}

/**
 * Correct announcement mail that stored a sale/send day (often year-bumped)
 * instead of the festival dates already present on a sibling listing.
 * Pure: does not write the catalog. Safe to run more than once.
 */

const VIDEO_HOST_RE =
  /(?:^|\.)(?:youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com|tiktok\.com)$/i;

const PROSE_PLACE_RE =
  /\b(?:are|is|was|were|on sale|tickets|hundred|hot tub)\b/i;

/**
 * @param {string} href
 * @returns {boolean}
 */
export function isVideoHost(href) {
  try {
    const host = new URL(String(href || '')).hostname.replace(/^www\./, '').toLowerCase();
    return VIDEO_HOST_RE.test(host);
  } catch {
    return false;
  }
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function looksLikeProsePlace(value) {
  return PROSE_PLACE_RE.test(String(value || ''));
}

/**
 * @param {unknown} iso
 * @param {string} [timeZone]
 * @returns {{ y: number, m: number, d: number } | null}
 */
function localYmd(iso, timeZone = 'America/Los_Angeles') {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  if (![y, m, d].every(Number.isFinite)) return null;
  return { y, m, d };
}

/**
 * Shortest distance between two month/days, ignoring year.
 * @param {{ m: number, d: number }} a
 * @param {{ m: number, d: number }} b
 */
function monthDayDistance(a, b) {
  const da = Date.UTC(2020, a.m - 1, a.d);
  const db = Date.UTC(2020, b.m - 1, b.d);
  const forward = Math.abs(da - db) / 86400000;
  return Math.min(forward, 366 - forward);
}

/**
 * "Announcing Bonobofest 2027" and "Bonobofest 2027 tickets are live!" share a key.
 * @param {unknown} title
 * @returns {string | null}
 */
export function festivalEditionKey(title) {
  const stripped = String(title || '')
    .replace(/^(?:re|fwd):\s*/i, '')
    .replace(/^(?:announcing|introducing)\s+/i, '')
    .trim();
  const match = stripped.match(
    /\b([A-Za-z][\w'’+-]*(?:\s+[A-Za-z][\w'’+-]*){0,4}\s+20\d{2})\b/,
  );
  if (!match) return null;
  const key = match[1].toLowerCase().replace(/\s+/g, ' ').trim();
  if (key.split(' ').length < 2) return null;
  return key;
}

/**
 * Place sitting next to a festival date line.
 * "…2027 Saratoga Springs · Upper Lake, CA"
 * "2027 · May 28–31 · Saratoga Springs Retreat Center, Upper Lake"
 * @param {unknown} text
 * @returns {{ venue: string, city: string } | null}
 */
export function placeBesideFestivalDate(text) {
  const raw = String(text || '').replace(/\s+/g, ' ');
  const city = String.raw`([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)*)`;
  const patterns = [
    new RegExp(
      String.raw`\b20\d{2}\s*[·•|]\s*(?:[A-Z][a-z]+\s+\d{1,2}\s*[–-]\s*\d{1,2}\s*[·•|]\s*)([A-Z][^,·•|]{2,80}?),\s*${city}(?:,\s*([A-Z]{2}))?(?=\s|$|\*)`,
    ),
    new RegExp(
      String.raw`\b20\d{2}\s+([A-Z][^·•|]{2,70}?)\s*[·•|]\s*${city}(?:,\s*([A-Z]{2}))?(?=\s|$|\*)`,
    ),
  ];
  for (const re of patterns) {
    const match = raw.match(re);
    if (!match) continue;
    const venue = String(match[1] || '').replace(/\s+/g, ' ').trim();
    const cityCore = String(match[2] || '').replace(/\s+/g, ' ').trim();
    if (!venue || !cityCore) continue;
    if (looksLikeProsePlace(venue) || looksLikeProsePlace(cityCore)) continue;
    const city = match[3] ? `${cityCore}, ${match[3]}` : cityCore;
    return { venue, city };
  }
  return null;
}

/**
 * @param {object} ev
 * @returns {string}
 */
function preferredEventPage(ev) {
  const pool = [
    ...(Array.isArray(ev?.raw?.followUrls) ? ev.raw.followUrls : []),
    ...(Array.isArray(ev?.raw?.urls) ? ev.raw.urls : []),
    ev?.url,
  ];
  /** @type {{ href: string, score: number }[]} */
  const scored = [];
  const seen = new Set();
  for (const raw of pool) {
    const href = String(raw || '').trim();
    if (!href || href.includes('mail.google.com') || isVideoHost(href)) continue;
    const key = href.split('#')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    let score = 10;
    try {
      const url = new URL(href);
      const host = url.hostname.replace(/^www\./, '').toLowerCase();
      const path = url.pathname || '/';
      if (host === 'bonobofest.com' || host.endsWith('.bonobofest.com')) {
        score = /\/tickets/i.test(path) ? 100 : 90;
      } else if (host === 'partiq.co' || host.endsWith('.partiq.co')) {
        score = /\/party\//i.test(path) ? 96 : 30;
      } else if (host === 'mailchi.mp' || host.includes('list-manage.com')) {
        score = 4;
      } else if (path === '/' || path === '') {
        score = 18;
      } else {
        score = 40;
      }
    } catch {
      continue;
    }
    scored.push({ href: key, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.href || '';
}

/**
 * Announcement / video card whose start is the mail day or a sale day near it.
 * @param {object} ev
 */
function isWeakAnnouncement(ev) {
  const title = String(ev?.title || ev?.raw?.subject || '').trim();
  const announcing = /^announcing\b/i.test(title);
  const video = isVideoHost(ev?.url);
  if (!announcing && !video) return false;
  const start = localYmd(ev?.start);
  const sent = localYmd(ev?.raw?.date);
  const endMs = Date.parse(String(ev?.end || ''));
  const hasRange = Number.isFinite(endMs) && start && Date.parse(String(ev.start)) < endMs;
  if (hasRange && start && sent) {
    const near = monthDayDistance(start, sent) <= 21 && Math.abs(start.y - sent.y) <= 1;
    if (!near) return false;
  }
  return true;
}

/**
 * @param {object} ev
 */
function isStrongEdition(ev) {
  const startMs = Date.parse(String(ev?.start || ''));
  const endMs = Date.parse(String(ev?.end || ''));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
  if (endMs - startMs < 20 * 60 * 60 * 1000) return false;
  if (/^announcing\b/i.test(String(ev?.title || '')) && isVideoHost(ev?.url)) return false;
  return true;
}

/**
 * Place line that includes the town. City is left alone: these rows often
 * have no coordinates, and the feed keeps them under the Unknown city filter.
 * @param {{ venue: string, city: string } | null} place
 * @returns {string | null}
 */
function formatPlaceLine(place) {
  if (!place?.venue) return null;
  const town = String(place.city || '').split(',')[0].trim();
  if (town && !place.venue.toLowerCase().includes(town.toLowerCase())) {
    return `${place.venue}, ${place.city}`;
  }
  return place.venue;
}

/**
 * @param {object} ev
 * @returns {object}
 */
function cleanProsePlace(ev) {
  const place = placeBesideFestivalDate(
    `${ev?.raw?.snippet || ''} ${ev?.raw?.subject || ''} ${ev?.title || ''}`,
  );
  const line = formatPlaceLine(place);
  if (!line) return ev;
  const venueBad = !ev?.venue || looksLikeProsePlace(ev.venue);
  if (!venueBad) return ev;
  return {
    ...ev,
    venue: line,
    location: line,
  };
}

/**
 * @param {object[] | null | undefined} events
 * @returns {object[]}
 */
export function repairAnnouncementEventDates(events) {
  const list = Array.isArray(events) ? events : [];
  /** @type {Map<string, object>} */
  const strong = new Map();
  for (const ev of list) {
    const key = festivalEditionKey(ev?.title) || festivalEditionKey(ev?.raw?.subject);
    if (!key || !isStrongEdition(ev)) continue;
    const prev = strong.get(key);
    if (!prev) {
      strong.set(key, ev);
      continue;
    }
    const prevPlace = placeBesideFestivalDate(prev?.raw?.snippet);
    const nextPlace = placeBesideFestivalDate(ev?.raw?.snippet);
    if (!prevPlace && nextPlace) strong.set(key, ev);
  }

  return list.map((ev) => {
    if (!ev || typeof ev !== 'object') return ev;
    const key = festivalEditionKey(ev?.title) || festivalEditionKey(ev?.raw?.subject);
    const donor = key ? strong.get(key) : null;
    let next = ev;
    if (donor && donor !== ev && isWeakAnnouncement(ev)) {
      const place =
        placeBesideFestivalDate(`${donor.raw?.snippet || ''} ${donor.raw?.subject || ''}`)
        || placeBesideFestivalDate(ev.raw?.snippet);
      const venue =
        formatPlaceLine(place)
        || (!looksLikeProsePlace(donor.venue) && donor.venue !== ev.venue ? donor.venue : null)
        || (!looksLikeProsePlace(ev.venue) ? ev.venue : null)
        || null;
      const page = isVideoHost(ev.url)
        ? (preferredEventPage(ev) || preferredEventPage(donor) || ev.url)
        : ev.url;
      const already =
        ev.start === donor.start
        && ev.end === donor.end
        && ev.url === page
        && ev.venue === venue;
      if (!already) {
        next = {
          ...ev,
          start: donor.start,
          end: donor.end,
          venue,
          location: venue || ev.location || null,
          url: page || ev.url,
          raw: {
            ...(ev.raw || {}),
            repairedFrom: 'edition_sibling',
            previousStart: ev.raw?.previousStart || ev.start,
            previousUrl: ev.raw?.previousUrl || ev.url,
          },
        };
      }
    }
    return cleanProsePlace(next);
  });
}

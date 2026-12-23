/**
 * For one trip: find the event sites people use there, then list events
 * inside the drawn areas and the travel dates.
 * Sites are kept after the trip. Events are not.
 */
import { randomUUID } from 'node:crypto';
import { searchWeb } from './events-finder-event-url.js';
import { fetchHtml, parsePublicEventHtml } from './events-finder-public-pages.js';
import { openRouterChatJson } from './openrouter-chat-json.js';
import { airbnbCategoryEvents, airbnbExperiencesSearchUrl } from './trip-airbnb.js';
import { looksLikePublicHttpUrl } from './public-http-url.js';
import { discoverNewAreasForTrip, detectPolygonTowns } from './trip-city-memory.js';
import { geocodeNearTrip, searchTripInstagram } from './trip-instagram.js';
import {
  eventbriteSlugFromGeo,
  eventInsidePolygons,
  eventOverlapsWindow,
  slugPart,
} from './trip-geo.js';
import { loadTrips, tripEventMatchesSkip, updateTrips } from './trips-store.js';

const SKIP_HOSTS = new Set([
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'youtu.be',
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'yahoo.com',
  'wikipedia.org',
  'reddit.com',
  'tiktok.com',
  'linkedin.com',
  'pinterest.com',
]);

const KNOWN_HOSTS = [
  ['eventbrite.com', 'Eventbrite'],
  ['meetup.com', 'Meetup'],
  ['luma.com', 'Luma'],
  ['lu.ma', 'Luma'],
  ['ra.co', 'Resident Advisor'],
  ['dice.fm', 'DICE'],
  ['timeout.com', 'Time Out'],
  ['allevents.in', 'AllEvents'],
  ['feverup.com', 'Fever'],
  ['songkick.com', 'Songkick'],
  ['bandsintown.com', 'Bandsintown'],
  ['partiful.com', 'Partiful'],
  ['residentadvisor.net', 'Resident Advisor'],
];

/**
 * @param {string} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * @param {string} host
 * @returns {boolean}
 */
function skippedHost(host) {
  if (!host) return true;
  if (SKIP_HOSTS.has(host)) return true;
  for (const blocked of SKIP_HOSTS) {
    if (host === blocked || host.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

/**
 * @param {string} url
 * @returns {boolean}
 */
function acceptableUrl(url) {
  if (!looksLikePublicHttpUrl(url)) return false;
  return !skippedHost(hostOf(url));
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} patch
 */
async function patchTrip(id, patch) {
  await updateTrips((state) => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) return;
    Object.assign(trip, patch, { updatedAt: new Date().toISOString() });
  });
}

/**
 * @param {string} place
 * @param {string | null} city
 */
async function discoverPlatforms(place, city) {
  const where = city || place;
  const queries = [
    `best websites to find local events in ${where}`,
    `${where} events calendar eventbrite meetup`,
    `${where} concerts festivals nightlife listings`,
  ];
  /** @type {Array<{ url: string, title: string }>} */
  const hits = [];
  for (const q of queries) {
    try {
      const found = await searchWeb(q);
      for (const hit of (found || []).slice(0, 8)) {
        if (!hit?.url || !acceptableUrl(hit.url)) continue;
        if (hits.some((h) => h.url === hit.url)) continue;
        hits.push({ url: String(hit.url), title: String(hit.title || '').slice(0, 140) });
      }
    } catch {
      /* one search engine failing should not stop the trip */
    }
  }

  /** @type {Map<string, { name: string, url: string, why: string }>} */
  const byHost = new Map();

  /**
   * @param {string} name
   * @param {string} url
   * @param {string} why
   */
  const add = (name, url, why) => {
    if (!acceptableUrl(url)) return;
    const host = hostOf(url);
    if (!host || byHost.has(host)) return;
    byHost.set(host, {
      name: String(name || host).slice(0, 80),
      url: url.slice(0, 400),
      why: String(why || '').slice(0, 240),
    });
  };

  for (const hit of hits) {
    const host = hostOf(hit.url);
    const known = KNOWN_HOSTS.find(([h]) => host === h || host.endsWith(`.${h}`));
    if (known) add(known[1], hit.url, 'Shows up when people look for events here.');
  }

  const snippet = hits
    .slice(0, 18)
    .map((h, i) => `${i + 1}. ${h.title}\n${h.url}`)
    .join('\n');

  if (snippet) {
    const ai = await openRouterChatJson(
      process.env,
      [
        {
          role: 'system',
          content: `You pick the websites people actually use to find things to do in a place.
Prefer event listing sites, city calendars, and local guides. Skip news articles, hotels, and social networks.
Reply JSON only:
{"platforms":[{"name":"Site","url":"https://...","why":"one short sentence"}]}
Use only URLs from the list. At most 8.`,
        },
        {
          role: 'user',
          content: `Place: ${place}\n\nPages:\n${snippet}`,
        },
      ],
      { xTitle: 'dashbird-trip-platforms', maxTokens: 900, timeoutMs: 60_000 },
    );
    const rows = ai.ok && Array.isArray(ai.parsed?.platforms) ? ai.parsed.platforms : [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      add(row.name, row.url, row.why);
    }
  }

  return [...byHost.values()].slice(0, 8);
}

/**
 * @param {object} trip
 * @param {{ name: string, url: string }} platform
 * @param {string[]} [areaTowns]
 * @returns {Promise<string[]>}
 */
async function pagesForPlatform(trip, platform, areaTowns = []) {
  /** @type {string[]} */
  const urls = [];
  const host = hostOf(platform.url);
  const push = (url) => {
    if (!acceptableUrl(url)) return;
    // Spanish copies of the same listing repeat each event under a translated title.
    if (/\/es\/(?:eventos|events)\//i.test(url)) return;
    if (urls.includes(url)) return;
    urls.push(url);
  };

  const towns = [...new Set([
    trip.city,
    ...(Array.isArray(areaTowns) ? areaTowns : []),
  ].map((t) => String(t || '').trim()).filter(Boolean))];

  if (host === 'eventbrite.com' || host.endsWith('.eventbrite.com')) {
    const primarySlug = eventbriteSlugFromGeo(trip);
    const tail = primarySlug && primarySlug.includes('--') ? primarySlug.split('--')[0] : '';
    const slugs = [];
    if (primarySlug) slugs.push(primarySlug);
    for (const town of towns) {
      const townSlug = slugPart(town);
      if (!townSlug) continue;
      const full = tail ? `${tail}--${townSlug}` : townSlug;
      if (!slugs.includes(full)) slugs.push(full);
    }
    for (const slug of slugs.slice(0, 8)) {
      push(`https://www.eventbrite.com/d/${slug}/events/`);
    }
    if (primarySlug) {
      for (const cat of ['music', 'arts', 'food-and-drink', 'community']) {
        push(`https://www.eventbrite.com/b/${primarySlug}/${cat}/`);
      }
    }
  }
  push(platform.url);

  const searchTowns = towns.length ? towns.slice(0, 6) : [trip.city || trip.place];
  for (const town of searchTowns) {
    try {
      const hits = await searchWeb(`${platform.name} events ${town}`);
      for (const hit of hits || []) {
        if (hostOf(hit.url) !== host && !hostOf(hit.url).endsWith(`.${host}`)) continue;
        push(hit.url);
        if (urls.length >= 6) break;
      }
    } catch {
      /* listing URL alone is still worth fetching */
    }
    if (urls.length >= 6) break;
  }
  const cap = host.includes('eventbrite') ? 8 : Math.min(4, 2 + Math.max(0, towns.length - 1));
  return urls.slice(0, cap);
}

/**
 * @param {object} ev
 * @param {string} source
 * @param {string} pageUrl
 * @returns {object | null}
 */
/**
 * Trip is in-person only. Drop online events before date or map checks.
 * @param {object} ev
 */
function isOnlineEvent(ev) {
  if (ev?.online || ev?.isOnline) return true;
  const mode = String(ev?.attendanceMode || ev?.eventAttendanceMode || '');
  if (/online|virtual/i.test(mode)) return true;
  const where = `${ev?.venue || ''} ${ev?.location || ''}`.trim();
  return /^(online|virtual|zoom|livestream|live stream)(\s+event)?$/i.test(where);
}

/**
 * @param {string} value
 */
function decodeText(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {object | null | undefined} ev
 * @returns {string | null}
 */
function priceLabelFrom(ev) {
  const n = Number(ev?.ticketPrice ?? ev?.price);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return 'Free';
  const max = Number(ev?.priceMax);
  const fmt = (v) => (Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`);
  if (Number.isFinite(max) && max > n) return `${fmt(n)}–${fmt(max)}`;
  return fmt(n);
}

const PAGE_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * @param {string} html
 * @param {string} name
 */
function metaImage(html, name) {
  const tag = String(html || '').match(
    new RegExp(`<meta\\b[^>]*(?:property|name)=["']${name}(?::secure_url)?["'][^>]*>`, 'i'),
  );
  if (tag) {
    const content = tag[0].match(/\bcontent=["']([^"']+)["']/i);
    if (content) return decodeText(content[1]);
  }
  const swapped = String(html || '').match(
    new RegExp(`<meta\\b[^>]*\\bcontent=["']([^"']+)["'][^>]*(?:property|name)=["']${name}`, 'i'),
  );
  return swapped ? decodeText(swapped[1]) : '';
}

/**
 * Eventbrite wraps the real flyer in /_next/image?url=
 * @param {string} url
 */
function unwrapImageUrl(url) {
  const raw = decodeText(String(url || '')).replace(/\\\//g, '/').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.pathname.includes('/_next/image')) {
      const inner = parsed.searchParams.get('url');
      if (inner && /^https?:\/\//i.test(inner)) return inner;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    return '';
  }
  return '';
}

/**
 * @param {string} url
 */
function usableEventImage(url) {
  const href = unwrapImageUrl(url);
  if (!/^https?:\/\//i.test(href)) return '';
  if (href.length > 1000) return '';
  const lower = href.toLowerCase();
  if (/\.svg(\?|$)/.test(lower)) return '';
  if (/allevents\.in\/transup|\/logo|favicon|sprite/.test(lower)) return '';
  return href;
}

/**
 * Photo from the event page itself: the listing's image, then the share image.
 * @param {string} html
 */
function imageFromEventHtml(html) {
  const page = String(html || '');
  /** @type {string[]} */
  const found = [];
  for (const match of page.matchAll(/"image"\s*:\s*("(?:\\.|[^"\\])*"|\[)/g)) {
    const token = match[1];
    if (token === '[') {
      const list = page.slice(match.index, match.index + 800);
      for (const item of list.matchAll(/"(https?:\\?\/\\?\/[^"]+)"/g)) {
        found.push(item[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/'));
      }
      continue;
    }
    found.push(token.slice(1, -1).replace(/\\u0026/g, '&').replace(/\\\//g, '/'));
  }
  found.push(metaImage(page, 'og:image'), metaImage(page, 'twitter:image'));
  for (const match of page.matchAll(/"url"\s*:\s*"(https?:\\?\/\\?\/[^"]+\.(?:jpe?g|png|webp)[^"]*)"/gi)) {
    found.push(match[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/'));
  }
  for (const candidate of found) {
    const image = usableEventImage(candidate);
    if (image) return image;
  }
  return '';
}

/**
 * @param {string} url
 */
async function fetchEventPage(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 12_000);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      headers: {
        'user-agent': PAGE_UA,
        accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(t);
  }
}

/**
 * Open each event's own page and copy its photo onto the card.
 * @param {object[]} events
 */
async function attachMissingImages(events) {
  const need = (events || []).filter((ev) => ev && !ev.airbnb && !ev.imageUrl && /^https?:\/\//i.test(ev.url || ''));
  const queue = [...need];
  async function worker() {
    while (queue.length) {
      const ev = queue.shift();
      if (!ev) break;
      const html = await fetchEventPage(ev.url);
      const image = imageFromEventHtml(html);
      if (image) ev.imageUrl = image;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
}

/**
 * Share text from the event page. Prefer the page's own summary over a generic listing line.
 * @param {string} html
 * @param {string} title
 */
function descriptionFromHtml(html, title) {
  const page = String(html || '');
  const tag = page.match(/<meta\b[^>]*property=["']og:description["'][^>]*>/i)
    || page.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:description["']/i);
  /** @type {string[]} */
  const found = [];
  if (tag) {
    const content = tag[0].match(/\bcontent=["']([^"']+)["']/i) || tag;
    const text = decodeText(content[1] || '');
    if (text) found.push(text);
  }
  for (const match of page.matchAll(/"description"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
    const text = decodeText(match[1].replace(/\\n/g, ' ').replace(/\\u0026/g, '&').replace(/\\\//g, '/'));
    if (text) found.push(text);
  }
  const titleKey = decodeText(title).toLowerCase().slice(0, 28);
  const ranked = found
    .map((text) => text.slice(0, 700))
    .filter((text) => text.length > 24)
    .filter((text) => !/find event and ticket information|inspiring people through experiences/i.test(text))
    .sort((a, b) => {
      const aHit = titleKey && a.toLowerCase().includes(titleKey.slice(0, 16)) ? 1 : 0;
      const bHit = titleKey && b.toLowerCase().includes(titleKey.slice(0, 16)) ? 1 : 0;
      if (aHit !== bHit) return bHit - aHit;
      const aSchedule = isScheduleLine(a) ? 1 : 0;
      const bSchedule = isScheduleLine(b) ? 1 : 0;
      return aSchedule - bSchedule;
    });
  return ranked[0] || '';
}

/**
 * @param {string} text
 */
function isScheduleLine(text) {
  return /\bat\b.+\bon\b.+\d{4}/i.test(String(text || ''))
    || /\bfrom\b.+\bthrough\b.+\d{4}/i.test(String(text || ''));
}

/**
 * @param {string} text
 */
function sentenceParts(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ])/)
    .map((part) => part.trim())
    .filter((part) => part.length > 12);
}

/**
 * @param {string} text
 */
function looksSpanish(text) {
  const spanish = (String(text).match(/\b(el|la|los|las|una|del|para|con|que|por)\b/gi) || []).length;
  const english = (String(text).match(/\b(the|and|with|for|from|this|your|are|is)\b/gi) || []).length;
  return spanish >= 3 && spanish > english;
}

/**
 * @param {string} text
 */
function twoEnglishSentences(text) {
  const parts = sentenceParts(text);
  if (parts.length < 2) return '';
  const blurb = `${finishSentence(parts[0])} ${finishSentence(parts[1])}`;
  if (looksSpanish(blurb) || isScheduleLine(blurb)) return '';
  if (/find event and ticket information/i.test(blurb)) return '';
  return blurb;
}

/**
 * @param {string} ymd
 */
function englishDay(ymd) {
  const match = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  const when = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return when.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * @param {string} text
 */
function finishSentence(text) {
  const trimmed = String(text || '').trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Fallback blurb when no descriptive text exists — never repeats venue, neighborhood, date, or time
 * because those are already shown in the card header.
 * @param {object} ev
 */
function fallbackBlurb(ev) {
  const price = decodeText(ev?.priceLabel || '');
  return price ? `Listed at ${price}.` : '';
}

/**
 * True when a sentence only restates schedule/location details already shown on the card.
 * @param {string} sentence
 */
function isDatePlaceFiller(sentence) {
  const s = String(sentence || '').trim();
  if (!s) return true;
  if (isScheduleLine(s)) return true;
  return /^(it\s+(is|meets|starts|runs|happens|takes place)|this\s+event\s+(is|meets|starts|runs|happens|takes place)|meets\s+at|located\s+at|open\s+(until|from)|starting\s+at|runs\s+from|doors\s+open)\b/i.test(
    s,
  );
}

/**
 * Up to two real descriptive English sentences, stripping pure date/time/venue filler.
 * @param {object} _ev
 * @param {string} notes
 */
function blurbFromNotes(_ev, notes) {
  const clean = decodeText(notes)
    .replace(/^Eventbrite\s*-\s*/i, '')
    .replace(/Find event and ticket information\.?$/i, '')
    .replace(/Get your tickets on \w+ now!?/i, '')
    .trim();
  const parts = sentenceParts(clean).filter((part) => !isDatePlaceFiller(part) && !looksSpanish(part));
  if (parts.length >= 2) {
    return `${finishSentence(parts[0])} ${finishSentence(parts[1])}`;
  }
  if (parts.length === 1 && parts[0].length > 40) {
    return finishSentence(parts[0]);
  }
  return '';
}

/**
 * Two English sentences on each card. Page text is translated when it is not already English.
 * @param {object[]} events
 */
async function fillEventBlurbs(events) {
  const list = (events || []).filter((ev) => ev && !twoEnglishSentences(ev.blurb));
  if (!list.length) return;
  const queue = list.filter((ev) => /^https?:\/\//i.test(ev.url || ''));
  async function worker() {
    while (queue.length) {
      const ev = queue.shift();
      if (!ev) break;
      const html = await fetchEventPage(ev.url);
      const description = descriptionFromHtml(html, ev.title);
      if (description) ev.pageNotes = description.slice(0, 500);
    }
  }
  if (queue.length) {
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
  }

  /** @type {object[]} */
  const ask = [];
  for (const ev of list) {
    const local = blurbFromNotes(ev, ev.pageNotes || ev.description || '');
    if (local) ev.blurb = local;
    else ask.push(ev);
  }
  if (!ask.length) return;

  const facts = ask.map((ev) => ({
    id: String(ev.id || ''),
    title: decodeText(ev.title).slice(0, 160),
    price: decodeText(ev.priceLabel || '').slice(0, 40),
    notes: decodeText(ev.pageNotes || ev.description || '').slice(0, 420),
  }));
  const ai = await openRouterChatJson(
    process.env,
    [
      {
        role: 'system',
        content: `Write 1 to 2 concise English sentences explaining what each event actually is (the vibe, music, lineup, activities, or what to expect).
Strict rules:
- Do NOT mention the date, day of the week, start or end time, venue name, street address, or neighborhood — those are already displayed on the card.
- Use only the facts given. Translate Spanish into English. Do not invent performers, prices, or details.
Reply JSON only: {"items":[{"id":"...","blurb":"Sentence one. Sentence two."}]}`,
      },
      { role: 'user', content: JSON.stringify({ events: facts }) },
    ],
    { xTitle: 'dashbird-trip-blurbs', maxTokens: 2200, timeoutMs: 70_000 },
  );
  const items = ai.ok && Array.isArray(ai.parsed?.items) ? ai.parsed.items : [];
  /** @type {Map<string, string>} */
  const byId = new Map(items.map((row) => [String(row?.id || ''), String(row?.blurb || '')]));
  for (const ev of ask) {
    const raw = decodeText(byId.get(String(ev.id)) || '');
    const parts = sentenceParts(raw).filter((part) => !isDatePlaceFiller(part) && !looksSpanish(part));
    ev.blurb = parts.length
      ? parts.slice(0, 2).map(finishSentence).join(' ')
      : fallbackBlurb(ev);
  }
}

/**
 * Fill English blurbs on events already saved for a trip.
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function fillTripEventBlurbs(id, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  const copies = (trip.events || []).map((ev) => ({ ...ev }));
  await fillEventBlurbs(copies);
  /** @type {Map<string, { blurb: string, description: string | null }>} */
  const blurbs = new Map();
  for (const ev of copies) {
    if (ev?.id && ev.blurb) blurbs.set(ev.id, { blurb: ev.blurb, description: ev.description || null });
  }
  let filled = 0;
  await updateTrips((next) => {
    const row = next.trips.find((t) => t.id === id);
    if (!row) return;
    for (const ev of row.events || []) {
      const nextBlurb = blurbs.get(ev.id);
      if (!nextBlurb?.blurb || ev.blurb === nextBlurb.blurb) continue;
      ev.blurb = nextBlurb.blurb;
      if (!ev.description && nextBlurb.description) ev.description = String(nextBlurb.description).slice(0, 500);
      filled += 1;
    }
  }, env);
  return { ok: true, filled, total: copies.length };
}

function slimEvent(ev, source, pageUrl) {
  const title = decodeText(ev?.title).slice(0, 180);
  if (title.length < 3) return null;
  if (/^(events?|things to do|calendar)$/i.test(title)) return null;
  const url = String(ev?.url || '').trim();
  if (url && pageUrl && url.replace(/\/+$/, '') === pageUrl.replace(/\/+$/, '')) return null;
  const lat = ev?.lat == null || ev?.lat === '' ? NaN : Number(ev.lat);
  const lon = ev?.lon == null || ev?.lon === '' ? NaN : Number(ev.lon);
  const image = String(ev?.imageUrl || ev?.raw?.imageUrl || '').trim();
  const description = decodeText(ev?.description).slice(0, 500);
  return {
    id: String(ev?.id || `${source}:${randomUUID()}`).slice(0, 80),
    title,
    start: ev?.start || null,
    end: ev?.end || null,
    venue: ev?.venue ? decodeText(ev.venue).slice(0, 160) : null,
    city: ev?.city ? decodeText(ev.city).slice(0, 80) : null,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    url: /^https?:\/\//i.test(url) ? url.slice(0, 400) : null,
    source,
    online: Boolean(ev?.online || ev?.isOnline),
    isOnline: Boolean(ev?.online || ev?.isOnline),
    location: ev?.location ? decodeText(ev.location).slice(0, 160) : null,
    imageUrl: /^https?:\/\//i.test(image) ? image.slice(0, 500) : null,
    description: description || null,
    priceLabel: priceLabelFrom(ev),
  };
}

/**
 * Find event sites people use in one area drawn on the map, with the same
 * selection prompt used for the trip's original city.
 * @param {string} area
 * @param {string} region
 * @param {object} trip
 * @returns {Promise<Array<{ name: string, url: string, why: string, area: string }>>}
 */
async function discoverAreaEventSites(area, region, trip) {
  const where = region ? `${area}, ${region}` : area;
  const month = new Date(`${trip.startDate || ''}T12:00:00Z`);
  const monthLabel = Number.isNaN(month.getTime())
    ? ''
    : month.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const queries = [
    `best websites to find local events in ${where}`,
    `${where} events calendar eventbrite meetup`,
    `${where} concerts festivals nightlife listings`,
    `${area} events ${monthLabel}`.trim(),
    `${area} events calendar`,
  ];
  /** @type {Array<{ url: string, title: string }>} */
  const hits = [];
  for (const q of queries) {
    try {
      const found = await searchWeb(q);
      for (const hit of (found || []).slice(0, 10)) {
        if (!hit?.url || !acceptableUrl(hit.url)) continue;
        if (hits.some((h) => h.url === hit.url)) continue;
        hits.push({ url: String(hit.url), title: String(hit.title || '').slice(0, 140) });
      }
    } catch {
      /* one search engine failing should not stop the area */
    }
  }

  /** @type {Map<string, { name: string, url: string, why: string, area: string }>} */
  const chosen = new Map();
  const listingUrl = (url) => {
    try {
      const u = new URL(url);
      u.search = '';
      u.hash = '';
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => /^(events|eventos)$/i.test(p));
      if (idx >= 0 && parts.length > idx + 1 && !/eventbrite\.com$/i.test(u.hostname)) {
        return `${u.origin}/${parts.slice(0, idx + 1).join('/')}/`;
      }
      return u.href;
    } catch {
      return url;
    }
  };
  const add = (name, url, why) => {
    if (!acceptableUrl(url)) return;
    if (/tripadvisor\.|viator\.|lonelyplanet\.|frommers\.|wikipedia\.|travelguide\./i.test(url)) return;
    if (/\/es\/(?:eventos|events)\//i.test(url)) return;
    const siteHost = hostOf(url);
    if (/(^|\.)eventbrite\./i.test(siteHost) && siteHost !== 'eventbrite.com') return;
    if (/travel guide|things to do|tours? &/i.test(String(name || '')) && !/\bevents?\b/i.test(String(name || ''))) return;
    const originalUrl = url;
    url = listingUrl(url);
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (chosen.has(key)) return;
    let label = String(name || hostOf(url));
    try {
      if (new URL(originalUrl).pathname.replace(/\/+$/, '') !== new URL(url).pathname.replace(/\/+$/, '')) {
        label = `${area} events · ${hostOf(url)}`;
      }
    } catch {
      /* keep the given name */
    }
    chosen.set(key, {
      name: label.slice(0, 80),
      url: url.slice(0, 400),
      why: String(why || '').slice(0, 240),
      area,
    });
  };

  const areaKey = area.toLowerCase();
  const snippet = hits
    .slice(0, 24)
    .map((h, i) => `${i + 1}. ${h.title}\n${h.url}`)
    .join('\n');
  if (snippet) {
    const ai = await openRouterChatJson(
      process.env,
      [
        {
          role: 'system',
          content: `You pick the websites people actually use to find things to do in a place.
Prefer event listing sites, city calendars, and local guides. Skip news articles, hotels, and social networks.
Skip general travel guides, tour booking pages, and pages that are not about events in this area.
Reply JSON only:
{"platforms":[{"name":"Site","url":"https://...","why":"one short sentence"}]}
Use only URLs from the list. At most 8.`,
        },
        {
          role: 'user',
          content: `Place: ${where}\n\nPages:\n${snippet}`,
        },
      ],
      { xTitle: 'dashbird-trip-platforms', maxTokens: 900, timeoutMs: 60_000 },
    );
    const rows = ai.ok && Array.isArray(ai.parsed?.platforms) ? ai.parsed.platforms : [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      add(row.name, row.url, row.why);
    }
  }

  // Event pages that name this area are useful even when they are single listings.
  for (const hit of hits) {
    const text = `${hit.title} ${hit.url}`.toLowerCase();
    if (!text.includes(areaKey)) continue;
    if (!/\bevents?\b|\beventos\b|calendar|agenda|festival|concert|live music/i.test(text)) continue;
    if (/tripadvisor\.|viator\.|lonelyplanet\.|frommers\.|wikipedia\./i.test(hit.url)) continue;
    let listing = hit.url;
    try {
      const u = new URL(hit.url);
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => /^(events|eventos)$/i.test(p));
      if (idx >= 0 && parts.length > idx + 1) {
        listing = `${u.origin}/${parts.slice(0, idx + 1).join('/')}/`;
      }
    } catch {
      /* keep the hit URL */
    }
    const listingTitle = listingUrl(hit.url) !== hit.url ? `${area} events` : hit.title || `${area} events`;
    add(listingTitle, hit.url, `Lists events in ${area}.`);
  }

  /** @type {Array<{ name: string, url: string, why: string, area: string }>} */
  const live = [];
  for (const site of chosen.values()) {
    const page = await fetchHtml(site.url, 12_000);
    if (!page?.ok || !page.html) continue;
    const title = page.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    if (/page not found|not found|\b404\b/i.test(title)) continue;
    live.push(site);
    if (live.length >= 8) break;
  }
  return live;
}

/**
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function searchTripEvents(id, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  if (trip.status === 'ended') return { ok: false, error: 'That trip is already over.' };
  if (!trip.polygons?.length) return { ok: false, error: 'Draw at least one area on the map.' };

  await patchTrip(id, {
    researchStatus: 'running',
    researchError: null,
    researchMessage: `Finding event sites people use in ${trip.city || trip.place}…`,
  });

  try {
    const areaRes = await discoverNewAreasForTrip(trip, env, {
      onProgress: async (msg) => {
        await patchTrip(id, { researchMessage: msg });
      },
    }).catch(() => ({
      towns: [],
      newAreas: [],
      addedHandles: [],
      addedCalendars: [],
      memory: null,
    }));
    const cityMem = areaRes.memory;
    const areaTowns = areaRes.towns || [];

    const found = await discoverPlatforms(trip.place, trip.city);
    // Every town circled on the map besides the trip city goes through the same
    // "what event sites are popular here" lookup, including areas found earlier.
    const primaryKey = String(trip.city || trip.place || '').split(',')[0].trim().toLowerCase();
    const savedSiteText = (trip.platforms || [])
      .map((p) => `${p.name || ''} ${p.url || ''} ${p.area || ''}`.toLowerCase())
      .join('\n');
    const newAreaKeys = new Set((areaRes.newAreas || []).map((t) => String(t).toLowerCase()));
    const extraAreas = [...new Set([
      ...(areaRes.towns || []),
      ...(areaRes.newAreas || []),
    ].map((t) => String(t || '').trim()).filter(Boolean))]
      .filter((town) => town.toLowerCase() !== primaryKey)
      .filter((town) => newAreaKeys.has(town.toLowerCase()) || savedSiteText.includes(town.toLowerCase()));
    const region = cityMem?.region || trip.countryName || trip.stateAbbrev || '';
    /** @type {string[]} */
    const areaSiteNames = [];
    for (const extraTown of extraAreas) {
      await patchTrip(id, {
        researchMessage: `New map area: ${extraTown} — finding what event sites are popular in that area…`,
      });
      const extraFound = await discoverAreaEventSites(extraTown, String(region || ''), trip).catch(() => []);
      for (const p of extraFound) {
        if (found.some((x) => String(x.url).replace(/\/+$/, '').toLowerCase() === p.url.replace(/\/+$/, '').toLowerCase())) continue;
        found.push(p);
        areaSiteNames.push(p.name);
      }
      const names = extraFound.map((p) => p.name);
      await patchTrip(id, {
        researchMessage: names.length
          ? `Added ${extraTown} event sites to the list: ${names.join(', ')}. Starting the search…`
          : `Looked for event sites popular in ${extraTown}. None could be added yet.`,
      });
    }
    const slug = eventbriteSlugFromGeo(trip);
    if (slug && !found.some((p) => hostOf(p.url).includes('eventbrite'))) {
      found.unshift({
        name: 'Eventbrite',
        url: `https://www.eventbrite.com/d/${slug}/events/`,
        why: 'Public event listings for this place.',
      });
    }
    // Pre-seed saved city memory calendars (e.g. Platea PR, VIVA PR, Ticketera, plus newly discovered area sites).
    if (cityMem?.fallbackCalendars?.length) {
      for (const cal of cityMem.fallbackCalendars) {
        if (!cal?.url || (cal.priority !== 'high' && cal.priority !== 'medium')) continue;
        const h = hostOf(cal.url);
        if (!h || found.some((p) => hostOf(p.url) === h)) continue;
        found.push({
          name: cal.name || h,
          url: cal.url,
          why: cal.notes || `Saved ${cal.area || cityMem.place || 'city'} calendar.`,
        });
      }
    }
    const discovered = found.slice(0, 30).map((p) => ({
      id: randomUUID(),
      name: p.name,
      url: p.url,
      why: p.why,
      ...(p.area ? { area: p.area } : {}),
      eventCount: 0,
      lastSearchedAt: null,
    }));
    if (!discovered.some((p) => isAirbnbPlatform(p))) {
      discovered.push({
        id: randomUUID(),
        name: 'Airbnb',
        url: airbnbExperiencesSearchUrl(trip),
        why: 'One experience from each Airbnb category.',
        eventCount: 0,
        lastSearchedAt: null,
      });
    }

    const previousPlatforms = (trip.platforms || []).map((p) => {
      if (p.area) return p;
      const text = `${p.name || ''} ${p.url || ''}`.toLowerCase();
      const area = extraAreas.find((town) => text.includes(town.toLowerCase()));
      return area ? { ...p, area } : p;
    }).filter((p) => {
      if (!p.area) return true;
      const name = String(p.name || '');
      const url = String(p.url || '');
      if (/travelguide\.|tripadvisor\.|viator\.|lonelyplanet\.|frommers\./i.test(url)) return false;
      if (/travel guide/i.test(name)) return false;
      if (/\/es\/(?:eventos|events)\//i.test(url)) return false;
      const savedHost = hostOf(url);
      if (/(^|\.)eventbrite\./i.test(savedHost) && savedHost !== 'eventbrite.com') return false;
      try {
        const parts = new URL(url).pathname.split('/').filter(Boolean);
        const idx = parts.findIndex((part) => /^(events|eventos|event)$/i.test(part));
        // A single event page is covered by that site's event list.
        if (idx >= 0 && parts.length > idx + 1 && !/eventbrite\.com$/i.test(new URL(url).hostname)) return false;
      } catch {
        return true;
      }
      return true;
    });
    const allPlatforms = mergePlatforms(previousPlatforms, discovered);
    // Search sources for the added areas first so their events are collected
    // before the overall event limit can stop the loop.
    allPlatforms.sort((a, b) => Number(Boolean(b.area)) - Number(Boolean(a.area)));
    const areaNote = extraAreas.length
      ? `Added ${extraAreas.join(', ')} · `
      : '';
    await patchTrip(id, {
      platforms: allPlatforms,
      researchMessage: allPlatforms.length
        ? `${areaNote}Searching ${allPlatforms.length} event sources (${areaTowns.join(', ') || trip.city || trip.place})…`
        : 'No event sites turned up yet.',
    });

    /** @type {object[]} */
    const events = [];
    const seen = new Set();
    /** @type {Map<string, number>} */
    const counts = new Map();

    let llmFallbacksLeft = 5;
    let areaLlmFallbacksLeft = 6;
    for (let idx = 0; idx < allPlatforms.length; idx += 1) {
      const platform = allPlatforms[idx];
      await patchTrip(id, {
        researchMessage: `${areaNote}Searching ${idx + 1}/${allPlatforms.length}: ${platform.name}${platform.area ? ` (${platform.area})` : ''} (${events.length} found so far)…`,
      });
      const host = hostOf(platform.url);
      const isStructuredAgg = /^(eventbrite|allevents|meetup|songkick|bandsintown|stayhappening|airbnb|ticketmaster|stubhub|vividseats)\./i.test(host);
      const allowLlm = platform.area
        ? !isStructuredAgg && areaLlmFallbacksLeft > 0
        : !isStructuredAgg && llmFallbacksLeft > 0;
      const result = await eventsFromPlatform(trip, platform, seen, areaTowns, { allowLlmFallback: allowLlm });
      if (result.usedLlm) {
        if (platform.area) areaLlmFallbacksLeft -= 1;
        else llmFallbacksLeft -= 1;
      }
      for (const ev of result.events) {
        events.push(ev);
        counts.set(platform.name, (counts.get(platform.name) || 0) + 1);
        if (events.length >= 200) break;
      }
      if (events.length >= 200) break;
    }

    const pinned = (Array.isArray(trip.events) ? trip.events : []).filter(
      (ev) => ev?.pinned || ev?.instagram || /^instagram\b/i.test(String(ev?.source || '')),
    );
    for (const ev of pinned) {
      const key = String(ev.id || ev.url || `${ev.title}|${ev.start || ''}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      events.push(ev);
    }

    const titleDaySeen = new Set();
    const uniqueEvents = events.filter((ev) => {
      const title = String(ev.title || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      const day = String(ev.start || '').slice(0, 10);
      const venue = String(ev.venue || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 3).join(' ');
      if (!title) return true;
      const key = `${title}|${day}|${venue}`;
      if (titleDaySeen.has(key)) return false;
      titleDaySeen.add(key);
      return true;
    });
    const kept = uniqueEvents.filter((ev) => !tripEventMatchesSkip(ev, trip.skippedEvents));
    kept.sort((a, b) => String(a.start || '9999').localeCompare(String(b.start || '9999')));
    await fillEventBlurbs(kept);
    const searchedAt = new Date().toISOString();
    const withCounts = allPlatforms.map((p) => ({
      ...p,
      eventCount: counts.get(p.name) || 0,
      lastSearchedAt: searchedAt,
    }));

    const areaEventCount = kept.filter((ev) => {
      const city = String(ev.city || '').toLowerCase();
      return extraAreas.some((area) => city === area.toLowerCase());
    }).length;
    const areaSummary = extraAreas.length
      ? ` ${extraAreas.join(', ')}: ${allPlatforms.filter((p) => p.area).length} event site${allPlatforms.filter((p) => p.area).length === 1 ? '' : 's'} on the list, ${areaEventCount} event${areaEventCount === 1 ? '' : 's'} from ${extraAreas.length === 1 ? 'that area' : 'those areas'}.`
      : '';

    const summaryMsg = (!allPlatforms.length
      ? 'No event sites turned up for this place.'
      : kept.length
        ? `${areaNote}${kept.length} events across ${allPlatforms.length} site${allPlatforms.length === 1 ? '' : 's'}.`
        : `${areaNote}Searched ${allPlatforms.length} site${allPlatforms.length === 1 ? '' : 's'}. Nothing matched these dates and areas.`) + areaSummary;

    await patchTrip(id, {
      platforms: withCounts,
      events: kept,
      researchStatus: 'done',
      researchError: null,
      researchMessage: summaryMsg,
      lastSearchAt: searchedAt,
    });
    console.log(`[trips] ${trip.place} areas=[${areaTowns.join(',')}] events=${kept.length} sites=${allPlatforms.length}`);

    // If circling a new area (e.g. Cabo Rojo) discovered brand-new Instagram venue handles,
    // automatically run a targeted IG flyer scan ONLY on those new handles (never re-scraping old areas).
    if (areaRes.newAreas?.length && areaRes.addedHandles?.length) {
      const newHandles = areaRes.addedHandles.map((h) => h.username).filter(Boolean);
      if (newHandles.length) {
        await searchTripInstagram(id, {
          onlyHandles: newHandles,
          areaLabel: areaRes.newAreas.join(', '),
        }, env).catch((err) => {
          console.warn('[trips] new-area instagram scan', err?.message || err);
        });
        const after = await loadTrips(env);
        const afterTrip = after.trips.find((t) => t.id === id);
        const igMsg = String(afterTrip?.researchMessage || '').trim();
        if (afterTrip && igMsg && igMsg !== summaryMsg) {
          await patchTrip(id, { researchMessage: `${summaryMsg} ${igMsg}` });
        }
      }
    }

    return {
      ok: true,
      status: 'done',
      events: kept.length,
      platforms: allPlatforms.length,
      newAreas: areaRes.newAreas || [],
    };
  } catch (e) {
    const message = String(e?.message || e).slice(0, 180) || 'Search failed.';
    await patchTrip(id, {
      researchStatus: 'error',
      researchError: message,
      researchMessage: 'Search failed. Try again.',
    });
    console.warn('[trips] search', message);
    return { ok: false, error: 'Search failed. Try again.' };
  }
}

/**
 * Events from one site that fall on the trip dates and inside a drawn area.
 * @param {object} trip
 * @param {{ id?: string, name: string, url: string }} platform
 * @param {Set<string>} [seen]
 * @returns {Promise<object[]>}
 */
function isAirbnbPlatform(platform) {
  const host = hostOf(platform?.url);
  return host === 'airbnb.com' || host.endsWith('.airbnb.com');
}

/**
 * Strip scripts/styles from an HTML listing page into compact readable lines + links
 * for free-model extraction when a local calendar lacks JSON-LD coordinates.
 * @param {string} html
 * @param {string} pageUrl
 */
function compactCalendarHtml(html, pageUrl) {
  const cleaned = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      const label = decodeText(String(text || '').replace(/<[^>]+>/g, ' '));
      if (!label) return ' ';
      let full = href;
      try {
        full = new URL(href, pageUrl).href;
      } catch {
        return ` ${label} `;
      }
      return ` ${label} (${full}) `;
    })
    .replace(/<\/(div|p|li|tr|h[1-6]|article|section|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return cleaned.slice(0, 14_000);
}

/**
 * Fallback parser for local event calendars without inline JSON-LD lat/lon
 * (e.g. Platea PR, VIVA PR, Ticketera, PRTicket, venue homepages).
 * Uses OpenRouter free models ($0) + bounded Nominatim geocoding.
 * @param {string} html
 * @param {{ id?: string, name: string, url: string }} platform
 * @param {string} pageUrl
 * @param {object} trip
 * @param {NodeJS.ProcessEnv} [env]
 */
async function parseHtmlEventsViaFreeModel(html, platform, pageUrl, trip, env = process.env) {
  const text = compactCalendarHtml(html, pageUrl);
  if (text.length < 180) return [];
  if (!/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic|202[5-9]|\d{1,2}\/\d{1,2})\b/i.test(text)) {
    return [];
  }
  const ai = await openRouterChatJson(
    env,
    [
      {
        role: 'system',
        content: `You extract dated in-person events from a local event calendar web page.
Return JSON ONLY:
{
  "events": [
    {
      "title": "Event name",
      "start": "YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS",
      "end": "YYYY-MM-DD or null",
      "venue": "Venue name / street / park",
      "city": "City name",
      "price": "Free or $XX or null",
      "url": "https://... or null",
      "description": "1-2 concise English sentences"
    }
  ]
}
Rules:
- Only include events overlapping ${trip.startDate} through ${trip.endDate}.
- Do NOT invent dates, venues, or URLs. Use only facts present in the page text.
- Skip online-only events. At most 15 events.`,
      },
      {
        role: 'user',
        content: `Trip destination: ${trip.place}\nTrip dates: ${trip.startDate} to ${trip.endDate}\nSource: ${platform.name} (${pageUrl})\n\nPage text:\n${text}`,
      },
    ],
    { xTitle: 'dashbird-trip-html-fallback', maxTokens: 1500, timeoutMs: 22_000 },
  );
  if (!ai.ok || !Array.isArray(ai.parsed?.events)) return [];

  /** @type {object[]} */
  const out = [];
  for (const row of ai.parsed.events.slice(0, 15)) {
    if (!row || typeof row !== 'object' || !row.title) continue;
    const ev = slimEvent(
      {
        title: row.title,
        start: row.start || null,
        end: row.end || null,
        venue: row.venue || null,
        location: row.venue || null,
        city: row.city || trip.city || null,
        url: looksLikePublicHttpUrl(row.url) ? row.url : pageUrl,
        description: row.description || null,
        ticketPrice: null,
      },
      platform.name,
      pageUrl,
    );
    if (!ev || isOnlineEvent(ev)) continue;
    if (!eventOverlapsWindow(ev, trip.startDate, trip.endDate)) continue;
    if (row.price) ev.priceLabel = decodeText(row.price).slice(0, 60);
    if (row.description) ev.blurb = decodeText(row.description).slice(0, 320);

    if (ev.lat == null || ev.lon == null) {
      const placed = await locateTripEvent(ev, trip, platform);
      if (placed) {
        ev.lat = placed.lat;
        ev.lon = placed.lon;
      }
    }
    if (eventInsidePolygons(ev.lat, ev.lon, trip.polygons) !== true) continue;
    out.push(ev);
  }
  return out;
}

/**
 * Place an event that has no coordinates. Use the event's own city, or the
 * area the source belongs to, so events in a newly drawn area are not looked
 * up inside the trip's original city.
 * @param {object} ev
 * @param {object} trip
 * @param {{ area?: string }} [platform]
 */
async function locateTripEvent(ev, trip, platform = {}) {
  const tripCity = String(trip.city || '').trim().toLowerCase();
  const eventCity = String(ev.city || '').trim();
  const area = String(platform.area || '').trim();
  const locality = eventCity && eventCity.toLowerCase() !== tripCity
    ? eventCity
    : area && area.toLowerCase() !== tripCity
      ? area
      : '';
  const venueQuery = String(ev.venue || ev.location || '').trim();
  if (venueQuery) {
    const geo = await geocodeNearTrip(venueQuery, trip, locality);
    if (geo && (!locality || eventInsidePolygons(geo.lat, geo.lon, trip.polygons) === true)) return geo;
  }
  const place = locality || eventCity;
  if (place) {
    const geo = await geocodeNearTrip(place, trip, locality || place);
    if (geo) return geo;
  }
  return null;
}

async function eventsFromPlatform(trip, platform, seen = new Set(), areaTowns = [], opts = {}) {
  /** @type {object[]} */
  const events = [];
  let usedLlm = false;
  if (isAirbnbPlatform(platform)) {
    const found = await airbnbCategoryEvents(trip);
    for (const ev of found) {
      const key = (ev.url || `${ev.title}|${ev.venue || ''}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      ev.unmapped = false;
      if (platform.id) ev.platformId = platform.id;
      events.push(ev);
    }
    return { events, usedLlm };
  }
  const pages = await pagesForPlatform(trip, platform, areaTowns);
  /** @type {Array<{ pageUrl: string, html: string }>} */
  const fetchedPages = [];
  for (const pageUrl of pages) {
    const page = await fetchHtml(pageUrl, 12_000);
    if (!page?.ok || !page.html) continue;
    fetchedPages.push({ pageUrl, html: page.html });
    const parsed = parsePublicEventHtml(page.html, platform.name, pageUrl);
    for (const raw of parsed) {
      const ev = slimEvent(raw, platform.name, pageUrl);
      if (!ev || isOnlineEvent(ev)) continue;
      if (!eventOverlapsWindow(ev, trip.startDate, trip.endDate)) continue;
      if (ev.lat == null && ev.lon == null) {
        const geo = await locateTripEvent(ev, trip, platform);
        if (geo) {
          ev.lat = geo.lat;
          ev.lon = geo.lon;
        }
      }
      const inside = eventInsidePolygons(ev.lat, ev.lon, trip.polygons);
      if (inside !== true) continue;
      const key = (ev.url || `${ev.title}|${ev.start || ''}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      ev.unmapped = false;
      if (platform.id) ev.platformId = platform.id;
      events.push(ev);
      if (events.length >= 200) break;
    }
  }
  // If JSON-LD yielded nothing (common for local calendars like Platea PR, VIVA PR, Ticketera),
  // parse the primary listing HTML via OpenRouter free models + bounded Nominatim geocoding.
  if (!events.length && fetchedPages.length && opts.allowLlmFallback !== false) {
    const primary = fetchedPages[0];
    usedLlm = true;
    const fallbackFound = await parseHtmlEventsViaFreeModel(primary.html, platform, primary.pageUrl, trip);
    for (const ev of fallbackFound) {
      const key = (ev.url || `${ev.title}|${ev.start || ''}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      ev.unmapped = false;
      if (platform.id) ev.platformId = platform.id;
      events.push(ev);
      if (events.length >= 200) break;
    }
  }
  await attachMissingImages(events);
  return { events, usedLlm };
}

/**
 * Search one saved site and keep events from the other sites.
 * @param {string} id
 * @param {string} platformId
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function searchOneTripPlatform(id, platformId, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  if (trip.status === 'ended') return { ok: false, error: 'That trip is already over.' };
  if (!trip.polygons?.length) return { ok: false, error: 'Draw at least one area on the map.' };
  const platform = (trip.platforms || []).find((p) => p.id === platformId);
  if (!platform) return { ok: false, error: 'That site is not on this trip.' };

  await patchTrip(id, {
    researchStatus: 'running',
    researchError: null,
    researchMessage: `Searching ${platform.name}…`,
  });

  try {
    const areaTowns = await detectPolygonTowns(trip.polygons).catch(() => []);
    const { events: found } = await eventsFromPlatform(trip, platform, new Set(), areaTowns, { allowLlmFallback: true });
    const kept = (Array.isArray(trip.events) ? trip.events : []).filter((ev) => {
      if (ev?.platformId && ev.platformId === platform.id) return false;
      if (!ev?.platformId && ev?.source === platform.name) return false;
      return true;
    });
    const seen = new Set(kept.map((ev) => (ev.url || `${ev.title}|${ev.start || ''}`).toLowerCase()));
    const events = kept.slice();
    for (const ev of found) {
      const key = (ev.url || `${ev.title}|${ev.start || ''}`).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      events.push(ev);
      if (events.length >= 200) break;
    }
    const visible = events.filter((ev) => !tripEventMatchesSkip(ev, trip.skippedEvents));
    visible.sort((a, b) => String(a.start || '9999').localeCompare(String(b.start || '9999')));
    await fillEventBlurbs(visible);
    const searchedAt = new Date().toISOString();
    const platforms = (trip.platforms || []).map((p) =>
      p.id === platform.id ? { ...p, eventCount: found.length, lastSearchedAt: searchedAt } : p,
    );
    const researchMessage = isAirbnbPlatform(platform)
      ? (found.length
        ? `${found.length} Airbnb ${found.length === 1 ? 'category' : 'categories'}, one experience each.`
        : 'Searched Airbnb. No experiences came back for these dates.')
      : (found.length
        ? `${found.length} event${found.length === 1 ? '' : 's'} from ${platform.name}.`
        : `Searched ${platform.name}. Nothing matched these dates and areas.`);
    await patchTrip(id, {
      platforms,
      events: visible,
      researchStatus: 'done',
      researchError: null,
      researchMessage,
      lastSearchAt: searchedAt,
    });
    console.log(`[trips] ${trip.place} site=${platform.name} events=${found.length}`);
    return { ok: true, status: 'done', events: found.length };
  } catch (e) {
    const message = String(e?.message || e).slice(0, 180) || 'Search failed.';
    await patchTrip(id, {
      researchStatus: 'error',
      researchError: message,
      researchMessage: 'Search failed. Try again.',
    });
    console.warn('[trips] site search', message);
    return { ok: false, error: 'Search failed. Try again.' };
  }
}

/**
 * Add Airbnb if this trip does not have it yet, then keep one experience per category.
 * Other sites' events stay.
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
/**
 * Cards already saved without a photo. Read each event page and keep the image.
 * Does not search again.
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function fillTripEventImages(id, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  const copies = (trip.events || []).map((ev) => ({ ...ev }));
  const missing = copies.filter((ev) => !ev.imageUrl && !ev.airbnb).length;
  await attachMissingImages(copies);
  /** @type {Map<string, string>} */
  const images = new Map();
  for (const ev of copies) {
    if (ev?.id && ev.imageUrl) images.set(ev.id, ev.imageUrl);
  }
  let filled = 0;
  await updateTrips((next) => {
    const row = next.trips.find((t) => t.id === id);
    if (!row) return;
    for (const ev of row.events || []) {
      if (ev.imageUrl || ev.airbnb) continue;
      const image = images.get(ev.id);
      if (!image) continue;
      ev.imageUrl = image;
      filled += 1;
    }
  }, env);
  return { ok: true, missing, filled };
}

export async function searchTripAirbnb(id, env = process.env) {
  const state = await loadTrips(env);
  const trip = state.trips.find((t) => t.id === id);
  if (!trip) return { ok: false, error: 'That trip is gone.' };
  if (trip.status === 'ended') return { ok: false, error: 'That trip is already over.' };
  let platform = (trip.platforms || []).find((p) => isAirbnbPlatform(p));
  if (!platform) {
    platform = {
      id: randomUUID(),
      name: 'Airbnb',
      url: airbnbExperiencesSearchUrl(trip),
      why: 'One experience from each Airbnb category.',
      eventCount: 0,
      lastSearchedAt: null,
    };
    await updateTrips((next) => {
      const row = next.trips.find((t) => t.id === id);
      if (!row || (row.platforms || []).some((p) => isAirbnbPlatform(p))) return;
      row.platforms = [...(row.platforms || []), platform];
    }, env);
    const again = await loadTrips(env);
    const saved = again.trips.find((t) => t.id === id);
    platform = (saved?.platforms || []).find((p) => isAirbnbPlatform(p)) || platform;
  }
  return searchOneTripPlatform(id, platform.id, env);
}

/**
 * Keep sites we already learned. Add new ones. Refresh counts from the new pass.
 * @param {object[]} previous
 * @param {object[]} next
 */
function mergePlatforms(previous, next) {
  /** @type {Map<string, object>} */
  const byHost = new Map();
  const keyOf = (platform) => {
    const host = hostOf(platform.url);
    if (!host) return '';
    // Sites found for a drawn area can share a host with a city-wide calendar
    // (a Vieques event page on Platea PR). Keep the area page as its own source.
    if (platform.area) {
      try {
        return `${host}${new URL(platform.url).pathname.replace(/\/+$/, '').toLowerCase()}`;
      } catch {
        return `${host}|${platform.area}`;
      }
    }
    return host;
  };
  for (const platform of previous || []) {
    const key = keyOf(platform);
    if (key) byHost.set(key, { ...platform });
  }
  for (const platform of next || []) {
    const key = keyOf(platform);
    if (!key) continue;
    const prev = byHost.get(key);
    byHost.set(key, {
      ...(prev || {}),
      ...platform,
      id: prev?.id || platform.id,
      why: platform.why || prev?.why || '',
      area: platform.area || prev?.area || undefined,
      eventCount: platform.lastSearchedAt ? platform.eventCount : (prev?.eventCount ?? platform.eventCount ?? 0),
      lastSearchedAt: platform.lastSearchedAt || prev?.lastSearchedAt || null,
    });
  }
  const all = [...byHost.values()];
  const areaSites = all.filter((p) => p.area);
  const other = all.filter((p) => !p.area);
  return [...other.slice(0, Math.max(24, 36 - areaSites.length)), ...areaSites].slice(0, 40);
}

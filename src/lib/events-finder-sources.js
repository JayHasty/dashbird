/**
 * Events finder — curated sources from Personal bookmarks “Events” section.
 * Each host may use a different ingest strategy; status probes stay strategy-aware.
 * Intake Gmail expands to one row per configured mailbox.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gmailIntakeAddresses } from './events-finder-gmail.js';
import { isWebpageListingHost } from './events-finder-webpage-listings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');
const BOOKMARKS_PERSONAL = path.join(root, 'public/data/bookmarks-personal.json');

/**
 * @typedef {'reachability' | 'public_pages' | 'official_api' | 'login_walled' | 'unknown'} EventsIngestStrategy
 *
 * @typedef {'wired' | 'partial' | 'deferred' | 'unspecified'} EventsDevStatusKind
 *
 * @typedef {{
 *   id: string,
 *   label: string,
 *   host: string,
 *   url: string,
 *   strategy: EventsIngestStrategy,
 *   strategyLabel: string,
 *   strategyDetail: string,
 *   outputHint: string,
 *   devStatus: string,
 *   devStatusKind: EventsDevStatusKind,
 *   missingEvents: string,
 *   icon?: string | null,
 *   gmailEmail?: string | null,
 * }} EventsFinderSource
 */

/** @type {Record<string, Omit<EventsFinderSource, 'id' | 'label' | 'url' | 'icon' | 'gmailEmail'>>} */
const HOST_STRATEGIES = {
  'partiful.com': {
    host: 'partiful.com',
    strategy: 'public_pages',
    strategyLabel: 'Public pages',
    strategyDetail:
      'Bay Area public discovery via partiful.com/explore/sf (__NEXT_DATA__). Optional watchlist URLs in docs/events-sample-urls.md. No official list API.',
    outputHint: 'Public Explore + watchlist: title, date, venue, RSVP link.',
    devStatus: 'Wired — Explore SF + watchlist',
    devStatusKind: 'wired',
    missingEvents:
      'Private / invite-only parties (public HTML cannot see them — route invites to intake Gmail). Events outside Explore SF / watchlist.',
  },
  'secretparty.io': {
    host: 'secretparty.io',
    strategy: 'public_pages',
    strategyLabel: 'Gmail + watchlist',
    strategyDetail:
      'No public city explore (robots Disallow + API auth). Primary: Intake Gmail (from:secretparty.io + *.secretparty.io links). Optional public event subdomains in docs/events-sample-urls.md.',
    outputHint: 'Invite mailers + known public event subdomains → title, date when present, ticket URL.',
    devStatus: 'Wired — Gmail primary + watchlist',
    devStatusKind: 'wired',
    missingEvents:
      'Private / semi-private parties without invite email to intake. No city-wide discovery. Public pages often SSR-empty (dates need mail/.ics or watchlist enrichment).',
  },
  'facebook.com': {
    host: 'facebook.com',
    strategy: 'official_api',
    strategyLabel: 'Apify scraper',
    strategyDetail:
      'Public Facebook Events via Apify actor apify/facebook-events-scraper (APIFY_TOKEN). Cached on disk; not Meta Graph API.',
    outputHint: 'Bay search queries → normalized events in the sidebar feed.',
    devStatus: 'Wired — Apify + Gmail invites + pins',
    devStatusKind: 'wired',
    missingEvents:
      'Events outside Look-for search queries and pinned hosts/pages. Private events you were not invited to (unless the invite lands in intake Gmail). Meta Graph API not used.',
  },
  'lu.ma': {
    host: 'lu.ma',
    strategy: 'public_pages',
    strategyLabel: 'Pinned calendars + city discover',
    strategyDetail:
      'Upcoming events from docs/luma-calendar-pins.md via HTML (__NEXT_DATA__) + calendar get-items and discover get-paginated-events (e.g. luma.com/sf). Event page pins also accepted. Cached on disk. Gmail catches Luma invite mailers.',
    outputHint: 'Pinned calendar/discover/event: title, when, venue, Luma URL, price when public.',
    devStatus: 'Wired — pins + SF discover + Gmail',
    devStatusKind: 'wired',
    missingEvents:
      'Calendars/discover places/events not listed in luma-calendar-pins.md. Private / members-only Luma events (unless invite lands in intake Gmail).',
  },
  'luma.com': {
    host: 'luma.com',
    strategy: 'public_pages',
    strategyLabel: 'Pinned calendars + city discover',
    strategyDetail:
      'Same as lu.ma — canonical host is luma.com. Pins in docs/luma-calendar-pins.md; calendar get-items + discover get-paginated-events.',
    outputHint: 'Pinned calendar/discover/event: title, when, venue, Luma URL, price when public.',
    devStatus: 'Wired — pins + SF discover + Gmail',
    devStatusKind: 'wired',
    missingEvents:
      'Calendars/discover places/events not listed in luma-calendar-pins.md. Private / members-only Luma events (unless invite lands in intake Gmail).',
  },
  'eventbrite.com': {
    host: 'eventbrite.com',
    strategy: 'public_pages',
    strategyLabel: 'Public pages',
    strategyDetail:
      'Explore via public /d/{location}/ listing pages plus /b/{location}/{category}/ browse pages (JSON-LD). Official REST search needs a token and is optional later — not required for discovery.',
    outputHint: 'Listing hits: title, start, venue, ticket URL from public search + category pages.',
    devStatus: 'Wired — city + category listings',
    devStatusKind: 'wired',
    missingEvents:
      'Deep pagination beyond first page of each category. Organizer-only inventory that never appears on public /d/ or /b/ listings. Official REST search unused.',
  },
  'meetup.com': {
    host: 'meetup.com',
    strategy: 'public_pages',
    strategyLabel: 'Pinned groups (public pages)',
    strategyDetail:
      'Upcoming events from docs/meetup-group-pins.md via each group’s public /events/ page (__NEXT_DATA__ / Apollo). Cached on disk. Official GraphQL optional later for /find/ discovery.',
    outputHint: 'Pinned group events: title, time, venue, Meetup URL.',
    devStatus: 'Wired — pinned groups + Gmail',
    devStatusKind: 'wired',
    missingEvents:
      'Groups not listed in meetup-group-pins.md (e.g. SF Hardware still unpinned). City-wide /find discovery. Invites/digests only if notification email is routed to intake Gmail.',
  },
  'themultiverse.school': {
    host: 'themultiverse.school',
    strategy: 'public_pages',
    strategyLabel: 'Public Google Calendar (ICS)',
    strategyDetail:
      'All-school calendar at /calendar embeds a public Google Calendar; Dashbird fetches the public basic.ics feed (classes, standups, immersives). Cached on disk.',
    outputHint: 'Upcoming Multiverse classes & standups: title, time, link.',
    devStatus: 'Wired — public ICS',
    devStatusKind: 'wired',
    missingEvents:
      'Private / unlisted calendar items. Events only on other Multiverse calendars not embedded on /calendar.',
  },
  'dorkbotsf.org': {
    host: 'dorkbotsf.org',
    strategy: 'public_pages',
    strategyLabel: 'Public homepage (HTML)',
    strategyDetail:
      'Fetches https://dorkbotsf.org/ for the featured next meetup (time, venue, talks, flyer). Cached on disk. Google Calendar embed on /calendar.html is not publicly ICS-exportable.',
    outputHint: 'Next dorkbotSF meetup: title, time, venue, archive URL.',
    devStatus: 'Wired — public HTML',
    devStatusKind: 'wired',
    missingEvents:
      'Past archive meetups (homepage only surfaces the next one). Related tours listed only under archives.',
  },
  'theruckusrevival.com': {
    host: 'theruckusrevival.com',
    strategy: 'official_api',
    strategyLabel: 'Eventbrite organizer list',
    strategyDetail:
      'Jamie DeWolf’s Oakland variety show, The Ruckus Revival (Ruckus and Rumpus). Polls the public Eventbrite destination list for organizer 68396526553. The Squarespace upcoming-shows page is often empty. Cached on disk.',
    outputHint: 'Upcoming Ruckus shows: title, start, venue, Eventbrite URL.',
    devStatus: 'Wired — Eventbrite organizer API',
    devStatusKind: 'wired',
    missingEvents:
      'Shows that never appear on that organizer list. Tixr-only ticket moves are not polled.',
  },
  'sfmcd.org': {
    host: 'sfmcd.org',
    strategy: 'public_pages',
    strategyLabel: 'Museum of Craft and Design calendar',
    strategyDetail:
      'Free First Thursdays at the Museum of Craft and Design (2569 3rd St, San Francisco), noon–5pm on the first Thursday. Ignores article publish dates and a stale JSON-LD occurrence. Cached on disk.',
    outputHint: 'Next Free First Thursday: title, start, end, museum address.',
    devStatus: 'Wired — public calendar',
    devStatusKind: 'wired',
    missingEvents: 'Other MCD programs that are not Free First Thursdays.',
  },
  'oaklandartmurmur.org': {
    host: 'oaklandartmurmur.org',
    strategy: 'public_pages',
    strategyLabel: 'Art Murmur First Friday',
    strategyDetail:
      'Oakland Art Murmur gallery walk, published as First Friday, not First Thursday. Galleries stay open on the first Friday even when the Telegraph street festival is cancelled. Cached on disk.',
    outputHint: 'Next Open First Friday: title, start, Oakland.',
    devStatus: 'Wired — public page',
    devStatusKind: 'wired',
    missingEvents: 'Gallery hours that are not the monthly First Friday.',
  },
  'oaklandfirstfridays.org': {
    host: 'oaklandfirstfridays.org',
    strategy: 'public_pages',
    strategyLabel: 'Telegraph street festival',
    strategyDetail:
      'Oakland First Fridays street festival on Telegraph Avenue. When the site says the next date is TBD, no dated event is added.',
    outputHint: 'Dated street festival only when the site names a day.',
    devStatus: 'Wired — public page',
    devStatusKind: 'wired',
    missingEvents: 'Cancelled or TBD months. Gallery walks that Art Murmur still holds.',
  },
  'boxshopsf.org': {
    host: 'boxshopsf.org',
    strategy: 'public_pages',
    strategyLabel: 'Squarespace events calendar',
    strategyDetail:
      'Fetches https://boxshopsf.org/events?format=json for The Box Shop (951 Hudson Ave, San Francisco). Ignores Squarespace’s blank-address Manhattan map pin and keeps the published SF address. Cached on disk.',
    outputHint: 'Box Shop calendar: title, start, end, Hudson Ave address, ticket URL when present.',
    devStatus: 'Wired — Squarespace JSON',
    devStatusKind: 'wired',
    missingEvents:
      'Shows that never appear on /events. Complementary Luma (luma.com/boxshop) and Facebook (facebook.com/boxshopsf) are not fetched by this source.',
  },
  'coolstuff.ju.mp': {
    host: 'coolstuff.ju.mp',
    strategy: 'public_pages',
    strategyLabel: 'Cool Happenings list (HTML)',
    strategyDetail:
      'Every 3 hours the dashboard process fetches https://coolstuff.ju.mp/, opens each outbound link, and copies the posting’s title, time, place, and image onto the event card. Cached on disk.',
    outputHint: 'Followed postings: title, start, venue, image, ticket URL.',
    devStatus: 'Wired — list + destination pages, every 3h',
    devStatusKind: 'wired',
    missingEvents:
      'Items without outbound links. Login-walled destinations that do not publish a public image or date.',
  },
  'artisansasylum.com': {
    host: 'artisansasylum.com',
    strategy: 'public_pages',
    strategyLabel: 'Public Google Calendar (ICS)',
    strategyDetail:
      'Class / community calendar page embeds public Google Calendars; Dashbird pulls the public basic.ics feeds (same pattern as Multiverse). Cached with other webpage listings.',
    outputHint: 'Upcoming classes & shop nights: title, time, calendar page link.',
    devStatus: 'Wired — public ICS from page',
    devStatusKind: 'wired',
    missingEvents:
      'Members-only / Nexudus portal events. Items not on the embedded public calendars.',
  },
  'prescottmarket.com': {
    host: 'prescottmarket.com',
    strategy: 'public_pages',
    strategyLabel: 'Public events page (HTML)',
    strategyDetail:
      'Fetches https://www.prescottmarket.com/events (Squarespace event list). Parses upcoming articles + times. Cached with other webpage listings.',
    outputHint: 'Market / music / community events: title, start, event URL.',
    devStatus: 'Wired — public HTML',
    devStatusKind: 'wired',
    missingEvents: 'Past events. Occurrences not listed on the public /events page.',
  },
  'fetlife.com': {
    host: 'fetlife.com',
    strategy: 'login_walled',
    strategyLabel: 'Deferred',
    strategyDetail:
      'Auto-ingest deferred. Bookmark + reachability only; no scrape. Reopen later if paste-watch or an official export is wanted.',
    outputHint: 'Deferred — not included in auto-ingest.',
    devStatus: 'Deferred — no auto-ingest',
    devStatusKind: 'deferred',
    missingEvents:
      'Everything — login-walled; no scrape or export. Bookmark/reachability only until reopened.',
  },
  'mail.google.com': {
    host: 'mail.google.com',
    strategy: 'official_api',
    strategyLabel: 'Gmail API (intake)',
    strategyDetail:
      'Poll this intake inbox via Gmail API (OAuth). Parse .ics attachments, Partiful/Secret Party/Luma/Eventbrite/Meetup links, and invite-ish subjects into the shared Events feed.',
    outputHint: 'Event announcements from this inbox: title, date, venue/link when present.',
    devStatus: 'Wired — OAuth / IMAP',
    devStatusKind: 'wired',
    missingEvents:
      'Mail that never reaches this inbox (platform notifications still on another address). Non-event mail filtered out by the intake query. Platforms that do not email invites.',
  },
  'signal.org': {
    host: 'signal.org',
    strategy: 'official_api',
    strategyLabel: 'Signal linked device',
    strategyDetail:
      'Dashbird links as a secondary Signal device (QR on /signal-link.html). New posts in the groups you check are parsed into event cards. No messages are sent.',
    outputHint: 'Event posts from the selected Signal groups.',
    devStatus: 'Wired — QR link + group picker',
    devStatusKind: 'wired',
    missingEvents:
      'Groups you have not checked. Posts with no date, link, or flyer. Messages from before the device was linked.',
  },
  't.me': {
    host: 't.me',
    strategy: 'official_api',
    strategyLabel: 'Telegram bot (intake)',
    strategyDetail:
      'Long-poll Telegram Bot API. Classifies messages as event / todo / note / contact. Events: flyer screenshots (vision; albums merge), voice, or text invites. Todos → Vikunja. Notes → Keep Notes (mobile/desktop Notes tab). Contacts → Network CRM. Overrides: /event /todo /note /contact.',
    outputHint: 'Events, todos, notes, and contacts from one allowlisted chat.',
    devStatus: 'Wired — bot poll + classifier + OpenRouter',
    devStatusKind: 'wired',
    missingEvents:
      'Chats not in TELEGRAM_ALLOWED_CHAT_IDS. Low-confidence messages without /event|/todo|/note|/contact override.',
  },
};

/**
 * @param {string} href
 * @returns {string}
 */
function hostnameFromHref(href) {
  try {
    const u = new URL(href);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.hostname.replace(/^www\./, '').toLowerCase();
    }
  } catch {
    /* ignore */
  }
  return '';
}

/**
 * @param {string} host
 * @returns {Omit<EventsFinderSource, 'id' | 'label' | 'url' | 'icon' | 'gmailEmail'>}
 */
function strategyForHost(host) {
  const known = HOST_STRATEGIES[host];
  if (known) return known;
  // Venue / community calendars added via Settings → + Event source.
  if (isWebpageListingHost(host)) {
    return {
      host: host || 'unknown',
      strategy: 'public_pages',
      strategyLabel: 'Public events page (HTML / ICS)',
      strategyDetail:
        'Generic webpage listing ingest: Google Calendar public ICS embeds, Squarespace event lists, and JSON-LD Event blocks. Cached on disk with other webpage sources.',
      outputHint: 'Upcoming events parsed from the bookmarked page.',
      devStatus: 'Wired — webpage listing',
      devStatusKind: 'wired',
      missingEvents:
        'Login-walled calendars, JS-only widgets without ICS/JSON-LD/eventlist markup, and events not listed on this URL.',
    };
  }
  return {
    host: host || 'unknown',
    strategy: 'unknown',
    strategyLabel: 'Unspecified',
    strategyDetail:
      'No ingest strategy registered for this host yet. Status is a basic HTTPS reachability probe.',
    outputHint: 'Not configured — add a host strategy when wiring ingest.',
    devStatus: 'Unspecified',
    devStatusKind: 'unspecified',
    missingEvents: 'Unknown — no ingest strategy registered for this host yet.',
  };
}

/**
 * @param {string} label
 * @param {string} host
 * @returns {string}
 */
function sourceId(label, host) {
  const slug = String(label || host || 'source')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  return `events_src_${slug || host.replace(/\./g, '_')}`;
}

/**
 * One Settings row per configured intake mailbox.
 * @param {{ word?: string, href?: string, title?: string, icon?: string }} item
 * @param {string} url
 * @param {Omit<EventsFinderSource, 'id' | 'label' | 'url' | 'icon' | 'gmailEmail'>} strat
 * @returns {EventsFinderSource[]}
 */
function expandGmailIntakeSources(item, url, strat) {
  const addresses = gmailIntakeAddresses();
  const icon = typeof item.icon === 'string' ? item.icon : null;
  return addresses.map((email) => {
    const local = email.split('@')[0] || email;
    return {
      id: sourceId(`gmail_${local}`, 'mail.google.com'),
      label: email,
      url,
      icon,
      ...strat,
      host: 'mail.google.com',
      gmailEmail: email,
      strategyDetail: `Poll ${email} via Gmail API (OAuth). Parse .ics, Partiful/Secret Party/Luma/Eventbrite/Meetup/Facebook invite mail into the shared Events feed.`,
      outputHint: `Event announcements from ${email}: title, date, venue/link when present.`,
    };
  });
}

/**
 * Load the Personal bookmarks “Events” section as Events finder sources.
 * The single mail.google.com bookmark expands into one row per intake address.
 * @returns {Promise<EventsFinderSource[]>}
 */
export async function loadEventsFinderSources() {
  let raw;
  try {
    raw = JSON.parse(await readFile(BOOKMARKS_PERSONAL, 'utf8'));
  } catch (e) {
    const err = new Error(`Could not read bookmarks-personal.json: ${e?.message || e}`);
    err.code = 'bookmarks_missing';
    throw err;
  }

  /** @type {Array<{ word?: string, href?: string, title?: string, icon?: string }>} */
  let items = [];
  if (Array.isArray(raw?.sections)) {
    const section = raw.sections.find(
      (s) => String(s?.title || '').trim().toLowerCase() === 'events',
    );
    if (section && Array.isArray(section.items)) items = section.items;
  } else if (Array.isArray(raw)) {
    items = raw;
  }

  /** @type {EventsFinderSource[]} */
  const sources = [];
  let gmailExpanded = false;
  for (const item of items) {
    const url = typeof item.href === 'string' ? item.href.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const host = hostnameFromHref(url);
    const strat = strategyForHost(host);

    if (host === 'mail.google.com') {
      if (gmailExpanded) continue;
      gmailExpanded = true;
      sources.push(...expandGmailIntakeSources(item, url, strat));
      continue;
    }

    const label = String(item.word || item.title || host || 'Source').trim();
    sources.push({
      id: sourceId(label, host),
      label,
      url,
      icon: typeof item.icon === 'string' ? item.icon : null,
      ...strat,
      host: host || strat.host,
      gmailEmail: null,
    });
  }

  // If bookmarks omit Gmail but addresses are configured, still show rows.
  if (!gmailExpanded) {
    const strat = strategyForHost('mail.google.com');
    sources.push(...expandGmailIntakeSources({}, 'https://mail.google.com/', strat));
  }

  if (!sources.some((s) => s.host === 'signal.org')) {
    const strat = strategyForHost('signal.org');
    sources.push({
      id: sourceId('Signal', 'signal.org'),
      label: 'Signal',
      url: '/signal-link.html',
      icon: '/assets/tile-signal.svg',
      ...strat,
      host: 'signal.org',
      gmailEmail: null,
    });
  }

  // Always surface Telegram intake (env-gated at probe/poll time).
  if (!sources.some((s) => s.host === 't.me' || s.host === 'telegram.org')) {
    const strat = strategyForHost('t.me');
    sources.push({
      id: sourceId('Telegram', 't.me'),
      label: 'Telegram',
      url: 'https://t.me/',
      icon: '/assets/tile-telegram.svg',
      ...strat,
      host: 't.me',
      gmailEmail: null,
    });
  }

  // Deferred sources (e.g. Fet) always last — active ingest rows stay above.
  sources.sort((a, b) => {
    const aDef = a.devStatusKind === 'deferred' ? 1 : 0;
    const bDef = b.devStatusKind === 'deferred' ? 1 : 0;
    return aDef - bDef;
  });

  return sources;
}

/**
 * Manifest-only rows (no live probe) for Settings pending UI.
 * @returns {Promise<Array<EventsFinderSource & {
 *   pending: true,
 *   status: null,
 *   output: null,
 *   ingestOk: null,
 *   ingestTest: null,
 * }>>}
 */
export async function getEventsFinderSourcesManifest() {
  const sources = await loadEventsFinderSources();
  return sources.map((s) => ({
    ...s,
    pending: true,
    status: null,
    output: null,
    ingestOk: null,
    ingestTest: null,
  }));
}

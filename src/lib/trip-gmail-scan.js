/**
 * Notice a flight, Airbnb, or hotel in mail the daily scanner already fetched.
 * This does not open a mailbox. A draft waits for yes / no before it becomes a trip.
 */
import { dashboardToday } from './trip-geo.js';
import { addGmailDraft } from './trips-store.js';

const MONTH_INDEX = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

const BOOKING_SUBJECT = /booking confirmation|trip confirmation|e-?ticket|itinerary|reservation confirmed|your reservation|what to know about your trip/i;
const SKIP_SUBJECT = /passcode|survey|how was your flight|prize|unlock today|deals/i;

/**
 * @param {unknown} raw
 * @returns {string}
 */
function cleanMailText(raw) {
  return String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DATE_RE = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+20\d{2}\b|\b\d{1,2}\/\d{1,2}\/20\d{2}\b/gi;

/**
 * Keep the sentences that actually name a date, so a long receipt header
 * does not crowd the itinerary out of the prompt.
 * @param {string} raw
 */
function tripExcerpt(raw) {
  const text = cleanMailText(raw);
  const spots = [];
  DATE_RE.lastIndex = 0;
  for (const match of text.matchAll(DATE_RE)) {
    const at = match.index || 0;
    spots.push(text.slice(Math.max(0, at - 140), at + 200));
    if (spots.length >= 4) break;
  }
  if (!spots.length) return text.slice(0, 900);
  return spots.join(' … ').slice(0, 1600);
}

/**
 * @param {string} raw
 * @returns {string}
 */
function ymdFromLoose(raw) {
  const named = String(raw || '').match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if (named) {
    const month = MONTH_INDEX[named[1].toLowerCase()];
    const day = Number(named[2]);
    const year = Number(named[3]);
    if (!month || day < 1 || day > 31) return '';
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const slash = String(raw || '').match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (!slash) return '';
  const month = Number(slash[1]);
  const day = Number(slash[2]);
  const year = Number(slash[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * @param {string} name
 * @param {string} blob
 */
function tidyPlace(name, blob) {
  let place = String(name || '').replace(/[,.].*$/, '').replace(/\s+/g, ' ').trim();
  if (/^san juan$/i.test(place) && /puerto rico|\bPR\b/.test(blob)) place = 'San Juan, Puerto Rico';
  return place.slice(0, 80);
}

/**
 * Read a destination and a future date straight from the booking text
 * when the model returns nothing usable.
 * @param {Array<{ subject: string, from: string, date: string, text: string }>} messages
 * @param {string} today
 */
function fallbackTrips(messages, today) {
  /** @type {Array<{ place: string, startDate: string, endDate: string, kind: string, summary: string, when: number }>} */
  const hits = [];
  const destRe = /(?:flight|upcoming trip|trip)\s+to\s+([A-Za-z][A-Za-z .'-]{1,32})/i;
  const departRe = /departs?:\s*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+20\d{2}|\d{1,2}\/\d{1,2}\/20\d{2})/i;
  for (const msg of messages) {
    const blob = `${msg.subject}\n${msg.from}\n${msg.text}`;
    const when = Date.parse(String(msg.date || '')) || 0;
    const airline = /frontier/i.test(blob) ? 'Frontier'
      : /united/i.test(blob) ? 'United'
        : /american/i.test(msg.from + msg.subject) ? 'American'
          : /hotel|airbnb|vrbo|inn\b/i.test(blob) ? 'Stay'
            : 'Flight';
    const kind = airline === 'Stay' ? 'stay' : 'flight';
    const flightTo = blob.match(/flight to\s+([A-Za-z][A-Za-z .'-]{1,32}?)\s+(?:on\s+)?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+20\d{2})/i);
    if (flightTo) {
      const startDate = ymdFromLoose(flightTo[2]);
      const place = tidyPlace(flightTo[1], blob);
      if (place && startDate && startDate >= today) {
        hits.push({
          place, startDate, endDate: startDate, kind, when,
          summary: `${airline} to ${place}`,
        });
      }
    }
    const dest = blob.match(destRe);
    const depart = blob.match(departRe);
    DATE_RE.lastIndex = 0;
    const dated = [...blob.matchAll(DATE_RE)].map((m) => ymdFromLoose(m[0])).filter((d) => d && d >= today);
    const startDate = (depart && ymdFromLoose(depart[1])) || dated[0] || '';
    if (dest && startDate && startDate >= today) {
      const place = tidyPlace(dest[1], blob);
      if (place) {
        hits.push({
          place, startDate, endDate: startDate, kind, when,
          summary: `${airline} to ${place}`,
        });
      }
    }
  }
  hits.sort((a, b) => a.startDate.localeCompare(b.startDate) || b.when - a.when);
  /** @type {typeof hits} */
  const groups = [];
  for (const hit of hits) {
    const last = groups[groups.length - 1];
    const gap = last
      ? Math.round((Date.parse(`${hit.startDate}T00:00:00Z`) - Date.parse(`${last.endDate}T00:00:00Z`)) / 86400000)
      : 99;
    if (!last || gap > 21) {
      groups.push({ ...hit });
      continue;
    }
    if (hit.startDate > last.endDate) {
      last.endDate = hit.startDate;
      if (hit.place.toLowerCase() !== last.place.toLowerCase()) {
        last.summary = `${last.summary}. ${hit.summary}`.slice(0, 180);
      }
    }
    if (hit.when > last.when) last.when = hit.when;
  }
  return groups.map(({ when, ...trip }) => trip);
}

const TRAVEL_FROM = /airbnb|vrbo|flyfrontier|united\.com|delta\.com|\baa\.com|southwest|alaskaair|marriott|hilton|hyatt|booking\.com|hotels\.com|hostel/i;

/**
 * File a draft from messages the daily mail scan already has.
 * @param {Array<{ subject?: string, from?: string, date?: string, text?: string, snippet?: string }>} messages
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function noticeTripsInMail(messages, env = process.env) {
  const today = dashboardToday(env);
  /** @type {Array<{ subject: string, from: string, date: string, text: string }>} */
  const picked = [];
  for (const msg of messages || []) {
    const subject = String(msg?.subject || '');
    const from = String(msg?.from || '');
    if (SKIP_SUBJECT.test(subject)) continue;
    if (!BOOKING_SUBJECT.test(subject) && !TRAVEL_FROM.test(from)) continue;
    picked.push({
      subject: subject.slice(0, 180),
      from: from.slice(0, 140),
      date: String(msg?.date || '').slice(0, 80),
      text: tripExcerpt(msg?.text || msg?.snippet || ''),
    });
  }
  if (!picked.length) return { ok: true, added: [] };

  /** @type {object[]} */
  const added = [];
  for (const row of fallbackTrips(picked, today).slice(0, 4)) {
    const result = await addGmailDraft(row, env);
    if (result.ok && result.trip) added.push(result.trip);
  }
  if (added.length) console.log(`[trips] daily mail noticed ${added.length}`);
  return { ok: true, added };
}

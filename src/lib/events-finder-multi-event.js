/**
 * Pull every distinct event out of one newsletter or Signal post.
 * The single-event invite parser returns one event, so a digest that lists
 * several events used to become one card.
 */
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeModelChat, freeModelConfigured } from './free-model-chat.js';
import { normalizeInviteParse } from './events-finder-invite-parse.js';
import { collectMimeParts, stripHtml, headerValue } from './events-finder-gmail.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE_PATH = path.join(root, 'data', 'events-finder-multi-event-cache.json');
const MAX_EVENTS = 30;
const MAX_MODEL_CALLS_PER_RUN = 25;

const MULTI_SYSTEM = `You extract calendar events from a newsletter, email, Signal post, or flyer.
The message may describe one event or several different events.
Return JSON only:
{
  "events": [
    {
      "isEvent": true,
      "title": string,
      "start": string | null,
      "end": string | null,
      "venue": string | null,
      "city": string | null,
      "url": string | null,
      "description": string | null,
      "online": boolean,
      "confidence": number
    }
  ]
}
Rules:
- Return one entry for each distinct event mentioned.
- Do not combine different events into one entry.
- Do not split one event into several entries because it has a flyer, a description, a map, or ticket details.
- Several screenshots or images can show different events, or parts of the same event. Keep different events separate and merge parts of the same event.
- Skip ticket-sale announcements, unsubscribe text, ads, and dates that are only deadlines unless they are the event itself.
- title: the name of that event, not the newsletter subject, unless the subject is the event name.
- start/end: ISO 8601 with timezone offset. Assume America/Los_Angeles when only a local date and time are given. If the year is missing, use the soonest future occurrence.
- url: that event's own public page when the message gives one. Do not copy one event's link onto a different event.
- If the message has no event, return {"events": []}.`;

/**
 * @param {string} text
 */
export function looksLikeMultipleEvents(text) {
  const body = String(text || '');
  const monthDates = body.match(
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}\b/gi,
  ) || [];
  const numericDates = body.match(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g) || [];
  const weekdayLines = body
    .split('\n')
    .filter((line) => /^\s*(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i.test(line));
  const links = body.match(/https?:\/\/[^\s<>"')]+/gi) || [];
  const eventLinks = links.filter((url) =>
    /eventbrite|lu\.ma|luma\.com|partiful|meetup\.com|dice\.fm|\/events?\//i.test(url),
  );
  const uniqueDates = new Set([...monthDates, ...numericDates].map((d) => d.toLowerCase().replace(/\s+/g, ' ')));
  return uniqueDates.size >= 2 || weekdayLines.length >= 2 || new Set(eventLinks).size >= 2;
}

/**
 * @param {unknown} content
 * @returns {Record<string, unknown>[]}
 */
function eventsFromModelContent(content) {
  const raw = String(content || '').trim();
  if (!raw) return [];
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        parsed = JSON.parse(match[0]);
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed || typeof parsed !== 'object') return [];
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.events)) return parsed.events;
  if (parsed.title) return [parsed];
  return [];
}

/**
 * @param {Record<string, unknown>[]} rows
 * @param {string} textHint
 * @param {string | null} imageUrl
 */
function normalizeMany(rows, textHint, imageUrl) {
  /** @type {Record<string, unknown>[]} */
  const events = [];
  const seen = new Set();
  for (const row of rows.slice(0, MAX_EVENTS)) {
    if (!row || typeof row !== 'object') continue;
    const normalized = normalizeInviteParse(
      { ...row, isEvent: row.isEvent === false ? false : true },
      { textHint: String(row.url || ''), defaultImageUrl: imageUrl },
    );
    if (!normalized.ok || !normalized.event) continue;
    const event = /** @type {Record<string, unknown>} */ (normalized.event);
    const key = `${String(event.title || '').toLowerCase()}|${String(event.start || '').slice(0, 16)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  return events;
}

/**
 * @param {{
 *   text?: string,
 *   images?: Array<{ mimeType?: string, base64?: string }>,
 *   defaultImageUrl?: string | null,
 * }} input
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function parseMultipleEvents(input, env = process.env) {
  if (!freeModelConfigured(env)) return { ok: false, error: 'model_not_configured', events: [] };
  const text = String(input.text || '').trim();
  const images = (Array.isArray(input.images) ? input.images : [])
    .filter((img) => img?.base64)
    .slice(0, 8);
  if (!text && !images.length) return { ok: false, error: 'empty', events: [] };

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  /** @type {Array<Record<string, unknown>>} */
  const content = [
    {
      type: 'text',
      text:
        `Timezone hint: America/Los_Angeles.\nToday (America/Los_Angeles): ${today}.\n`
        + `List every distinct event in this message.\n\n${text.slice(0, 14000)}`,
    },
  ];
  for (const img of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` },
    });
  }

  const models = images.length
    ? ['google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-nano-12b-v2-vl:free']
    : ['google/gemma-4-31b-it:free', 'openrouter/free'];
  const chat = await freeModelChat(
    env,
    [
      { role: 'system', content: MULTI_SYSTEM },
      { role: 'user', content },
    ],
    {
      models,
      maxTokens: 4096,
      temperature: 0.1,
      timeoutMs: 90_000,
      json: true,
      xTitle: 'dashbird-events-multi',
    },
  );
  if (!chat.ok) return { ok: false, error: chat.error, events: [] };
  const events = normalizeMany(eventsFromModelContent(chat.content), text, input.defaultImageUrl || null);
  return { ok: true, events };
}

function readCache() {
  try {
    const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(cache) {
  try {
    mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    const keys = Object.keys(cache);
    if (keys.length > 1500) {
      for (const key of keys.slice(0, keys.length - 1500)) delete cache[key];
    }
    writeFileSync(CACHE_PATH, JSON.stringify(cache));
  } catch (e) {
    console.warn('[events-multi] cache write failed:', String(e?.message || e).slice(0, 160));
  }
}

/**
 * @param {any} message
 */
export function gmailMessageText(message) {
  const headers = message?.payload?.headers || [];
  const subject = headerValue(headers, 'Subject');
  /** @type {{ texts: string[], htmls: string[], ics: string[] }} */
  const bag = { texts: [], htmls: [], ics: [] };
  collectMimeParts(message?.payload, bag);
  const body = bag.texts.length ? bag.texts.join('\n') : bag.htmls.map(stripHtml).join('\n');
  return `${subject}\n${body}`.trim();
}

function titleKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Replace a newsletter's single combined card with one card per event when the
 * message lists several events.
 * @param {Array<{ message: any, events: any[], idPrefix: string, subject: string }>} entries
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function expandGmailMessagesWithMultipleEvents(entries, env = process.env) {
  const cache = readCache();
  let calls = 0;
  let cacheChanged = false;
  /** @type {any[]} */
  const output = [];
  /** @type {string[]} */
  const supersededIds = [];

  for (const entry of entries) {
    const existing = Array.isArray(entry.events) ? entry.events : [];
    const text = gmailMessageText(entry.message);
    if (!looksLikeMultipleEvents(text) || !freeModelConfigured(env)) {
      output.push(...existing);
      continue;
    }
    const hash = crypto.createHash('sha1').update(`${entry.idPrefix}\n${text}`).digest('hex');
    let extracted = Array.isArray(cache[hash]?.events) ? cache[hash].events : null;
    if (!extracted) {
      if (calls >= MAX_MODEL_CALLS_PER_RUN) {
        output.push(...existing);
        continue;
      }
      calls += 1;
      const parsed = await parseMultipleEvents({ text }, env);
      if (!parsed.ok) {
        output.push(...existing);
        continue;
      }
      extracted = parsed.events;
      cache[hash] = { at: new Date().toISOString(), events: extracted };
      cacheChanged = true;
    }

    if (!Array.isArray(extracted) || extracted.length < 2) {
      output.push(...existing);
      continue;
    }

    const group = entry.idPrefix;
    const multi = extracted.map((event, index) => {
      const base = existing[0] || {};
      const url = event.url || base.url || `https://mail.google.com/mail/u/0/#inbox/${entry.message?.id || ''}`;
      return {
        ...event,
        id: `${entry.idPrefix}:multi:${index}:${crypto.createHash('sha1').update(titleKey(event.title)).digest('hex').slice(0, 8)}`,
        url,
        source: base.source && base.source !== 'gmail' && !event.url ? base.source : (event.source === 'telegram' ? 'gmail' : event.source || 'gmail'),
        raw: {
          ...(base.raw && typeof base.raw === 'object' ? base.raw : {}),
          via: 'multi_event',
          multiEventGroup: group,
          multiEventIndex: index,
          supersededIds: existing.length === 1 && String(existing[0]?.id || '') === entry.idPrefix
            ? [entry.idPrefix]
            : [],
        },
      };
    });

    const extractedTitles = new Set(multi.map((event) => titleKey(event.title)));
    const keptExisting = [];
    for (const event of existing) {
      const title = titleKey(event.title);
      const isCombinedCard =
        existing.length === 1
        && String(event.id || '') === entry.idPrefix
        && !extractedTitles.has(title);
      if (isCombinedCard) {
        supersededIds.push(String(event.id));
        continue;
      }
      if (extractedTitles.has(title)) continue;
      keptExisting.push({
        ...event,
        raw: {
          ...(event.raw && typeof event.raw === 'object' ? event.raw : {}),
          multiEventGroup: group,
        },
      });
    }
    output.push(...multi, ...keptExisting);
  }

  if (cacheChanged) writeCache(cache);
  return { events: output, supersededIds };
}

/**
 * Annual Big Event: A Midwinter Night's Dream, Circus Center's winter showcase
 * in San Francisco. The 2026 show was on Saturday, December 12 and Sunday,
 * December 13. Each year it is placed on the second Saturday of December and
 * the Sunday after it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  conferenceWatchlistStorePath,
  loadConferenceWatchlistStore,
  slugFromQuery,
  upsertConferenceWatchlistRecords,
} from './events-finder-conference-watchlist-store.js';
import {
  loadEventsFinderCriteria,
  saveEventsFinderCriteria,
} from './events-finder-criteria-store.js';
export const MIDWINTER_DREAM_QUERY = "A Midwinter Night's Dream SF";
export const MIDWINTER_DREAM_SLUG = slugFromQuery(MIDWINTER_DREAM_QUERY);

/**
 * @param {number} year
 * @param {number} n 1-based
 */
export function nthSaturdayOfDecember(year, n) {
  const firstWeekday = new Date(Date.UTC(year, 11, 1)).getUTCDay();
  const firstSaturday = 1 + ((6 - firstWeekday + 7) % 7);
  return firstSaturday + (n - 1) * 7;
}

/**
 * @param {number} year
 * @param {number} day
 */
function ymd(year, month, day) {
  const d = new Date(Date.UTC(year, month, day));
  return d.toISOString().slice(0, 10);
}

/**
 * Next second-Saturday edition whose Sunday has not passed.
 * @param {Date} [now]
 */
export function midwinterDreamEdition(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  let year = now.getUTCFullYear();
  for (let i = 0; i < 3; i += 1) {
    const saturday = nthSaturdayOfDecember(year, 2);
    const start = ymd(year, 11, saturday);
    const end = ymd(year, 11, saturday + 1);
    if (end >= today) return { start, end };
    year += 1;
  }
  const saturday = nthSaturdayOfDecember(year, 2);
  return { start: ymd(year, 11, saturday), end: ymd(year, 11, saturday + 1) };
}

function markerPath(env) {
  return path.join(path.dirname(conferenceWatchlistStorePath(env)), 'events-finder-midwinter-dream-seeded.json');
}

/** @type {Promise<void> | null} */
let seeding = null;

/**
 * Add the event to Big Events once, then keep its date on the next second
 * Saturday of December. A later removal stays removed because the marker remains.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Date} [now]
 */
export async function ensureMidwinterDreamBigEvent(env = process.env, now = new Date()) {
  if (seeding) {
    await seeding;
  }
  seeding = seedAndRoll(env, now).finally(() => {
    seeding = null;
  });
  await seeding;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {Date} now
 */
async function seedAndRoll(env, now) {
  const marker = markerPath(env);
  let seeded = false;
  try {
    await fs.access(marker);
    seeded = true;
  } catch {
    seeded = false;
  }

  const edition = midwinterDreamEdition(now);
  const store = await loadConferenceWatchlistStore(env);
  const existing = store.bySlug[MIDWINTER_DREAM_SLUG];

  if (!seeded) {
    const criteria = await loadEventsFinderCriteria();
    const names = [
      ...(Array.isArray(criteria.conferenceWatchlist) ? criteria.conferenceWatchlist : []),
      MIDWINTER_DREAM_QUERY,
    ];
    if (!criteria.conferenceWatchlist?.some((name) => slugFromQuery(name) === MIDWINTER_DREAM_SLUG)) {
      const saved = await saveEventsFinderCriteria({
        lookFor: criteria.lookFor,
        skip: criteria.skip,
        blacklist: criteria.blacklist,
        conferenceWatchlist: names,
      });
      if (!saved.ok) return;
    }
    if (!existing) {
      await upsertConferenceWatchlistRecords({
        [MIDWINTER_DREAM_SLUG]: {
          slug: MIDWINTER_DREAM_SLUG,
          query: MIDWINTER_DREAM_QUERY,
          name: "A Midwinter Night's Dream",
          url: 'https://circuscenter.org/shows',
          homepageUrl: 'https://circuscenter.org/shows',
          eventStart: edition.start,
          eventEnd: edition.end,
          venue: 'Circus Center, 755 Frederick St',
          city: 'San Francisco, CA',
          notes: "Circus Center's annual winter showcase in San Francisco, on the second Saturday of December and the Sunday after it. 2026 was December 12–13.",
          nextEditionEstimated: true,
          estimatedFromYear: 2026,
          manualEdit: true,
          researchedAt: now.toISOString(),
        },
      }, env);
    }
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await fs.writeFile(marker, `${JSON.stringify({ seededAt: now.toISOString(), slug: MIDWINTER_DREAM_SLUG })}\n`);
    return;
  }

  if (!existing) return;
  if (existing.eventStart === edition.start && existing.eventEnd === edition.end) return;
  // Keep the annual Saturday even after an edition has passed.
  const storedEnd = String(existing.eventEnd || existing.eventStart || '');
  if (storedEnd && storedEnd >= now.toISOString().slice(0, 10)) return;
  await upsertConferenceWatchlistRecords({
    [MIDWINTER_DREAM_SLUG]: {
      ...existing,
      eventStart: edition.start,
      eventEnd: edition.end,
      nextEditionEstimated: true,
      manualEdit: true,
    },
  }, env);
}

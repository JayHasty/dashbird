/**
 * Airbnb Experiences for a trip. The search page lists many copies of the
 * same kind of outing, so we keep one listing from each category.
 */
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * @param {object} trip
 * @returns {string}
 */
export function airbnbExperiencesSearchUrl(trip) {
  const place = String(trip?.place || trip?.city || '').trim();
  const slug = place
    .replace(/\s*,\s*/g, '--')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    || 'experiences';
  const params = new URLSearchParams();
  const start = String(trip?.startDate || '');
  const end = String(trip?.endDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) params.set('checkin', start);
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) params.set('checkout', end);
  params.set('date_picker_type', 'calendar');
  return `https://www.airbnb.com/s/${slug}/experiences?${params}`;
}

/**
 * @param {string} url
 * @returns {Promise<string>}
 */
async function fetchPage(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 18_000);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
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
 * @param {unknown} node
 * @returns {string}
 */
function ugc(node) {
  const text = node?.localizedValue?.localizedStringWithTranslationPreference;
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {unknown} obj
 * @param {object[]} out
 */
function collectResults(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  if (/** @type {{ __typename?: string }} */ (obj).__typename === 'ExperienceSearchResult') {
    out.push(/** @type {object} */ (obj));
  }
  const values = Array.isArray(obj) ? obj : Object.values(obj);
  for (const value of values) collectResults(value, out);
}

/**
 * @param {object} result
 * @returns {string | null}
 */
function priceLabel(result) {
  const label = String(result?.displayPrice?.primaryLine?.accessibilityLabel || '');
  const amount = label.match(/\$\d{1,3}(?:,\d{3})*(?:\.\d{2})?/);
  return amount ? `From ${amount[0]}` : null;
}

/**
 * @param {object} result
 * @returns {string | null}
 */
function imageUrl(result) {
  const pictures = Array.isArray(result?.posterPictures) ? result.posterPictures : [];
  for (const picture of pictures) {
    const url = String(picture?.poster || '');
    if (/^https:\/\//i.test(url)) return url.slice(0, 500);
  }
  return null;
}

/**
 * One experience per Airbnb category, in the order Airbnb ranked them.
 * @param {string} html
 * @param {{ startDate?: string, endDate?: string, city?: string | null }} trip
 * @returns {object[]}
 */
export function airbnbExperiencesFromHtml(html, trip) {
  const block = String(html || '').match(
    /<script id="data-deferred-state-0"[^>]*>([\s\S]*?)<\/script>/,
  );
  if (!block) return [];
  /** @type {object | null} */
  let data = null;
  try {
    data = JSON.parse(block[1]);
  } catch {
    return [];
  }
  /** @type {object[]} */
  const results = [];
  collectResults(data, results);
  const start = String(trip?.startDate || '');
  const end = String(trip?.endDate || '') || start;
  /** @type {Set<string>} */
  const seenCategories = new Set();
  /** @type {object[]} */
  const events = [];
  for (const result of results) {
    const category = String(result?.primaryThemeFormatted || '').replace(/\s+/g, ' ').trim();
    const key = category.toLowerCase();
    if (!key || seenCategories.has(key)) continue;
    const title = ugc(result?.listing?.descriptions?.name).slice(0, 180);
    if (title.length < 3) continue;
    const id = String(result?.id || '').trim();
    if (!/^\d+$/.test(id)) continue;
    seenCategories.add(key);
    const byline = ugc(result?.listing?.descriptions?.byline).slice(0, 500);
    events.push({
      id: `airbnb:${id}`,
      title,
      start: /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : null,
      end: /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : null,
      venue: category.slice(0, 80),
      city: trip?.city ? String(trip.city).slice(0, 80) : null,
      lat: null,
      lon: null,
      url: `https://www.airbnb.com/experiences/${id}`,
      source: 'Airbnb',
      online: false,
      isOnline: false,
      location: null,
      imageUrl: imageUrl(result),
      description: byline || null,
      priceLabel: priceLabel(result),
      airbnb: true,
    });
  }
  return events;
}

/**
 * @param {object} trip
 * @returns {Promise<string[]>}
 */
export async function airbnbCategoryEvents(trip) {
  const html = await fetchPage(airbnbExperiencesSearchUrl(trip));
  if (!html) return [];
  return airbnbExperiencesFromHtml(html, trip);
}

/**
 * Fixture check: Funcheap organizer event uses the show clock, not the scrape.
 * Run: node scripts/validate-fun-cheap-parse.mjs
 */
import assert from 'node:assert/strict';
import {
  FUNCHEAP_ORGANIZER_URL,
  funCheapOrganizerEventToNormalized,
  parseFunCheapOrganizerApi,
  parseFunCheapOrganizerHtml,
} from '../src/lib/events-finder-fun-cheap.js';

const SCRAPE_AT = '2026-12-14T08:13:49.000Z';
const SHOW_START = '2026-12-19T03:00:00.000Z';
const SHOW_END = '2026-12-19T04:30:00.000Z';

const apiEvent = {
  id: '1979175086963',
  name: { text: 'HellaSecret  Speakeasy Comedy & Cocktail Night : Oakland / 2026' },
  url: 'https://www.eventbrite.com/e/hellasecret-speakeasy-comedy-cocktail-night-oakland-2026-tickets-1979175086963?aff=ebdsoporgprofile',
  published: '2020-09-25T22:19:27Z',
  created: '2025-12-28T19:35:31Z',
  changed: SCRAPE_AT,
  start: {
    timezone: 'America/Los_Angeles',
    utc: '2026-12-19T03:00:00Z',
    local: '2026-12-18T19:00:00',
  },
  end: {
    timezone: 'America/Los_Angeles',
    utc: '2026-12-19T04:30:00Z',
    local: '2026-12-18T20:30:00',
  },
  venue: {
    name: 'Fluid510',
    address: {
      city: 'Oakland',
      region: 'CA',
      latitude: '37.8059856',
      longitude: '-122.2699721',
    },
  },
  summary: 'Secret pop-up comedy show at a new bar in Oakland',
  is_series: true,
  series_id: '122771929145',
  status: 'live',
};

const fromApi = parseFunCheapOrganizerApi({ events: [apiEvent] });
assert.equal(fromApi.length, 1);
const apiNorm = fromApi[0];
assert.equal(apiNorm.source, 'eventbrite');
assert.equal(apiNorm.title, 'HellaSecret Speakeasy Comedy & Cocktail Night : Oakland / 2026');
assert.equal(apiNorm.start, SHOW_START);
assert.equal(apiNorm.end, SHOW_END);
assert.notEqual(apiNorm.start, SCRAPE_AT);
assert.notEqual(apiNorm.start, apiEvent.published);
assert.notEqual(apiNorm.start, apiEvent.created);
assert.equal(apiNorm.venue, 'Fluid510');
assert.equal(apiNorm.city, 'Oakland');
assert.equal(apiNorm.url, 'https://www.eventbrite.com/e/hellasecret-speakeasy-comedy-cocktail-night-oakland-2026-tickets-1979175086963');
assert.equal(apiNorm.id, 'eventbrite:1979175086963');
assert.equal(apiNorm.raw.via, 'funcheap_organizer_api');
assert.equal(apiNorm.raw.seriesId, '122771929145');
assert.equal(apiNorm.raw.organizerUrl, FUNCHEAP_ORGANIZER_URL);

const profileHtml = `<!doctype html>
<html><head>
<meta property="article:modified_time" content="${SCRAPE_AT}" />
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Event","name":"HellaSecret Speakeasy Comedy","startDate":"2020-10-02T18:30:00-07:00","endDate":"2026-12-26","url":"https://www.eventbrite.com/e/hellasecret-speakeasy-comedy-cocktail-night-oakland-2026-tickets-122771929145"}
</script>
</head><body>
<script id="__NEXT_DATA__" type="application/json">
${JSON.stringify({
  props: {
    pageProps: {
      upcomingEvents: [
        {
          id: '122771929145',
          name: 'HellaSecret  Speakeasy Comedy & Cocktail Night : Oakland / 2026',
          url: 'https://www.eventbrite.com/e/hellasecret-speakeasy-comedy-cocktail-night-oakland-2026-tickets-122771929145',
          start_date: '2026-12-18',
          start_time: '19:00:00',
          end_date: '2026-12-18',
          end_time: '19:00:00',
          timezone: 'America/Los_Angeles',
          published: '2026-12-14',
          summary: 'Secret pop-up comedy show',
          primary_venue: {
            name: 'Fluid510',
            address: { city: 'Oakland', latitude: '37.8059856', longitude: '-122.2699721' },
          },
        },
      ],
    },
  },
})}
</script>
</body></html>`;

const fromHtml = parseFunCheapOrganizerHtml(profileHtml);
assert.equal(fromHtml.length, 1);
const htmlNorm = fromHtml[0];
assert.equal(htmlNorm.start, SHOW_START);
assert.equal(htmlNorm.end, null);
assert.notEqual(htmlNorm.start, SCRAPE_AT);
assert.ok(!htmlNorm.start.startsWith('2026-12-14'));
assert.ok(!htmlNorm.start.startsWith('2020-10-02'));
assert.equal(htmlNorm.venue, 'Fluid510');
assert.equal(htmlNorm.city, 'Oakland');
assert.equal(htmlNorm.raw.via, 'funcheap_organizer_profile');
assert.equal(htmlNorm.id, 'eventbrite:122771929145');

const seriesOriginOnly = `<script type="application/ld+json">
{"@type":"Event","name":"HellaSecret Speakeasy Comedy","startDate":"2020-10-02T18:30:00-07:00"}
</script>`;
assert.deepEqual(parseFunCheapOrganizerHtml(seriesOriginOnly), []);

const direct = funCheapOrganizerEventToNormalized(apiEvent);
assert.equal(direct.start, SHOW_START);
assert.notEqual(direct.start, apiEvent.changed);

console.log('validate-fun-cheap-parse: ok');

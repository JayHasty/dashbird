/**
 * Fixture check for The Box Shop Squarespace normalizer.
 * Run: node scripts/validate-box-shop-parse.mjs
 */
import assert from 'node:assert/strict';
import {
  BOX_SHOP_ADDRESS,
  BOX_SHOP_CITY,
  BOX_SHOP_VENUE,
  isBoxShopUsablePin,
  parseBoxShopClockLabel,
  parseBoxShopEventsHtml,
  parseBoxShopEventsJson,
  selectBoxShopWindow,
} from '../src/lib/events-finder-box-shop.js';

assert.deepEqual(parseBoxShopClockLabel('4:00 PM'), { hours: 16, minutes: 0 });
assert.deepEqual(parseBoxShopClockLabel('4:00\u202fPM'), { hours: 16, minutes: 0 });
assert.equal(parseBoxShopClockLabel('Sunday, December 13, 2026'), null);
assert.equal(isBoxShopUsablePin(40.7207559, -74.0007613), false);
assert.equal(isBoxShopUsablePin(37.7333, -122.3766), true);

const json = {
  upcoming: [
    {
      title: 'HOLIDAZE MARKET & LIGHT UP THE NIGHT PARTY!',
      startDate: 1797206400274,
      endDate: 1797228000274,
      fullUrl: '/events/holidaze-market-light-up-the-night-party',
      assetUrl: 'https://images.squarespace-cdn.com/content/v1/example/holidaze.png',
      excerpt: '',
      body: '<p>This event is FREE with RSVP. Tickets: https://luma.com/kygbsxgx</p>',
      location: {
        mapLat: 40.7207559,
        mapLng: -74.0007613,
        markerLat: 40.7207559,
        markerLng: -74.0007613,
        addressTitle: '',
        addressLine1: '',
        addressLine2: '',
      },
    },
    {
      title: 'Roof deck night',
      startDate: Date.parse('2026-12-20T03:00:00.000Z'),
      endDate: Date.parse('2026-12-20T06:00:00.000Z'),
      fullUrl: '/events/roof-deck-night',
      excerpt: 'Bands on the roof.',
      location: {
        addressTitle: 'The Box Shop',
        addressLine1: '951 Hudson Ave',
        addressLine2: 'San Francisco, CA 94124',
        markerLat: 37.7333,
        markerLng: -122.3766,
      },
    },
  ],
};

const fromJson = parseBoxShopEventsJson(json);
assert.equal(fromJson.length, 2);

const holidaze = fromJson[0];
assert.equal(holidaze.source, 'boxshop');
assert.equal(holidaze.title, 'HOLIDAZE MARKET & LIGHT UP THE NIGHT PARTY!');
assert.equal(holidaze.url, 'https://boxshopsf.org/events/holidaze-market-light-up-the-night-party');
assert.equal(holidaze.start, '2026-12-14T00:00:00.274Z');
assert.equal(holidaze.end, '2026-12-14T06:00:00.274Z');
assert.equal(holidaze.city, BOX_SHOP_CITY);
assert.equal(holidaze.venue, BOX_SHOP_VENUE);
assert.equal(holidaze.location, `${BOX_SHOP_VENUE}, ${BOX_SHOP_ADDRESS}`);
assert.equal(holidaze.lat, null);
assert.equal(holidaze.lon, null);
assert.equal(holidaze.raw.droppedDefaultPin, true);
assert.equal(holidaze.raw.via, 'squarespace_json');
assert.equal(holidaze.raw.ticketUrl, 'https://luma.com/kygbsxgx');
assert.equal(holidaze.price, 0);
assert.equal(holidaze.imageUrl, 'https://images.squarespace-cdn.com/content/v1/example/holidaze.png');
assert.match(holidaze.id, /^boxshop:[0-9a-f]{12}$/);

const roof = fromJson[1];
assert.equal(roof.city, 'San Francisco');
assert.equal(roof.lat, 37.7333);
assert.equal(roof.lon, -122.3766);
assert.equal(roof.raw.droppedDefaultPin, false);
assert.match(roof.location, /951 Hudson Ave/);

const html = `
<article class="eventlist-event eventlist-event--past eventlist-event--hasimg">
  <a href="/events/holidaze-market-light-up-the-night-party" class="eventlist-column-thumbnail">
    <img data-src="https://images.squarespace-cdn.com/content/v1/example/holidaze.png" alt="">
  </a>
  <h1 class="eventlist-title">
    <a href="/events/holidaze-market-light-up-the-night-party" class="eventlist-title-link">HOLIDAZE MARKET &amp; LIGHT UP THE NIGHT PARTY!</a>
  </h1>
  <time class="event-date" datetime="2026-12-13">Sunday, December 13, 2026</time>
  <time class="event-time-localized-start" datetime="2026-12-13">4:00&#8239;PM</time>
  <time class="event-time-localized-end" datetime="2026-12-13">10:00 PM</time>
</article>
`;

const fromHtml = parseBoxShopEventsHtml(html);
assert.equal(fromHtml.length, 1);
assert.equal(fromHtml[0].raw.squarespacePast, true);
assert.equal(fromHtml[0].raw.via, 'squarespace_html');
assert.equal(fromHtml[0].start, '2026-12-14T00:00:00.000Z');
assert.equal(fromHtml[0].end, '2026-12-14T06:00:00.000Z');
assert.equal(fromHtml[0].city, 'San Francisco');
assert.equal(fromHtml[0].lat, null);
assert.equal(fromHtml[0].url, holidaze.url);

const duringShow = Date.parse('2026-12-14T04:00:00.000Z');
const kept = selectBoxShopWindow(fromJson, duringShow);
assert.equal(kept.length, 2);
const afterGrace = Date.parse('2026-12-14T18:00:00.000Z');
const later = selectBoxShopWindow(fromJson, afterGrace);
assert.equal(later.length, 1);
assert.equal(later[0].title, 'Roof deck night');

console.log('validate-box-shop-parse: ok');

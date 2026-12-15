/**
 * Smoke-check Cool Happenings HTML parser.
 * Run: node scripts/validate-coolstuff-parse.mjs
 */
import assert from 'node:assert/strict';
import {
  applyDestinationAssets,
  cardAssetsFromDestinationHtml,
  coolstuffScrapeIntervalMs,
  parseCoolstuffHtml,
} from '../src/lib/events-finder-coolstuff.js';

const fixture = `
<html><body>
<p>[7/31, SF, 8pm] <a href="https://example.com/party">Neon Garden Party</a> (free)</p>
<p>listed by <a href="https://richierhombus.space/">richie rhombus</a></p>
<p><a href="https://luma.com/tiat-z1tr">Fidget Camp 2026 Showcase</a> in Oakland</p>
</body></html>
`;

const events = parseCoolstuffHtml(fixture, { timeZone: 'America/Los_Angeles' });
assert.equal(events.length, 2);
assert.equal(events[0].source, 'coolstuff');
assert.match(events[0].title, /Neon Garden Party/);
assert.equal(events[0].url, 'https://example.com/party');
assert.ok(events[0].start);
assert.equal(events[1].url, 'https://luma.com/tiat-z1tr');

const posting = `
<html><head>
<meta property="og:title" content="Login">
<meta property="og:image" content="https://cdn.example.com/neon.jpg">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Event","name":"Neon Garden Party",
 "startDate":"2026-07-31T20:00:00-07:00","endDate":"2026-07-31T23:00:00-07:00",
 "image":"https://cdn.example.com/neon-hero.jpg",
 "location":{"@type":"Place","name":"The Lot","address":{"addressLocality":"San Francisco"}}}
</script>
</head><body></body></html>
`;
const assets = cardAssetsFromDestinationHtml(posting, 'https://example.com/party');
assert.equal(assets.title, 'Neon Garden Party');
assert.equal(assets.imageUrl, 'https://cdn.example.com/neon-hero.jpg');
assert.equal(assets.venue, 'The Lot');
assert.equal(assets.city, 'San Francisco');
assert.ok(assets.start);
assert.ok(assets.end);
const card = applyDestinationAssets(events[0], assets);
assert.equal(card.title, 'Neon Garden Party');
assert.equal(card.imageUrl, 'https://cdn.example.com/neon-hero.jpg');
assert.equal(card.venue, 'The Lot');

const ogOnly = cardAssetsFromDestinationHtml(
  '<html><head><meta property="og:title" content="Fidget Camp"><meta property="og:image" content="https://cdn.example.com/fidget.jpg"></head></html>',
  'https://luma.com/tiat-z1tr',
);
assert.equal(ogOnly.title, 'Fidget Camp');
assert.equal(ogOnly.imageUrl, 'https://cdn.example.com/fidget.jpg');

const wall = cardAssetsFromDestinationHtml(
  '<html><head><meta property="og:title" content="Log in"></head></html>',
  'https://www.instagram.com/p/abc',
);
assert.equal(wall.title, null);

const iconPage = cardAssetsFromDestinationHtml(
  `<html><head>
    <meta property="og:title" content="(andrew ntim">
    <meta property="og:image" content="elements/favicon/apple-touch-icon.png">
  </head></html>`,
  'https://andrewntim.neocities.org/events',
);
assert.equal(iconPage.title, null);
assert.equal(iconPage.imageUrl, null);

assert.equal(coolstuffScrapeIntervalMs({}), 3 * 60 * 60 * 1000);

console.log('validate-coolstuff-parse: ok');

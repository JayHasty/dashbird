/**
 * Jamie DeWolf / Ruckus and Rumpus normalizer against saved fixtures.
 * Run: node scripts/validate-jamie-dewolf-parse.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  jamieDeWolfEventIsUpcoming,
  normalizeJamieDeWolfEvent,
  parseJamieDeWolfEventsPayload,
  parseJamieDeWolfOrganizerHtml,
} from '../src/lib/events-finder-jamie-dewolf.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = Date.parse('2026-12-14T20:00:00Z');

const payload = JSON.parse(
  await readFile(path.join(root, 'scripts/fixtures/jamie-dewolf-organizer-events.json'), 'utf8'),
);
const html = await readFile(
  path.join(root, 'scripts/fixtures/jamie-dewolf-organizer-page.html'),
  'utf8',
);

const all = parseJamieDeWolfEventsPayload(payload, { now, includePast: true });
assert.equal(all.length, 2);
const past = all.find((ev) => ev.id === 'jamie-dewolf:2003215117341');
const upcoming = all.find((ev) => ev.id === 'jamie-dewolf:9000000000001');
assert.ok(past);
assert.ok(upcoming);

assert.equal(past.source, 'jamie-dewolf');
assert.equal(past.title, 'Blitzmas! A Very Ruckus Holiday Show');
assert.equal(past.start, '2026-12-11T04:00:00.000Z');
assert.equal(past.end, '2026-12-11T07:00:00.000Z');
assert.equal(past.ticketPrice, 28.52);
assert.equal(past.priceMax, null);
assert.equal(past.venue, null);
assert.equal(past.raw.externalTicketUrl, 'https://tixr.com/groups/publicsf/Blitzmas');
assert.equal(jamieDeWolfEventIsUpcoming(past, now), false);

assert.equal(upcoming.start, '2027-03-05T04:00:00.000Z');
assert.equal(upcoming.end, '2027-03-05T07:00:00.000Z');
assert.equal(upcoming.venue, 'Public Works, 161 Erie Street');
assert.equal(upcoming.city, 'San Francisco');
assert.equal(upcoming.lat, 37.7689239);
assert.equal(upcoming.lon, -122.4194193);
assert.equal(upcoming.priceMin, 15);
assert.equal(upcoming.priceMax, 25);
assert.equal(upcoming.url, 'https://www.eventbrite.com/e/ruckus-and-rumpus-revival-tickets-9000000000001');
assert.equal(jamieDeWolfEventIsUpcoming(upcoming, now), true);

const feed = parseJamieDeWolfEventsPayload(payload, { now });
assert.equal(feed.length, 1);
assert.equal(feed[0].id, 'jamie-dewolf:9000000000001');

const fromHtml = parseJamieDeWolfOrganizerHtml(html, { now });
assert.equal(fromHtml.length, 1);
assert.equal(fromHtml[0].id, 'jamie-dewolf:9000000000001');
assert.equal(fromHtml[0].calendarName, 'The Ruckus Revival');

assert.equal(parseJamieDeWolfEventsPayload({ events: [] }, { now }).length, 0);
assert.equal(
  normalizeJamieDeWolfEvent({
    id: '1',
    name: 'Other host',
    start_date: '2027-04-01',
    start_time: '20:00',
    timezone: 'America/Los_Angeles',
    primary_organizer_id: '111',
    url: 'https://www.eventbrite.com/e/other-tickets-1',
  }),
  null,
);
assert.equal(
  normalizeJamieDeWolfEvent({
    id: '2',
    name: 'Draft night',
    status: 'draft',
    start_date: '2027-04-01',
    start_time: '20:00',
    timezone: 'America/Los_Angeles',
    primary_organizer_id: '68396526553',
    url: 'https://www.eventbrite.com/e/draft-tickets-2',
  }),
  null,
);

const privateLink = normalizeJamieDeWolfEvent({
  id: '3',
  name: 'Private ticket link',
  summary: 'Buy at http://127.0.0.1/tickets and also https://tixr.com/groups/publicsf/example',
  start_date: '2027-04-02',
  start_time: '20:00',
  timezone: 'America/Los_Angeles',
  primary_organizer_id: '68396526553',
  url: 'https://www.eventbrite.com/e/private-link-tickets-3',
});
assert.equal(privateLink.raw.externalTicketUrl, 'https://tixr.com/groups/publicsf/example');

const badUrl = normalizeJamieDeWolfEvent({
  id: '4',
  name: 'Bad event url',
  start_date: '2027-04-03',
  start_time: '20:00',
  timezone: 'America/Los_Angeles',
  primary_organizer_id: '68396526553',
  url: 'http://127.0.0.1/e/4',
});
assert.equal(badUrl.url, 'https://www.eventbrite.com/o/the-ruckus-revival-68396526553');

console.log('validate-jamie-dewolf-parse: ok');
